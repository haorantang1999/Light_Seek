import {
  isChatModel,
  modelSpecsFor,
  modelSupportsSearch,
  modelSupportsServerTools,
  modelThinkingMode,
  type ProviderConfig,
  type ThinkingMode,
} from '../../../config/providers.js'
import { readMessageEvent } from '../parseEvent.js'
import { readServerSentEvents } from '../sse.js'
import type { CreateMessageRequest, MessageParam, MessageStreamEvent } from '../types.js'
import {
  ApiError,
  authHeaders,
  extractUniqueModelIds,
  isErrorPayload,
  localMessageFor,
  readBodyMessage,
  readErrorResponse,
  readErrorText,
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

/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
export const FILES_BETA = 'files-api-2025-04-14'

export const anthropicBase = (apiOrigin: string): string => `${apiOrigin}/anthropic/v1`

const hasFileReference = (body: CreateMessageRequest): boolean =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some(
        (block) =>
          (block.type === 'image' || block.type === 'document') && block.source.type === 'file'
      )
  )

/**
 * 把内部请求体转成 Anthropic Messages API 线上格式。
 * DeepSeek 扩展字段（safety_check / title / deepseek_* 工具 / latest_reminder 角色）
 * 仅在 deepseekExtensions 为 true 时保留；其余厂商折叠 latest_reminder 到 system。
 */
export const buildAnthropicWireBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  thinkingModeOverride?: ThinkingMode
): Record<string, unknown> => {
  const { effort, messages, system, ...rest } = body
  let wireSystem = system
  let wireMessages = messages
  if (!provider.deepseekExtensions) {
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
  if ((thinkingModeOverride ?? modelThinkingMode(provider.id, rest.model)) === 'toggle') {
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
    wire.safety_check = rest.safety_check ?? { level: 'high' }
    if (modelSupportsServerTools(provider.id, rest.model)) {
      wire.tools = rest.tools ?? [
        { type: 'deepseek_read_url', name: 'deepseek_read_url' },
        ...(body.search === true
          ? [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }]
          : []),
      ]
      if (rest.title) {
        wire.title = rest.title
      }
    }
  } else if (
    provider.search === 'anthropic' &&
    body.search === true &&
    modelSupportsSearch(provider.id, rest.model)
  ) {
    wire.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 20 }]
  }
  return wire
}

const parseBasicModels = (payload: unknown, provider: ProviderConfig): ModelSpec[] =>
  extractUniqueModelIds(payload, isChatModel).map((id) => ({
    id,
    label: id,
    context: 128000,
    output: provider.maxTokens,
    inputModalities: ['text', 'image', 'pdf'],
    thinking: modelThinkingMode(provider.id, id),
    search: modelSupportsSearch(provider.id, id) ? (provider.search ?? 'none') : 'none',
    tools: provider.deepseekExtensions ? modelSupportsServerTools(provider.id, id) : false,
    source: 'fetched',
  }))

export type AnthropicAdapterOptions = {
  fetcher?: HttpFetcher
  extraHeaders?: (ctx: RequestContext) => Record<string, string>
}

/** 消费 Anthropic Messages SSE 流并产出事件 */
export async function* streamAnthropicEndpoint(
  url: string,
  headers: Record<string, string>,
  wireBody: Record<string, unknown>,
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
      body: JSON.stringify({ ...wireBody, stream: true }),
      signal,
    },
    channel,
    fetcher
  )
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  // 标准 Anthropic web_search 在 content_block_start 时 input 常为 {}，
  // 真实 query 通过后续 input_json_delta 分片到达；此处按 index 暂存，在 block_stop 时拼齐后再下发。
  const pendingWebSearch = new Map<number, { block: Record<string, unknown>; partialJson: string }>()

  const isEmptyWebSearchStart = (
    payload: unknown
  ): payload is { type: 'content_block_start'; index: number; content_block: Record<string, unknown> } => {
    if (!payload || typeof payload !== 'object') {
      return false
    }
    const rec = payload as Record<string, unknown>
    if (rec.type !== 'content_block_start' || typeof rec.index !== 'number') {
      return false
    }
    const block = rec.content_block
    if (!block || typeof block !== 'object') {
      return false
    }
    const b = block as Record<string, unknown>
    if (b.type !== 'server_tool_use' || b.name !== 'web_search') {
      return false
    }
    const input = b.input
    return (
      !input ||
      (typeof input === 'object' &&
        !('query' in (input as Record<string, unknown>)) &&
        !('queries' in (input as Record<string, unknown>)))
    )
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
    if (isEmptyWebSearchStart(payload)) {
      pendingWebSearch.set(payload.index, { block: payload.content_block, partialJson: '' })
      continue
    }
    if (payload && typeof payload === 'object') {
      const rec = payload as Record<string, unknown>
      if (rec.type === 'content_block_delta' && typeof rec.index === 'number') {
        const pending = pendingWebSearch.get(rec.index)
        const delta = rec.delta as Record<string, unknown> | undefined
        if (pending && delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          pending.partialJson += delta.partial_json
          continue
        }
      }
      if (rec.type === 'content_block_stop' && typeof rec.index === 'number') {
        const pending = pendingWebSearch.get(rec.index)
        if (pending) {
          pendingWebSearch.delete(rec.index)
          let mergedInput: Record<string, unknown> = {}
          try {
            const parsed: unknown = JSON.parse(pending.partialJson)
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              mergedInput = parsed as Record<string, unknown>
            }
          } catch {
            // JSON 不完整时按空 query 降级，仍保留搜索块以便关联搜索结果
          }
          const startEvent = readMessageEvent({
            type: 'content_block_start',
            index: rec.index,
            content_block: { ...pending.block, input: mergedInput },
          })
          if (startEvent) {
            yield startEvent
          }
          yield { type: 'content_block_stop', index: rec.index }
          continue
        }
      }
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
  throw new ApiError('interrupted', '')
}

/** 一次性 Anthropic Messages 请求 */
export const completeAnthropicEndpoint = async (
  url: string,
  headers: Record<string, string>,
  wireBody: Record<string, unknown>,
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
      body: JSON.stringify(wireBody),
      signal,
    },
    channel,
    fetcher
  )
  const data = (await response.json().catch(() => null)) as {
    content?: { type: string; text?: string }[]
  } | null
  if (!Array.isArray(data?.content)) {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  return {
    text: data.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('')
      .trim(),
  }
}

export const createAnthropicAdapter = (
  provider: ProviderConfig,
  options: AnthropicAdapterOptions = {}
): ProviderAdapter => {
  const channel: Channel = provider.channel ?? 'rust'
  const base = anthropicBase(provider.apiOrigin)

  const buildHeaders = (ctx: RequestContext, beta = false): Record<string, string> => ({
    ...authHeaders(provider.auth, ctx.apiKey),
    ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
    ...(options.extraHeaders ? options.extraHeaders(ctx) : {}),
  })

  return {
    id: provider.id,
    label: provider.label,
    channel,
    auth: provider.auth,
    models: modelSpecsFor(provider.id),
    buildHeaders: (ctx) => buildHeaders(ctx, false),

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
      const models = parseBasicModels(payload, provider)
      if (models.length === 0) {
        throw new ApiError('protocol', { key: 'modelsEmptyResponse' })
      }
      return models
    },

    async verify(ctx, signal) {
      await verifyEndpoint(
        `${base}/messages`,
        buildHeaders(ctx, false),
        ctx.modelId || provider.defaultModel,
        channel,
        signal,
        options.fetcher
      )
    },

    async *stream(ctx, body, signal) {
      yield* streamAnthropicEndpoint(
        `${base}/messages`,
        buildHeaders(ctx, hasFileReference(body)),
        buildAnthropicWireBody(provider, body),
        channel,
        signal,
        options.fetcher
      )
    },

    async completeOnce(ctx, req: CompleteRequest, signal) {
      const files = req.files ?? []
      const userContent =
        files.length > 0 ? [...files, { type: 'text' as const, text: req.userText }] : req.userText
      const hasFileRef = files.some(
        (block) =>
          (block.type === 'image' || block.type === 'document') && block.source.type === 'file'
      )
      const effortValue = provider.effortMap[req.effort]
      return completeAnthropicEndpoint(
        `${base}/messages`,
        buildHeaders(ctx, hasFileRef),
        {
          model: ctx.modelId || provider.defaultModel,
          max_tokens: provider.maxTokens,
          system: req.system,
          messages: [{ role: 'user', content: userContent }],
          ...(provider.effortField === 'output_config'
            ? { output_config: { effort: effortValue } }
            : { reasoning_effort: effortValue }),
        },
        channel,
        signal,
        options.fetcher
      )
    },
  }
}
