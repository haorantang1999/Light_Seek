import { getProvider } from '../../../config/providers.js'
import { ApiError, streamChatEvents } from '../../api/client.js'
import { isRetryableApiError } from '../../api/errors.js'
import { describeUploadError } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { prefetchUrlsContext } from '../../urlPrefetch.js'
import { setActiveArenaGroup, useArenaStore, type ArenaConfig } from '../arenaState.js'
import { selectVersion } from '../branches.js'
import { createLatestReminder } from '../latestReminder.js'
import { resolveChatLens } from '../lenses.js'
import { applyChatEvent, getReplyText, settleReply } from '../reply.js'
import type { AssistantMessage, Message, UserMessage } from '../types.js'
import {
  buildMainBranchRequestMessages,
  composeSystemPrompt,
  inlineLoader,
  inlineUser,
  prepareFiles,
  shouldExtractPdfText,
  type InlineCache,
} from './requestPrep.js'
import { persist } from './sessionPersistence.js'
import {
  getSession,
  runtimeState,
  toReplyError,
  updateReply,
  updateSession,
  useChatStore,
} from './state.js'
import { applyStreamTitle, triggerFallbackTitle } from './titleService.js'

const { setState: set } = useChatStore

/**
 * 双栏 / 三栏并排竞技场运行器（Arena）：
 * - 向所有 2–3 个参赛模型完整下发当前分支多轮历史上下文；
 * - 复用按 `providerId:model:pdf-text|raw` 去重的附件准备缓存与共享 URL 预抓取；
 * - 每个参赛回复作为同父（同一 UserMessage）兄弟分支并行流式写入，任意乱序完成、单栏中止或报错均不破坏主树完整性。
 */
export const runArena = async (
  sessionId: string,
  history: Message[],
  question: UserMessage,
  replies: AssistantMessage[],
  config: ArenaConfig
): Promise<void> => {
  const masterController = new AbortController()
  const groupId = replies[0]?.arenaGroupId ?? ''
  if (groupId) {
    setActiveArenaGroup(sessionId, groupId)
  }
  const wantsTitle = !getSession(sessionId)?.title
  if (wantsTitle) {
    runtimeState.titleRequests.add(masterController)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: masterController } }))

  const settings = useSettings.getState()
  const cache: InlineCache = new Map()
  const load = inlineLoader(sessionId)

  const preparedBySlotKey = new Map<string, Promise<{ history: Message[]; question: UserMessage }>>()
  const prepareFor = (providerId: string, model: string, signal: AbortSignal) => {
    const provider = getProvider(providerId)
    const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)
    const cacheKey = `${providerId}:${model}:${pdfAsText ? 'pdf-text' : 'raw'}`
    const cached = preparedBySlotKey.get(cacheKey)
    if (cached) {
      return cached
    }
    const task = (async () => {
      if (provider.files) {
        const res = await prepareFiles(sessionId, { history, question }, signal, providerId, model)
        return { history: res.history, question: res.question }
      }
      const inlinedHistory: Message[] = []
      for (const msg of history) {
        inlinedHistory.push(
          msg.role === 'user'
            ? await inlineUser(msg, cache, signal, load, model, providerId)
            : msg
        )
      }
      const inlinedQuestion = await inlineUser(question, cache, signal, load, model, providerId)
      return { history: inlinedHistory, question: inlinedQuestion }
    })()
    preparedBySlotKey.set(cacheKey, task)
    return task
  }

  let sharedUrlPromise: Promise<string> | null = null
  const getSharedUrlContext = () => {
    if (!sharedUrlPromise) {
      sharedUrlPromise = prefetchUrlsContext(question.content, masterController.signal)
    }
    return sharedUrlPromise
  }

  const slotControllers = replies.map(() => new AbortController())
  const onMasterAbort = () => {
    slotControllers.forEach((ctrl) => ctrl.abort())
  }
  masterController.signal.addEventListener('abort', onMasterAbort, { once: true })

  useArenaStore.setState((state) => {
    const next = { ...state.slotControllers }
    replies.forEach((reply, idx) => {
      next[reply.id] = slotControllers[idx]
    })
    return { slotControllers: next }
  })

  const latestReminder = createLatestReminder(settings)
  const finalReplies: AssistantMessage[] = [...replies]

  try {
    await Promise.all(
      replies.map(async (initialReply, index) => {
        const slot = config.slots[index]
        const slotController = slotControllers[index]
        const providerId = slot.providerId
        const model = slot.model
        const effort = slot.effort ?? settings.effort
        const lens = resolveChatLens(slot.lensId ?? getSession(sessionId)?.activeLensId)
        const apiKey = useSettings.getState().apiKeys[providerId] ?? ''

        let reply: AssistantMessage = { ...initialReply, latestReminder }
        let frame = 0
        const flush = () => {
          cancelAnimationFrame(frame)
          frame = 0
          updateReply(sessionId, reply)
        }
        let preparing = true
        try {
          const prepared = await prepareFor(providerId, model, slotController.signal)
          preparing = false
          const urlContext = !getProvider(providerId).deepseekExtensions
            ? await getSharedUrlContext()
            : ''
          const messages = buildMainBranchRequestMessages(prepared.history, prepared.question, {
            thinking: reply.thinking ?? false,
            latestReminder,
            urlContext,
          })
          const events = streamChatEvents(
            apiKey,
            {
              model,
              system: composeSystemPrompt(providerId, lens),
              messages,
              thinking: { type: reply.thinking ? 'enabled' : 'disabled' },
              search: reply.search ?? false,
              effort,
              ...(wantsTitle && index === 0 ? { title: { enabled: true } } : {}),
            },
            slotController.signal,
            providerId,
            { sessionId: `arena:${sessionId}:${groupId}:${index}`, purpose: 'chat' }
          )
          const blockIndexes = new Map<number, number>()
          for await (const event of events) {
            if (
              wantsTitle &&
              index === 0 &&
              event.type === 'stop' &&
              (event.reason === 'end_turn' || event.reason === 'max_tokens') &&
              event.title?.trim() &&
              runtimeState.titleRequests.has(masterController)
            ) {
              applyStreamTitle(sessionId, event.title, masterController)
            }
            reply = applyChatEvent(reply, event, Date.now(), blockIndexes)
            if (document.visibilityState === 'hidden') {
              flush()
            } else {
              frame ||= requestAnimationFrame(flush)
            }
          }
          reply = settleReply(reply, 'done', Date.now())
        } catch (error) {
          if (slotController.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
          } else if (preparing) {
            reply = settleReply(reply, 'error', Date.now(), {
              kind: 'upload',
              message: '',
              localMessage: describeUploadError(error),
              retryable: isRetryableApiError(error),
            })
          } else if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
            reply = settleReply(reply, 'done', Date.now())
          } else {
            reply = settleReply(reply, 'error', Date.now(), toReplyError(error))
          }
        } finally {
          cancelAnimationFrame(frame)
          finalReplies[index] = reply
          updateReply(sessionId, reply)
          useArenaStore.setState((state) => ({
            slotControllers: Object.fromEntries(
              Object.entries(state.slotControllers).filter(([id]) => id !== initialReply.id)
            ),
          }))
        }
      })
    )
  } finally {
    masterController.signal.removeEventListener('abort', onMasterAbort)
    const firstDone = finalReplies.find((item) => item.status === 'done' && getReplyText(item).trim())
    const needsFallbackTitle =
      Boolean(firstDone) &&
      runtimeState.titleRequests.has(masterController) &&
      !masterController.signal.aborted &&
      !useChatStore.getState().importingHistory
    runtimeState.titleRequests.delete(masterController)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    if (needsFallbackTitle && firstDone) {
      const pid = firstDone.providerId ?? settings.providerId
      triggerFallbackTitle(
        {
          sessionId,
          providerId: pid,
          model: firstDone.model ?? '',
          apiKey: useSettings.getState().apiKeys[pid] ?? '',
          questionText: question.content,
          answerText: getReplyText(firstDone),
        },
        persist
      )
    }
  }
}

/**
 * 选定 Arena 胜出分支为主线：
 * 揭晓所有同组候选的真实模型身份（arenaBlind = false），标记胜出栏，
 * 并将主树父节点指针锁定到胜出栏；其余未选中栏天然作为同父兄弟历史分支保留。
 */
export const pickArenaWinner = (
  sessionId: string,
  groupId: string,
  winnerMessageId: string
): boolean => {
  const session = getSession(sessionId)
  if (!session) {
    return false
  }
  const hasWinner = session.messages.some(
    (msg) => msg.role === 'assistant' && msg.id === winnerMessageId && msg.arenaGroupId === groupId
  )
  if (!hasWinner) {
    return false
  }
  updateSession(sessionId, (current) => {
    const revealed = {
      ...current,
      messages: current.messages.map((msg) =>
        msg.role === 'assistant' && msg.arenaGroupId === groupId
          ? {
              ...msg,
              arenaBlind: false,
              arenaWinner: msg.id === winnerMessageId,
            }
          : msg
      ),
    }
    return selectVersion(revealed, winnerMessageId)
  })
  setActiveArenaGroup(sessionId, null)
  persist(sessionId)
  return true
}
