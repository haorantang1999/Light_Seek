import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import {
  getProvider,
  isChatModel,
  modelSupportsSearch,
  modelSupportsServerTools,
  modelThinkingMode,
  supportsQwenSearch,
  supportsQwenThinkingControl,
  type Effort,
  type FetchedModel,
  type ProviderConfig,
} from '../../config/providers.js'
import { useSettings } from '../settings.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  FileObject,
  FilePurpose,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
  StopReason,
  TextBlockParam,
} from './types.js'

/** 当前生效的提供方；随设置中的 providerId 变化 */
const currentProvider = (): ProviderConfig => getProvider(useSettings.getState().providerId)

/**
 * 桌面端由 Rust 侧发起请求，绕开 WebView 的跨域限制。
 * GLM 的 Anthropic 兼容接口预检不返回 Access-Control-Allow-Origin，浏览器 fetch 必然失败，
 * 因此必须走插件。
 * 浏览器开发模式（pnpm dev）下插件不可用，回退到原生 fetch。
 */
const rustFetch: typeof fetch =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
    ? (tauriFetch as unknown as typeof fetch)
    : window.fetch.bind(window)

/** 浏览器直连；声明了 openai 通道的厂商其 chat completions 放行跨域，不必经过 Rust 侧 */
const webFetch: typeof fetch = window.fetch.bind(window)

/** 按提供方选择通道：openai 通道走浏览器直连，其余走 Rust 侧 */
const fetchFor = (provider: ProviderConfig): typeof fetch =>
  provider.openai ? webFetch : rustFetch

/** 语音等 DeepSeek 专有工具固定走 DeepSeek 地址，与当前提供方无关 */
export const API_ORIGIN = getProvider('deepseek').apiOrigin

/** Anthropic 兼容接口的前缀 */
const anthropicBase = (provider: ProviderConfig) => `${provider.apiOrigin}/anthropic/v1`

/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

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
  readonly localMessage?: TranslationMessage

  constructor(
    readonly kind: ApiErrorKind,
    message: string | TranslationMessage,
    readonly status?: number,
    /** 服务端原文之外的可读说明（如「该模型尚未开通」）；有值时优先展示 */
    localMessage?: TranslationMessage
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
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
const readBodyMessage = (value: unknown, depth = 0): string | null => {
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
const isErrorPayload = (value: unknown): boolean => {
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
const readErrorText = (text: string): string | null => {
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
  ['replyModelNotActivated', /not\s+activated|not\s+been\s+activated|未开通|未激活|not\s+enabled/i],
  [
    'replyModelNotFound',
    /model[^.]{0,40}\b(not\s+exist|not\s+found)\b|model_not_found|no\s+such\s+model|does\s+not\s+exist/i,
  ],
  ['replyContextTooLong', /context\s+length|maximum\s+context|too\s+many\s+tokens|token\s+limit/i],
  ['replyTimeout', /timed?\s*out|timeout/i],
]

/** 文案兜底：没有服务端文案时至少说明是哪种失败，避免回复里一片空白 */
const localMessageFor = (message: string, status?: number): TranslationMessage | undefined => {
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

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  const message = readErrorText(text) ?? clipErrorText(fallback ?? '')
  return new ApiError(kind, message, response.status, localMessageFor(message, response.status))
}

export const request = async (
  url: string,
  init: RequestInit,
  provider: ProviderConfig = currentProvider()
): Promise<Response> => {
  let response: Response
  try {
    response = await fetchFor(provider)(url, init)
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

/** 认证头按提供方配置：Kimi 仅支持 Bearer，其余两者都发以提高兼容性 */
const authHeaders = (provider: ProviderConfig, apiKey: string): Record<string, string> => ({
  ...(provider.auth !== 'bearer' ? { 'x-api-key': apiKey } : {}),
  ...(provider.auth !== 'x-api-key' ? { Authorization: `Bearer ${apiKey}` } : {}),
})

const anthropicHeaders = (
  provider: ProviderConfig,
  apiKey: string,
  beta: boolean
): Record<string, string> => ({
  ...authHeaders(provider, apiKey),
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/**
 * 把内部请求体转成线上格式。
 * 五家厂商都用 Anthropic Messages 格式，差异只在字段：DeepSeek 扩展字段（safety_check / title /
 * deepseek_* 工具 / latest_reminder 角色）其他厂商不认；max_tokens 部分厂商必填；effort 字段名不同。
 */
const toWireBody = (provider: ProviderConfig, body: CreateMessageRequest) => {
  const { effort, messages, system, ...rest } = body
  let wireSystem = system
  let wireMessages = messages
  if (!provider.deepseekExtensions) {
    // latest_reminder 是 DeepSeek 扩展角色，其他厂商并入 system
    const reminders = messages.filter(
      (message): message is Extract<MessageParam, { role: 'latest_reminder' }> =>
        message.role === 'latest_reminder'
    )
    if (reminders.length > 0) {
      wireSystem = [system, ...reminders.map((message) => message.content)].join('\n\n')
      wireMessages = messages.filter((message) => message.role !== 'latest_reminder')
    }
  }
  const wire: Record<string, unknown> = {
    model: rest.model,
    // 蜂群成员不带 system prompt，空值不下发，避免个别接口拒绝空 system
    ...(wireSystem ? { system: wireSystem } : {}),
    messages: wireMessages,
    max_tokens: provider.maxTokens,
  }
  // 只有可开关思考的模型才下发 thinking；强制思考模型传 disabled 会被拒绝
  if (modelThinkingMode(provider.id, rest.model) === 'toggle') {
    wire.thinking = rest.thinking
  }
  if (effort) {
    const value = provider.effortMap[effort]
    if (provider.effortField === 'output_config') {
      wire.output_config = { effort: value }
    } else {
      wire.reasoning_effort = value
    }
  }
  if (provider.deepseekExtensions) {
    wire.safety_check = rest.safety_check
    // 部分模型（如 deepseek-v4-pro）不支持服务端工具与标题生成，带上会被接口直接拒绝
    if (modelSupportsServerTools(provider.id, rest.model)) {
      wire.tools = rest.tools
      if (rest.title) {
        wire.title = rest.title
      }
    }
  } else if (
    provider.search === 'anthropic' &&
    body.search === true &&
    modelSupportsSearch(provider.id, rest.model)
  ) {
    // Anthropic Messages API 的联网搜索是服务端工具，由模型按需调用
    wire.tools = [{ type: 'web_search_20250305', name: 'web_search' }]
  }
  return wire
}

// ---------- OpenAI 兼容通道（/chat/completions，浏览器直连） ----------

type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

type OpenAIMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string | OpenAIContentPart[]
}

/**
 * 用户内容块转 OpenAI 部件：内联图片转 data URL；
 * file_id 引用与 PDF 在该通道没有对应表示，直接丢弃。
 */
const toOpenAIParts = (
  content: string | (FileBlockParam | TextBlockParam)[]
): OpenAIContentPart[] =>
  typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : content.flatMap((block): OpenAIContentPart[] => {
        if (block.type === 'text') {
          return [{ type: 'text', text: block.text }]
        }
        if (block.type === 'image' && block.source.type === 'base64') {
          const { media_type, data } = block.source
          return [{ type: 'image_url', image_url: { url: `data:${media_type};base64,${data}` } }]
        }
        return []
      })

/**
 * Anthropic 消息转 OpenAI 消息：system 提到首条，latest_reminder 并入 system，
 * assistant 只保留正文——OpenAI 协议不要求回传思考内容。
 * 纯文本仍用字符串 content，只有带内联图片时才发部件数组。
 */
const toOpenAIMessages = (system: string, messages: MessageParam[]): OpenAIMessage[] => {
  const isText = (block: { type: string }): block is TextBlockParam => block.type === 'text'
  const reminders = messages
    .filter(
      (message): message is Extract<MessageParam, { role: 'latest_reminder' }> =>
        message.role === 'latest_reminder'
    )
    .map((message) => message.content)
  const systemText = [system, ...reminders].join('\n\n')
  const result: OpenAIMessage[] = systemText ? [{ role: 'system', content: systemText }] : []
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      continue
    }
    if (message.role === 'user') {
      const parts = toOpenAIParts(message.content)
      const hasImage = parts.some((part) => part.type === 'image_url')
      result.push({
        role: 'user',
        content: hasImage
          ? parts
          : parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'),
      })
      continue
    }
    const text = message.content
      .filter(isText)
      .map((block) => block.text)
      .join('\n\n')
    result.push({ role: 'assistant', content: text })
  }
  return result
}

/** OpenAI 通道的请求体：思考用 enable_thinking + thinking_budget，档位映射到预算 */

const toOpenAIBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  stream: boolean
): Record<string, unknown> => {
  const openai = provider.openai
  if (!openai) {
    throw new ApiError('protocol', 'provider has no openai channel')
  }
  // qwen 自家模型默认会开启思考，关闭时必须显式下发 enable_thinking: false，
  // 否则「深度思考」关闭 / 蜂群成员关闭思考都仍然会走思考模式，表现为长时间没有正文
  const qwen = supportsQwenThinkingControl(body.model)
  const thinking = body.thinking.type === 'enabled' && qwen
  const search =
    body.search === true && provider.search === 'qwen' && supportsQwenSearch(body.model)
  return {
    model: body.model,
    messages: toOpenAIMessages(body.system, body.messages),
    max_tokens: provider.maxTokens,
    stream,
    ...(search ? { enable_search: true } : {}),
    // 不支持思考预算的模型整组参数都不下发，避免被接口拒绝
    ...(qwen
      ? {
          enable_thinking: thinking,
          ...(thinking && body.effort
            ? { thinking_budget: openai.thinkingBudget[body.effort] }
            : {}),
        }
      : {}),
  }
}

/** OpenAI 的 finish_reason 到 Anthropic stop_reason 的映射 */
const OPENAI_STOP_REASONS: Record<string, StopReason> = {
  stop: 'end_turn',
  length: 'max_tokens',
}

type OpenAIChunk = {
  id?: string
  model?: string
  choices?: {
    delta?: { content?: string | null; reasoning_content?: string | null }
    finish_reason?: string | null
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

const toUsage = (usage: NonNullable<OpenAIChunk['usage']>): MessageUsage => ({
  input_tokens: usage.prompt_tokens ?? 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: usage.completion_tokens ?? 0,
})

/**
 * 消费 OpenAI 的 chat completions 流，翻译成 Anthropic 事件后逐个产出。
 * 上层（store / reply.ts）只认 Anthropic 事件，因此这里补齐 message_start、块边界与收尾。
 */
async function* streamOpenAI(
  provider: ProviderConfig,
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const openai = provider.openai
  if (!openai) {
    throw new ApiError('protocol', 'provider has no openai channel')
  }
  const response = await request(
    `${openai.base}/chat/completions`,
    {
      method: 'POST',
      headers: {
        ...authHeaders(provider, apiKey),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(toOpenAIBody(provider, body, true)),
      signal,
    },
    provider
  )
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }

  let started = false
  let thinkingIndex = -1
  let textIndex = -1
  let nextIndex = 0
  let sawDone = false

  const closeBlocks = function* (): Generator<MessageStreamEvent> {
    // 思考块在正文开始时已关闭，这里只需关闭最后打开的那个
    const open = textIndex >= 0 ? textIndex : thinkingIndex
    if (open >= 0) {
      yield { type: 'content_block_stop', index: open }
    }
  }

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    if (data === '[DONE]') {
      sawDone = true
      break
    }
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      continue
    }
    if (isErrorPayload(payload)) {
      const message = readBodyMessage(payload) ?? ''
      throw new ApiError('stream', message, undefined, localMessageFor(message))
    }
    const chunk = payload as OpenAIChunk
    if (!started) {
      started = true
      yield {
        type: 'message_start',
        message: { id: chunk.id ?? '', model: chunk.model ?? body.model },
      }
    }
    const choice = chunk.choices?.[0]
    const reasoning = choice?.delta?.reasoning_content
    if (reasoning) {
      if (thinkingIndex < 0) {
        thinkingIndex = nextIndex++
        yield {
          type: 'content_block_start',
          index: thinkingIndex,
          content_block: { type: 'thinking', thinking: '', signature: '' },
        }
      }
      yield {
        type: 'content_block_delta',
        index: thinkingIndex,
        delta: { type: 'thinking_delta', thinking: reasoning },
      }
    }
    const content = choice?.delta?.content
    if (content) {
      if (textIndex < 0) {
        if (thinkingIndex >= 0) {
          yield { type: 'content_block_stop', index: thinkingIndex }
        }
        textIndex = nextIndex++
        yield {
          type: 'content_block_start',
          index: textIndex,
          content_block: { type: 'text', text: '' },
        }
      }
      yield {
        type: 'content_block_delta',
        index: textIndex,
        delta: { type: 'text_delta', text: content },
      }
    }
    const finishReason = choice?.finish_reason
    if (finishReason) {
      yield* closeBlocks()
      yield {
        type: 'message_delta',
        delta: {
          stop_reason: OPENAI_STOP_REASONS[finishReason] ?? 'end_turn',
          stop_sequence: null,
        },
        ...(chunk.usage ? { usage: toUsage(chunk.usage) } : {}),
      }
      yield { type: 'message_stop' }
      return
    }
  }

  // 收到 [DONE] 但服务端没给 finish_reason：补齐收尾，避免上层按断流报错
  if (!sawDone) {
    throw new ApiError('interrupted', '')
  }
  if (!started) {
    yield { type: 'message_start', message: { id: '', model: body.model } }
  }
  yield* closeBlocks()
  yield { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } }
  yield { type: 'message_stop' }
}

/** 用一次最小请求校验 API Key；Qwen 等不提供 /models，故不用它 */
export const verifyApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  const provider = currentProvider()
  const base = provider.openai ? provider.openai.base : anthropicBase(provider)
  const path = provider.openai ? '/chat/completions' : '/messages'
  await request(`${base}${path}`, {
    method: 'POST',
    headers: {
      ...authHeaders(provider, apiKey),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: provider.defaultModel,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'hi' }],
    }),
    signal,
  })
}

/** 从各种形态的模型列表响应里取出模型 id：OpenAI 的 data[].id、DashScope 的 output.models[].model、纯数组都认 */
const readModels = (payload: unknown): FetchedModel[] => {
  const root =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null
  const output =
    root?.output && typeof root.output === 'object'
      ? (root.output as Record<string, unknown>)
      : null
  const list = Array.isArray(payload)
    ? payload
    : (root?.data ?? root?.models ?? root?.result ?? output?.models ?? output?.data)
  if (!Array.isArray(list)) {
    return []
  }
  const read = (item: unknown): FetchedModel | null => {
    if (typeof item === 'string') {
      return item.trim() ? { id: item.trim() } : null
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const raw = record.id ?? record.model ?? record.name
      return typeof raw === 'string' && raw.trim() ? { id: raw.trim() } : null
    }
    return null
  }
  const seen = new Set<string>()
  return list.flatMap((item) => {
    const model = read(item)
    if (!model || seen.has(model.id)) {
      return []
    }
    seen.add(model.id)
    return [model]
  })
}

/**
 * 「一键获取模型」：拉取当前提供方的官方模型列表，只返回模型 id。
 * 语音、图像、向量等走不了聊天接口的模型在这里剔除，只留对话模型。
 * 不产生对话费用；提供方不提供该端点时抛出可本地化的错误。
 */
export const fetchModels = async (apiKey: string, signal?: AbortSignal): Promise<FetchedModel[]> => {
  const provider = currentProvider()
  if (!provider.modelsUrl) {
    throw new ApiError('http', { key: 'modelsUnsupportedByProvider' })
  }
  const response = await request(provider.modelsUrl, {
    method: 'GET',
    headers: authHeaders(provider, apiKey),
    signal,
  })
  const payload: unknown = await response.json().catch(() => null)
  const models = readModels(payload).filter((model) => isChatModel(model.id))
  if (models.length === 0) {
    throw new ApiError('protocol', { key: 'modelsEmptyResponse' })
  }
  return models
}

/**
 * POST /anthropic/v1/files 上传附件（不设过期时间，会话里的历史附件一直可用）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const provider = currentProvider()
  if (!provider.files) {
    throw new ApiError('http', { key: 'uploadUnsupportedByProvider' })
  }
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', purpose === null ? await resizeUploadImage(file, signal) : file)
  const response = await request(`${anthropicBase(provider)}/files`, {
    method: 'POST',
    headers: anthropicHeaders(provider, apiKey, true),
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE /anthropic/v1/files/{file_id}；不支持附件的提供方直接跳过 */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  const provider = currentProvider()
  if (!provider.files) {
    return
  }
  await request(`${anthropicBase(provider)}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: anthropicHeaders(provider, apiKey, true),
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some(
        (block) =>
          (block.type === 'image' || block.type === 'document') && block.source.type === 'file'
      )
  )

/**
 * 一次性非流式请求，用于提示词增强等需要隔离上下文的场景。
 * 不携带任何会话历史，只发送 system + 单条 user 消息，返回拼接后的正文。
 * providerId / apiKey 可覆盖当前厂商，用于蜂群成员跨厂商调用。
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
  } = {}
): Promise<string> => {
  const provider = options.providerId ? getProvider(options.providerId) : currentProvider()
  const { apiKey: currentKey, model } = useSettings.getState()
  const apiKey = options.apiKey ?? currentKey ?? ''
  // 指定了厂商时不再回退到当前聊天模型（它属于另一家厂商）
  const modelId =
    options.model ?? (options.providerId ? provider.defaultModel : (model ?? provider.defaultModel))
  const files = options.files ?? []
  const userContent =
    files.length > 0 ? [...files, { type: 'text' as const, text: userText }] : userText
  if (provider.openai) {
    const response = await request(
      `${provider.openai.base}/chat/completions`,
      {
        method: 'POST',
        headers: {
          ...authHeaders(provider, apiKey),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: modelId,
          messages: toOpenAIMessages(system, [{ role: 'user', content: userContent }]),
          max_tokens: provider.maxTokens,
          ...(supportsQwenThinkingControl(modelId)
            ? { enable_thinking: true, thinking_budget: provider.openai.thinkingBudget[effort] }
            : {}),
        }),
        signal,
      },
      provider
    )
    const data = (await response.json().catch(() => null)) as {
      choices?: { message?: { content?: string | null } }[]
    } | null
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string') {
      // 没有 choices / content 时按协议错误处理，避免空字符串被当成正常结果
      throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
    }
    return content.trim()
  }
  const effortValue = provider.effortMap[effort]
  // beta 头只对 Files API 的 file_id 引用有意义，内联 base64 不需要
  const hasFileRef = files.some(
    (block) => (block.type === 'image' || block.type === 'document') && block.source.type === 'file'
  )
  const response = await request(
    `${anthropicBase(provider)}/messages`,
    {
      method: 'POST',
      headers: {
        ...anthropicHeaders(provider, apiKey, hasFileRef),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: provider.maxTokens,
        system,
        messages: [{ role: 'user', content: userContent }],
        ...(provider.effortField === 'output_config'
          ? { output_config: { effort: effortValue } }
          : { reasoning_effort: effortValue }),
      }),
      signal,
    },
    provider
  )
  const data = (await response.json().catch(() => null)) as {
    content?: { type: string; text?: string }[]
  } | null
  if (!Array.isArray(data?.content)) {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  return data.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join('')
    .trim()
}

/**
 * 逐个产出流式事件，收到 message_stop 时结束。
 * 声明了 openai 通道的厂商走 chat completions 并在内部翻译成 Anthropic 事件；
 * 其余走 POST /anthropic/v1/messages。
 * providerId 可覆盖当前厂商，用于蜂群成员跨厂商调用。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal,
  providerId?: string
): AsyncGenerator<MessageStreamEvent> {
  const provider = providerId ? getProvider(providerId) : currentProvider()
  if (provider.openai) {
    yield* streamOpenAI(provider, apiKey, body, signal)
    return
  }
  const response = await request(
    `${anthropicBase(provider)}/messages`,
    {
      method: 'POST',
      headers: {
        ...anthropicHeaders(provider, apiKey, hasFile(body)),
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({ ...toWireBody(provider, body), stream: true }),
      signal,
    },
    provider
  )
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorPayload(payload)) {
      const message = readBodyMessage(payload) ?? ''
      throw new ApiError('stream', message, undefined, localMessageFor(message))
    }
    if (eventName === 'error') {
      const message = readErrorText(data) ?? ''
      throw new ApiError('stream', message, undefined, localMessageFor(message))
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
