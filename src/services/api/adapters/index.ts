import { getProvider, type FetchedModel, type ProviderConfig } from '../../../config/providers.js'
import { createAnthropicAdapter } from './anthropic.js'
import { APP_VERSION, DEFAULT_USER_AGENT } from './http.js'
import { createOpenAICompatibleAdapter } from './openai-compatible.js'
import { createOpenCodeGoAdapter } from './opencode-go.js'
import type { HttpFetcher, ProviderAdapter, RequestContext, RequestPurpose } from './types.js'

const createRandomId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 按用途生成隔离的会话标识（仅在 requiresSession 的 adapter 上发送） */
const createEphemeralSessionId = (prefix: string): string => `${prefix}:${createRandomId()}`

export const createAdapterForProvider = (
  provider: ProviderConfig,
  fetcher?: HttpFetcher,
  getSavedModel?: (providerId: string, modelId: string) => FetchedModel | undefined
): ProviderAdapter => {
  if (provider.id === 'opencode-go') {
    return createOpenCodeGoAdapter(provider, {
      fetcher,
      getSavedModel: getSavedModel ? (modelId) => getSavedModel(provider.id, modelId) : undefined,
    })
  }
  if (provider.openai) {
    return createOpenAICompatibleAdapter(provider, { fetcher })
  }
  return createAnthropicAdapter(provider, { fetcher })
}

let savedModelResolver: ((providerId: string, modelId: string) => FetchedModel | undefined) | null =
  null

/** 注册持久化模型元数据查询器（由 client.ts 在启动时注入，避免 adapters 反向依赖 settings） */
export const setSavedModelResolver = (
  resolver: (providerId: string, modelId: string) => FetchedModel | undefined
): void => {
  savedModelResolver = resolver
}

const adapterCache = new Map<string, ProviderAdapter>()

/** 获取提供方对应的统一协议适配器（单例缓存） */
export const getAdapter = (providerId: string): ProviderAdapter => {
  const provider = getProvider(providerId)
  let adapter = adapterCache.get(provider.id)
  if (!adapter) {
    adapter = createAdapterForProvider(provider, undefined, (pid, mid) =>
      savedModelResolver?.(pid, mid)
    )
    adapterCache.set(provider.id, adapter)
  }
  return adapter
}

/** 构造统一请求上下文；不声明 requiresSession 的厂商不分配 sessionId */
export const buildRequestContext = (params: {
  providerId: string
  modelId: string
  apiKey: string
  sessionId?: string
  purpose?: RequestPurpose
}): RequestContext => {
  const adapter = getAdapter(params.providerId)
  let sessionId = ''
  if (adapter.requiresSession) {
    if (params.sessionId) {
      sessionId = params.sessionId
    } else if (params.purpose && params.purpose !== 'models' && params.purpose !== 'usage') {
      sessionId = createEphemeralSessionId(params.purpose)
    } else if (!params.purpose) {
      sessionId = createEphemeralSessionId('chat')
    }
  }
  return {
    providerId: adapter.id,
    modelId: params.modelId,
    apiKey: params.apiKey,
    sessionId,
    userAgent: DEFAULT_USER_AGENT,
    appVersion: APP_VERSION,
    purpose: params.purpose,
  }
}

export * from './types.js'
export * from './http.js'
export * from './anthropic.js'
export * from './openai-compatible.js'
export * from './openai-responses.js'
export * from './gemini.js'
export * from './opencode-go.js'
