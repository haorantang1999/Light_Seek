import {
  isChatModel,
  modelSpecsFor,
  modelSupportsSearch,
  modelThinkingMode,
  supportsQwenSearch,
  supportsQwenThinkingControl,
  type ProviderConfig,
} from '../../../config/providers.js'
import { readServerSentEvents } from '../sse.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
  StopReason,
  TextBlockParam,
} from '../types.js'
import {
  ApiError,
  authHeaders,
  extractUniqueModelIds,
  isErrorPayload,
  localMessageFor,
  readBodyMessage,
  readErrorResponse,
  sendRequest,
  verifyEndpoint,
} from './http.js'
import type {
  Channel,
  CompleteRequest,
  CompleteResult,
  HttpFetcher,
  ModelSpec,
  ProviderAdapter,
  RequestContext,
} from './types.js'

export type OpenAIContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type OpenAIMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string | OpenAIContentPart[]
}

/**
 * 用户内容块转 OpenAI 部件：内联图片转 data URL，纯文本（含客户端提取后的 PDF 正文）转 text 部件；
 * 原生 file_id 引用与未提取的 base64 document 块在该通道没有对应表示，忽略处理。
 */
export const toOpenAIParts = (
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
 */
export const toOpenAIMessages = (system: string, messages: MessageParam[]): OpenAIMessage[] => {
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

/** OpenAI 通道请求体构造：支持 Qwen 思考/搜索参数与通用 OpenAI 兼容格式 */
export const buildOpenAIBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  stream: boolean,
  dialect: 'qwen' | 'standard' = provider.id === 'qwen' ? 'qwen' : 'standard'
): Record<string, unknown> => {
  const openai = provider.openai
  if (!openai && dialect === 'qwen') {
    throw new ApiError('protocol', 'provider has no openai channel')
  }
  const baseBody: Record<string, unknown> = {
    model: body.model,
    messages: toOpenAIMessages(body.system, body.messages),
    max_tokens: provider.maxTokens,
    stream,
  }
  if (dialect === 'qwen' && openai) {
    const qwen = supportsQwenThinkingControl(body.model)
    const thinking = body.thinking.type === 'enabled' && qwen
    const search =
      body.search === true && provider.search === 'qwen' && supportsQwenSearch(body.model)
    return {
      ...baseBody,
      ...(search ? { enable_search: true } : {}),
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
  return baseBody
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
    delta?: {
      content?: string | null
      reasoning_content?: string | null
      reasoning?: string | null
      reasoning_details?: Array<{ text?: string | null; summary?: string | null }> | null
    }
    finish_reason?: string | null
  }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

const readDeltaReasoning = (
  delta?: NonNullable<OpenAIChunk['choices']>[number]['delta']
): string => {
  if (!delta) {
    return ''
  }
  if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
    return delta.reasoning_content
  }
  if (typeof delta.reasoning === 'string' && delta.reasoning) {
    return delta.reasoning
  }
  if (Array.isArray(delta.reasoning_details)) {
    return delta.reasoning_details
      .map((item) =>
        typeof item?.text === 'string'
          ? item.text
          : typeof item?.summary === 'string'
            ? item.summary
            : ''
      )
      .join('')
  }
  return ''
}

const toUsage = (usage: NonNullable<OpenAIChunk['usage']>): MessageUsage => ({
  input_tokens: usage.prompt_tokens ?? 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: usage.completion_tokens ?? 0,
})

/**
 * 消费 OpenAI chat completions 流，翻译成 Anthropic 事件逐个产出。
 * 支持 browser 与 rust 两种通道（OpenCode Go 的 OpenAI 路由走 rust 通道）。
 */
export async function* streamOpenAIEndpoint(
  url: string,
  headers: Record<string, string>,
  requestBody: Record<string, unknown>,
  fallbackModel: string,
  channel: Channel,
  signal: AbortSignal,
  fetcher?: HttpFetcher
): AsyncGenerator<MessageStreamEvent> {
  const response = await sendRequest(
    url,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(requestBody),
      signal,
    },
    channel,
    fetcher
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
        message: { id: chunk.id ?? '', model: chunk.model ?? fallbackModel },
      }
    }
    const choice = chunk.choices?.[0]
    const reasoning = readDeltaReasoning(choice?.delta)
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

  if (!sawDone) {
    throw new ApiError('interrupted', '')
  }
  if (!started) {
    yield { type: 'message_start', message: { id: '', model: fallbackModel } }
  }
  yield* closeBlocks()
  yield { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } }
  yield { type: 'message_stop' }
}

/** 一次性 OpenAI chat completions 请求 */
export const completeOpenAIEndpoint = async (
  url: string,
  headers: Record<string, string>,
  requestBody: Record<string, unknown>,
  channel: Channel,
  signal: AbortSignal,
  fetcher?: HttpFetcher
): Promise<CompleteResult> => {
  const response = await sendRequest(
    url,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal,
    },
    channel,
    fetcher
  )
  const data = (await response.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null } }[]
  } | null
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string') {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  return { text: content.trim() }
}

export type OpenAIAdapterOptions = {
  fetcher?: HttpFetcher
  extraHeaders?: (ctx: RequestContext) => Record<string, string>
}

export const createOpenAICompatibleAdapter = (
  provider: ProviderConfig,
  options: OpenAIAdapterOptions = {}
): ProviderAdapter => {
  const openai = provider.openai
  if (!openai) {
    throw new ApiError('protocol', `provider ${provider.id} has no openai channel`)
  }
  const channel: Channel = provider.channel ?? 'browser'
  const dialect = provider.id === 'qwen' ? 'qwen' : 'standard'

  const buildHeaders = (ctx: RequestContext): Record<string, string> => ({
    ...authHeaders(provider.auth, ctx.apiKey),
    ...(options.extraHeaders ? options.extraHeaders(ctx) : {}),
  })

  return {
    id: provider.id,
    label: provider.label,
    channel,
    auth: provider.auth,
    models: modelSpecsFor(provider.id),
    buildHeaders,

    async listModels({ apiKey = '', signal }) {
      if (!provider.modelsUrl) {
        throw new ApiError('http', { key: 'modelsUnsupportedByProvider' })
      }
      const response = await sendRequest(
        provider.modelsUrl,
        {
          method: 'GET',
          headers: authHeaders(provider.auth, apiKey),
          signal,
        },
        channel,
        options.fetcher
      )
      const payload: unknown = await response.json().catch(() => null)
      const models: ModelSpec[] = extractUniqueModelIds(payload, isChatModel).map((id) => ({
        id,
        label: id,
        context: 128000,
        output: provider.maxTokens,
        inputModalities: ['text', 'image'],
        thinking: modelThinkingMode(provider.id, id),
        search: modelSupportsSearch(provider.id, id) ? (provider.search ?? 'none') : 'none',
        tools: false,
        recommendedApi: 'openai',
        source: 'fetched',
      }))
      if (models.length === 0) {
        throw new ApiError('protocol', { key: 'modelsEmptyResponse' })
      }
      return models
    },

    async verify(ctx, signal) {
      await verifyEndpoint(
        `${openai.base}/chat/completions`,
        buildHeaders(ctx),
        ctx.modelId || provider.defaultModel,
        channel,
        signal,
        options.fetcher
      )
    },

    async *stream(ctx, body, signal) {
      yield* streamOpenAIEndpoint(
        `${openai.base}/chat/completions`,
        buildHeaders(ctx),
        buildOpenAIBody(provider, body, true, dialect),
        body.model,
        channel,
        signal,
        options.fetcher
      )
    },

    async completeOnce(ctx, req: CompleteRequest, signal) {
      const files = req.files ?? []
      const userContent =
        files.length > 0 ? [...files, { type: 'text' as const, text: req.userText }] : req.userText
      const modelId = ctx.modelId || provider.defaultModel
      return completeOpenAIEndpoint(
        `${openai.base}/chat/completions`,
        buildHeaders(ctx),
        {
          model: modelId,
          messages: toOpenAIMessages(req.system, [{ role: 'user', content: userContent }]),
          max_tokens: provider.maxTokens,
          ...(dialect === 'qwen' && supportsQwenThinkingControl(modelId)
            ? { enable_thinking: true, thinking_budget: openai.thinkingBudget[req.effort] }
            : {}),
        },
        channel,
        signal,
        options.fetcher
      )
    },
  }
}
