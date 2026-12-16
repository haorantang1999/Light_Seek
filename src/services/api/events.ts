import type {
  MessageStreamEvent,
  MessageUsage,
  ServerToolInput,
  ServerToolKind,
  StopDetails,
  StopReason,
  TextCitation,
  WebFetchResult,
  WebFetchToolResultError,
  WebSearchResult,
  WebSearchToolResultError,
} from './types.js'

/**
 * 中性内部流式事件契约（Phase 2）。
 * 上层 reply.ts / store.ts 只消费 ChatEvent，不再直接感知 Anthropic 的
 * content_block_start / message_delta / deepseek_web_search 协议形状。
 */
export type ChatEvent =
  | { type: 'start'; id: string; model: string; usage?: MessageUsage }
  | { type: 'text_start'; index: number; text: string; citations?: TextCitation[] }
  | { type: 'text_delta'; index: number; delta: string }
  | { type: 'thinking_start'; index: number; thinking: string; signature?: string }
  | { type: 'thinking_delta'; index: number; delta: string }
  | { type: 'signature_delta'; index: number; signature: string }
  | { type: 'citation'; index: number; citation: TextCitation }
  | {
      type: 'search_use'
      index: number
      id: string
      kind: ServerToolKind
      input: ServerToolInput
    }
  | {
      type: 'search_result'
      index: number
      toolUseId: string
      kind: 'search' | 'deep_search' | 'image_search' | 'deep_image_search'
      results: (WebSearchResult | WebSearchToolResultError)[]
    }
  | {
      type: 'fetch_result'
      index: number
      toolUseId: string
      kind: 'read_link' | 'deep_search'
      content: WebFetchResult | WebFetchToolResultError
      signature?: string
    }
  | { type: 'client_tool_use'; index: number; id: string; name: string }
  | { type: 'block_stop'; index: number }
  | {
      type: 'stop'
      reason: StopReason
      details?: StopDetails
      title?: string
      usage?: MessageUsage
    }
  | { type: 'done' }
  | { type: 'ping' }

/** 旧 Anthropic 形状事件 → 中性 ChatEvent */
export const legacyEventToChatEvent = (event: MessageStreamEvent): ChatEvent => {
  switch (event.type) {
    case 'message_start':
      return {
        type: 'start',
        id: event.message.id,
        model: event.message.model,
        ...(event.message.usage ? { usage: event.message.usage } : {}),
      }
    case 'content_block_start': {
      const block = event.content_block
      switch (block.type) {
        case 'text':
          return {
            type: 'text_start',
            index: event.index,
            text: block.text,
            ...(block.citations ? { citations: block.citations } : {}),
          }
        case 'thinking':
          return {
            type: 'thinking_start',
            index: event.index,
            thinking: block.thinking,
            ...(block.signature ? { signature: block.signature } : {}),
          }
        case 'server_tool_use':
          return {
            type: 'search_use',
            index: event.index,
            id: block.id,
            kind: block.kind,
            input: block.input,
          }
        case 'web_search_tool_result':
          return {
            type: 'search_result',
            index: event.index,
            toolUseId: block.tool_use_id,
            kind: block.kind,
            results: block.content,
          }
        case 'web_fetch_tool_result':
          return {
            type: 'fetch_result',
            index: event.index,
            toolUseId: block.tool_use_id,
            kind: block.kind,
            content: block.content,
            ...(block.signature !== undefined ? { signature: block.signature } : {}),
          }
        case 'tool_use':
          return {
            type: 'client_tool_use',
            index: event.index,
            id: block.id,
            name: block.name,
          }
        default:
          return { type: 'ping' }
      }
    }
    case 'content_block_delta': {
      const { delta, index } = event
      switch (delta.type) {
        case 'text_delta':
          return { type: 'text_delta', index, delta: delta.text }
        case 'thinking_delta':
          return { type: 'thinking_delta', index, delta: delta.thinking }
        case 'signature_delta':
          return { type: 'signature_delta', index, signature: delta.signature }
        case 'citations_delta':
          return { type: 'citation', index, citation: delta.citation }
        case 'input_json_delta':
        default:
          return { type: 'ping' }
      }
    }
    case 'content_block_stop':
      return { type: 'block_stop', index: event.index }
    case 'message_delta':
      return {
        type: 'stop',
        reason: event.delta.stop_reason,
        ...(event.delta.stop_details ? { details: event.delta.stop_details } : {}),
        ...(event.delta.title !== undefined ? { title: event.delta.title } : {}),
        ...(event.usage ? { usage: event.usage } : {}),
      }
    case 'message_stop':
      return { type: 'done' }
    case 'ping':
      return { type: 'ping' }
  }
}

/** 中性 ChatEvent → 旧 Anthropic 形状事件（过渡期兼容用） */
export const chatEventToLegacyEvent = (event: ChatEvent): MessageStreamEvent => {
  switch (event.type) {
    case 'start':
      return {
        type: 'message_start',
        message: {
          id: event.id,
          model: event.model,
          ...(event.usage ? { usage: event.usage } : {}),
        },
      }
    case 'text_start':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'text',
          text: event.text,
          ...(event.citations ? { citations: event.citations } : {}),
        },
      }
    case 'text_delta':
      return {
        type: 'content_block_delta',
        index: event.index,
        delta: { type: 'text_delta', text: event.delta },
      }
    case 'thinking_start':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'thinking',
          thinking: event.thinking,
          signature: event.signature ?? '',
        },
      }
    case 'thinking_delta':
      return {
        type: 'content_block_delta',
        index: event.index,
        delta: { type: 'thinking_delta', thinking: event.delta },
      }
    case 'signature_delta':
      return {
        type: 'content_block_delta',
        index: event.index,
        delta: { type: 'signature_delta', signature: event.signature },
      }
    case 'citation':
      return {
        type: 'content_block_delta',
        index: event.index,
        delta: { type: 'citations_delta', citation: event.citation },
      }
    case 'search_use':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'server_tool_use',
          id: event.id,
          name: event.kind === 'read_link' ? 'deepseek_read_url' : 'deepseek_web_search',
          input: event.input,
          caller: { type: 'direct' },
          kind: event.kind,
        },
      }
    case 'search_result':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'web_search_tool_result',
          tool_use_id: event.toolUseId,
          kind: event.kind,
          content: event.results,
        },
      }
    case 'fetch_result':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'web_fetch_tool_result',
          tool_use_id: event.toolUseId,
          kind: event.kind,
          content: event.content,
          ...(event.signature !== undefined ? { signature: event.signature } : {}),
        },
      }
    case 'client_tool_use':
      return {
        type: 'content_block_start',
        index: event.index,
        content_block: {
          type: 'tool_use',
          id: event.id,
          name: event.name,
          input: {},
        },
      }
    case 'block_stop':
      return { type: 'content_block_stop', index: event.index }
    case 'stop':
      return {
        type: 'message_delta',
        delta: {
          stop_reason: event.reason,
          stop_sequence: null,
          ...(event.details ? { stop_details: event.details } : {}),
          ...(event.title !== undefined ? { title: event.title } : {}),
        },
        ...(event.usage ? { usage: event.usage } : {}),
      }
    case 'done':
      return { type: 'message_stop' }
    case 'ping':
      return { type: 'ping' }
  }
}
