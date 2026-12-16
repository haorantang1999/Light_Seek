import { getProvider } from '../../../config/providers.js'
import { ApiError, streamChatEvents } from '../../api/client.js'
import { isRetryableApiError } from '../../api/errors.js'
import { describeUploadError } from '../../attachments.js'
import { useSettings } from '../../settings.js'
import { prefetchUrlsContext } from '../../urlPrefetch.js'
import { createLatestReminder } from '../latestReminder.js'
import { applyChatEvent, getReplyText, settleReply, toRequestMessages } from '../reply.js'
import type { AssistantMessage } from '../types.js'
import { prepareRequest, reuploadInvalidatedFiles, waitForRetry } from './requestPrep.js'
import { persist } from './sessionPersistence.js'
import {
  currentModel,
  FILE_RETRY_LIMIT,
  getSession,
  runtimeState,
  SYSTEM_PROMPT,
  toReplyError,
  updateReply,
  useChatStore,
  type StreamRequest,
} from './state.js'
import { applyStreamTitle, triggerFallbackTitle } from './titleService.js'

const { getState: get, setState: set } = useChatStore

/**
 * 请求并消费单会话流：先补齐附件，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试；服务端判定 file_id 失效时退避重试。
 */
export const streamReply = async (
  sessionId: string,
  initial: AssistantMessage,
  request: StreamRequest
): Promise<void> => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    runtimeState.titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  /**
   * 回复属于发起它的那个厂商：蜂群汇总是主导模型的回复，切换过厂商的旧回复也是如此。
   * 重新生成 / 续写 / 重传都必须发回原厂商，否则会把别家的模型 id 发给当前厂商。
   */
  const providerId = initial.providerId ?? useSettings.getState().providerId
  const readApiKey = () => useSettings.getState().apiKeys[providerId] ?? ''
  let reply = initial
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  runtimeState.streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      let preparing = true
      let receivedContent = false
      try {
        const requestModel =
          initial.model ??
          (providerId === useSettings.getState().providerId
            ? currentModel()
            : getProvider(providerId).defaultModel)
        const prepared = await prepareRequest(
          sessionId,
          request,
          controller.signal,
          providerId,
          requestModel
        )
        preparing = false
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        // 非 DeepSeek 厂商无服务端读链接工具；若用户消息含公网 URL，自动预抓取正文仅注入本次请求。
        const urlContext =
          !prepared.prefix && !getProvider(providerId).deepseekExtensions
            ? await prefetchUrlsContext(prepared.question.content, controller.signal)
            : ''
        const questionForRequest = urlContext
          ? { ...prepared.question, content: `${prepared.question.content}\n\n${urlContext}` }
          : prepared.question
        const messages = toRequestMessages(
          prepared.history,
          questionForRequest,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder
        )
        const events = streamChatEvents(
          readApiKey(),
          {
            model: requestModel,
            // 仅 DeepSeek 携带其官方身份系统提示，避免非 DeepSeek 厂商收到错误身份声明
            system: providerId === 'deepseek' ? SYSTEM_PROMPT : '',
            messages,
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            search: initial.search ?? false,
            effort: useSettings.getState().effort,
            ...(runtimeState.titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          },
          controller.signal,
          providerId,
          { sessionId, purpose: 'chat' }
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||=
            event.type === 'text_start' ||
            event.type === 'thinking_start' ||
            event.type === 'search_use' ||
            event.type === 'search_result' ||
            event.type === 'fetch_result' ||
            event.type === 'client_tool_use'
          if (
            event.type === 'stop' &&
            (event.reason === 'end_turn' || event.reason === 'max_tokens') &&
            event.title?.trim() &&
            runtimeState.titleRequests.has(controller)
          ) {
            applyStreamTitle(sessionId, event.title, controller)
          }
          reply = applyChatEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            frame ||= requestAnimationFrame(flush)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 stop 结束原因，只是缺了结尾的 done
          reply = settleReply(reply, 'done', Date.now())
        } else {
          reply = settleReply(reply, 'error', Date.now(), toReplyError(error))
        }
        break
      }
    }
  } finally {
    const needsFallbackTitle =
      reply.status === 'done' &&
      !getProvider(providerId).deepseekExtensions &&
      runtimeState.titleRequests.has(controller) &&
      !controller.signal.aborted &&
      !get().importingHistory
    runtimeState.titleRequests.delete(controller)
    runtimeState.streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    if (needsFallbackTitle) {
      const modelId =
        reply.model ??
        (providerId === useSettings.getState().providerId
          ? currentModel()
          : getProvider(providerId).defaultModel)
      triggerFallbackTitle(
        {
          sessionId,
          providerId,
          model: modelId,
          apiKey: readApiKey(),
          questionText: request.question.content,
          answerText: getReplyText(reply),
        },
        persist
      )
    }
  }
}
