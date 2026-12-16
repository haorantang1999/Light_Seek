import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_PROVIDER,
  DEFAULT_PROVIDER_ID,
  PROVIDERS,
  getProvider,
  isChatModel,
  modelSupportsSearch,
  modelSupportsServerTools,
  modelThinkingMode,
  supportsQwenSearch,
  supportsQwenThinkingControl,
} from '../src/config/providers.js'
import { readMessageEvent } from '../src/services/api/parseEvent.js'
import { applyEvent, toRequestMessages } from '../src/services/chat/reply.js'
import type { AssistantMessage, UserMessage } from '../src/services/chat/types.js'

describe('Phase 0 baseline: providers & model capabilities', () => {
  it('preserves default provider and all 5 existing providers', () => {
    assert.equal(DEFAULT_PROVIDER_ID, 'deepseek')
    assert.equal(DEFAULT_PROVIDER.id, 'deepseek')
    for (const id of ['deepseek', 'minimax', 'kimi', 'qwen', 'glm']) {
      assert.equal(getProvider(id).id, id)
    }
    assert.ok(PROVIDERS.length >= 5)
  })

  it('filters chat models accurately via isChatModel', () => {
    assert.equal(isChatModel('deepseek-flash'), true)
    assert.equal(isChatModel('qwen-vl-max'), true)
    assert.equal(isChatModel('qwen2.5-omni-7b'), true)
    assert.equal(isChatModel('qwen-mt-plus'), false)
    assert.equal(isChatModel('qwen-mt-uni'), false)
    assert.equal(isChatModel('text-embedding-v3'), false)
    assert.equal(isChatModel('gte-rerank'), false)
    assert.equal(isChatModel('paraformer-asr'), false)
    assert.equal(isChatModel('cosyvoice-tts'), false)
    assert.equal(isChatModel('wanx-image-v2'), false)
  })

  it('resolves modelThinkingMode across all 5 providers', () => {
    assert.equal(modelThinkingMode('deepseek', 'deepseek-flash'), 'toggle')
    assert.equal(modelThinkingMode('minimax', 'MiniMax-M4'), 'forced')
    assert.equal(modelThinkingMode('minimax', 'MiniMax-M3.1-Flash'), 'forced')
    assert.equal(modelThinkingMode('minimax', 'MiniMax-M3'), 'toggle')
    assert.equal(modelThinkingMode('kimi', 'kimi-k3.1-pro'), 'forced')
    assert.equal(modelThinkingMode('glm', 'glm-5.4'), 'forced')
    assert.equal(modelThinkingMode('glm', 'glm-5.3'), 'forced')
    assert.equal(modelThinkingMode('glm', 'glm-5.2'), 'toggle')
    assert.equal(modelThinkingMode('qwen', 'qwen4-max'), 'toggle')
    assert.equal(modelThinkingMode('qwen', 'qwen3.8-flash'), 'toggle')
    assert.equal(modelThinkingMode('qwen', 'qwen2.5-72b'), 'none')
    assert.equal(modelThinkingMode('qwen', 'deepseek-r1'), 'none')
  })

  it('resolves modelSupportsSearch and modelSupportsServerTools', () => {
    assert.equal(modelSupportsServerTools('deepseek', 'deepseek-flash'), true)
    assert.equal(modelSupportsServerTools('deepseek', 'deepseek-v4-pro'), false)
    assert.equal(modelSupportsSearch('deepseek', 'deepseek-flash'), true)
    assert.equal(modelSupportsSearch('deepseek', 'deepseek-v4-pro'), false)
    assert.equal(modelSupportsSearch('minimax', 'MiniMax-M4'), true)
    assert.equal(modelSupportsSearch('qwen', 'qwen4-max'), true)
    assert.equal(modelSupportsSearch('qwen', 'qwen-omni-turbo'), false)
    assert.equal(modelSupportsSearch('qwen', 'qwen-realtime'), false)
    assert.equal(modelSupportsSearch('kimi', 'kimi-k3.1-pro'), false)
    assert.equal(modelSupportsSearch('glm', 'glm-5.4'), false)
    assert.equal(supportsQwenThinkingControl('qwen3.5-plus'), true)
    assert.equal(supportsQwenThinkingControl('qwen2.5-max'), false)
    assert.equal(supportsQwenSearch('qwen4-max'), true)
    assert.equal(supportsQwenSearch('qwen-omni'), false)
  })
})

describe('Phase 0 baseline: parseEvent & reply', () => {
  it('normalizes Anthropic web_search and accepts pause_turn', () => {
    const startEvent = readMessageEvent({
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'server_tool_use',
        id: 'srvtoolu_1',
        name: 'web_search',
        input: { query: 'light seek' },
      },
    })
    assert.ok(startEvent && startEvent.type === 'content_block_start')
    assert.equal(startEvent.content_block.type, 'server_tool_use')
    if (startEvent.content_block.type === 'server_tool_use') {
      assert.equal(startEvent.content_block.name, 'deepseek_web_search')
      assert.equal(startEvent.content_block.kind, 'search')
      assert.deepEqual(startEvent.content_block.input, {
        action: 'search',
        query: 'light seek',
        queries: ['light seek'],
      })
    }

    const resultEvent = readMessageEvent({
      type: 'content_block_start',
      index: 1,
      content_block: {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          {
            type: 'web_search_result',
            url: 'https://example.com',
            title: 'Example',
            content: 'snippet text',
          },
        ],
      },
    })
    assert.ok(resultEvent && resultEvent.type === 'content_block_start')
    assert.equal(resultEvent.content_block.type, 'web_search_tool_result')

    const pauseEvent = readMessageEvent({
      type: 'message_delta',
      delta: { stop_reason: 'pause_turn', stop_sequence: null },
    })
    assert.ok(pauseEvent && pauseEvent.type === 'message_delta')
    assert.equal(pauseEvent.delta.stop_reason, 'pause_turn')
  })

  it('applies streaming events and constructs request messages', () => {
    const baseReply: AssistantMessage = {
      id: 'a1',
      role: 'assistant',
      createdAt: 1,
      parentId: 'u1',
      selectedChildId: null,
      status: 'streaming',
      blocks: [],
      model: 'deepseek-flash',
      thinking: true,
      search: false,
    }
    const blockIndexes = new Map<number, number>()
    let reply = applyEvent(
      baseReply,
      { type: 'message_start', message: { id: 'm1', model: 'deepseek-flash' } },
      10,
      blockIndexes
    )
    reply = applyEvent(
      reply,
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      11,
      blockIndexes
    )
    reply = applyEvent(
      reply,
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } },
      12,
      blockIndexes
    )
    reply = applyEvent(
      reply,
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
      },
      13,
      blockIndexes
    )
    assert.equal(reply.blocks.length, 1)
    assert.equal(reply.blocks[0].type === 'text' ? reply.blocks[0].text : '', 'hello')
    assert.equal(reply.stopReason, 'end_turn')

    const question: UserMessage = {
      id: 'u1',
      role: 'user',
      createdAt: 1,
      parentId: null,
      selectedChildId: 'a1',
      content: 'hi',
      files: [],
    }
    const reqMessages = toRequestMessages([], question)
    assert.deepEqual(reqMessages, [{ role: 'user', content: 'hi' }])
  })

  it('applies mixed thinking, search, citation, and pause_turn events accurately', () => {
    const baseReply: AssistantMessage = {
      id: 'a2',
      role: 'assistant',
      createdAt: 1,
      parentId: 'u1',
      selectedChildId: null,
      status: 'streaming',
      blocks: [],
      model: 'MiniMax-M4',
      thinking: true,
      search: true,
    }
    const idx = new Map<number, number>()
    let reply = applyEvent(
      baseReply,
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
      100,
      idx
    )
    reply = applyEvent(
      reply,
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } },
      110,
      idx
    )
    reply = applyEvent(reply, { type: 'content_block_stop', index: 0 }, 200, idx)
    reply = applyEvent(
      reply,
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      210,
      idx
    )
    reply = applyEvent(
      reply,
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'answer' } },
      220,
      idx
    )
    reply = applyEvent(
      reply,
      {
        type: 'content_block_delta',
        index: 1,
        delta: {
          type: 'citations_delta',
          citation: {
            type: 'web_search_result_location',
            url: 'https://example.com',
            title: 'Ex',
            cited_text: 'answer',
            encrypted_index: '',
          },
        },
      },
      230,
      idx
    )
    reply = applyEvent(
      reply,
      { type: 'message_delta', delta: { stop_reason: 'pause_turn', stop_sequence: null } },
      240,
      idx
    )
    assert.equal(reply.blocks.length, 2)
    assert.equal(reply.blocks[0].type === 'thinking' ? reply.blocks[0].endedAt : undefined, 200)
    assert.equal(reply.blocks[1].type === 'text' ? reply.blocks[1].citations?.length : 0, 1)
    assert.equal(reply.stopReason, 'pause_turn')
  })
})
