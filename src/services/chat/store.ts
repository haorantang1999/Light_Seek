import { create } from 'zustand'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import {
  getModelSpec,
  getProvider,
  modelSupportsSearch,
  modelThinkingMode,
} from '../../config/providers.js'
import { ApiError, completeOnce, streamMessage } from '../api/client.js'
import type { ChatModel, CreateMessageRequest, InlineData } from '../api/types.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import {
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  needsVision,
  readInlineData,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { modelSupportsVision, useSettings } from '../settings.js'
import { prefetchUrlsContext } from '../urlPrefetch.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { createLatestReminder } from './latestReminder.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  getReplyText,
  getReplyThinking,
  settleReply,
  toFileBlocks,
  toRequestMessages,
} from './reply.js'
import { MANAGER_SYSTEM, managerInput, type SwarmRoster } from './swarm.js'
import {
  closeSwarmLineup,
  closeSwarmRun,
  setSwarmRun,
  type SwarmCard,
  type SwarmRunStatus,
} from './swarmState.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** 当前模型：设置里选定的模型，未选时用当前提供方的默认值 */
const currentModel = (): ChatModel => {
  const { providerId, model } = useSettings.getState()
  return model ?? getProvider(providerId).defaultModel
}
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

/** 非 DeepSeek 厂商的自动标题生成（后台静默执行，失败不阻塞主回复，不覆盖用户手动重命名） */
const TITLE_SYSTEM =
  '根据用户的提问生成一个简短的对话标题。要求：使用与提问相同的语言，不超过 15 个字（英文不超过 6 个词），不要加引号、书名号或标点符号，只输出标题本身。'

const triggerFallbackTitle = (
  sessionId: string,
  providerId: string,
  model: string,
  apiKey: string,
  questionText: string,
  answerText: string
) => {
  const prompt = questionText.trim().slice(0, 300)
  if (!prompt || !apiKey) {
    return
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 15000)
  const input = answerText.trim()
    ? `问题：${prompt}\n回答摘要：${answerText.trim().slice(0, 200)}`
    : prompt
  void completeOnce(TITLE_SYSTEM, input, ac.signal, 'low', {
    model,
    providerId,
    apiKey,
    sessionId,
    purpose: 'title',
  })
    .then((raw) => {
      const cleaned = raw
        .replace(/^["'「『《【\s]+|["'」』》】。.!?？\s]+$/g, '')
        .replace(/\s+/g, ' ')
        .slice(0, 40)
        .trim()
      if (!cleaned || deletingSessions.has(sessionId) || get().importingHistory) {
        return
      }
      let updated = false
      updateSession(sessionId, (session) => {
        if (session.title) {
          return session
        }
        updated = true
        return { ...session, title: cleaned }
      })
      if (updated) {
        persist(sessionId)
      }
    })
    .catch(() => {
      // 标题生成失败不影响主对话
    })
    .finally(() => clearTimeout(timer))
}

type ChatState = {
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

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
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

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search, providerId } = useSettings.getState()
  const model = currentModel()
  const thinkingMode = modelThinkingMode(providerId, model)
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
const settleInterrupted = (session: Session): Session => {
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

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    // 阵容弹窗属于离开前那个输入框，切走时收起，避免它跟到新会话里
    closeSwarmLineup()
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    closeSwarmLineup()
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    // 会话没了，它的蜂群卡片也不该留在内存里
    closeSwarmRun(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null, roster?: SwarmRoster) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const inline = !getProvider(useSettings.getState().providerId).files
  const prepared = prepareDraftMessage(
    getDraft(targetSessionId),
    useUploads.getState().tasks,
    inline
  )
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 上传成功的图片已在上传前检查过长边；内联附件没有 serverId，发送时再按需压缩。
      imageSizeChecked: isImage && serverId !== null,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  /** 附件原件交给会话，发送成功后清空草稿 */
  const commit = () => {
    if (files.length > 0) {
      pendingFiles.set(sessionId, [
        ...(pendingFiles.get(sessionId) ?? []),
        ...files.map(({ id, blob }) => ({ id, blob })),
      ])
    }
    persist(sessionId)
    clearSentDraft(targetSessionId)
  }
  if (roster) {
    // 蜂群轮：成员回答只活在本轮卡片里，会话只写提问与汇总这一条回复
    const reply: AssistantMessage = {
      ...createReply(),
      model: roster.managerModel,
      providerId: roster.managerProvider,
    }
    updateSession(sessionId, (session) => ({
      ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
      updatedAt: now,
    }))
    commit()
    void runSwarm(sessionId, question, reply, roster)
    return true
  }
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  commit()
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? currentModel(),
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 内联附件缓存：同一附件在一次请求里只读一次 */
type InlineCache = Map<string, InlineData | null>

/** 内联读取器：优先 IndexedDB；本轮刚加入的附件可能还没落盘，回退到待保存的原件 */
const inlineLoader =
  (sessionId: string) =>
  async (id: string): Promise<Blob | undefined> =>
    (await db.loadFile(id)) ?? pendingFiles.get(sessionId)?.find((file) => file.id === id)?.blob

/** OpenAI 兼容通道（如 Qwen）无原生 PDF document 块，需客户端提取正文后作为文本块发送 */
const shouldExtractPdfText = (providerId?: string, model?: string): boolean => {
  const id = providerId ?? useSettings.getState().providerId
  const provider = getProvider(id)
  if (provider.openai) {
    return true
  }
  const fetched = model
    ? useSettings.getState().fetchedModels[id]?.find((item) => item.id === model)
    : undefined
  if (fetched?.recommendedApi === 'openai') {
    return true
  }
  const spec = getModelSpec(id, model)
  return spec.recommendedApi === 'openai' || !spec.inputModalities.includes('pdf')
}

/**
 * 不支持 Files API 的厂商：把一条提问的附件换成内联内容，不写回会话。
 * 本地没有原件的附件（导入的历史附件）保持为空，不进入请求。
 */
const inlineUser = async (
  message: UserMessage,
  cache: InlineCache,
  signal: AbortSignal,
  load: (id: string) => Promise<Blob | undefined>,
  model?: string,
  providerId?: string
): Promise<UserMessage> => {
  const pdfAsText = shouldExtractPdfText(providerId, model)
  if (
    message.files.some((file) => needsVision(file.name, pdfAsText)) &&
    !modelSupportsVision(model, providerId)
  ) {
    throw new ApiError('http', { key: 'uploadModelNoVision' })
  }
  const files: FileAttachment[] = []
  for (const file of message.files) {
    const cacheKey = `${pdfAsText ? 'pdf-text:' : ''}${file.id}`
    if (!cache.has(cacheKey)) {
      const blob = await load(file.id)
      cache.set(
        cacheKey,
        blob ? await readInlineData(blob, file.name, signal, { pdfAsText }) : null
      )
    }
    const data = cache.get(cacheKey)
    // 内联优先于 file_id：切换厂商后旧 file_id 在新厂商下无效
    files.push(data ? { ...file, serverId: null, inline: data } : { ...file, serverId: null })
  }
  return { ...message, files }
}

const inlineMessages = async (
  messages: Message[],
  cache: InlineCache,
  signal: AbortSignal,
  load: (id: string) => Promise<Blob | undefined>,
  model?: string,
  providerId?: string
): Promise<Message[]> => {
  const result: Message[] = []
  for (const message of messages) {
    result.push(
      message.role === 'user'
        ? await inlineUser(message, cache, signal, load, model, providerId)
        : message
    )
  }
  return result
}

/** 发送前准备请求快照：支持 Files API 的厂商补齐 serverId，否则把附件读成内联内容 */
const prepareRequest = async (
  sessionId: string,
  request: Request,
  signal: AbortSignal,
  providerId: string,
  model?: string
) => {
  if (getProvider(providerId).files) {
    return prepareFiles(sessionId, request, signal, providerId)
  }
  const cache: InlineCache = new Map()
  const load = inlineLoader(sessionId)
  return {
    history: await inlineMessages(request.history, cache, signal, load, model, providerId),
    question: await inlineUser(request.question, cache, signal, load, model, providerId),
    prefix: request.prefix,
  }
}

/**
 * 将 serverId 写回所有引用同一附件的消息。传入 null 会清除超限旧图的 ID，触发补传。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveServerIds = (sessionId: string, serverIds: ReadonlyMap<string, string | null>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const serverId = serverIds.get(file.id)
              return serverId === undefined
                ? file
                : { ...file, serverId, imageSizeChecked: file.isImage && serverId !== null }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (
  sessionId: string,
  providerId: string,
  apiKey: string,
  file: FileAttachment
): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  // 本轮刚加入的附件可能尚未落盘 IndexedDB（如当前厂商非 DeepSeek、蜂群含 DeepSeek 成员），
  // 回退读取 pendingFiles 里的原件，避免竞态导致静默丢附件。
  const blob =
    (await db.loadFile(file.id)) ??
    pendingFiles.get(sessionId)?.find((item) => item.id === file.id)?.blob
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage, providerId)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (
  sessionId: string,
  request: Request,
  signal: AbortSignal,
  providerId: string
) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKeys[providerId] ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(sessionId, providerId, apiKey, file)
      if (serverId && serverId !== file.serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  ).then((settled) => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
    return settled
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).reverse()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    throwIfAborted(signal)
    try {
      const serverId = await Promise.race([
        ensureServerId(sessionId, providerId, apiKey, file),
        aborted,
      ])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/** 把请求错误转成回复上的错误信息，与单回复流保持一致 */
const toReplyError = (error: unknown): AssistantMessage['error'] =>
  error instanceof ApiError
    ? {
        kind: error.kind,
        message: error.message,
        status: error.status,
        localMessage: error.localMessage,
      }
    : { kind: 'protocol', message: error instanceof Error ? error.message : String(error) }

/**
 * 蜂群轮：同一个 prompt 发给每个成员各自完整回答（只活在本轮卡片里，不写入会话），
 * 全部结束后由主导模型汇总，汇总写入这条回复，随后卡片关闭。
 */
const runSwarm = async (
  sessionId: string,
  question: UserMessage,
  reply: AssistantMessage,
  roster: SwarmRoster
) => {
  const controller = new AbortController()
  const wantsTitle = !getSession(sessionId)?.title
  if (wantsTitle) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  const { apiKeys, effort } = useSettings.getState()
  // 成员按设计不深度思考；强制思考的厂商无法关闭，用最低档尽量缩短思考时间
  const memberEffort = 'low' as const
  const cache: InlineCache = new Map()
  const load = inlineLoader(sessionId)
  /**
   * 同一厂商（同附件模式）的附件只准备一次。缓存 Promise 而不是结果：并发进入时
   * 不会重复上传或重复提取 PDF 文本。
   * 支持 Files API 的厂商（如 DeepSeek）无论当前选中厂商是谁，始终走其 Files API，
   * 避免下发 base64 document 块被服务端拒绝；OpenAI 兼容通道（如 Qwen）客户端提取 PDF 文本。
   */
  const preparedByProvider = new Map<string, Promise<{ question: UserMessage }>>()
  const prepareFor = (providerId: string, model: string) => {
    const provider = getProvider(providerId)
    const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)
    const cacheKey = `${providerId}:${pdfAsText ? 'pdf-text' : 'raw'}`
    const cached = preparedByProvider.get(cacheKey)
    if (cached) {
      return cached
    }
    const task = (async () => {
      if (provider.files) {
        return prepareFiles(sessionId, { history: [], question }, controller.signal, providerId)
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

  try {
    const answers = await Promise.all(
      roster.members.map(async (member, index) => {
        // 成员的回答只用于卡片展示与汇总，不写回会话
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
          const messages = toRequestMessages([], prepared.question)
          cards[index] = { ...cards[index], status: 'streaming' }
          schedule()
          const events = streamMessage(
            apiKeys[member.providerId] ?? '',
            {
              model: member.model,
              system: '',
              messages,
              thinking: { type: 'disabled' },
              search: false,
              safety_check: SAFETY_CHECK,
              // 成员不开联网搜索，避免 N 份搜索开销；阅读链接沿用默认
              tools: serverTools(false),
              effort: memberEffort,
              ...(wantsTitle && index === 0 ? { title: { enabled: true } } : {}),
            },
            controller.signal,
            member.providerId,
            { sessionId: `swarm:${sessionId}:${index}`, purpose: 'swarm_member' }
          )
          for await (const event of events) {
            if (
              wantsTitle &&
              index === 0 &&
              event.type === 'message_delta' &&
              event.delta.title?.trim() &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (current) =>
                current.title ? current : { ...current, title }
              )
              titleRequests.delete(controller)
            }
            draft = applyEvent(draft, event, Date.now(), blockIndexes)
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

    let finalReply = reply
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
    // 附件补齐失败等整体性错误：回复按上传失败收尾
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
    // 只清理本次运行的刷新帧；卡片面板的关闭由会话自己决定（成功汇总后才关）
    cancelAnimationFrame(frame)
    titleRequests.delete(controller)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
}

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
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
  streamFlushes.set(sessionId, flush)

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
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
        // 非 DeepSeek 厂商无服务端读链接工具；若用户消息含公网 URL（如 GitHub 仓库），
        // 客户端自动预抓取网页正文并仅注入本次请求，不改动已落库的用户原消息。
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
        const events = streamMessage(
          readApiKey(),
          {
            model:
              initial.model ??
              (providerId === useSettings.getState().providerId
                ? currentModel()
                : getProvider(providerId).defaultModel),
            // 仅 DeepSeek 携带其官方身份系统提示，避免非 DeepSeek 厂商收到错误身份声明
            system: providerId === 'deepseek' ? SYSTEM_PROMPT : '',
            messages,
            thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
            search: initial.search ?? false,
            safety_check: SAFETY_CHECK,
            tools: serverTools(initial.search ?? false),
            effort: useSettings.getState().effort,
            ...(titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          },
          controller.signal,
          providerId,
          { sessionId, purpose: 'chat' }
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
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
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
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
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    const needsFallbackTitle =
      reply.status === 'done' &&
      !getProvider(providerId).deepseekExtensions &&
      titleRequests.has(controller) &&
      !controller.signal.aborted &&
      !get().importingHistory
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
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
        sessionId,
        providerId,
        modelId,
        readApiKey(),
        request.question.content,
        getReplyText(reply)
      )
    }
  }
}
