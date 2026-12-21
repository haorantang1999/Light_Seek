import { create } from 'zustand'
import { modelSupportsSearch, modelThinkingMode } from '../../../config/providers.js'
import { createId } from '../../../utils/id.js'
import { ApiError } from '../../api/client.js'
import type { ChatModel } from '../../api/types.js'
import { defaultModelFor, useSettings } from '../../settings.js'
import type * as db from '../db.js'
import { settleReply } from '../reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from '../types.js'

/** DeepSeek 官方身份系统提示（仅在 DeepSeek 通道发送） */
export const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
export const SESSION_CACHE_LIMIT = 5
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
export const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍 */
export const FILE_RETRY_BASE_DELAY = 1000

export type StreamRequest = {
  history: Message[]
  question: UserMessage
  prefix?: AssistantMessage
}

export type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

/** 收口原本散落在 store.ts 顶层的运行时可变状态，供 runtime 各子模块共享 */
export const runtimeState = {
  /** 允许自动补标题的请求；手动重命名后取消本轮标题写入 */
  titleRequests: new Set<AbortController>(),
  sessionAccess: new Map<string, number>(),
  unsavedSessions: new Set<string>(),
  /** 保存失败时保留原件，重试成功后才释放 */
  pendingFiles: new Map<string, db.StoredFile[]>(),
  deletingSessions: new Set<string>(),
  deletionTasks: new Set<Promise<boolean>>(),
  streamFlushes: new Map<string, () => void>(),
  sessionLoads: new Map<string, { promise: Promise<void> }>(),
  accessSequence: 0,
  historyEpoch: 0,
  initTask: undefined as Promise<void> | undefined,
}

/** 当前模型：设置里选定的模型，未选时用当前提供方的默认值 */
export const currentModel = (): ChatModel => {
  const { providerId, model, fetchedModels } = useSettings.getState()
  return model ?? defaultModelFor(providerId, fetchedModels)
}

export const sortSessions = (sessions: SessionSummary[]): SessionSummary[] =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

export const getSession = (id: string): Session | undefined => {
  const cache = useChatStore.getState().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

export const getStreamController = (id: string): AbortController | undefined => {
  const streams = useChatStore.getState().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

export const sameSummary = (a: SessionSummary, b: SessionSummary): boolean =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

export const touchSession = (id: string): void => {
  runtimeState.sessionAccess.set(id, ++runtimeState.accessSequence)
}

export const trimSessionCache = (): void => {
  const state = useChatStore.getState()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !runtimeState.unsavedSessions.has(id) &&
        !runtimeState.deletingSessions.has(id)
    )
    .sort(
      (a, b) =>
        (runtimeState.sessionAccess.get(a) ?? 0) - (runtimeState.sessionAccess.get(b) ?? 0)
    )
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    runtimeState.sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    useChatStore.setState({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

export const updateSession = (id: string, update: (session: Session) => Session): void =>
  useChatStore.setState((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

export const updateReply = (sessionId: string, reply: AssistantMessage): void =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

/** 按当前开关创建回复：深度思考与内置搜索按当前模型能力判定 */
export const createReply = (): AssistantMessage => {
  const { thinking, search, providerId, fetchedModels } = useSettings.getState()
  const model = currentModel()
  const fetched = fetchedModels[providerId]?.find((item) => item.id === model)
  const thinkingMode = modelThinkingMode(providerId, model, fetched)
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model,
    providerId,
    thinking: thinkingMode === 'forced' ? true : thinkingMode === 'toggle' ? thinking : false,
    search: modelSupportsSearch(providerId, model) ? search : false,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
export const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

/** 把请求错误转成回复上的错误信息，供主对话与蜂群卡片共用 */
export const toReplyError = (error: unknown): AssistantMessage['error'] =>
  error instanceof ApiError
    ? {
        kind: error.kind,
        message: error.message,
        status: error.status,
        localMessage: error.localMessage,
      }
    : { kind: 'protocol', message: error instanceof Error ? error.message : String(error) }
