import { getProvider, modelSupportsSearch, modelThinkingMode } from '../../config/providers.js'
import { createId } from '../../utils/id.js'
import { useUploads } from '../attachments.js'
import { useSettings } from '../settings.js'
import { closeArenaConfig, type ArenaConfig } from './arenaState.js'
import {
  activateBranchPath,
  appendBranch,
  appendSiblingBranches,
  getVisibleMessages,
  selectVersion,
} from './branches.js'
import * as db from './db.js'
import { clearSentDraft, getDraft, prepareDraftMessage } from './drafts.js'
import { setDraftLensId, useLensesStore } from './lenses.js'
import { clearQuoteTray, getSessionQuotes } from './quoteTray.js'
import { canContinueReply } from './reply.js'
import { runArena } from './runtime/arenaRunner.js'
import {
  bindChatPersistence,
  ensureSessionLoaded,
  initChat,
  persist,
  removeSession,
  replaceHistory,
  retrySaveSessions,
} from './runtime/sessionPersistence.js'
import {
  createReply,
  currentModel,
  getSession,
  getStreamController,
  runtimeState,
  touchSession,
  trimSessionCache,
  updateReply,
  updateSession,
  useChatStore,
} from './runtime/state.js'
import { streamReply } from './runtime/streamRunner.js'
import { runSwarm } from './runtime/swarmRunner.js'
import { triggerFallbackTitle } from './runtime/titleService.js'
import type { SwarmRoster } from './swarm.js'
import { closeSwarmLineup } from './swarmState.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type Session,
  type UserMessage,
} from './types.js'

export {
  bindChatPersistence,
  initChat,
  removeSession,
  replaceHistory,
  retrySaveSessions,
  useChatStore,
}

const { getState: get, setState: set } = useChatStore

export const newChat = () => {
  if (!get().importingHistory) {
    // 阵容弹窗属于离开前那个输入框，切走时收起，避免它跟到新会话里
    closeSwarmLineup()
    closeArenaConfig()
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    closeSwarmLineup()
    closeArenaConfig()
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

/** 随时挂载或摘除会话级对话透镜（新会话暂存在 draftLensId） */
export const setSessionLens = (sessionId: string | null, lensId: string | null) => {
  if (sessionId === null) {
    setDraftLensId(lensId)
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    activeLensId: lensId ?? undefined,
  }))
  persist(sessionId)
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || runtimeState.deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    runtimeState.titleRequests.delete(controller)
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
    (runtimeState.deletingSessions.has(sessionId) ||
      getStreamController(sessionId) ||
      !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const draftLensId = useLensesStore.getState().draftLensId
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
      ...(draftLensId ? { activeLensId: draftLensId } : {}),
    }
    sessionId = session.id
    setDraftLensId(null)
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
  const quotes = getSessionQuotes(targetSessionId)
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
    ...(quotes.length > 0 ? { quotes } : {}),
    createdAt: now,
  }
  const reply: AssistantMessage = {
    ...createReply(),
    ...(current.activeLensId ? { lensId: current.activeLensId } : {}),
  }
  /** 附件原件交给会话，发送成功后清空草稿与引用托盘 */
  const commit = () => {
    if (files.length > 0) {
      runtimeState.pendingFiles.set(sessionId, [
        ...(runtimeState.pendingFiles.get(sessionId) ?? []),
        ...files.map(({ id, blob }) => ({ id, blob })),
      ])
    }
    persist(sessionId)
    clearSentDraft(targetSessionId)
    clearQuoteTray(targetSessionId)
  }
  if (roster) {
    const swarmReply: AssistantMessage = {
      ...createReply(),
      model: roster.managerModel,
      providerId: roster.managerProvider,
    }
    updateSession(sessionId, (session) => ({
      ...appendBranch(session, history.at(-1)?.id ?? null, [question, swarmReply]),
      updatedAt: now,
    }))
    commit()
    void runSwarm(sessionId, question, swarmReply, roster)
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

/**
 * 并排竞技场发送（Arena）：在当前 User 提问下同时创建 2–3 个同父 streaming 助手分支，
 * 完整下发多轮历史并发流式审阅；选定胜出栏后其余栏天然作为兄弟分支保留。
 */
export const sendArenaMessage = (
  targetSessionId: string | null,
  config: ArenaConfig
): boolean => {
  if (get().importingHistory || !get().ready || config.slots.length < 2) {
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
    (runtimeState.deletingSessions.has(sessionId) ||
      getStreamController(sessionId) ||
      !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const draftLensId = useLensesStore.getState().draftLensId
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
      ...(draftLensId ? { activeLensId: draftLensId } : {}),
    }
    sessionId = session.id
    setDraftLensId(null)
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
  const quotes = getSessionQuotes(targetSessionId)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      imageSizeChecked: isImage && serverId !== null,
      name,
      size,
      isImage,
      mimeType,
    })),
    ...(quotes.length > 0 ? { quotes } : {}),
    createdAt: now,
  }
  const groupId = createId()
  const { thinking, search, fetchedModels } = useSettings.getState()
  const replies: AssistantMessage[] = config.slots.map((slot, index) => {
    const fetched = fetchedModels[slot.providerId]?.find((item) => item.id === slot.model)
    const thinkingMode = modelThinkingMode(slot.providerId, slot.model, fetched)
    return {
      id: createId(),
      role: 'assistant',
      createdAt: now + index + 1,
      providerId: slot.providerId,
      model: slot.model,
      thinking: thinkingMode === 'forced' ? true : thinkingMode === 'toggle' ? thinking : false,
      search: modelSupportsSearch(slot.providerId, slot.model) ? search : false,
      prefix: true,
      status: 'pending',
      blocks: [],
      arenaGroupId: groupId,
      arenaIndex: index,
      arenaBlind: config.blind,
      ...(slot.lensId ? { lensId: slot.lensId } : {}),
    }
  })

  if (files.length > 0) {
    runtimeState.pendingFiles.set(sessionId, [
      ...(runtimeState.pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  updateSession(sessionId, (session) => {
    const withQuestion = appendBranch(session, history.at(-1)?.id ?? null, [question])
    const withReplies = appendSiblingBranches(
      withQuestion,
      question.id,
      replies.map((reply) => [reply]),
      0
    )
    return { ...withReplies, updatedAt: now }
  })
  persist(sessionId)
  clearSentDraft(targetSessionId)
  clearQuoteTray(targetSessionId)
  void runArena(sessionId, history, question, replies, config)
  return true
}

/** 接收悬浮快问窗交接（quick-ask:handoff）：创建新会话、切换焦点并后台补标题 */
export const handoffQuickAskToSession = (payload: {
  question: string
  answer: string
  reasoning?: string
  providerId: string
  model: string
}): string => {
  const now = Date.now()
  const userMsg: UserMessage = {
    id: createId(),
    role: 'user',
    content: payload.question,
    files: [],
    createdAt: now,
  }
  const assistantMsg: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: now + 1,
    providerId: payload.providerId,
    model: payload.model,
    thinking: Boolean(payload.reasoning?.trim()),
    search: false,
    prefix: true,
    status: 'done',
    stopReason: 'end_turn',
    blocks: [
      ...(payload.reasoning?.trim()
        ? [{ type: 'thinking' as const, thinking: payload.reasoning }]
        : []),
      { type: 'text' as const, text: payload.answer },
    ],
  }
  const baseSession: Session = {
    id: createId(),
    title: '',
    createdAt: now,
    updatedAt: now + 1,
    messages: [],
    rootMessageId: null,
  }
  const session = appendBranch(baseSession, null, [userMsg, assistantMsg])
  touchSession(session.id)
  set((state) => ({
    sessions: [toSessionSummary(session), ...state.sessions],
    sessionCache: { ...state.sessionCache, [session.id]: session },
    activeId: session.id,
  }))
  persist(session.id)
  const apiKey = useSettings.getState().apiKeys[payload.providerId] ?? ''
  if (apiKey && payload.answer.trim()) {
    triggerFallbackTitle(
      {
        sessionId: session.id,
        providerId: payload.providerId,
        model: payload.model,
        apiKey,
        questionText: payload.question,
        answerText: payload.answer,
      },
      persist
    )
  }
  return session.id
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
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
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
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
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 按祖先路径拨正所有父节点指针，使隐藏分支中的目标消息立即出现在可见路径上 */
export const activateSessionBranchPath = (sessionId: string, ancestorPath: readonly string[]) => {
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => activateBranchPath(session, ancestorPath))
  persist(sessionId)
}

/**
 * 将蜂群成员的原始回答「扶正为独立分支」：
 * 在与汇总消息同父（同一条 User 提问）下创建新兄弟助手节点，
 * 真实写入该成员的 providerId 与 model（确保后续续写/重传精确发回原厂商），
 * 并自动切换父节点的活跃子节点指针到该分支。
 */
export const promoteSwarmMemberToBranch = (
  sessionId: string,
  hostMessageId: string,
  member: {
    providerId: string
    model: string
    text: string
    thinking?: string
    status?: 'done' | 'stopped'
  }
): string | null => {
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
    return null
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return null
  }
  const host = session.messages.find(
    (message) => message.id === hostMessageId && message.role === 'assistant'
  )
  if (!host) {
    return null
  }
  const now = Date.now()
  const blocks: AssistantMessage['blocks'] = [
    ...(member.thinking?.trim() ? [{ type: 'thinking' as const, thinking: member.thinking }] : []),
    { type: 'text' as const, text: member.text },
  ]
  const promotedStatus = member.status === 'stopped' ? 'stopped' : 'done'
  const promoted: AssistantMessage = {
    id: createId(),
    role: 'assistant',
    createdAt: now,
    providerId: member.providerId,
    model: member.model,
    thinking: Boolean(member.thinking?.trim()),
    search: false,
    prefix: true,
    status: promotedStatus,
    ...(promotedStatus === 'done' ? { stopReason: 'end_turn' as const } : {}),
    blocks,
  }
  updateSession(sessionId, (current) => ({
    ...appendBranch(current, host.parentId ?? null, [promoted]),
    updatedAt: now,
  }))
  persist(sessionId)
  return promoted.id
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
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
  if (get().importingHistory || runtimeState.deletingSessions.has(sessionId)) {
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
