import { fetch as tauriFetch } from '@tauri-apps/plugin-http'
import { translate, type TranslationMessage } from '../../i18n/index.js'
import {
  getProvider,
  inferModelGroup,
  type Effort,
  type FetchedModel,
  type ProviderConfig,
} from '../../config/providers.js'
import { useSettings } from '../settings.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { readMessageEvent } from './parseEvent.js'
import { readServerSentEvents } from './sse.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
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
    readonly status?: number
  ) {
    super(typeof message === 'string' ? message : translate(message.key, message.params))
    this.name = 'ApiError'
    this.localMessage = typeof message === 'string' ? undefined : message
  }
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  let response: Response
  try {
    response = await fetchFor(currentProvider())(url, init)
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
    system: wireSystem,
    messages: wireMessages,
    max_tokens: provider.maxTokens,
  }
  // 强制思考的模型传 disabled 会返回 400，因此不下发该字段
  if (provider.thinkingToggle) {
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
    wire.tools = rest.tools
    if (rest.title) {
      wire.title = rest.title
    }
  }
  return wire
}

// ---------- OpenAI 兼容通道（/chat/completions，浏览器直连） ----------

type OpenAIMessage = { role: 'system' | 'user' | 'assistant'; content: string }

/**
 * Anthropic 消息转 OpenAI 消息：system 提到首条，latest_reminder 并入 system，
 * assistant 只保留正文——OpenAI 协议不要求回传思考内容。
 * 附件仅 DeepSeek 支持，此处只提取文本块。
 */
const toOpenAIMessages = (system: string, messages: MessageParam[]): OpenAIMessage[] => {
  const isText = (block: { type: string }): block is TextBlockParam => block.type === 'text'
  const reminders = messages
    .filter(
      (message): message is Extract<MessageParam, { role: 'latest_reminder' }> =>
        message.role === 'latest_reminder'
    )
    .map((message) => message.content)
  const result: OpenAIMessage[] = [
    { role: 'system', content: [system, ...reminders].join('\n\n') },
  ]
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      continue
    }
    if (message.role === 'user') {
      const text =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter(isText)
              .map((block) => block.text)
              .join('\n')
      result.push({ role: 'user', content: text })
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
  const thinking = body.thinking.type === 'enabled'
  return {
    model: body.model,
    messages: toOpenAIMessages(body.system, body.messages),
    max_tokens: provider.maxTokens,
    stream,
    enable_thinking: thinking,
    ...(thinking && body.effort ? { thinking_budget: openai.thinkingBudget[body.effort] } : {}),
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
  const response = await request(`${openai.base}/chat/completions`, {
    method: 'POST',
    headers: {
      ...authHeaders(provider, apiKey),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(toOpenAIBody(provider, body, true)),
    signal,
  })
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
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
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

/** 从各种形态的模型列表响应里取出模型 id 与厂商：OpenAI 的 data[].id、DashScope 的 output.models[].model、纯数组都认 */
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
      return { id: item.trim(), group: inferModelGroup(item.trim()) }
    }
    if (item && typeof item === 'object') {
      const record = item as Record<string, unknown>
      const raw = record.id ?? record.model ?? record.name
      if (typeof raw !== 'string' || !raw.trim()) {
        return null
      }
      const owner = record.owned_by ?? record.provider ?? record.owner ?? record.organization
      return {
        id: raw.trim(),
        group: inferModelGroup(raw.trim(), typeof owner === 'string' ? owner : undefined),
      }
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
 * 「一键获取模型」：拉取当前提供方的官方模型列表，返回模型 id 与所属厂商。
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
  const models = readModels(payload)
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
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * 一次性非流式请求，用于提示词增强等需要隔离上下文的场景。
 * 不携带任何会话历史，只发送 system + 单条 user 消息，返回拼接后的正文。
 */
export const completeOnce = async (
  system: string,
  userText: string,
  signal: AbortSignal,
  effort: Effort
): Promise<string> => {
  const provider = currentProvider()
  const { apiKey, model } = useSettings.getState()
  const modelId = model ?? provider.defaultModel
  if (provider.openai) {
    const response = await request(`${provider.openai.base}/chat/completions`, {
      method: 'POST',
      headers: {
        ...authHeaders(provider, apiKey ?? ''),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: modelId,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userText },
        ],
        max_tokens: provider.maxTokens,
        enable_thinking: true,
        thinking_budget: provider.openai.thinkingBudget[effort],
      }),
      signal,
    })
    const data = (await response.json()) as {
      choices?: { message?: { content?: string | null } }[]
    }
    return (data.choices?.[0]?.message?.content ?? '').trim()
  }
  const effortValue = provider.effortMap[effort]
  const response = await request(`${anthropicBase(provider)}/messages`, {
    method: 'POST',
    headers: {
      ...authHeaders(provider, apiKey ?? ''),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelId,
      max_tokens: provider.maxTokens,
      system,
      messages: [{ role: 'user', content: userText }],
      ...(provider.effortField === 'output_config'
        ? { output_config: { effort: effortValue } }
        : { reasoning_effort: effortValue }),
    }),
    signal,
  })
  const data = (await response.json()) as { content: { type: string; text?: string }[] }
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
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const provider = currentProvider()
  if (provider.openai) {
    yield* streamOpenAI(provider, apiKey, body, signal)
    return
  }
  const response = await request(`${anthropicBase(provider)}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(provider, apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...toWireBody(provider, body), stream: true }),
    signal,
  })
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
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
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
