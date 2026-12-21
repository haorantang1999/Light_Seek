import type { ProviderConfig } from '../../../config/providers.js'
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
  isErrorPayload,
  localMessageFor,
  readBodyMessage,
  readErrorResponse,
  sendRequest,
} from './http.js'
import type { Channel, CompleteResult, Effort, HttpFetcher, ModelSpec } from './types.js'

type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; data: string } }

type GeminiContent = {
  role: 'user' | 'model'
  parts: GeminiPart[]
}

const EFFORT_RANK = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

const pickSupportedThinkingLevel = (effort: Effort, supported?: string[]): string => {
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

const toGeminiUserParts = (
  content: string | (FileBlockParam | TextBlockParam)[]
): GeminiPart[] => {
  if (typeof content === 'string') {
    return [{ text: content }]
  }
  const parts = content.flatMap((block): GeminiPart[] => {
    if (block.type === 'text') {
      return [{ text: block.text }]
    }
    if ((block.type === 'image' || block.type === 'document') && block.source.type === 'base64') {
      return [{ inlineData: { mimeType: block.source.media_type, data: block.source.data } }]
    }
    return []
  })
  return parts.length > 0 ? parts : [{ text: '' }]
}

export const toGeminiContents = (
  system: string,
  messages: MessageParam[]
): { systemInstruction?: { parts: [{ text: string }] }; contents: GeminiContent[] } => {
  const isText = (block: { type: string }): block is TextBlockParam => block.type === 'text'
  const reminders = messages
    .filter(
      (message): message is Extract<MessageParam, { role: 'latest_reminder' }> =>
        message.role === 'latest_reminder'
    )
    .map((message) => message.content)
  const systemText = [system, ...reminders].filter(Boolean).join('\n\n')
  const contents: GeminiContent[] = []
  for (const message of messages) {
    if (message.role === 'latest_reminder') {
      continue
    }
    if (message.role === 'user') {
      contents.push({ role: 'user', parts: toGeminiUserParts(message.content) })
      continue
    }
    const text = message.content
      .filter(isText)
      .map((block) => block.text)
      .join('\n\n')
    if (text) {
      contents.push({ role: 'model', parts: [{ text }] })
    }
  }
  return {
    ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents,
  }
}

/** 构造 Google Gemini generateContent / streamGenerateContent 请求体 */
export const buildGeminiBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  spec: ModelSpec
): Record<string, unknown> => {
  const { systemInstruction, contents } = toGeminiContents(body.system, body.messages)
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: provider.maxTokens,
  }
  const thinkingEnabled =
    spec.thinking === 'forced' ||
    (spec.thinking === 'toggle' && body.thinking.type === 'enabled')

  if (spec.thinking !== 'none' && thinkingEnabled) {
    const level = body.effort
      ? pickSupportedThinkingLevel(body.effort, spec.effortValues)
      : 'high'
    generationConfig.thinkingConfig = {
      thinkingLevel: level,
      includeThoughts: true,
    }
  }
  return {
    ...(systemInstruction ? { systemInstruction } : {}),
    contents,
    generationConfig,
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const mapFinishReason = (reason: string): StopReason => {
  switch (reason) {
    case 'MAX_TOKENS':
      return 'max_tokens'
    case 'SAFETY':
    case 'RECITATION':
    case 'PROHIBITED_CONTENT':
    case 'BLOCKLIST':
    case 'SPII':
      return 'refusal'
    default:
      return 'end_turn'
  }
}

const readGeminiUsage = (raw: unknown): MessageUsage | undefined => {
  if (!isRecord(raw)) {
    return undefined
  }
  const prompt = typeof raw.promptTokenCount === 'number' ? raw.promptTokenCount : 0
  const candidates = typeof raw.candidatesTokenCount === 'number' ? raw.candidatesTokenCount : 0
  const thoughts = typeof raw.thoughtsTokenCount === 'number' ? raw.thoughtsTokenCount : 0
  const cached = typeof raw.cachedContentTokenCount === 'number' ? raw.cachedContentTokenCount : 0
  return {
    input_tokens: prompt,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: candidates + thoughts,
  }
}

/** 消费 Gemini streamGenerateContent?alt=sse 流并翻译为统一 MessageStreamEvent */
export async function* streamGeminiEndpoint(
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
  let finishReason: StopReason | null = null
  let usage: MessageUsage | undefined

  const closeBlocks = function* (): Generator<MessageStreamEvent> {
    const open = textIndex >= 0 ? textIndex : thinkingIndex
    if (open >= 0) {
      yield { type: 'content_block_stop', index: open }
    }
  }

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    if (data === '[DONE]') {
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
    if (!isRecord(payload)) {
      continue
    }
    if (!started) {
      started = true
      yield {
        type: 'message_start',
        message: {
          id: typeof payload.responseId === 'string' ? payload.responseId : '',
          model: typeof payload.modelVersion === 'string' ? payload.modelVersion : fallbackModel,
        },
      }
    }
    const nextUsage = readGeminiUsage(payload.usageMetadata)
    if (nextUsage) {
      usage = nextUsage
    }
    const candidates = Array.isArray(payload.candidates) ? payload.candidates : []
    const first = isRecord(candidates[0]) ? candidates[0] : null
    const content = isRecord(first?.content) ? first.content : null
    const parts = Array.isArray(content?.parts) ? content.parts : []
    for (const part of parts) {
      if (!isRecord(part) || typeof part.text !== 'string' || !part.text) {
        continue
      }
      if (part.thought === true) {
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
          delta: { type: 'thinking_delta', thinking: part.text },
        }
      } else {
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
          delta: { type: 'text_delta', text: part.text },
        }
      }
    }
    if (typeof first?.finishReason === 'string' && first.finishReason) {
      finishReason = mapFinishReason(first.finishReason)
    }
  }

  if (!finishReason) {
    throw new ApiError('interrupted', '')
  }
  if (!started) {
    yield { type: 'message_start', message: { id: '', model: fallbackModel } }
  }
  yield* closeBlocks()
  yield {
    type: 'message_delta',
    delta: { stop_reason: finishReason, stop_sequence: null },
    ...(usage ? { usage } : {}),
  }
  yield { type: 'message_stop' }
}

/** 一次性 Gemini generateContent 请求 */
export const completeGeminiEndpoint = async (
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
  const record = isRecord(data) ? data : null
  const candidates = Array.isArray(record?.candidates) ? record.candidates : []
  const first = isRecord(candidates[0]) ? candidates[0] : null
  const content = isRecord(first?.content) ? first.content : null
  const parts = Array.isArray(content?.parts) ? content.parts : []
  const text = parts
    .filter((part): part is { text: string; thought?: boolean } =>
      isRecord(part) && part.thought !== true && typeof part.text === 'string'
    )
    .map((part) => part.text)
    .join('')
    .trim()
  if (!text) {
    throw new ApiError('protocol', { key: 'replyUnexpectedResponse' })
  }
  return { text }
}
