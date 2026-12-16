import {
  getProvider,
  type Effort,
  type FetchedModel,
  type ProviderConfig,
} from '../../config/providers.js'
import { useSettings } from '../settings.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import {
  anthropicBase,
  ApiError,
  authHeaders,
  buildRequestContext,
  FILES_BETA,
  getAdapter,
  sendRequest,
  setSavedModelResolver,
  type ApiErrorKind,
  type HttpFetcher,
  type RequestPurpose,
} from './adapters/index.js'
import { legacyEventToChatEvent, type ChatEvent } from './events.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
  TextBlockParam,
} from './types.js'

export { ApiError, type ApiErrorKind, type ChatEvent }

setSavedModelResolver((providerId, modelId) =>
  useSettings.getState().fetchedModels[providerId]?.find((item) => item.id === modelId)
)

/** 当前生效的提供方；随设置中的 providerId 变化 */
const currentProvider = (): ProviderConfig => getProvider(useSettings.getState().providerId)

/** 语音等 DeepSeek 专有工具固定走 DeepSeek 地址，与当前提供方无关 */
export const API_ORIGIN = getProvider('deepseek').apiOrigin

/**
 * 底层 HTTP 请求 facade（保留导出兼容 speech.ts 等调用方）。
 * 通道选择由 provider.channel / provider.openai 决定。
 */
export const request = async (
  url: string,
  init: RequestInit,
  provider: ProviderConfig = currentProvider(),
  fetcher?: HttpFetcher
): Promise<Response> => {
  const channel = provider.channel ?? (provider.openai ? 'browser' : 'rust')
  return sendRequest(url, init, channel, fetcher)
}

/** 用一次最小请求校验 API Key；委托当前提供方的 adapter */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  const provider = currentProvider()
  const adapter = getAdapter(provider.id)
  const ctx = buildRequestContext({
    providerId: provider.id,
    modelId: provider.defaultModel,
    apiKey,
    purpose: 'verify',
  })
  await adapter.verify(ctx, signal)
}

/**
 * 「一键获取模型」：委托当前提供方的 adapter 拉取并过滤模型列表，
 * 返回兼容的 FetchedModel 数组（保留现有 localStorage 契约）。
 */
export const fetchModels = async (apiKey: string, signal?: AbortSignal): Promise<FetchedModel[]> => {
  const provider = currentProvider()
  const adapter = getAdapter(provider.id)
  if (!adapter.listModels) {
    throw new ApiError('http', { key: 'modelsUnsupportedByProvider' })
  }
  const specs = await adapter.listModels({ apiKey, signal })
  return specs.map((spec) => ({
    id: spec.id,
    ...(spec.label && spec.label !== spec.id ? { label: spec.label } : {}),
    ...(spec.recommendedApi ? { recommendedApi: spec.recommendedApi } : {}),
    ...(spec.thinking ? { thinking: spec.thinking } : {}),
    ...(spec.inputModalities.length > 0 ? { inputModalities: spec.inputModalities } : {}),
  }))
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal,
  providerId?: string,
  fetcher?: HttpFetcher
): Promise<FileObject> => {
  const provider = providerId ? getProvider(providerId) : currentProvider()
  if (!provider.files) {
    throw new ApiError('http', { key: 'uploadUnsupportedByProvider' })
  }
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', purpose === null ? await resizeUploadImage(file, signal) : file)
  const response = await request(
    `${anthropicBase(provider.apiOrigin)}/files`,
    {
      method: 'POST',
      headers: {
        ...authHeaders(provider.auth, apiKey),
        'anthropic-beta': FILES_BETA,
      },
      body: form,
      signal,
    },
    provider,
    fetcher
  )
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id}；不支持附件的提供方直接跳过 */
export const deleteFile = async (
  apiKey: string,
  fileId: string,
  providerId?: string
): Promise<void> => {
  const provider = providerId ? getProvider(providerId) : currentProvider()
  if (!provider.files) {
    return
  }
  await request(
    `${anthropicBase(provider.apiOrigin)}/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: {
        ...authHeaders(provider.auth, apiKey),
        'anthropic-beta': FILES_BETA,
      },
    },
    provider
  )
}

/**
 * 一次性非流式请求，用于提示词增强、蜂群汇总等需要隔离上下文的场景。
 * providerId / apiKey 可覆盖当前厂商；sessionId 可选透传给需要会话头的 adapter（如 Go）。
 */
export const completeOnce = async (
  system: string,
  userText: string,
  signal: AbortSignal,
  effort: Effort,
  options: {
    model?: string
    files?: (FileBlockParam | TextBlockParam)[]
    providerId?: string
    apiKey?: string
    sessionId?: string
    purpose?: RequestPurpose
  } = {}
): Promise<string> => {
  const provider = options.providerId ? getProvider(options.providerId) : currentProvider()
  const { apiKey: currentKey, model } = useSettings.getState()
  const apiKey = options.apiKey ?? currentKey ?? ''
  // 指定了厂商时不再回退到当前聊天模型（它属于另一家厂商）
  const modelId =
    options.model ?? (options.providerId ? provider.defaultModel : (model ?? provider.defaultModel))
  const adapter = getAdapter(provider.id)
  if (!adapter.completeOnce) {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  const ctx = buildRequestContext({
    providerId: provider.id,
    modelId,
    apiKey,
    sessionId: options.sessionId,
    purpose: options.purpose ?? 'enhance',
  })
  const result = await adapter.completeOnce(
    ctx,
    {
      system,
      userText,
      effort,
      files: options.files,
    },
    signal
  )
  return result.text
}

/**
 * 逐个产出流式事件，收到 message_stop 时结束。
 * 内部委托对应提供方的 ProviderAdapter；保留既有签名兼容 store.ts。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  providerId?: string,
  options?: { sessionId?: string; purpose?: RequestPurpose }
): AsyncGenerator<MessageStreamEvent> {
  const provider = providerId ? getProvider(providerId) : currentProvider()
  const adapter = getAdapter(provider.id)
  const ctx = buildRequestContext({
    providerId: provider.id,
    modelId: body.model,
    apiKey,
    sessionId: options?.sessionId,
    purpose: options?.purpose ?? 'chat',
  })
  yield* adapter.stream(ctx, body, signal)
}

/**
 * 中性内部事件流入口（Phase 2）：产出协议无关的 ChatEvent，
 * 供 store.ts / reply.ts 消费，不再暴露 Anthropic 原始事件形状。
 */
export async function* streamChatEvents(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  providerId?: string,
  options?: { sessionId?: string; purpose?: RequestPurpose }
): AsyncGenerator<ChatEvent> {
  for await (const legacy of streamMessage(apiKey, body, signal, providerId, options)) {
    yield legacyEventToChatEvent(legacy)
  }
}
