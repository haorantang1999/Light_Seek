import type { ProviderConfig } from '../../../config/providers.js'
import { readServerSentEvents } from '../sse.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  MessageUsage,
  TextBlockParam,
} from '../types.js'
import {
  ApiError,
  isErrorPayload,
  localMessageFor,
  readBodyMessage,
  readErrorResponse,
  sendRequest,
} from './http.js'
import type { Channel, CompleteResult, Effort, HttpFetcher, ModelSpec } from './types.js'

type ResponsesInputPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string }
  | { type: 'input_file'; filename: string; file_data: string }

type ResponsesInputItem = {
  role: 'user' | 'assistant'
  content: string | ResponsesInputPart[]
}

const EFFORT_RANK = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const pickSupportedEffort = (effort: Effort, supported?: string[]): string => {
  const usable = supported?.filter((item) => item !== 'none')
  if (!usable || usable.length === 0 || usable.includes(effort)) {
    return effort
  }
  const targetRank = EFFORT_RANK.indexOf(effort)
  for (let i = targetRank + 1; i < EFFORT_RANK.length; i += 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  for (let i = targetRank - 1; i >= 0; i -= 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  return usable[0]
}

const toResponsesUserParts = (
  content: string | (FileBlockParam | TextBlockParam)[]
): string | ResponsesInputPart[] => {
  if (typeof content === 'string') {
    return content
  }
  const parts: ResponsesInputPart[] = content.flatMap((block): ResponsesInputPart[] => {
    if (block.type === 'text') {
      return [{ type: 'input_text', text: block.text }]
    }
    if (block.type === 'image' && block.source.type === 'base64') {
      const { media_type, data } = block.source
      return [{ type: 'input_image', image_url: `data:${media_type};base64,${data}` }]
    }
    if (block.type === 'document' && block.source.type === 'base64') {
      const { media_type, data } = block.source
      return [
        {
          type: 'input_file',
          filename: 'document.pdf',
          file_data: `data:${media_type};base64,${data}`,
        },
      ]
    }
    return []
  })
  const hasMedia = parts.some((part) => part.type !== 'input_text')
  return hasMedia
    ? parts
    : parts.flatMap((part) => (part.type === 'input_text' ? [part.text] : [])).join('\n')
}

export const toResponsesInput = (
  system: string,
  messages: MessageParam[]
): { instructions: string; input: ResponsesInputItem[] } => {
  const isText = (block: { type: string }): block is TextBlockParam => block.type === 'text'
  const reminders = messages
    .filter(
      (message): message is Extract<MessageParam, { role: 'latest_reminder' }> =>
        message.role === 'latest_reminder'
    )
    .map((message) => message.content)
  const instructions = [system, ...reminders].filter(Boolean).join('\n\n')
  const input: ResponsesInputItem[] = []
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      continue
    }
    if (message.role === 'user') {
      input.push({ role: 'user', content: toResponsesUserParts(message.content) })
      continue
    }
    const text = message.content
      .filter(isText)
      .map((block) => block.text)
      .join('\n\n')
    if (text) {
      input.push({ role: 'assistant', content: text })
    }
  }
  return { instructions, input }
}

/** 构造 OpenAI Responses API 请求体（GPT-5/6、Grok 4.7、Muse Ember、SubQ Savant 等） */
export const buildOpenAIResponsesBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  spec: ModelSpec,
  stream: boolean
): Record<string, unknown> => {
  const { instructions, input } = toResponsesInput(body.system, body.messages)
  const wire: Record<string, unknown> = {
    model: body.model,
    ...(instructions ? { instructions } : {}),
    input,
    max_output_tokens: provider.maxTokens,
    stream,
  }
  const allowsNone = spec.effortValues?.includes('none') ?? false
  const thinkingEnabled =
    spec.thinking === 'forced' ||
    (spec.thinking === 'toggle' && body.thinking.type === 'enabled')

  if (spec.thinking !== 'none') {
    if (!thinkingEnabled) {
      if (allowsNone) {
        wire.reasoning = { effort: 'none' }
      }
    } else {
      const effort = body.effort ? pickSupportedEffort(body.effort, spec.effortValues) : undefined
      const reasoning: Record<string, unknown> = {
        ...(effort ? { effort } : {}),
        // OpenAI GPT 系列开启 summary: 'auto' 以在流中回传思考摘要；第三方 Responses 模型仅传 effort 避免 400
        ...(/^gpt-/i.test(body.model) ? { summary: 'auto' } : {}),
      }
      if (Object.keys(reasoning).length > 0) {
        wire.reasoning = reasoning
      }
    }
  }
  return wire
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readUsage = (raw: unknown): MessageUsage | undefined => {
  if (!isRecord(raw)) {
    return undefined
  }
  const input = typeof raw.input_tokens === 'number' ? raw.input_tokens : 0
  const output = typeof raw.output_tokens === 'number' ? raw.output_tokens : 0
  const details = isRecord(raw.input_tokens_details) ? raw.input_tokens_details : null
  const cached = typeof details?.cached_tokens === 'number' ? details.cached_tokens : 0
  return {
    input_tokens: input,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: output,
  }
}

const extractResponsesOutputText = (payload: unknown): string => {
  if (!isRecord(payload)) {
    return ''
  }
  if (typeof payload.output_text === 'string' && payload.output_text) {
    return payload.output_text
  }
  const output = Array.isArray(payload.output) ? payload.output : []
  const chunks: string[] = []
  for (const item of output) {
    if (!isRecord(item) || !Array.isArray(item.content)) {
      continue
    }
    for (const part of item.content) {
      if (
        isRecord(part) &&
        (part.type === 'output_text' || part.type === 'text') &&
        typeof part.text === 'string'
      ) {
        chunks.push(part.text)
      }
    }
  }
  return chunks.join('')
}

/** 消费 OpenAI Responses API SSE 流并翻译为统一 MessageStreamEvent */
export async function* streamOpenAIResponsesEndpoint(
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

  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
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
    if (!isRecord(payload)) {
      continue
    }
    const type = typeof payload.type === 'string' ? payload.type : eventName
    if (type === 'error' || type === 'response.failed' || isErrorPayload(payload)) {
      const resp = isRecord(payload.response) ? payload.response : null
      const message = readBodyMessage(resp ?? payload) ?? ''
      throw new ApiError('stream', message, undefined, localMessageFor(message))
    }

    if (type === 'response.created' || type === 'response.in_progress') {
      if (!started) {
        started = true
        const resp = isRecord(payload.response) ? payload.response : null
        yield {
          type: 'message_start',
          message: {
            id: typeof resp?.id === 'string' ? resp.id : '',
            model: typeof resp?.model === 'string' ? resp.model : fallbackModel,
          },
        }
      }
      continue
    }

    if (
      type === 'response.reasoning_summary_text.delta' ||
      type === 'response.reasoning_text.delta' ||
      type === 'response.reasoning.delta'
    ) {
      const delta = typeof payload.delta === 'string' ? payload.delta : ''
      if (!delta) {
        continue
      }
      if (!started) {
        started = true
        yield { type: 'message_start', message: { id: '', model: fallbackModel } }
      }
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
        delta: { type: 'thinking_delta', thinking: delta },
      }
      continue
    }

    if (type === 'response.output_text.delta') {
      const delta = typeof payload.delta === 'string' ? payload.delta : ''
      if (!delta) {
        continue
      }
      if (!started) {
        started = true
        yield { type: 'message_start', message: { id: '', model: fallbackModel } }
      }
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
        delta: { type: 'text_delta', text: delta },
      }
      continue
    }

    if (type === 'response.completed' || type === 'response.incomplete') {
      const resp = isRecord(payload.response) ? payload.response : null
      if (!started) {
        started = true
        yield {
          type: 'message_start',
          message: {
            id: typeof resp?.id === 'string' ? resp.id : '',
            model: typeof resp?.model === 'string' ? resp.model : fallbackModel,
          },
        }
      }
      // 某些兼容网关仅在 completed 终包给出完整正文而未拆 delta，此处兜底补齐
      if (textIndex < 0 && resp) {
        const finalText = extractResponsesOutputText(resp)
        if (finalText) {
          if (thinkingIndex >= 0) {
            yield { type: 'content_block_stop', index: thinkingIndex }
          }
          textIndex = nextIndex++
          yield {
            type: 'content_block_start',
            index: textIndex,
            content_block: { type: 'text', text: '' },
          }
          yield {
            type: 'content_block_delta',
            index: textIndex,
            delta: { type: 'text_delta', text: finalText },
          }
        }
      }
      const incomplete = isRecord(resp?.incomplete_details) ? resp.incomplete_details : null
      const stopReason =
        type === 'response.incomplete' && incomplete?.reason === 'max_output_tokens'
          ? 'max_tokens'
          : 'end_turn'
      const usage = readUsage(resp?.usage)
      yield* closeBlocks()
      yield {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        ...(usage ? { usage } : {}),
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

/** 一次性 OpenAI Responses 请求（标题生成、提示词增强、蜂群汇总等） */
export const completeOpenAIResponsesEndpoint = async (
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
  const data: unknown = await response.json().catch(() => null)
  const text = extractResponsesOutputText(data).trim()
  if (!text) {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  return { text }
}
