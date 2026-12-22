import { getProvider, modelSupportsSearch } from '../../../config/providers.js'
import { ApiError, completeOnce, streamChatEvents } from '../../api/client.js'
import { isRetryableApiError } from '../../api/errors.js'
import { describeUploadError } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { prefetchUrlsContext } from '../../urlPrefetch.js'
import { createLatestReminder } from '../latestReminder.js'
import {
  applyChatEvent,
  getReplyText,
  getReplyThinking,
  settleReply,
  toFileBlocks,
  toRequestMessages,
} from '../reply.js'
import { buildReplyView } from '../view.js'
import {
  buildAnonymousCritiquePlan,
  CRITIQUE_SYSTEM,
  MANAGER_SYSTEM,
  managerInput,
  type SwarmRoster,
} from '../swarm.js'
import {
  closeSwarmRun,
  setSwarmRun,
  type SwarmCard,
  type SwarmRunStatus,
} from '../swarmState.js'
import type {
  AssistantMessage,
  SwarmSnapshot,
  SwarmSnapshotMember,
  UserMessage,
} from '../types.js'
import {
  applyQuotesToUserMessage,
  inlineLoader,
  inlineUser,
  prepareFiles,
  shouldExtractPdfText,
  type InlineCache,
} from './requestPrep.js'
import { persist } from './sessionPersistence.js'
import {
  createReply,
  getSession,
  runtimeState,
  toReplyError,
  updateReply,
  useChatStore,
} from './state.js'
import { applyStreamTitle, triggerFallbackTitle } from './titleService.js'

const { setState: set } = useChatStore

const toSnapshotMembers = (cards: SwarmCard[]): SwarmSnapshotMember[] =>
  cards.map((card) => ({
    id: card.id,
    providerId: card.providerId,
    model: card.model,
    label: card.label,
    status: card.status === 'done' ? 'done' : card.status === 'error' ? 'error' : 'stopped',
    text: card.text,
    ...(card.thinking ? { thinking: card.thinking } : {}),
    ...(card.error ? { error: card.error } : {}),
    ...(card.anonymousLabel ? { anonymousLabel: card.anonymousLabel } : {}),
    ...(card.critique ? { critique: card.critique } : {}),
  }))

/**
 * 蜂群 v2 状态机：
 * Round1_Draft（并发初稿）
 *   → 若开启 crossCritique 且至少 2 名成员完成 → Round2_Critique（匿名方案 A/B/C 交叉质询）
 *   → 仅 1 名成员完成时自动降级跳过第二轮并记录提示
 *   → Synthesizing（主导模型结合初稿+质询清单裁决汇总，并将完整 swarmSnapshot 写入汇总消息落盘）
 */
export const runSwarm = async (
  sessionId: string,
  question: UserMessage,
  reply: AssistantMessage,
  roster: SwarmRoster
): Promise<void> => {
  const controller = new AbortController()
  const wantsTitle = !getSession(sessionId)?.title
  if (wantsTitle) {
    runtimeState.titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  const settings = useSettings.getState()
  const { apiKeys, effort } = settings
  const swarmSearch = roster.search ?? settings.search
  const latestReminder = createLatestReminder(settings)
  // 成员按设计不深度思考；强制思考的厂商无法关闭，用最低档尽量缩短思考时间
  const memberEffort = 'low' as const
  const cache: InlineCache = new Map()
  const load = inlineLoader(sessionId)

  const preparedByProvider = new Map<string, Promise<{ question: UserMessage }>>()
  const prepareFor = (providerId: string, model: string) => {
    const provider = getProvider(providerId)
    const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)
    // 附件准备结果（尤其视觉能力校验）与具体模型相关，不能只按厂商共享
    const cacheKey = `${providerId}:${model}:${pdfAsText ? 'pdf-text' : 'raw'}`
    const cached = preparedByProvider.get(cacheKey)
    if (cached) {
      return cached
    }
    const task = (async () => {
      if (provider.files) {
        return prepareFiles(
          sessionId,
          { history: [], question },
          controller.signal,
          providerId,
          model
        )
      }
      return {
        question: await inlineUser(question, cache, controller.signal, load, model, providerId),
      }
    })()
    preparedByProvider.set(cacheKey, task)
    return task
  }

  const cards: SwarmCard[] = roster.members.map((member, index) => ({
    id: `${reply.id}-${index}`,
    providerId: member.providerId,
    model: member.model,
    label: `${getProvider(member.providerId).label} · ${member.model}`,
    status: 'pending',
    text: '',
  }))
  let runStatus: SwarmRunStatus = 'running'
  let critiqueSkippedReason: string | undefined
  const publish = () =>
    setSwarmRun(sessionId, {
      status: runStatus,
      task: question.content,
      hostMessageId: reply.id,
      crossCritique: roster.crossCritique,
      critiqueSkippedReason,
      cards: [...cards],
    })
  publish()

  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    publish()
  }
  const schedule = () => {
    if (document.visibilityState === 'hidden') {
      flush()
    } else {
      frame ||= requestAnimationFrame(flush)
    }
  }

  let sharedUrlContextPromise: Promise<string> | null = null
  const getSwarmUrlContext = () => {
    if (!sharedUrlContextPromise) {
      sharedUrlContextPromise = prefetchUrlsContext(question.content, controller.signal)
    }
    return sharedUrlContextPromise
  }

  const buildSnapshot = (): SwarmSnapshot => ({
    task: question.content,
    managerProvider: roster.managerProvider,
    managerModel: roster.managerModel,
    ...(roster.crossCritique ? { crossCritique: true } : {}),
    ...(critiqueSkippedReason ? { critiqueSkippedReason } : {}),
    members: toSnapshotMembers(cards),
    createdAt: Date.now(),
  })

  let finalReply = reply
  try {
    const answers = await Promise.all(
      roster.members.map(async (member, index) => {
        const memberSearch = swarmSearch && modelSupportsSearch(member.providerId, member.model)
        let draft: AssistantMessage = {
          ...createReply(),
          model: member.model,
          providerId: member.providerId,
          thinking: false,
          search: memberSearch,
          prefix: false,
        }
        const blockIndexes = new Map<number, number>()
        try {
          const prepared = await prepareFor(member.providerId, member.model)
          const urlContext = !getProvider(member.providerId).deepseekExtensions
            ? await getSwarmUrlContext()
            : ''
          const quotedQuestion = applyQuotesToUserMessage(prepared.question)
          const memberQuestion = urlContext
            ? { ...quotedQuestion, content: `${quotedQuestion.content}\n\n${urlContext}` }
            : quotedQuestion
          const messages = toRequestMessages([], memberQuestion, undefined, false, latestReminder)
          cards[index] = { ...cards[index], status: 'streaming', searching: false, searchCount: 0 }
          schedule()
          const events = streamChatEvents(
            apiKeys[member.providerId] ?? '',
            {
              model: member.model,
              system: '',
              messages,
              thinking: { type: 'disabled' },
              search: memberSearch,
              effort: memberEffort,
              ...(wantsTitle && index === 0 ? { title: { enabled: true } } : {}),
            },
            controller.signal,
            member.providerId,
            { sessionId: `swarm:${sessionId}:${index}`, purpose: 'swarm_member' }
          )
          for await (const event of events) {
            if (wantsTitle && index === 0 && event.type === 'stop' && event.title?.trim()) {
              applyStreamTitle(sessionId, event.title, controller)
            }
            draft = applyChatEvent(draft, event, Date.now(), blockIndexes)
            const view = buildReplyView(draft, true)
            const searching = view.steps.some(
              (step) =>
                (step.type === 'search' && step.status === 'wip') ||
                (step.type === 'read_link' && step.links.some((link) => link.status === 'wip'))
            )
            cards[index] = {
              ...cards[index],
              text: getReplyText(draft),
              thinking: getReplyThinking(draft),
              searching,
              searchCount: view.searchResults.length,
            }
            schedule()
          }
          cards[index] = { ...cards[index], status: 'done', searching: false }
        } catch (error) {
          cards[index] = controller.signal.aborted
            ? { ...cards[index], status: 'stopped', searching: false }
            : { ...cards[index], status: 'error', searching: false, error: toReplyError(error) }
        }
        schedule()
        return {
          memberIndex: index,
          name: cards[index].label,
          model: member.model,
          text: cards[index].text,
          // 失败或中途停止的成员只有部分内容，汇总时必须让主导模型知道
          incomplete: cards[index].status !== 'done',
          anonymousLabel: undefined as string | undefined,
          critique: undefined as string | undefined,
        }
      })
    )

    if (controller.signal.aborted) {
      runStatus = 'stopped'
      finalReply = settleReply({ ...reply, swarmSnapshot: buildSnapshot() }, 'stopped', Date.now())
      publish()
    } else if (!answers.some((answer) => answer.text.trim())) {
      runStatus = 'failed'
      finalReply = settleReply(
        { ...reply, swarmSnapshot: buildSnapshot() },
        'error',
        Date.now(),
        toReplyError(new ApiError('protocol', { key: 'swarmAllFailed' }))
      )
      publish()
    } else {
      // 可选第二轮：匿名交叉质询（需至少 2 个成员在首轮成功）
      if (roster.crossCritique && !controller.signal.aborted) {
        const plan = buildAnonymousCritiquePlan(
          question.content,
          answers.map((answer) => ({
            memberIndex: answer.memberIndex,
            text: answer.text,
            done: !answer.incomplete,
          }))
        )
        if (plan.entries.length < 2) {
          critiqueSkippedReason = 'only_one_succeeded'
          publish()
        } else {
          runStatus = 'critiquing'
          for (const entry of plan.entries) {
            cards[entry.memberIndex] = {
              ...cards[entry.memberIndex],
              anonymousLabel: entry.anonymousLabel,
            }
            answers[entry.memberIndex].anonymousLabel = entry.anonymousLabel
          }
          publish()
          await Promise.all(
            plan.entries.map(async (entry) => {
              const member = roster.members[entry.memberIndex]
              try {
                const critique = await completeOnce(
                  CRITIQUE_SYSTEM,
                  plan.promptForMember(entry.memberIndex),
                  controller.signal,
                  'low',
                  {
                    model: member.model,
                    providerId: member.providerId,
                    apiKey: apiKeys[member.providerId] ?? '',
                    sessionId: `swarm:${sessionId}:critique:${entry.memberIndex}`,
                    purpose: 'swarm_member',
                  }
                )
                if (critique.trim()) {
                  cards[entry.memberIndex] = {
                    ...cards[entry.memberIndex],
                    critique: critique.trim(),
                  }
                  answers[entry.memberIndex].critique = critique.trim()
                  schedule()
                }
              } catch {
                // 单成员质询失败不阻断最终汇总
              }
            })
          )
        }
      }

      if (controller.signal.aborted) {
        runStatus = 'stopped'
        finalReply = settleReply(
          { ...reply, swarmSnapshot: buildSnapshot() },
          'stopped',
          Date.now()
        )
        publish()
      } else {
        runStatus = 'aggregating'
        publish()
        try {
          const prepared = await prepareFor(roster.managerProvider, roster.managerModel)
          const text = await completeOnce(
            MANAGER_SYSTEM,
            managerInput(question.content, answers),
            controller.signal,
            effort,
            {
              model: roster.managerModel,
              files: toFileBlocks(prepared.question.files),
              providerId: roster.managerProvider,
              apiKey: apiKeys[roster.managerProvider] ?? '',
              sessionId: `swarm:${sessionId}:manager`,
              purpose: 'swarm_manager',
            }
          )
          if (!text.trim()) {
            throw new ApiError('protocol', { key: 'swarmSummaryEmpty' })
          }
          finalReply = settleReply(
            {
              ...reply,
              blocks: [{ type: 'text', text }],
              stopReason: 'end_turn',
              swarmSnapshot: buildSnapshot(),
            },
            'done',
            Date.now()
          )
          runStatus = 'done'
          // 汇总与完整成员快照均已落盘主对话，实时浮层可关闭，用户随时在汇总消息顶部展开回看或扶正为分支
          closeSwarmRun(sessionId)
        } catch (error) {
          if (controller.signal.aborted) {
            runStatus = 'stopped'
            finalReply = settleReply(
              { ...reply, swarmSnapshot: buildSnapshot() },
              'stopped',
              Date.now()
            )
          } else {
            // 汇总失败时保留成员卡片并落盘快照
            runStatus = 'failed'
            finalReply = settleReply(
              { ...reply, swarmSnapshot: buildSnapshot() },
              'error',
              Date.now(),
              toReplyError(error)
            )
          }
          publish()
        }
      }
    }
    updateReply(sessionId, finalReply)
  } catch (error) {
    runStatus = controller.signal.aborted ? 'stopped' : 'failed'
    publish()
    updateReply(
      sessionId,
      controller.signal.aborted
        ? settleReply({ ...reply, swarmSnapshot: buildSnapshot() }, 'stopped', Date.now())
        : settleReply({ ...reply, swarmSnapshot: buildSnapshot() }, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
    )
  } finally {
    const needsFallbackTitle =
      finalReply.status === 'done' &&
      runtimeState.titleRequests.has(controller) &&
      !controller.signal.aborted &&
      !useChatStore.getState().importingHistory
    cancelAnimationFrame(frame)
    runtimeState.titleRequests.delete(controller)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    if (needsFallbackTitle) {
      triggerFallbackTitle(
        {
          sessionId,
          providerId: roster.managerProvider,
          model: roster.managerModel,
          apiKey: apiKeys[roster.managerProvider] ?? '',
          questionText: question.content,
          answerText: getReplyText(finalReply),
        },
        persist
      )
    }
  }
}
