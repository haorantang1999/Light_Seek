import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getProvider } from '../src/config/providers.js'
import { buildAnthropicWireBody } from '../src/services/api/adapters/anthropic.js'
import {
  chatEventToLegacyEvent,
  legacyEventToChatEvent,
  type ChatEvent,
} from '../src/services/api/events.js'
import type { MessageStreamEvent } from '../src/services/api/types.js'
import { applyChatEvent, applyEvent } from '../src/services/chat/reply.js'
import type { AssistantMessage } from '../src/services/chat/types.js'

const makeReply = (): AssistantMessage => ({
  id: 'a1',
  role: 'assistant',
  createdAt: 1,
  parentId: 'u1',
  selectedChildId: null,
  status: 'streaming',
  blocks: [],
  model: 'deepseek-flash',
  thinking: true,
  search: true,
})

describe('Phase 2: neutral ChatEvent & legacy translator', () => {
  it('round-trips legacy MessageStreamEvent <-> ChatEvent cleanly', () => {
    const samples: MessageStreamEvent[] = [
      { type: 'message_start', message: { id: 'm1', model: 'deepseek-flash' } },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '', signature: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'reasoning' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'sig-1' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: {
          type: 'server_tool_use',
          id: 'srv_1',
          name: 'deepseek_web_search',
          input: { action: 'search', queries: ['light seek'] },
          caller: { type: 'direct' },
          kind: 'search',
        },
      },
      {
        type: 'content_block_start',
        index: 2,
        content_block: {
          type: 'web_search_tool_result',
          tool_use_id: 'srv_1',
          kind: 'search',
          content: [],
        },
      },
      { type: 'content_block_start', index: 3, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 3, delta: { type: 'text_delta', text: 'hello' } },
      { type: 'content_block_stop', index: 3 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null, title: '测试标题' },
      },
      { type: 'message_stop' },
    ]

    for (const legacy of samples) {
      const neutral = legacyEventToChatEvent(legacy)
      const back = chatEventToLegacyEvent(neutral)
      assert.deepEqual(back, legacy)
    }
  })

  it('applyChatEvent produces identical reply state as legacy applyEvent', () => {
    const events: ChatEvent[] = [
      { type: 'start', id: 'm1', model: 'deepseek-flash' },
      { type: 'thinking_start', index: 0, thinking: '' },
      { type: 'thinking_delta', index: 0, delta: 'step 1' },
      { type: 'signature_delta', index: 0, signature: 'sig-abc' },
      { type: 'block_stop', index: 0 },
      {
        type: 'search_use',
        index: 1,
        id: 'srv_1',
        kind: 'search',
        input: { action: 'search', queries: ['q1'] },
      },
      { type: 'search_result', index: 2, toolUseId: 'srv_1', kind: 'search', results: [] },
      { type: 'text_start', index: 3, text: '' },
      { type: 'text_delta', index: 3, delta: 'final answer' },
      { type: 'block_stop', index: 3 },
      { type: 'stop', reason: 'end_turn', title: 'Neutral Title' },
      { type: 'done' },
    ]

    const idxNeutral = new Map<number, number>()
    let replyNeutral = makeReply()
    for (const ev of events) {
      replyNeutral = applyChatEvent(replyNeutral, ev, 500, idxNeutral)
    }

    const idxLegacy = new Map<number, number>()
    let replyLegacy = makeReply()
    for (const ev of events) {
      replyLegacy = applyEvent(replyLegacy, chatEventToLegacyEvent(ev), 500, idxLegacy)
    }

    assert.deepEqual(replyNeutral, replyLegacy)
    assert.equal(replyNeutral.blocks.length, 4)
    assert.equal(replyNeutral.stopReason, 'end_turn')
  })

  it('synthesizes DeepSeek safety_check and tools inside adapter when omitted by neutral callers', () => {
    const deepseek = getProvider('deepseek')
    const wireWithSearch = buildAnthropicWireBody(deepseek, {
      model: 'deepseek-flash',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      thinking: { type: 'enabled' },
      search: true,
    })
    assert.deepEqual(wireWithSearch.safety_check, { level: 'high' })
    assert.deepEqual(wireWithSearch.tools, [
      { type: 'deepseek_read_url', name: 'deepseek_read_url' },
      { type: 'deepseek_web_search', name: 'deepseek_web_search' },
    ])

    const wireNoSearch = buildAnthropicWireBody(deepseek, {
      model: 'deepseek-flash',
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      thinking: { type: 'disabled' },
      search: false,
    })
    assert.deepEqual(wireNoSearch.tools, [
      { type: 'deepseek_read_url', name: 'deepseek_read_url' },
    ])
  })
})
