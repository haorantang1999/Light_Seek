import { getModelSpec, getProvider, type Effort } from '../../../config/providers.js'
import { getAbortReason, throwIfAborted } from '../../../utils/abort.js'
import { ApiError } from '../../api/client.js'
import { extractFileIds, getFileErrorCode } from '../../api/errors.js'
import type { InlineData, MessageParam } from '../../api/types.js'
import {
  cancelUpload,
  checkImageFileIds,
  needsVision,
  readInlineData,
  uploadAttachment,
  useUploads,
} from '../../attachments.js'
import { isOfficeTextExt } from '../../officeText.js'
import { modelSupportsVision, useSettings } from '../../settings.js'
import { getAncestorPath } from '../branches.js'
import * as db from '../db.js'
import { serializeQuotesContext } from '../quoteTray.js'
import { getContextRounds, toRequestMessages } from '../reply.js'
import type {
  AssistantMessage,
  ChatLens,
  FileAttachment,
  MarginThread,
  Message,
  Session,
  UserMessage,
} from '../types.js'
import { persist } from './sessionPersistence.js'
import {
  FILE_RETRY_BASE_DELAY,
  getSession,
  runtimeState,
  SYSTEM_PROMPT,
  updateSession,
  type StreamRequest,
} from './state.js'

/** 内联附件缓存：同一附件在一次请求里只读一次 */
export type InlineCache = Map<string, InlineData | null>

/** 内联读取器：优先读取本轮内存待保存原件，缺失时再回退读取 IndexedDB */
export const inlineLoader =
  (sessionId: string) =>
  async (id: string): Promise<Blob | undefined> =>
    runtimeState.pendingFiles.get(sessionId)?.find((file) => file.id === id)?.blob ??
    (await db.loadFile(id).catch(() => undefined))

/** OpenAI 兼容通道（如 Qwen）或不支持原生 PDF 的模型，需客户端提取正文后作为文本块发送 */
export const shouldExtractPdfText = (providerId?: string, model?: string): boolean => {
  const { providerId: currentProviderId, fetchedModels } = useSettings.getState()
  const id = providerId ?? currentProviderId
  const fetched = model ? fetchedModels[id]?.find((item) => item.id === model) : undefined
  const spec = getModelSpec(id, model, fetched)
  return spec.recommendedApi === 'openai' || !spec.inputModalities.includes('pdf')
}

/**
 * 附件在当前厂商 / 模型下是否走需要视觉能力的路径：
 * 图片与原生 PDF 需要；会由客户端抽取正文的 PDF（pdfAsText）不需要。
 */
export const fileNeedsVision = (
  providerId: string,
  model: string | undefined,
  fileName: string
): boolean => {
  const provider = getProvider(providerId)
  const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)
  return needsVision(fileName, pdfAsText)
}

/** 单条附件能否交给当前厂商 / 模型；界面添加与发送前校验共用这一判定 */
export const fileAllowedForModel = (
  providerId: string,
  model: string | undefined,
  fileName: string
): boolean =>
  !fileNeedsVision(providerId, model, fileName) || modelSupportsVision(model, providerId)

/**
 * 不支持 Files API 的厂商：把一条提问的附件换成内联内容，不写回会话。
 * 本地没有原件的附件（导入的历史附件）保持为空，不进入请求。
 */
export const inlineUser = async (
  message: UserMessage,
  cache: InlineCache,
  signal: AbortSignal,
  load: (id: string) => Promise<Blob | undefined>,
  model?: string,
  providerId?: string
): Promise<UserMessage> => {
  const pid = providerId ?? useSettings.getState().providerId
  const pdfAsText = shouldExtractPdfText(pid, model)
  if (message.files.some((file) => !fileAllowedForModel(pid, model, file.name))) {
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
    runtimeState.pendingFiles.get(sessionId)?.find((item) => item.id === file.id)?.blob
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage, providerId)
}

const refreshRequest = (sessionId: string, request: StreamRequest): StreamRequest => {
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
 * 发送前补齐附件的 serverId（支持 Files API 的厂商）。
 */
export const prepareFiles = async (
  sessionId: string,
  request: StreamRequest,
  signal: AbortSignal,
  providerId: string,
  model?: string
): Promise<StreamRequest> => {
  const epoch = runtimeState.historyEpoch
  request = refreshRequest(sessionId, request)
  if (request.question.files.some((file) => !fileAllowedForModel(providerId, model, file.name))) {
    throw new ApiError('http', { key: 'uploadModelNoVision' })
  }
  // 纯文本模型（如 deepseek-v4-pro）不支持服务端 rich_layout_recognition 解析出的内嵌图片；
  // 对 .docx / .pptx / .xlsx 在客户端提取纯文本并仅在本次出站请求以内联文本发送，不改动已落盘的 serverId。
  const inlineOfficeForTextModel = !modelSupportsVision(model, providerId)
  const shouldInlineOffice = (file: FileAttachment) =>
    inlineOfficeForTextModel && isOfficeTextExt(file.name)

  const apiKey = useSettings.getState().apiKeys[providerId] ?? ''
  const serverIds = new Map<string, string>()
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ].filter((file) => !shouldInlineOffice(file))
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files
      .filter((file) => !shouldInlineOffice(file))
      .map(async (file) => {
        const serverId = await ensureServerId(sessionId, providerId, apiKey, file)
        if (serverId && serverId !== file.serverId) {
          serverIds.set(file.id, serverId)
        }
      })
  ).then((settled) => {
    if (epoch === runtimeState.historyEpoch) {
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
      if (
        !shouldInlineOffice(file) &&
        !file.serverId &&
        !serverIds.has(file.id) &&
        !pending.has(file.id)
      ) {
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

  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  const resolvedHistory = request.history.map(resolve)
  const resolvedQuestion = resolve(request.question)

  if (!inlineOfficeForTextModel) {
    return {
      history: resolvedHistory,
      question: resolvedQuestion,
      prefix: request.prefix,
    }
  }

  const load = inlineLoader(sessionId)
  const officeCache: InlineCache = new Map()
  const replaceOfficeFiles = async (message: UserMessage): Promise<UserMessage> => {
    if (!message.files.some(shouldInlineOffice)) {
      return message
    }
    const nextFiles: FileAttachment[] = []
    for (const file of message.files) {
      if (!shouldInlineOffice(file)) {
        nextFiles.push(file)
        continue
      }
      if (!officeCache.has(file.id)) {
        const blob = await load(file.id)
        officeCache.set(file.id, blob ? await readInlineData(blob, file.name, signal) : null)
      }
      const extracted = officeCache.get(file.id)
      if (extracted) {
        nextFiles.push({ ...file, serverId: null, inline: extracted })
      } else {
        // 若本地无原件（如纯元数据导入的历史记录），保留原样交由服务端判定
        nextFiles.push(file)
      }
    }
    return { ...message, files: nextFiles }
  }

  const nextHistory: Message[] = []
  for (const message of resolvedHistory) {
    nextHistory.push(message.role === 'user' ? await replaceOfficeFiles(message) : message)
  }
  return {
    history: nextHistory,
    question: await replaceOfficeFiles(resolvedQuestion),
    prefix: request.prefix,
  }
}

/** 发送前准备请求快照：支持 Files API 的厂商补齐 serverId，否则把附件读成内联内容 */
export const prepareRequest = async (
  sessionId: string,
  request: StreamRequest,
  signal: AbortSignal,
  providerId: string,
  model?: string
): Promise<StreamRequest> => {
  if (getProvider(providerId).files) {
    return prepareFiles(sessionId, request, signal, providerId, model)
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
 * 为多模型并发场景（Arena / Swarm）构造共享附件准备器：
 * 按「厂商 + 模型 + PDF 提取模式」去重缓存，且统一绑定外层信号，
 * 避免单个并发槽位取消时污染共享缓存中的准备任务。
 */
export const createRequestPreparer = (
  sessionId: string,
  history: Message[],
  question: UserMessage,
  signal: AbortSignal
) => {
  const cache: InlineCache = new Map()
  const load = inlineLoader(sessionId)
  const preparedByKey = new Map<string, Promise<{ history: Message[]; question: UserMessage }>>()

  return (providerId: string, model: string) => {
    const provider = getProvider(providerId)
    const pdfAsText = !provider.files && shouldExtractPdfText(providerId, model)
    // 附件准备结果（尤其视觉能力校验与 Office 文本回退）与具体模型相关，不能只按厂商共享
    const cacheKey = `${providerId}:${model}:${pdfAsText ? 'pdf-text' : 'raw'}`
    const cached = preparedByKey.get(cacheKey)
    if (cached) {
      return cached
    }
    const task = (async () => {
      if (provider.files) {
        const res = await prepareFiles(sessionId, { history, question }, signal, providerId, model)
        return { history: res.history, question: res.question }
      }
      return {
        history: await inlineMessages(history, cache, signal, load, model, providerId),
        question: await inlineUser(question, cache, signal, load, model, providerId),
      }
    })()
    preparedByKey.set(cacheKey, task)
    return task
  }
}

const collectServerFileIds = (request: StreamRequest): Set<string> => {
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
 * 下一次补齐会重新读取本地原件上传。
 */
export const reuploadInvalidatedFiles = (
  sessionId: string,
  request: StreamRequest,
  error: unknown
): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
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
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
export const waitForRetry = (attempt: number, signal: AbortSignal): Promise<void> =>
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

/**
 * 严格遵守身份隔离约定：
 * 仅 deepseek 通道下发官方身份 SYSTEM_PROMPT；对话透镜 instructionPatch 作为独立风格约束段合并，
 * 绝不把 DeepSeek 身份提示混入其他厂商请求。
 */
export const composeSystemPrompt = (providerId: string, lens?: ChatLens | null): string => {
  const parts: string[] = []
  if (providerId === 'deepseek') {
    parts.push(SYSTEM_PROMPT)
  }
  const patch = lens?.instructionPatch.trim()
  if (patch) {
    parts.push(patch)
  }
  return parts.join('\n\n')
}

/** 旁注追问默认将思考强度降一档以加快局部释疑响应 */
export const lowerEffortOneNotch = (effort: Effort): Effort => {
  switch (effort) {
    case 'max':
      return 'high'
    case 'high':
      return 'medium'
    case 'medium':
      return 'low'
    default:
      return 'low'
  }
}

/** 为带有引用托盘的用户消息拼接结构化 <quoted_context> 前缀（仅用于出站请求，不污染存储正文） */
export const applyQuotesToUserMessage = (message: UserMessage): UserMessage => {
  const quotePrefix = serializeQuotesContext(message.quotes)
  if (!quotePrefix) {
    return message
  }
  const body = message.content.trim()
  return {
    ...message,
    content: body ? `${quotePrefix}\n\n${body}` : quotePrefix,
  }
}

/**
 * 构造主分支请求消息列表：
 * 严格只消费主消息树 history + 当前 question（附带引用托盘与可选 URL 预抓取正文），
 * 绝对不掺入任何未「并入主线」的页边旁注记录（主线零污染不变量）。
 */
export const buildMainBranchRequestMessages = (
  history: Message[],
  question: UserMessage,
  options: {
    prefix?: AssistantMessage
    thinking?: boolean
    latestReminder?: string
    urlContext?: string
  } = {}
): MessageParam[] => {
  const hydratedHistory = history.map((message) =>
    message.role === 'user' ? applyQuotesToUserMessage(message) : message
  )
  const quotedQuestion = applyQuotesToUserMessage(question)
  const finalQuestion = options.urlContext
    ? {
        ...quotedQuestion,
        content: quotedQuestion.content
          ? `${quotedQuestion.content}\n\n${options.urlContext}`
          : options.urlContext,
      }
    : quotedQuestion
  return toRequestMessages(
    hydratedHistory,
    finalQuestion,
    options.prefix,
    options.thinking ?? false,
    options.latestReminder
  )
}

/**
 * 构造划词页边旁注追问的隔离上下文：
 * [主分支截至宿主消息为止的祖先上下文] + [局部锚点声明] + [当前旁注线程历史问答] + [本轮旁注追问]。
 * 不写入主消息树 children，绝不污染主线后续对话。
 */
export const buildMarginRequestMessages = (
  session: Session,
  hostMessageId: string,
  thread: MarginThread,
  newUserPrompt: string,
  latestReminder?: string
): MessageParam[] => {
  const ancestorIds = getAncestorPath(session, hostMessageId)
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const hostHistory: Message[] = ancestorIds
    .map((id) => byId.get(id))
    .filter((item): item is Message => item !== undefined)

  const lineNote = thread.anchor.lineRange
    ? `（代码第 ${thread.anchor.lineRange[0]}–${thread.anchor.lineRange[1]} 行）`
    : ''
  const anchorPreamble = [
    `<margin_anchor${lineNote}>`,
    '用户正在针对你上方回复中的以下局部片段进行页边旁注深究（独立于主线对话，请紧扣该局部片段精准解答，无需复述整篇回复）：',
    '```',
    thread.anchor.quoteText,
    '```',
    '</margin_anchor>',
  ].join('\n')

  const threadHistory: Message[] = []
  for (let i = 0; i + 1 < thread.turns.length; i += 1) {
    const u = thread.turns[i]
    const a = thread.turns[i + 1]
    if (
      u.role === 'user' &&
      a.role === 'assistant' &&
      (a.status === 'completed' || a.status === 'stopped') &&
      a.content.trim()
    ) {
      threadHistory.push(
        {
          id: u.id,
          role: 'user',
          content: threadHistory.length === 0 ? `${anchorPreamble}\n\n${u.content}` : u.content,
          files: [],
          createdAt: u.createdAt,
        },
        {
          id: a.id,
          role: 'assistant',
          createdAt: a.createdAt,
          model: a.model ?? null,
          providerId: a.providerId,
          prefix: false,
          status: 'done',
          blocks: [{ type: 'text', text: a.content }],
        }
      )
      i += 1
    }
  }

  const combinedHistory: Message[] = [...hostHistory, ...threadHistory]
  const currentQuestion: UserMessage = {
    id: `margin-q-${Date.now()}`,
    role: 'user',
    content:
      threadHistory.length === 0 ? `${anchorPreamble}\n\n${newUserPrompt}` : newUserPrompt,
    files: [],
    createdAt: Date.now(),
  }

  return buildMainBranchRequestMessages(combinedHistory, currentQuestion, {
    thinking: false,
    latestReminder,
  })
}
