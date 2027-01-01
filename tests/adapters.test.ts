import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { getModelSpec, getProvider } from '../src/config/providers.js'
import {
  defaultModelFor,
  modelOptions,
  modelSupportsVision,
  setFetchedModels,
  useSettings,
} from '../src/services/settings.js'
import { completeOnce } from '../src/services/api/client.js'
import {
  buildAnthropicWireBody,
  buildGeminiBody,
  buildOpenAIBody,
  buildOpenAIResponsesBody,
  buildOpenCodeAnthropicBody,
  buildRequestContext,
  createAdapterForProvider,
  createAnthropicAdapter,
  createOpenCodeGoAdapter,
  getAdapter,
  localMessageFor,
  parseOpenCodeModels,
  type RequestContext,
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

describe('Chat Completions presets over Rust HTTP', () => {
  for (const [id, url, models] of [
    [
      'cheaper-inference',
      'https://api.cheaperinference.com/v1/chat/completions',
      ['claude-haiku-4.5', 'gpt-5.4-mini'],
    ],
    [
      'freeai',
      'https://www.freeai.com/api/v1/chat/completions',
      ['auto/chat:free', 'auto/coding:free', 'auto/reasoning:free'],
    ],
  ] as const) {
    it(`verifies and streams ${id} with a dedicated bearer key and unmodified model IDs`, async () => {
      const provider = getProvider(id)
      const apiKey = `fixture-${id}`
      const signal = new AbortController().signal
      const requests: Record<string, unknown>[] = []
      const adapter = createAdapterForProvider(provider, async (target, init) => {
        assert.equal(target, url)
        assert.equal(init?.method, 'POST')
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('authorization'), `Bearer ${apiKey}`)
        assert.equal(headers.has('x-api-key'), false)
        assert.equal(headers.has('x-opencode-session'), false)
        const body = JSON.parse(String(init?.body))
        requests.push(body)
        return body.stream
          ? sseResponse(['data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n'])
          : Response.json({})
      })
      assert.equal(adapter.channel, 'rust')
      assert.equal(provider.defaultModel, models[0])
      assert.deepEqual(adapter.models.map((m) => m.id), models)
      await adapter.verify(buildRequestContext({ providerId: id, apiKey, modelId: '' }), signal)
      assert.equal(requests[0].model, models[0])
      assert.equal(requests[0].max_tokens, 1)
      for (const model of models) {
        const ctx = buildRequestContext({ providerId: id, apiKey, modelId: model })
        const events = await Array.fromAsync(adapter.stream(ctx, makeReq({ model }), signal))
        assert.equal(events.at(-1)?.type, 'message_stop')
        assert.equal(requests.at(-1)?.model, model)
        assert.equal(requests.at(-1)?.stream, true)
        assert.equal(requests.at(-1)?.enable_thinking, undefined)
        assert.equal(requests.at(-1)?.enable_search, undefined)
      }
      assert.equal(requests.length, models.length + 1)
    })
  }

  it('uses only the requested provider’s saved key for one-shot calls', async (t) => {
    const previous = useSettings.getState()
    t.after(() => useSettings.setState(previous))
    useSettings.setState({
      providerId: 'deepseek',
      apiKey: 'active',
      apiKeys: { deepseek: 'active', freeai: 'saved' },
    })
    const signal = new AbortController().signal
    const freeai = getAdapter('freeai')
    t.mock.method(freeai, 'completeOnce', async (ctx: RequestContext) => {
      assert.equal(ctx.apiKey, 'saved')
      assert.equal(ctx.modelId, 'auto/chat:free')
      return { text: 'OK' }
    })
    assert.equal(await completeOnce('', 'Hi', signal, 'low', { providerId: 'freeai' }), 'OK')
    const other = t.mock.method(getAdapter('cheaper-inference'), 'completeOnce', async () => {
      assert.fail('provider without a key must not receive the prompt')
    })
    await assert.rejects(completeOnce('', 'Hi', signal, 'low', { providerId: 'cheaper-inference' }), {
      status: 401,
    })
    assert.equal(other.mock.callCount(), 0)
  })

  it('localizes insufficient inference scope separately from an invalid key', () => {
    assert.equal(
      localMessageFor('The API key lacks the scope this endpoint requires', 403)?.key,
      'replyApiKeyScope'
    )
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
    assert.equal(
      localMessageFor(
        "Model kimi-k2.5 isn't included in OpenCode Go. See the models it includes at https://opencode.ai/console/go.",
        400
      )?.key,
      'replyGoEntitlementError'
    )
    assert.equal(localMessageFor('Monthly usage limit exceeded', 429)?.key, 'replyGoQuotaExceeded')
    assert.equal(localMessageFor('product is not activated', 403)?.key, 'replyModelNotActivated')
  })

  it('has no hardcoded stale presets for OpenCode Go and verifies key via /v1/usage without model dependency', async () => {
    const goProvider = getProvider('opencode-go')
    assert.deepEqual(goProvider.models, [])
    assert.equal(goProvider.defaultModel, '')

    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = []
    const okUsageFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: (init?.headers ?? {}) as Record<string, string>,
      })
      if (String(input).endsWith('/v1/usage')) {
        return new Response(JSON.stringify({ rolling: { used: 0 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected call: ${String(input)}`)
    }

    const adapter = createOpenCodeGoAdapter(goProvider, { fetcher: okUsageFetch })
    await adapter.verify(
      buildRequestContext({
        providerId: 'opencode-go',
        modelId: '',
        apiKey: 'oc_sk_valid',
        purpose: 'verify',
      })
    )
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://opencode.ai/inference/go/v1/usage')
    assert.equal(calls[0].method, 'GET')
    assert.equal(calls[0].headers.Authorization, 'Bearer oc_sk_valid')
    assert.equal(calls[0].headers['x-opencode-session'], undefined)
  })

  it('fails immediately on 401 and falls back to live /v1/models when /v1/usage returns 403', async () => {
    const goProvider = getProvider('opencode-go')

    // 401 from /v1/usage must fail immediately without probing /v1/models
    const unauthCalls: string[] = []
    const unauthAdapter = createOpenCodeGoAdapter(goProvider, {
      fetcher: async (input) => {
        unauthCalls.push(String(input))
        return new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })
    await assert.rejects(
      () =>
        unauthAdapter.verify(
          buildRequestContext({
            providerId: 'opencode-go',
            modelId: '',
            apiKey: 'oc_sk_bad',
            purpose: 'verify',
          })
        ),
      (err: unknown) => err instanceof Error && 'status' in err && (err as { status?: number }).status === 401
    )
    assert.deepEqual(unauthCalls, ['https://opencode.ai/inference/go/v1/usage'])

    // 403 from /v1/usage (restricted key lacking Usage:Read) falls back to live /v1/models + real endpoint
    const fallbackCalls: Array<{ url: string; body?: Record<string, unknown>; headers: Record<string, string> }> = []
    const fallbackAdapter = createOpenCodeGoAdapter(goProvider, {
      fetcher: async (input, init) => {
        const url = String(input)
        const headers = (init?.headers ?? {}) as Record<string, string>
        const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
        fallbackCalls.push({ url, body, headers })
        if (url.endsWith('/v1/usage')) {
          return new Response(JSON.stringify({ error: { message: 'Missing Usage:Read scope' } }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        if (url.endsWith('/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'deepseek-v4.1-flash',
                  name: 'DeepSeek V4.1 Flash 1214',
                  type: 'chat',
                  recommended_api: 'chat-completions',
                  api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
                  go: { monthly_usage: { go: 100 }, featured: true },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        if (url.endsWith('/openai/v1/chat/completions')) {
          return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        throw new Error(`unexpected url: ${url}`)
      },
    })
    await fallbackAdapter.verify(
      buildRequestContext({
        providerId: 'opencode-go',
        modelId: '',
        apiKey: 'oc_sk_restricted',
        purpose: 'verify',
      })
    )
    assert.equal(fallbackCalls.length, 3)
    assert.equal(fallbackCalls[0].url, 'https://opencode.ai/inference/go/v1/usage')
    assert.equal(fallbackCalls[1].url, 'https://opencode.ai/inference/go/v1/models')
    assert.equal(fallbackCalls[2].url, 'https://opencode.ai/inference/go/openai/v1/chat/completions')
    assert.equal(fallbackCalls[2].body?.model, 'deepseek-v4.1-flash')
    assert.ok(fallbackCalls[2].headers['x-opencode-session'])
  })

  it('parses live OpenCode Go catalog schema across all 4 chat protocols (openai, anthropic, responses, gemini)', () => {
    const models = parseOpenCodeModels({
      data: [
        {
          id: 'kimi-k3',
          name: 'Kimi K3',
          type: 'chat',
          recommended_api: 'chat-completions',
          api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
          capabilities: { reasoning: { supported: true, effort: ['max'] } },
          go: { monthly_usage: { go: 15 }, featured: false },
        },
        {
          id: 'beam-contributor',
          name: 'Beam Contributor',
          type: 'chat',
          recommended_api: 'chat-completions',
          api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
          go: { monthly_usage: null, featured: false },
        },
        {
          id: 'gpt-6-luna',
          name: 'GPT-6 Luna',
          type: 'chat',
          recommended_api: 'responses',
          api: { responses: { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
          capabilities: { reasoning: { supported: true, effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] } },
          go: { monthly_usage: { go: 15 }, featured: true },
        },
        {
          id: 'gemini-4-argon',
          name: 'Gemini 4 Argon',
          type: 'chat',
          recommended_api: 'interactions',
          api: { interactions: {}, 'generate-content': { base_url: 'https://opencode.ai/inference/go/google/v1beta' } },
          capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high'] } },
          go: { monthly_usage: { go: 15 }, featured: false },
        },
        {
          id: 'claude-haiku-5-5',
          name: 'Claude Haiku 5.5',
          type: 'chat',
          recommended_api: 'messages',
          api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
          capabilities: { reasoning: { supported: true, toggle: true, effort: ['low', 'high'] } },
          go: { monthly_usage: { go: 15 }, featured: true },
        },
        {
          id: 'hy4-flash',
          name: 'Hy4 flash',
          type: 'chat',
          recommended_api: 'chat-completions',
          api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
          capabilities: { reasoning: { supported: true, effort: ['none', 'high'] } },
          go: { monthly_usage: { go: 100 }, featured: true },
        },
        {
          id: 'jev-1.16',
          name: 'Jev 1.16',
          type: 'decision',
          recommended_api: 'systemone',
          api: { systemone: {} },
        },
        {
          id: 'gemini-embedding-2',
          name: 'Gemini Embedding 2',
          type: 'embedding',
          recommended_api: 'embeddings',
          api: { embeddings: {} },
        },
      ],
    })
    assert.deepEqual(
      models.map((m) => m.id),
      ['gpt-6-luna', 'claude-haiku-5-5', 'hy4-flash', 'kimi-k3', 'beam-contributor', 'gemini-4-argon']
    )
    assert.equal(models[0].recommendedApi, 'responses')
    assert.equal(models[0].thinking, 'toggle')
    assert.equal(models[1].recommendedApi, 'anthropic')
    assert.equal(models[1].thinking, 'toggle')
    assert.equal(models[1].thinkingApi, 'adaptive')
    assert.deepEqual(models[1].effortValues, ['low', 'high'])
    assert.equal(models[1].quota?.monthly, 15)
    assert.equal(models[2].recommendedApi, 'openai')
    assert.equal(models[2].thinking, 'toggle')
    assert.equal(models[2].quota?.monthly, 100)
    assert.equal(models[3].recommendedApi, 'openai')
    assert.equal(models[3].thinking, 'forced')
    assert.equal(models[4].recommendedApi, 'openai')
    assert.equal(models[5].recommendedApi, 'gemini')
    assert.equal(models[5].thinking, 'forced')
  })

  it('routes OpenCode Go streaming & completeOnce over OpenAI Responses and Gemini endpoints', async () => {
    const goProvider = getProvider('opencode-go')
    const captured: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      const headers = (init?.headers ?? {}) as Record<string, string>
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      captured.push({ url, headers, body })
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: 'gpt-6-luna',
                type: 'chat',
                recommended_api: 'responses',
                api: { responses: {} },
                capabilities: { reasoning: { supported: true, effort: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] } },
                go: { monthly_usage: { go: 15 }, featured: true },
              },
              {
                id: 'grok-4.7',
                type: 'chat',
                recommended_api: 'responses',
                api: { responses: {} },
                capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high', 'xhigh'] } },
                go: { monthly_usage: { go: 15 } },
              },
              {
                id: 'gemini-4-argon',
                type: 'chat',
                recommended_api: 'interactions',
                api: { interactions: {}, 'generate-content': {} },
                capabilities: { reasoning: { supported: true, effort: ['low', 'medium', 'high'] } },
                go: { monthly_usage: { go: 15 } },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      if (url.endsWith('/openai/v1/responses')) {
        if (body.stream === true) {
          return sseResponse([
            'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","model":"gpt-6-luna"}}\n\n',
            'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"thinking..."}\n\n',
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hello from gpt-6"}\n\n',
            'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-6-luna","usage":{"input_tokens":5,"output_tokens":10}}}\n\n',
          ])
        }
        return new Response(JSON.stringify({ output_text: 'title from responses' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/google/v1beta/models/gemini-4-argon:streamGenerateContent')) {
        return sseResponse([
          'data: {"responseId":"g_1","modelVersion":"gemini-4-argon","candidates":[{"content":{"role":"model","parts":[{"text":"plan","thought":true}]}}]}\n\n',
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"hello from gemini"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":6}}\n\n',
        ])
      }
      if (url.includes('/google/v1beta/models/gemini-4-argon:generateContent')) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'thought', thought: true }, { text: 'title from gemini' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      }
      throw new Error(`unexpected url: ${url}`)
    }

    const adapter = createOpenCodeGoAdapter(goProvider, { fetcher: mockFetch })
    const listed = await adapter.listModels!({ apiKey: 'oc_sk_1' })
    assert.equal(listed.length, 3)

    // Verify Responses wire body for GPT-6 (toggle OFF -> effort: none) and Grok (max -> xhigh, no summary)
    const gptOff = buildOpenAIResponsesBody(
      goProvider,
      makeReq({ model: 'gpt-6-luna', thinking: { type: 'disabled' }, effort: 'max' }),
      listed[0],
      true
    )
    assert.deepEqual(gptOff.reasoning, { effort: 'none' })

    const grokMax = buildOpenAIResponsesBody(
      goProvider,
      makeReq({ model: 'grok-4.7', thinking: { type: 'enabled' }, effort: 'max' }),
      listed[1],
      true
    )
    assert.deepEqual(grokMax.reasoning, { effort: 'xhigh' })

    // Verify Gemini wire body clamps max -> high
    const geminiMax = buildGeminiBody(
      goProvider,
      makeReq({ model: 'gemini-4-argon', thinking: { type: 'enabled' }, effort: 'max' }),
      listed[2]
    )
    assert.deepEqual(
      (geminiMax.generationConfig as Record<string, unknown>).thinkingConfig,
      { thinkingLevel: 'high', includeThoughts: true }
    )

    // Stream GPT-6 via /openai/v1/responses
    const ac = new AbortController()
    const gptEvents: MessageStreamEvent[] = []
    for await (const ev of adapter.stream(
      {
        providerId: 'opencode-go',
        modelId: 'gpt-6-luna',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-r1',
        userAgent: 'LightSeek/0.1.6',
        appVersion: '0.1.6',
        purpose: 'chat',
      },
      makeReq({ model: 'gpt-6-luna', thinking: { type: 'enabled' }, effort: 'high' }),
      ac.signal
    )) {
      gptEvents.push(ev)
    }
    assert.equal(gptEvents.at(-1)?.type, 'message_stop')
    assert.ok(
      gptEvents.some(
        (ev) => ev.type === 'content_block_delta' && ev.delta.type === 'thinking_delta' && ev.delta.thinking === 'thinking...'
      )
    )
    assert.ok(
      gptEvents.some(
        (ev) => ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && ev.delta.text === 'hello from gpt-6'
      )
    )

    // Stream Gemini 4 Argon via /google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse
    const geminiEvents: MessageStreamEvent[] = []
    for await (const ev of adapter.stream(
      {
        providerId: 'opencode-go',
        modelId: 'gemini-4-argon',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-g1',
        userAgent: 'LightSeek/0.1.6',
        appVersion: '0.1.6',
        purpose: 'chat',
      },
      makeReq({ model: 'gemini-4-argon', thinking: { type: 'enabled' }, effort: 'max' }),
      ac.signal
    )) {
      geminiEvents.push(ev)
    }
    assert.equal(geminiEvents.at(-1)?.type, 'message_stop')
    assert.ok(
      geminiEvents.some(
        (ev) => ev.type === 'content_block_delta' && ev.delta.type === 'thinking_delta' && ev.delta.thinking === 'plan'
      )
    )
    assert.ok(
      geminiEvents.some(
        (ev) => ev.type === 'content_block_delta' && ev.delta.type === 'text_delta' && ev.delta.text === 'hello from gemini'
      )
    )

    // completeOnce on both Responses and Gemini
    const respOnce = await adapter.completeOnce!(
      {
        providerId: 'opencode-go',
        modelId: 'gpt-6-luna',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-r1',
        userAgent: 'LightSeek/0.1.6',
        appVersion: '0.1.6',
        purpose: 'title',
      },
      { system: 'sys', userText: 'hi', effort: 'medium' },
      ac.signal
    )
    assert.equal(respOnce.text, 'title from responses')

    const geminiOnce = await adapter.completeOnce!(
      {
        providerId: 'opencode-go',
        modelId: 'gemini-4-argon',
        apiKey: 'oc_sk_1',
        sessionId: 'sess-g1',
        userAgent: 'LightSeek/0.1.6',
        appVersion: '0.1.6',
        purpose: 'title',
      },
      { system: 'sys', userText: 'hi', effort: 'medium' },
      ac.signal
    )
    assert.equal(geminiOnce.text, 'title from gemini')

    assert.equal(captured[1].url, 'https://opencode.ai/inference/go/openai/v1/responses')
    assert.equal(captured[1].headers['anthropic-version'], undefined)
    assert.equal(captured[1].headers['x-opencode-session'], 'sess-r1')
    assert.equal(
      captured[2].url,
      'https://opencode.ai/inference/go/google/v1beta/models/gemini-4-argon:streamGenerateContent?alt=sse'
    )
    assert.equal(captured[2].headers['anthropic-version'], undefined)
    assert.equal(captured[2].headers['x-opencode-session'], 'sess-g1')
  })

  it('builds OpenCode Go Anthropic bodies with adaptive thinking for Claude and budget_tokens for budget models', () => {
    const goProvider = getProvider('opencode-go')
    const parsed = parseOpenCodeModels({
      data: [
        {
          id: 'claude-haiku-5-5',
          type: 'chat',
          recommended_api: 'messages',
          api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
          capabilities: {
            reasoning: { supported: true, toggle: true, effort: ['low', 'medium', 'high', 'xhigh', 'max'] },
          },
          go: { monthly_usage: { go: 15 } },
        },
        {
          id: 'qwen4-max',
          type: 'chat',
          recommended_api: 'messages',
          api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
          capabilities: {
            reasoning: { supported: true, toggle: true, effort: ['low', 'high', 'xhigh'], budget: { max: 262144 } },
          },
          go: { monthly_usage: { go: 15 } },
        },
        {
          id: 'minimax-m3',
          type: 'chat',
          recommended_api: 'messages',
          api: { messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' } },
          capabilities: { reasoning: { supported: true, toggle: true } },
          go: { monthly_usage: { go: 60 } },
        },
      ],
    })
    const [claudeSpec, qwenSpec, minimaxSpec] = parsed
    assert.equal(claudeSpec.thinkingApi, 'adaptive')
    assert.equal(qwenSpec.thinkingApi, 'budget')
    assert.equal(minimaxSpec.thinkingApi, 'budget')

    // Claude 5.5 thinking ON + max -> adaptive + output_config.effort (no budget_tokens)
    const claudeOn = buildOpenCodeAnthropicBody(
      goProvider,
      makeReq({ model: 'claude-haiku-5-5', thinking: { type: 'enabled' }, effort: 'max' }),
      claudeSpec
    )
    assert.deepEqual(claudeOn.thinking, { type: 'adaptive' })
    assert.deepEqual(claudeOn.output_config, { effort: 'max' })

    // Claude 5.5 thinking OFF + max -> disabled only (no output_config.effort)
    const claudeOff = buildOpenCodeAnthropicBody(
      goProvider,
      makeReq({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' }, effort: 'max' }),
      claudeSpec
    )
    assert.deepEqual(claudeOff.thinking, { type: 'disabled' })
    assert.equal(claudeOff.output_config, undefined)

    // Qwen / MiniMax on Go Anthropic route thinking ON -> enabled + budget_tokens (< max_tokens), no output_config
    const qwenOn = buildOpenCodeAnthropicBody(
      goProvider,
      makeReq({ model: 'qwen4-max', thinking: { type: 'enabled' }, effort: 'high' }),
      qwenSpec
    )
    assert.deepEqual(qwenOn.thinking, { type: 'enabled', budget_tokens: 8192 })
    assert.equal(qwenOn.output_config, undefined)

    const minimaxOn = buildOpenCodeAnthropicBody(
      goProvider,
      makeReq({ model: 'minimax-m3', thinking: { type: 'enabled' }, effort: 'max' }),
      minimaxSpec
    )
    assert.deepEqual(minimaxOn.thinking, { type: 'enabled', budget_tokens: 16384 })
    assert.equal(minimaxOn.output_config, undefined)

    // Stale cached Claude entry without persisted thinkingApi still infers adaptive
    const staleAdapter = createOpenCodeGoAdapter(goProvider, {
      getSavedModel: (id) =>
        id === 'claude-haiku-5-5' ? { id, recommendedApi: 'anthropic', thinking: 'toggle' } : undefined,
    })
    assert.equal(staleAdapter.resolveModel!('claude-haiku-5-5').thinkingApi, 'adaptive')
  })

  it('resolves dynamic defaultModelFor and isolates setFetchedModels across providers', () => {
    const prev = useSettings.getState()
    try {
      useSettings.setState({
        providerId: 'deepseek',
        model: 'deepseek-v4-pro',
        fetchedModels: {},
      })
      assert.equal(defaultModelFor('opencode-go'), '')
      assert.deepEqual(modelOptions('opencode-go'), [])

      setFetchedModels('opencode-go', [
        { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', recommendedApi: 'openai' },
        { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', recommendedApi: 'anthropic' },
      ])
      // 更新非当前厂商的模型列表不得覆盖当前厂商已选模型
      assert.equal(useSettings.getState().model, 'deepseek-v4-pro')
      assert.equal(defaultModelFor('opencode-go'), 'deepseek-v4.1-flash')
      assert.deepEqual(
        modelOptions('opencode-go').map((o) => o.value),
        ['deepseek-v4.1-flash', 'claude-haiku-5-5']
      )
    } finally {
      useSettings.setState({
        providerId: prev.providerId,
        model: prev.model,
        fetchedModels: prev.fetchedModels,
      })
    }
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
