import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getModelSpec, getProvider } from '../src/config/providers.js'
import { modelSupportsVision, useSettings } from '../src/services/settings.js'
import '../src/services/api/client.js'
import {
  buildAnthropicWireBody,
  buildOpenAIBody,
  buildRequestContext,
  createAdapterForProvider,
  createAnthropicAdapter,
  createOpenCodeGoAdapter,
  getAdapter,
  localMessageFor,
  parseOpenCodeModels,
} from '../src/services/api/adapters/index.js'
import type { CreateMessageRequest, MessageStreamEvent } from '../src/services/api/types.js'

const makeReq = (overrides: Partial<CreateMessageRequest> = {}): CreateMessageRequest => ({
  model: 'deepseek-flash',
  system: 'You are helpful.',
  messages: [
    { role: 'latest_reminder', content: 'Today is 2026-12-15' },
    { role: 'user', content: 'hello' },
  ],
  thinking: { type: 'enabled' },
  tools: [{ type: 'deepseek_web_search', name: 'deepseek_web_search' }],
  search: true,
  safety_check: { level: 'high' },
  title: { enabled: true },
  effort: 'high',
  ...overrides,
})

const sseResponse = (chunks: string[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  )

describe('Phase 1: Anthropic wire body & 5-provider regression', () => {
  it('preserves DeepSeek extensions on deepseek-flash and strips tools/title on deepseek-v4-pro', () => {
    const deepseek = getProvider('deepseek')
    const flashWire = buildAnthropicWireBody(deepseek, makeReq({ model: 'deepseek-flash' }))
    assert.deepEqual(flashWire.safety_check, { level: 'high' })
    assert.ok(Array.isArray(flashWire.tools))
    assert.deepEqual(flashWire.title, { enabled: true })
    assert.deepEqual(flashWire.thinking, { type: 'enabled' })
    assert.deepEqual(flashWire.output_config, { effort: 'high' })
    assert.equal((flashWire.messages as unknown[]).length, 2)

    const proWire = buildAnthropicWireBody(deepseek, makeReq({ model: 'deepseek-v4-pro' }))
    assert.equal(proWire.tools, undefined)
    assert.equal(proWire.title, undefined)
  })

  it('handles MiniMax forced thinking, latest_reminder folding, and web_search_20250305', () => {
    const minimax = getProvider('minimax')
    const m4Wire = buildAnthropicWireBody(
      minimax,
      makeReq({ model: 'MiniMax-M4', thinking: { type: 'disabled' }, search: true })
    )
    assert.equal(m4Wire.thinking, undefined)
    assert.equal(m4Wire.safety_check, undefined)
    assert.equal(m4Wire.title, undefined)
    assert.match(String(m4Wire.system), /Today is 2026-12-15/)
    assert.equal((m4Wire.messages as unknown[]).length, 1)
    assert.deepEqual(m4Wire.tools, [
      { type: 'web_search_20250305', name: 'web_search', max_uses: 20 },
    ])

    const m3Wire = buildAnthropicWireBody(
      minimax,
      makeReq({ model: 'MiniMax-M3', thinking: { type: 'disabled' }, search: false })
    )
    assert.deepEqual(m3Wire.thinking, { type: 'disabled' })
    assert.equal(m3Wire.tools, undefined)
  })

  it('uses reasoning_effort for GLM and omits empty system for swarm members', () => {
    const glm = getProvider('glm')
    const wire = buildAnthropicWireBody(
      glm,
      makeReq({
        model: 'glm-5.4',
        system: '',
        messages: [{ role: 'user', content: 'hi' }],
        effort: 'medium',
      })
    )
    assert.equal(wire.system, undefined)
    assert.equal(wire.thinking, undefined)
    assert.equal(wire.reasoning_effort, 'high')
    assert.equal(wire.output_config, undefined)
  })
})

describe('Phase 1: OpenAI-compatible wire body (Qwen & standard)', () => {
  it('sets enable_thinking: false and omits thinking_budget when Qwen thinking is disabled', () => {
    const qwen = getProvider('qwen')
    const wire = buildOpenAIBody(
      qwen,
      makeReq({ model: 'qwen4-max', thinking: { type: 'disabled' }, search: false }),
      true
    )
    assert.equal(wire.enable_thinking, false)
    assert.equal(wire.thinking_budget, undefined)
    assert.equal(wire.enable_search, undefined)
  })

  it('sets enable_thinking: true, thinking_budget, and enable_search on Qwen3+ models', () => {
    const qwen = getProvider('qwen')
    const wire = buildOpenAIBody(
      qwen,
      makeReq({ model: 'qwen4-max', thinking: { type: 'enabled' }, effort: 'high', search: true }),
      true
    )
    assert.equal(wire.enable_thinking, true)
    assert.equal(wire.thinking_budget, 8192)
    assert.equal(wire.enable_search, true)
  })

  it('omits Qwen thinking params on older/third-party models and omits search on omni', () => {
    const qwen = getProvider('qwen')
    const oldWire = buildOpenAIBody(
      qwen,
      makeReq({ model: 'qwen2.5-72b', thinking: { type: 'enabled' }, search: false }),
      true
    )
    assert.equal(oldWire.enable_thinking, undefined)
    assert.equal(oldWire.thinking_budget, undefined)

    const omniWire = buildOpenAIBody(
      qwen,
      makeReq({ model: 'qwen-omni-turbo', search: true }),
      true
    )
    assert.equal(omniWire.enable_search, undefined)
  })
})

describe('Phase 1: OpenCode Go adapter, header isolation & model filtering', () => {
  it('never leaks x-opencode-session or custom User-Agent to non-Go providers', () => {
    for (const id of ['deepseek', 'minimax', 'kimi', 'qwen', 'glm']) {
      const adapter = getAdapter(id)
      assert.notEqual(adapter.requiresSession, true)
      const ctx = buildRequestContext({
        providerId: id,
        modelId: getProvider(id).defaultModel,
        apiKey: 'sk-test',
        sessionId: 'session-123',
        purpose: 'chat',
      })
      assert.equal(ctx.sessionId, '')
      const headers = adapter.buildHeaders?.(ctx) ?? {}
      assert.equal(headers['x-opencode-session'], undefined)
      assert.equal(headers['User-Agent'], undefined)
    }
  })

  it('sends Bearer, User-Agent, and stable x-opencode-session only for OpenCode Go', () => {
    const adapter = getAdapter('opencode-go')
    assert.equal(adapter.channel, 'rust')
    assert.equal(adapter.auth, 'bearer')
    assert.equal(adapter.requiresSession, true)

    const ctx1 = buildRequestContext({
      providerId: 'opencode-go',
      modelId: 'kimi-k2.5',
      apiKey: 'oc_sk_test',
      sessionId: 'sess-alpha',
      purpose: 'chat',
    })
    const headers1 = adapter.buildHeaders?.(ctx1) ?? {}
    assert.equal(headers1.Authorization, 'Bearer oc_sk_test')
    assert.equal(headers1['x-opencode-session'], 'sess-alpha')
    assert.match(headers1['User-Agent'], /^LightSeek\//)
    assert.equal(headers1['anthropic-version'], '2023-06-01')

    const ctx2 = buildRequestContext({
      providerId: 'opencode-go',
      modelId: 'kimi-k2.5',
      apiKey: 'oc_sk_test',
      sessionId: 'sess-beta',
      purpose: 'chat',
    })
    assert.notEqual(
      adapter.buildHeaders?.(ctx1)?.['x-opencode-session'],
      adapter.buildHeaders?.(ctx2)?.['x-opencode-session']
    )

    const usageCtx = buildRequestContext({
      providerId: 'opencode-go',
      modelId: 'kimi-k2.5',
      apiKey: 'oc_sk_test',
      purpose: 'usage',
    })
    assert.equal(usageCtx.sessionId, '')
  })

  it('filters OpenCode Go /v1/models by type === chat and excludes free/decision/embedding', () => {
    const models = parseOpenCodeModels({
      data: [
        {
          id: 'kimi-k2.5',
          name: 'Kimi K2.5',
          type: 'chat',
          recommended_api: 'anthropic',
          limit: { context: 256000, output: 16384 },
          modalities: { input: ['text', 'image'] },
          go: { monthly_usage: 50 },
        },
        {
          id: 'glm-5',
          type: 'chat',
          recommended_api: 'openai',
          capabilities: { reasoning: 'forced' },
        },
        { id: 'router-v1', type: 'decision' },
        { id: 'text-embed-1', type: 'embedding' },
        { id: 'qwen-free:free', type: 'chat', free: true },
        { id: 'contrib-chat', type: 'chat', tier: 'free' },
        { id: 'not-in-go', type: 'chat', go: false },
      ],
    })
    assert.deepEqual(
      models.map((m) => m.id),
      ['kimi-k2.5', 'glm-5']
    )
    assert.equal(models[0].recommendedApi, 'anthropic')
    assert.equal(models[0].context, 256000)
    assert.deepEqual(models[0].inputModalities, ['text', 'image'])
    assert.equal(models[0].quota?.monthly, 50)
    assert.equal(models[1].recommendedApi, 'openai')
    assert.equal(models[1].thinking, 'forced')
  })

  it('normalizes MIME modalities (image/jpeg, application/pdf) and chat-completions routing', () => {
    const models = parseOpenCodeModels({
      data: [
        {
          id: 'deepseek-v4.1-flash',
          type: 'chat',
          recommended_api: 'chat-completions',
          modalities: { input: ['text', 'image/jpeg', 'image/png'] },
        },
        {
          id: 'deepseek-v4-pro',
          type: 'chat',
          recommended_api: 'chat-completions',
          modalities: { input: ['text'] },
        },
        {
          id: 'claude-haiku-5-5',
          type: 'chat',
          recommended_api: 'messages',
          modalities: { input: ['text', 'image/png', 'application/pdf'] },
        },
      ],
    })
    assert.equal(models[0].recommendedApi, 'openai')
    assert.deepEqual(models[0].inputModalities, ['text', 'image'])
    assert.equal(models[1].recommendedApi, 'openai')
    assert.deepEqual(models[1].inputModalities, ['text'])
    assert.equal(models[2].recommendedApi, 'anthropic')
    assert.deepEqual(models[2].inputModalities, ['text', 'image', 'pdf'])
  })

  it('blocks non-vision preset and fetched models locally via modelSupportsVision', () => {
    assert.equal(modelSupportsVision('deepseek-flash', 'deepseek'), true)
    assert.equal(modelSupportsVision('deepseek-v4-pro', 'deepseek'), false)
    assert.equal(modelSupportsVision('glm-5.4', 'glm'), true)
    assert.equal(modelSupportsVision('glm-5.3', 'glm'), false)
    assert.equal(modelSupportsVision('glm-5.2', 'glm'), false)
    assert.equal(modelSupportsVision('MiniMax-M4', 'minimax'), true)
    assert.equal(modelSupportsVision('kimi-k3.1-pro', 'kimi'), true)
    assert.equal(modelSupportsVision('qwen4-max', 'qwen'), true)

    const prevFetched = useSettings.getState().fetchedModels
    try {
      useSettings.setState({
        fetchedModels: {
          ...prevFetched,
          'opencode-go': [
            { id: 'text-only-go', inputModalities: ['text'] },
            { id: 'vision-go', inputModalities: ['text', 'image'] },
          ],
        },
      })
      assert.equal(modelSupportsVision('text-only-go', 'opencode-go'), false)
      assert.equal(modelSupportsVision('vision-go', 'opencode-go'), true)
    } finally {
      useSettings.setState({ fetchedModels: prevFetched })
    }
  })

  it('routes OpenCode Go streaming over Anthropic and OpenAI endpoints with mock fetch', async () => {
    const captured: Array<{ url: string; headers: Record<string, string> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      captured.push({ url, headers })
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'go-anthropic-model', type: 'chat', recommended_api: 'anthropic' },
              { id: 'go-openai-model', type: 'chat', recommended_api: 'openai' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/v1/usage')) {
        return new Response(JSON.stringify({ used: 12.5, limit: 50 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.endsWith('/openai/v1/chat/completions')) {
        return sseResponse([
          'data: {"id":"cmpl_1","model":"go-openai-model","choices":[{"delta":{"content":"hi from openai"}}]}\n\n',
          'data: {"id":"cmpl_1","model":"go-openai-model","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ])
      }
      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","model":"go-anthropic-model"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hi from anthropic"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ])
    }

    const goProvider = getProvider('opencode-go')
    const adapter = createOpenCodeGoAdapter(goProvider, { fetcher: mockFetch })
    const fetched = await adapter.listModels!({ apiKey: 'oc_sk_1' })
    assert.equal(fetched.length, 2)

    const ac = new AbortController()
    const anthropicEvents: MessageStreamEvent[] = []
    for await (const ev of adapter.stream(
      {
        providerId: 'opencode-go',
        modelId: 'go-anthropic-model',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-1',
        userAgent: 'LightSeek/0.1.4',
        appVersion: '0.1.4',
        purpose: 'chat',
      },
      makeReq({ model: 'go-anthropic-model' }),
      ac.signal
    )) {
      anthropicEvents.push(ev)
    }
    assert.equal(anthropicEvents.at(-1)?.type, 'message_stop')

    const openaiEvents: MessageStreamEvent[] = []
    for await (const ev of adapter.stream(
      {
        providerId: 'opencode-go',
        modelId: 'go-openai-model',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-1',
        userAgent: 'LightSeek/0.1.4',
        appVersion: '0.1.4',
        purpose: 'chat',
      },
      makeReq({ model: 'go-openai-model' }),
      ac.signal
    )) {
      openaiEvents.push(ev)
    }
    assert.equal(openaiEvents.at(-1)?.type, 'message_stop')

    const usage = await adapter.readUsage!({
      providerId: 'opencode-go',
      modelId: 'go-anthropic-model',
      apiKey: 'oc_sk_1',
      sessionId: '',
      userAgent: 'LightSeek/0.1.4',
      appVersion: '0.1.4',
      purpose: 'usage',
    })
    assert.equal(usage.used, 12.5)
    assert.equal(usage.limit, 50)

    assert.equal(captured[1].url, 'https://opencode.ai/inference/go/anthropic/v1/messages')
    assert.equal(captured[1].headers['x-opencode-session'], 'sess-1')
    assert.equal(captured[2].url, 'https://opencode.ai/inference/go/openai/v1/chat/completions')
    assert.equal(captured[2].headers['x-opencode-session'], 'sess-1')
    assert.equal(captured[3].url, 'https://opencode.ai/inference/go/v1/usage')
    assert.equal(captured[3].headers['x-opencode-session'], undefined)
  })

  it('localizes OpenCode Go errors (MissingSessionID, EntitlementError, quota)', () => {
    assert.equal(localMessageFor('MissingSessionID: x-opencode-session required', 400)?.key, 'replyGoMissingSession')
    assert.equal(localMessageFor('EntitlementError: model not included in plan', 403)?.key, 'replyGoEntitlementError')
    assert.equal(localMessageFor('Monthly usage limit exceeded', 429)?.key, 'replyGoQuotaExceeded')
    assert.equal(localMessageFor('product is not activated', 403)?.key, 'replyModelNotActivated')
  })

  it('supports OpenAI protocol + Rust channel via createAdapterForProvider', () => {
    const custom = createAdapterForProvider({
      ...getProvider('qwen'),
      id: 'custom-openai-rust',
      channel: 'rust',
    })
    assert.equal(custom.channel, 'rust')
  })

  it('preserves persisted OpenCode Go recommendedApi across reloads via getSavedModel', () => {
    const goProvider = getProvider('opencode-go')
    const adapter = createOpenCodeGoAdapter(goProvider, {
      getSavedModel: (id) =>
        id === 'persisted-openai-model'
          ? { id, label: 'Persisted OpenAI', recommendedApi: 'openai', thinking: 'forced' }
          : undefined,
    })
    const spec = adapter.resolveModel!('persisted-openai-model')
    assert.equal(spec.recommendedApi, 'openai')
    assert.equal(spec.thinking, 'forced')
    assert.equal(spec.label, 'Persisted OpenAI')
  })

  it('assembles Anthropic web_search input_json_delta and single-object search errors', async () => {
    const minimax = getProvider('minimax')
    const mockFetch: typeof fetch = async () =>
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s1","model":"MiniMax-M4"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"server_tool_use","id":"srvtoolu_99","name":"web_search","input":{}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"query\\":\\""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"handcraft-llm-kernels\\"}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"web_search_tool_result","tool_use_id":"srvtoolu_99","content":{"type":"web_search_tool_result_error","error_code":"unavailable"}}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ])
    const adapter = createAnthropicAdapter(minimax, { fetcher: mockFetch })
    const ac = new AbortController()
    const events: MessageStreamEvent[] = []
    for await (const ev of adapter.stream(
      {
        providerId: 'minimax',
        modelId: 'MiniMax-M4',
        apiKey: 'sk-mm',
        sessionId: '',
        userAgent: 'LightSeek/0.1.5',
        appVersion: '0.1.5',
      },
      makeReq({ model: 'MiniMax-M4', search: true }),
      ac.signal
    )) {
      events.push(ev)
    }
    const searchStart = events.find(
      (e) => e.type === 'content_block_start' && e.content_block.type === 'server_tool_use'
    )
    assert.ok(searchStart && searchStart.type === 'content_block_start')
    if (searchStart.content_block.type === 'server_tool_use') {
      assert.deepEqual(searchStart.content_block.input, {
        action: 'search',
        query: 'handcraft-llm-kernels',
        queries: ['handcraft-llm-kernels'],
      })
    }
    const searchResult = events.find(
      (e) => e.type === 'content_block_start' && e.content_block.type === 'web_search_tool_result'
    )
    assert.ok(searchResult && searchResult.type === 'content_block_start')
    if (searchResult.content_block.type === 'web_search_tool_result') {
      assert.equal(searchResult.content_block.content.length, 1)
      assert.equal(searchResult.content_block.content[0].type, 'web_search_tool_result_error')
    }
  })

  it('unifies ModelSpec from fetched metadata and resolves via client.ts facade savedModelResolver', () => {
    const spec = getModelSpec('opencode-go', 'fetched-openai-m', {
      id: 'fetched-openai-m',
      label: 'Fetched OpenAI Model',
      recommendedApi: 'openai',
      thinking: 'forced',
    })
    assert.equal(spec.recommendedApi, 'openai')
    assert.equal(spec.thinking, 'forced')
    assert.equal(spec.label, 'Fetched OpenAI Model')
    assert.equal(spec.inputModalities.includes('pdf'), false)

    const prevFetched = useSettings.getState().fetchedModels
    try {
      useSettings.setState({
        fetchedModels: {
          ...prevFetched,
          'opencode-go': [
            { id: 'go-reloaded-openai', label: 'Reloaded Go', recommendedApi: 'openai' },
          ],
        },
      })
      const resolved = getAdapter('opencode-go').resolveModel!('go-reloaded-openai')
      assert.equal(resolved.recommendedApi, 'openai')
      assert.equal(resolved.label, 'Reloaded Go')
    } finally {
      useSettings.setState({ fetchedModels: prevFetched })
    }
  })
})
