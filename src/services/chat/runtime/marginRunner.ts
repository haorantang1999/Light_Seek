import { modelThinkingMode, type Effort } from '../../../config/providers.js'
import { createId } from '../../../utils/id.js'
import { streamChatEvents } from '../../api/client.js'
import { defaultModelFor, useSettings } from '../../settings.js'
import { appendBranch, getVisibleMessages } from '../branches.js'
import { createLatestReminder } from '../latestReminder.js'
import {
  getMarginThread,
  upsertMarginThread,
  useMarginThreadsStore,
} from '../marginThreads.js'
import { applyChatEvent, getReplyText, getReplyThinking } from '../reply.js'
import type { AssistantMessage, MarginThread, MarginTurn, UserMessage } from '../types.js'
import {
  buildMarginRequestMessages,
  composeSystemPrompt,
  lowerEffortOneNotch,
} from './requestPrep.js'
import { persist } from './sessionPersistence.js'
import { createReply, getSession, toReplyError, updateSession } from './state.js'

/** 停止正在进行的旁注追问流 */
export const stopMarginTurn = (threadId: string): void => {
  useMarginThreadsStore.getState().streaming[threadId]?.abort()
}

/**
 * 发送一条页边旁注追问：
 * - 独立流式运行，不阻塞也不污染主对话流；
 * - 默认沿用当前会话所选厂商与模型，思考档位默认降一档；
 * - 结果仅写入 IndexedDB `marginThreads` 表，不写入主树 `session.messages`。
 */
export const sendMarginTurn = async (
  sessionId: string,
  threadId: string,
  prompt: string,
  options: { effort?: Effort; providerId?: string; model?: string } = {}
): Promise<boolean> => {
  const trimmed = prompt.trim()
  if (!trimmed) {
    return false
  }
  const session = getSession(sessionId)
  const existing = getMarginThread(sessionId, threadId)
  if (!session || !existing || useMarginThreadsStore.getState().streaming[threadId]) {
    return false
  }

  const settings = useSettings.getState()
  const providerId = options.providerId ?? settings.providerId
  const model =
    options.model ??
    (providerId === settings.providerId
      ? (settings.model ?? defaultModelFor(providerId, settings.fetchedModels))
      : defaultModelFor(providerId, settings.fetchedModels))
  const apiKey = settings.apiKeys[providerId] ?? ''
  const effort = options.effort ?? lowerEffortOneNotch(settings.effort)
  const fetched = settings.fetchedModels[providerId]?.find((item) => item.id === model)
  const thinkingMode = modelThinkingMode(providerId, model, fetched)
  const thinkingEnabled = thinkingMode === 'forced' ? true : thinkingMode === 'toggle' ? settings.thinking : false

  const controller = new AbortController()
  useMarginThreadsStore.setState((state) => ({
    streaming: { ...state.streaming, [threadId]: controller },
  }))

  const now = Date.now()
  const userTurn: MarginTurn = {
    id: createId(),
    role: 'user',
    content: trimmed,
    status: 'completed',
    createdAt: now,
  }
  const assistantTurn: MarginTurn = {
    id: createId(),
    role: 'assistant',
    content: '',
    providerId,
    model,
    status: 'streaming',
    createdAt: now + 1,
  }

  let currentThread: MarginThread = {
    ...existing,
    turns: [...existing.turns, userTurn, assistantTurn],
    updatedAt: now,
  }
  upsertMarginThread(currentThread, true)

  let draft: AssistantMessage = {
    ...createReply(),
    providerId,
    model,
    thinking: thinkingEnabled,
    search: false,
    prefix: false,
  }
  const blockIndexes = new Map<number, number>()
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    upsertMarginThread(currentThread, false)
  }

  try {
    const messages = buildMarginRequestMessages(
      session,
      existing.hostMessageId,
      existing,
      trimmed,
      createLatestReminder(settings)
    )
    const events = streamChatEvents(
      apiKey,
      {
        model,
        system: composeSystemPrompt(providerId, null),
        messages,
        thinking: { type: thinkingEnabled ? 'enabled' : 'disabled' },
        search: false,
        effort,
      },
      controller.signal,
      providerId,
      { sessionId: `margin:${sessionId}:${threadId}`, purpose: 'chat' }
    )
    for await (const event of events) {
      draft = applyChatEvent(draft, event, Date.now(), blockIndexes)
      const content = getReplyText(draft)
      const reasoning = getReplyThinking(draft)
      currentThread = {
        ...currentThread,
        updatedAt: Date.now(),
        turns: currentThread.turns.map((turn) =>
          turn.id === assistantTurn.id
            ? {
                ...turn,
                content,
                ...(reasoning ? { reasoningContent: reasoning } : {}),
              }
            : turn
        ),
      }
      if (document.visibilityState === 'hidden') {
        flush()
      } else {
        frame ||= requestAnimationFrame(flush)
      }
    }
    currentThread = {
      ...currentThread,
      updatedAt: Date.now(),
      turns: currentThread.turns.map((turn) =>
        turn.id === assistantTurn.id ? { ...turn, status: 'completed' } : turn
      ),
    }
  } catch (error) {
    const stopped = controller.signal.aborted
    currentThread = {
      ...currentThread,
      updatedAt: Date.now(),
      turns: currentThread.turns.map((turn) =>
        turn.id === assistantTurn.id
          ? {
              ...turn,
              status: stopped ? 'stopped' : 'error',
              ...(stopped ? {} : { error: toReplyError(error) }),
            }
          : turn
      ),
    }
  } finally {
    cancelAnimationFrame(frame)
    useMarginThreadsStore.setState((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== threadId)
      ),
    }))
    upsertMarginThread(currentThread, true)
  }
  return true
}

/**
 * 一键「并入主线（Merge to Main Branch）」：
 * 将选区背景提问 + 选定的旁注助手回复合成为一对正式的 User -> Assistant 消息节点，
 * 挂载到当前主分支末尾，保留实际产出的 providerId 与 model，并记录 mergedToMessageId。
 */
export const mergeMarginThreadToMain = (
  sessionId: string,
  threadId: string,
  assistantTurnId?: string
): string | null => {
  const session = getSession(sessionId)
  const thread = getMarginThread(sessionId, threadId)
  if (!session || !thread) {
    return null
  }
  const targetAssistant = assistantTurnId
    ? thread.turns.find((turn) => turn.id === assistantTurnId && turn.role === 'assistant')
    : [...thread.turns]
        .reverse()
        .find(
          (turn) =>
            turn.role === 'assistant' &&
            (turn.status === 'completed' || turn.status === 'stopped') &&
            turn.content.trim().length > 0
        )
  if (!targetAssistant || !targetAssistant.content.trim()) {
    return null
  }
  const targetIdx = thread.turns.findIndex((turn) => turn.id === targetAssistant.id)
  const pairedUser =
    targetIdx > 0
      ? [...thread.turns.slice(0, targetIdx)].reverse().find((turn) => turn.role === 'user')
      : thread.turns.find((turn) => turn.role === 'user')

  const now = Date.now()
  const visible = getVisibleMessages(session)
  const userMessage: UserMessage = {
    id: createId(),
    role: 'user',
    content: pairedUser?.content ?? thread.anchor.quoteText,
    files: [],
    quotes: [
      {
        id: createId(),
        sessionId,
        sourceMessageId: thread.hostMessageId,
        sourceRole: 'assistant',
        text: thread.anchor.quoteText,
        ...(thread.anchor.lineRange ? { lineRange: thread.anchor.lineRange } : {}),
        createdAt: thread.createdAt,
      },
    ],
    createdAt: now,
  }
  const assistantMessage: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: now + 1,
    providerId: targetAssistant.providerId ?? useSettings.getState().providerId,
    model: targetAssistant.model ?? null,
    thinking: Boolean(targetAssistant.reasoningContent?.trim()),
    search: false,
    prefix: true,
    status: 'done',
    stopReason: 'end_turn',
    blocks: [
      ...(targetAssistant.reasoningContent?.trim()
        ? [{ type: 'thinking' as const, thinking: targetAssistant.reasoningContent }]
        : []),
      { type: 'text' as const, text: targetAssistant.content },
    ],
  }
  updateSession(sessionId, (current) => ({
    ...appendBranch(current, visible.at(-1)?.id ?? null, [userMessage, assistantMessage]),
    updatedAt: now + 1,
  }))
  persist(sessionId)
  upsertMarginThread({ ...thread, mergedToMessageId: assistantMessage.id, updatedAt: now + 1 }, true)
  return assistantMessage.id
}
