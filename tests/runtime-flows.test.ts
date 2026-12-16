import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Flow-level regression tests for the chat runtime (swarm + stream).
 * DOM/fetch stubs must exist before runtime modules capture them, so every
 * project module is loaded with dynamic import after the global setup.
 */

type MockCall = { url: string; body: Record<string, unknown> }
const calls: MockCall[] = []
let fallbackTitleRequests = 0
let summaryRequests = 0

const textResponse = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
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

const anthropicStream = (model: string, text: string): Response =>
  sseResponse([
    `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model } })}\n\n`,
    `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`,
    `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
  ])

const hasTitlePrompt = (body: Record<string, unknown>): boolean => {
  const system = typeof body.system === 'string' ? body.system : ''
  const first = (body.messages as Array<{ role?: string; content?: unknown }> | undefined)?.[0]
  const sysFromMessages =
    first?.role === 'system' && typeof first.content === 'string' ? first.content : ''
  return `${system}\n${sysFromMessages}`.includes('对话标题')
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  calls.push({ url, body })
  const model = typeof body.model === 'string' ? body.model : ''
  if (url.endsWith('/anthropic/v1/messages')) {
    if (body.stream === true) {
      return anthropicStream(model, model === 'deepseek-flash' ? 'flash answer' : 'v4 pro answer')
    }
    if (hasTitlePrompt(body)) {
      fallbackTitleRequests += 1
      return textResponse({ content: [{ type: 'text', text: '回退标题' }] })
    }
    summaryRequests += 1
    return textResponse({ content: [{ type: 'text', text: '汇总结果' }] })
  }
  throw new Error(`unexpected request: ${url}`)
}) as typeof fetch

const domStub = { visibilityState: 'visible', querySelector: () => null }
;(globalThis as Record<string, unknown>).document = domStub
;(globalThis as Record<string, unknown>).requestAnimationFrame = (callback: () => void) => {
  callback()
  return 1
}
;(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {}
// 无 IndexedDB 的 Node 环境中持久化会失败；测试只验证内存状态转移
// eslint-disable-next-line no-console
console.error = () => {}

const { useSettings } = await import('../src/services/settings.js')
const { useChatStore } = await import('../src/services/chat/store.js')
const { streamReply } = await import('../src/services/chat/runtime/streamRunner.js')
const { runSwarm } = await import('../src/services/chat/runtime/swarmRunner.js')
import type { AssistantMessage, Session, UserMessage } from '../src/services/chat/types.js'

const resetSettings = () => {
  useSettings.setState({
    providerId: 'deepseek',
    model: 'deepseek-v4-pro',
    apiKey: 'sk-test',
    apiKeys: { deepseek: 'sk-test' },
    effort: 'high',
    thinking: false,
    search: false,
    swarm: false,
    fetchedModels: {},
    locale: 'zh-CN',
    location: null,
  })
}

const seedSession = (id: string, title: string, messages: Array<UserMessage | AssistantMessage>): Session => {
  const session: Session = {
    id,
    title,
    createdAt: 1,
    updatedAt: 1,
    rootMessageId: messages[0]?.id ?? null,
    messages,
  }
  useChatStore.setState({
    ready: true,
    importingHistory: false,
    streaming: {},
    activeId: id,
    sessionCache: { [id]: session },
    sessions: [{ id, title, createdAt: 1, updatedAt: 1 }],
    sessionLoadErrors: {},
    sessionSaveErrors: {},
  })
  return session
}

const waitFor = async (check: () => boolean, timeoutMs = 1500) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error('timed out waiting for condition')
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('auto title fallback', () => {
  it('generates a fallback title after a DeepSeek reply when the model has no server title', async () => {
    resetSettings()
    fallbackTitleRequests = 0
    const user: UserMessage = { id: 'u-stream', role: 'user', content: '你好', files: [], createdAt: 1 }
    const reply: AssistantMessage = {
      id: 'a-stream',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    seedSession('s-stream', '', [user, reply])
    await streamReply('s-stream', reply, { history: [], question: user })
    const session = useChatStore.getState().sessionCache['s-stream']
    const finalReply = session.messages[1]
    assert.equal(finalReply.role === 'assistant' ? finalReply.status : '', 'done')
    await waitFor(() => useChatStore.getState().sessionCache['s-stream'].title === '回退标题')
    assert.equal(fallbackTitleRequests, 1)
  })

  it('generates a fallback title for a swarm run whose first member ignores server title', async () => {
    resetSettings()
    calls.length = 0
    fallbackTitleRequests = 0
    summaryRequests = 0
    const user: UserMessage = { id: 'u-swarm-title', role: 'user', content: '蜂群测试', files: [], createdAt: 1 }
    const reply: AssistantMessage = {
      id: 'a-swarm-title',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-flash',
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    seedSession('s-swarm-title', '', [user, reply])
    await runSwarm('s-swarm-title', user, reply, {
      members: [
        { providerId: 'deepseek', model: 'deepseek-v4-pro' },
        { providerId: 'deepseek', model: 'deepseek-flash' },
      ],
      managerProvider: 'deepseek',
      managerModel: 'deepseek-flash',
    })
    const session = useChatStore.getState().sessionCache['s-swarm-title']
    const finalReply = session.messages[1]
    assert.equal(finalReply.role === 'assistant' ? finalReply.status : '', 'done')
    await waitFor(() => useChatStore.getState().sessionCache['s-swarm-title'].title === '回退标题')
  })
})

describe('swarm attachment capability isolation', () => {
  it('does not share attachment preparation between members with different vision support', async () => {
    resetSettings()
    calls.length = 0
    fallbackTitleRequests = 0
    summaryRequests = 0
    const user: UserMessage = {
      id: 'u-swarm-vision',
      role: 'user',
      content: '看图',
      files: [
        {
          id: 'f1',
          serverId: 'file-api-existing',
          name: 'pic.png',
          size: 128,
          isImage: true,
          mimeType: 'image/png',
        },
      ],
      createdAt: 1,
    }
    const reply: AssistantMessage = {
      id: 'a-swarm-vision',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-flash',
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    seedSession('s-swarm-vision', '', [user, reply])
    await runSwarm('s-swarm-vision', user, reply, {
      members: [
        { providerId: 'deepseek', model: 'deepseek-v4-pro' },
        { providerId: 'deepseek', model: 'deepseek-flash' },
      ],
      managerProvider: 'deepseek',
      managerModel: 'deepseek-flash',
    })
    const session = useChatStore.getState().sessionCache['s-swarm-vision']
    const finalReply = session.messages[1]
    assert.equal(finalReply.role, 'assistant')
    if (finalReply.role === 'assistant') {
      assert.equal(finalReply.status, 'done')
      const text = finalReply.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')
      assert.equal(text, '汇总结果')
    }
    // 汇总请求携带成员已就绪的 file_id；非视觉成员在本地被拦截，不影响视觉成员
    const streamModels = calls.filter((c) => c.body.stream === true).map((c) => c.body.model)
    assert.ok(streamModels.includes('deepseek-flash'))
    assert.ok(!streamModels.includes('deepseek-v4-pro'))
    const summary = calls.find((c) => c.body.stream !== true && !hasTitlePrompt(c.body))
    assert.ok(summary)
    assert.match(JSON.stringify(summary?.body), /file-api-existing/)
    assert.equal(summaryRequests, 1)
    await waitFor(() => useChatStore.getState().sessionCache['s-swarm-vision'].title !== '')
  })
})
