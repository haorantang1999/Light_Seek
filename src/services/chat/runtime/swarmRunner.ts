import { getProvider } from '../../../config/providers.js'
import { ApiError, completeOnce, streamChatEvents } from '../../api/client.js'
import { isRetryableApiError } from '../../api/errors.js'
import { describeUploadError } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { prefetchUrlsContext } from '../../urlPrefetch.js'
import {
  applyChatEvent,
  getReplyText,
  getReplyThinking,
  settleReply,
  toFileBlocks,
  toRequestMessages,
} from '../reply.js'
import { MANAGER_SYSTEM, managerInput, type SwarmRoster } from '../swarm.js'
import {
  closeSwarmRun,
  setSwarmRun,
  type SwarmCard,
  type SwarmRunStatus,
} from '../swarmState.js'
import type { AssistantMessage, UserMessage } from '../types.js'
import {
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

/**
 * 蜂群轮：同一个 prompt 发给每个成员各自完整回答（只活在本轮卡片里，不写入会话），
 * 全部结束后由主导模型汇总，汇总写入这条回复，随后卡片关闭。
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
  const { apiKeys, effort } = useSettings.getState()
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
  const publish = () =>
    setSwarmRun(sessionId, { status: runStatus, task: question.content, cards: [...cards] })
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

  let finalReply = reply
  try {
    const answers = await Promise.all(
      roster.members.map(async (member, index) => {
        let draft: AssistantMessage = {
          ...createReply(),
          model: member.model,
          thinking: false,
          search: false,
          prefix: false,
        }
        const blockIndexes = new Map<number, number>()
        try {
          const prepared = await prepareFor(member.providerId, member.model)
          const urlContext = !getProvider(member.providerId).deepseekExtensions
            ? await getSwarmUrlContext()
            : ''
          const memberQuestion = urlContext
            ? { ...prepared.question, content: `${prepared.question.content}\n\n${urlContext}` }
            : prepared.question
          const messages = toRequestMessages([], memberQuestion)
          cards[index] = { ...cards[index], status: 'streaming' }
          schedule()
          const events = streamChatEvents(
            apiKeys[member.providerId] ?? '',
            {
              model: member.model,
              system: '',
              messages,
              thinking: { type: 'disabled' },
              search: false,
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
            cards[index] = {
              ...cards[index],
              text: getReplyText(draft),
              thinking: getReplyThinking(draft),
            }
            schedule()
          }
          cards[index] = { ...cards[index], status: 'done' }
        } catch (error) {
          cards[index] = controller.signal.aborted
            ? { ...cards[index], status: 'stopped' }
            : { ...cards[index], status: 'error', error: toReplyError(error) }
        }
        schedule()
        return {
          name: cards[index].label,
          model: member.model,
          text: cards[index].text,
          // 失败或中途停止的成员只有部分内容，汇总时必须让主导模型知道
          incomplete: cards[index].status !== 'done',
        }
      })
    )

    if (controller.signal.aborted) {
      runStatus = 'stopped'
      finalReply = settleReply(reply, 'stopped', Date.now())
      publish()
    } else if (!answers.some((answer) => answer.text.trim())) {
      runStatus = 'failed'
      finalReply = settleReply(
        reply,
        'error',
        Date.now(),
        toReplyError(new ApiError('protocol', { key: 'swarmAllFailed' }))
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
          { ...reply, blocks: [{ type: 'text', text }], stopReason: 'end_turn' },
          'done',
          Date.now()
        )
        runStatus = 'done'
        // 汇总已经写进主对话，成员卡片没有继续停留的必要
        closeSwarmRun(sessionId)
      } catch (error) {
        if (controller.signal.aborted) {
          runStatus = 'stopped'
          finalReply = settleReply(reply, 'stopped', Date.now())
        } else {
          // 汇总失败时保留成员卡片：成员的回答是这一轮唯一的产出，不能跟着一起消失
          runStatus = 'failed'
          finalReply = settleReply(reply, 'error', Date.now(), toReplyError(error))
        }
        publish()
      }
    }
    updateReply(sessionId, finalReply)
  } catch (error) {
    runStatus = controller.signal.aborted ? 'stopped' : 'failed'
    publish()
    updateReply(
      sessionId,
      controller.signal.aborted
        ? settleReply(reply, 'stopped', Date.now())
        : settleReply(reply, 'error', Date.now(), {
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
