import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { translate, type TranslationMessage } from '../../../i18n/index.js'
import type { AuthScheme, Channel, HttpFetcher } from './types.js'

const readMetaVersion = (): string | null =>
  typeof document !== 'undefined'
    ? (document.querySelector('meta[name="application-version"]')?.getAttribute('content')?.trim() ??
      null)
    : null

export const APP_VERSION = readMetaVersion() || '0.2.0'
export const DEFAULT_USER_AGENT = `LightSeek/${APP_VERSION}`

let preferRustForBrowserChannel: () => boolean = () => false

/** 允许运行层控制浏览器直连通道（如 Qwen）在桌面端按开关统一路由到 Rust HTTP 通道 */
export const setPreferRustForBrowserChannel = (resolver: () => boolean) => {
  preferRustForBrowserChannel = resolver
}

/**
 * 桌面端由 Rust 侧发起请求，绕开 WebView 的跨域限制与浏览器 UA 限制。
 * 浏览器开发模式或 Node 测试环境下回退到原生 fetch。
 */
export const rustFetch: HttpFetcher =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
    ? (tauriFetch as unknown as HttpFetcher)
    : globalThis.fetch.bind(globalThis)

/** 浏览器直连；声明了 browser 通道的厂商放行跨域，不必经过 Rust 侧 */
const webFetch: HttpFetcher = globalThis.fetch.bind(globalThis)

/** 按通道选择 fetcher（当桌面端开启 Qwen 安全通道时，browser 通道也统一走 rustFetch） */
const selectFetcher = (channel: Channel, customFetcher?: HttpFetcher): HttpFetcher =>
  customFetcher ??
  (channel === 'browser' && !preferRustForBrowserChannel() ? webFetch : rustFetch)

export type ApiErrorKind =
  /** 非 2xx 响应 */
  | 'http'
  /** 流中返回的错误帧（如等待生成超时），随后连接关闭 */
  | 'stream'
  /** 请求没有到达服务端（断网、跨域被拦截等） */
  | 'network'
  /** 流在 message_stop 之前结束 */
  | 'interrupted'
  /** 响应不符合协议（如非 SSE 响应） */
  | 'protocol'

export class ApiError extends Error {
  readonly kind: ApiErrorKind
  readonly status?: number
  readonly localMessage?: TranslationMessage

  constructor(
    kind: ApiErrorKind,
    message: string | TranslationMessage,
    status?: number,
    /** 服务端原文之外的可读说明（如「该模型尚未开通」）；有值时优先展示 */
    localMessage?: TranslationMessage
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.localMessage = localMessage ?? (typeof message === 'string' ? undefined : message)
  }
}

/** 错误体里可能承载文案的字段，按优先级排列 */
const ERROR_TEXT_KEYS = ['message', 'msg', 'detail', 'error_description', 'error_msg'] as const
/** 错误响应最长展示长度：超长的 HTML 错误页只保留开头 */
const MAX_ERROR_TEXT = 600

const asText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null

/**
 * 读取错误体里的可读文案，兼容各家封装：
 * OpenAI / Anthropic 的 `{error:{message}}`、DashScope 的 `{code,message,request_id}`、
 * 以及常见的 `{message}` / `{msg}` / `{detail}` 与再包一层的 `{data:{...}}`。
 */
export const readBodyMessage = (value: unknown, depth = 0): string | null => {
  if (depth > 3 || typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const nested = record.error
  if (typeof nested === 'string') {
    return asText(nested)
  }
  if (nested && typeof nested === 'object') {
    const inner = readBodyMessage(nested, depth + 1)
    if (inner) {
      return inner
    }
  }
  for (const key of ERROR_TEXT_KEYS) {
    const text = asText(record[key])
    if (text) {
      return text
    }
  }
  for (const key of ['data', 'body', 'response', 'result'] as const) {
    const inner = readBodyMessage(record[key], depth + 1)
    if (inner) {
      return inner
    }
  }
  return null
}

/** 真正的错误帧：有 error 字段、type 为 error，或 DashScope 风格的 code + message */
export const isErrorPayload = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  if ('error' in record || record.type === 'error') {
    return true
  }
  return typeof record.code === 'string' && typeof record.message === 'string'
}

const stripHtml = (text: string): string =>
  text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const clipErrorText = (text: string): string =>
  text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text

/** 把任意错误响应体（JSON / 纯文本 / HTML 错误页）转成可读文案 */
export const readErrorText = (text: string): string | null => {
  const raw = text.trim()
  if (!raw) {
    return null
  }
  try {
    const message = readBodyMessage(JSON.parse(raw))
    if (message) {
      return clipErrorText(message)
    }
  } catch {
    // 不是 JSON：按纯文本或 HTML 处理
  }
  if (raw.startsWith('<')) {
    const stripped = stripHtml(raw)
    return stripped ? clipErrorText(stripped) : null
  }
  return clipErrorText(raw)
}

/**
 * 能识别出的常见失败：给出本地化的可读说明，服务端原文仍然保留在 message 里。
 * 顺序有意义：先匹配更具体的情况。
 */
const ERROR_TEXT_PATTERNS: ReadonlyArray<readonly [TranslationMessage['key'], RegExp]> = [
  ['replyApiKeyScope', /api key lacks the scope|insufficient[_ ]scope/i],
  ['replyGoMissingSession', /MissingSessionID|missing\s+x-opencode-session|missing\s+session\s*id/i],
  [
    'replyGoEntitlementError',
    /EntitlementError|entitlement|(not|isn't|is\s+not)\s+included\s+in\s+(your\s+)?(opencode\s+)?(plan|subscription|go)|free\s+models?\s+(are\s+)?(not\s+available|only\s+available)/i,
  ],
  [
    'replyGoQuotaExceeded',
    /monthly\s+(usage|allowance|limit|quota)|allowance\s+exceeded|usage\s+limit\s+exceeded|quota\s+exceeded/i,
  ],
  ['replyModelNotActivated', /not\s+activated|not\s+been\s+activated|未开通|未激活|not\s+enabled/i],
  [
    'replyModelNotFound',
    /model[^.]{0,40}\b(not\s+exist|not\s+found)\b|model_not_found|no\s+such\s+model|does\s+not\s+exist/i,
  ],
  ['replyContextTooLong', /context\s+length|maximum\s+context|too\s+many\s+tokens|token\s+limit/i],
  ['replyRichLayoutContainsImages', /rich_layout_recognition[\s\S]{0,80}contains\s+images/i],
  ['replyTimeout', /timed?\s*out|timeout/i],
]

/** 文案兜底：没有服务端文案时至少说明是哪种失败，避免回复里一片空白 */
export const localMessageFor = (
  message: string,
  status?: number
): TranslationMessage | undefined => {
  for (const [key, pattern] of ERROR_TEXT_PATTERNS) {
    if (pattern.test(message)) {
      return { key }
    }
  }
  if (message) {
    return undefined
  }
  return status !== undefined && status >= 400
    ? { key: 'replyRequestFailed', params: { status } }
    : { key: 'replyUnexpectedResponse' }
}

export const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  const message = readErrorText(text) ?? clipErrorText(fallback ?? '')
  return new ApiError(kind, message, response.status, localMessageFor(message, response.status))
}

/** 认证头按提供方配置：Bearer / x-api-key / 两者都发 */
export const authHeaders = (auth: AuthScheme, apiKey: string): Record<string, string> => ({
  ...(auth !== 'bearer' && apiKey ? { 'x-api-key': apiKey } : {}),
  ...(auth !== 'x-api-key' && apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
})

/** 统一的底层 HTTP 请求封装 */
export const sendRequest = async (
  url: string,
  init: RequestInit,
  channel: Channel,
  customFetcher?: HttpFetcher
): Promise<Response> => {
  let response: Response
  try {
    response = await selectFetcher(channel, customFetcher)(url, init)
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

/** 公共 API Key 校验请求（Anthropic / OpenAI 兼容 / OpenCode Go 共用） */
export const verifyEndpoint = async (
  url: string,
  headers: Record<string, string>,
  model: string,
  channel: Channel,
  signal?: AbortSignal,
  customFetcher?: HttpFetcher
): Promise<void> => {
  await sendRequest(
    url,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
      }),
      signal,
    },
    channel,
    customFetcher
  )
}

/** 从各种形态的模型列表响应里取出原始模型条目 */
export const extractModelList = (payload: unknown): unknown[] => {
  const root =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
  const output =
    root?.output && typeof root.output === 'object'
      ? (root.output as Record<string, unknown>)
      : null
  const list = Array.isArray(payload)
    ? payload
    : (root?.data ?? root?.models ?? root?.result ?? output?.models ?? output?.data)
  return Array.isArray(list) ? list : []
}

/** 从模型列表响应中去重提取模型 ID（供 Anthropic / OpenAI 兼容适配器共用） */
export const extractUniqueModelIds = (
  payload: unknown,
  predicate: (id: string) => boolean
): string[] => {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of extractModelList(payload)) {
    let id = ''
    if (typeof item === 'string') {
      id = item.trim()
    } else if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const raw = record.id ?? record.model ?? record.name
      if (typeof raw === 'string') {
        id = raw.trim()
      }
    }
    if (!id || seen.has(id) || !predicate(id)) {
      continue
    }
    seen.add(id)
    ids.push(id)
  }
  return ids
}
