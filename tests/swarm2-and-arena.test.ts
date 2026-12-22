import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

type FetchHandler = (url: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<Response>

let currentHandler: FetchHandler = async (url) => {
  throw new Error(`unexpected request: ${url}`)
}

const sseResponse = (chunks: string[], delayMs = 0, signal?: AbortSignal): Response =>
  new Response(
    new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of chunks) {
          if (signal?.aborted) {
            controller.error(new DOMException('Aborted', 'AbortError'))
            return
          }
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs))
          }
          if (signal?.aborted) {
            controller.error(new DOMException('Aborted', 'AbortError'))
            return
          }
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  )

const anthropicStream = (model: string, text: string, delayMs = 0, signal?: AbortSignal): Response =>
  sseResponse(
    [
      `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model } })}\n\n`,
      `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, Math.ceil(text.length / 2)) } })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(Math.ceil(text.length / 2)) } })}\n\n`,
      `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
      `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } })}\n\n`,
      `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
    ],
    delayMs,
    signal
  )

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  return currentHandler(url, body, init?.signal ?? undefined)
}) as typeof fetch

;(globalThis as Record<string, unknown>).document = {
  visibilityState: 'visible',
  querySelector: () => null,
}
;(globalThis as Record<string, unknown>).requestAnimationFrame = (callback: () => void) => {
  callback()
  return 1
}
;(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {}
// eslint-disable-next-line no-console
console.error = () => {}

const { useSettings } = await import('../src/services/settings.js')
const {
  continueReply,
  promoteSwarmMemberToBranch,
  useChatStore,
} = await import('../src/services/chat/store.js')
const { appendBranch, appendSiblingBranches, getVisibleMessages } = await import(
  '../src/services/chat/branches.js'
)
const { getReplyText } = await import('../src/services/chat/reply.js')
const { runSwarm } = await import('../src/services/chat/runtime/swarmRunner.js')
const { pickArenaWinner, runArena } = await import('../src/services/chat/runtime/arenaRunner.js')
const { stopArenaSlot, useArenaStore } = await import('../src/services/chat/arenaState.js')
import type { AssistantMessage, Session, UserMessage } from '../src/services/chat/types.js'

const makeRng = (seed: number) => () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

const resetSettings = () => {
  useSettings.setState({
    providerId: 'deepseek',
    model: 'deepseek-v4-pro',
    apiKey: 'sk-ds',
    apiKeys: {
      deepseek: 'sk-ds',
      minimax: 'sk-mm',
      kimi: 'sk-km',
      qwen: 'sk-qw',
    },
    effort: 'high',
    thinking: false,
    search: false,
    swarm: false,
    swarmCrossCritique: false,
    fetchedModels: {},
    locale: 'zh-CN',
    location: null,
  })
}

const seedSession = (session: Session) => {
  useChatStore.setState({
    ready: true,
    importingHistory: false,
    streaming: {},
    activeId: session.id,
    sessionCache: { [session.id]: session },
    sessions: [
      { id: session.id, title: session.title, createdAt: session.createdAt, updatedAt: session.updatedAt },
    ],
  })
}

const waitForSessionIdle = async (sessionId: string) => {
  for (let i = 0; i < 100; i += 1) {
    if (!useChatStore.getState().streaming[sessionId]) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`session ${sessionId} did not finish streaming in time`)
}

describe('Swarm v2: promote member to sibling branch & provider routing', () => {
  it('promotes a member with real providerId/model and routes subsequent continueReply to that provider', async () => {
    resetSettings()
    const calls: Array<{ url: string; model: unknown }> = []
    currentHandler = async (url, body) => {
      calls.push({ url, model: body.model })
      return anthropicStream(String(body.model ?? ''), ' continued from minimax')
    }

    const u1: UserMessage = { id: 'u1', role: 'user', content: 'compare architectures', files: [], createdAt: 1 }
    const a1: AssistantMessage = {
      id: 'a1',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      thinking: false,
      search: false,
      prefix: true,
      status: 'done',
      stopReason: 'end_turn',
      blocks: [{ type: 'text', text: 'DeepSeek manager summary' }],
    }
    const session = appendBranch(
      { id: 's-promote', title: 'Swarm Promote', createdAt: 1, updatedAt: 2, rootMessageId: null, messages: [] },
      null,
      [u1, a1]
    )
    seedSession(session)

    const promotedId = promoteSwarmMemberToBranch('s-promote', 'a1', {
      providerId: 'minimax',
      model: 'MiniMax-M4',
      text: 'MiniMax partial answer',
      status: 'stopped',
    })
    assert.ok(promotedId, 'should return newly promoted message id')

    const updated = useChatStore.getState().sessionCache['s-promote']
    const promoted = updated.messages.find((m) => m.id === promotedId)
    assert.equal(promoted?.role, 'assistant')
    assert.equal(promoted?.providerId, 'minimax')
    assert.equal(promoted?.model, 'MiniMax-M4')
    assert.equal(promoted?.parentId, 'u1')

    const visible = getVisibleMessages(updated)
    assert.equal(visible.at(-1)?.id, promotedId, 'active sibling pointer must switch to promoted member')

    continueReply('s-promote', promotedId)
    await waitForSessionIdle('s-promote')

    assert.equal(calls.length, 1)
    assert.ok(
      calls[0].url.includes('api.minimax.cn'),
      `continueReply must route to MiniMax endpoint, got ${calls[0].url}`
    )
    assert.equal(calls[0].model, 'MiniMax-M4')
    const afterContinue = useChatStore.getState().sessionCache['s-promote'].messages.find(
      (m) => m.id === promotedId
    )
    assert.equal(afterContinue?.role, 'assistant')
    assert.ok(getReplyText(afterContinue).includes('MiniMax partial answer'))
    assert.ok(getReplyText(afterContinue).includes('continued from minimax'))
  })
})

describe('Swarm v2: Round 2 anonymous cross-critique & auto-downgrade', () => {
  it('anonymizes labels (方案 A/B) without leaking provider/model names and persists swarmSnapshot', async () => {
    resetSettings()
    const critiquePrompts: string[] = []
    currentHandler = async (_url, body) => {
      const system = typeof body.system === 'string' ? body.system : ''
      const messages = Array.isArray(body.messages) ? body.messages : []
      const firstContent = JSON.stringify(messages)

      if (body.stream === true) {
        const draftBody = body.model === 'deepseek-flash' ? 'LRU 结合时间轮淘汰' : 'LFU 结合 TinyLFU 频次统计'
        return anthropicStream(String(body.model ?? ''), draftBody)
      }
      if (system.includes('匿名方案评审')) {
        critiquePrompts.push(firstContent)
        return jsonResponse({ content: [{ type: 'text', text: '发现一处边界条件遗漏' }] })
      }
      return jsonResponse({ content: [{ type: 'text', text: '综合裁决最终回答' }] })
    }

    const u1: UserMessage = { id: 'u1', role: 'user', content: '如何设计缓存淘汰策略？', files: [], createdAt: 1 }
    const a1: AssistantMessage = {
      id: 'a1',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      thinking: false,
      search: false,
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    const session = appendBranch(
      { id: 's-critique', title: 'Critique', createdAt: 1, updatedAt: 2, rootMessageId: null, messages: [] },
      null,
      [u1, a1]
    )
    seedSession(session)

    await runSwarm('s-critique', u1, a1, {
      managerProvider: 'deepseek',
      managerModel: 'deepseek-v4-pro',
      crossCritique: true,
      members: [
        { providerId: 'deepseek', model: 'deepseek-flash' },
        { providerId: 'minimax', model: 'MiniMax-M4' },
      ],
    })

    assert.equal(critiquePrompts.length, 2, 'both succeeding members should execute Round 2 critique')
    for (const prompt of critiquePrompts) {
      assert.ok(prompt.includes('方案 A') || prompt.includes('方案 B'), 'must reference anonymous方案 A/B labels')
      // 确保交叉质询的评审输入不含厂商名与模型名标签（避免品牌偏见）
      assert.equal(prompt.includes('DeepSeek'), false)
      assert.equal(prompt.includes('deepseek-flash'), false)
      assert.equal(prompt.includes('MiniMax'), false)
      assert.equal(prompt.includes('MiniMax-M4'), false)
    }

    const finalMsg = useChatStore.getState().sessionCache['s-critique'].messages.find(
      (m) => m.id === 'a1'
    )
    assert.equal(finalMsg?.role, 'assistant')
    assert.ok(finalMsg.swarmSnapshot, 'swarmSnapshot must be persisted on summary message')
    assert.equal(finalMsg.swarmSnapshot.crossCritique, true)
    assert.equal(finalMsg.swarmSnapshot.critiqueSkippedReason, undefined)
    assert.equal(finalMsg.swarmSnapshot.members.length, 2)
    assert.deepEqual(
      finalMsg.swarmSnapshot.members.map((m) => m.anonymousLabel),
      ['方案 A', '方案 B']
    )
    assert.ok(finalMsg.swarmSnapshot.members.every((m) => m.critique?.includes('边界条件')))
  })

  it('auto-skips Round 2 cross-critique when fewer than 2 members succeed in Round 1', async () => {
    resetSettings()
    let critiqueCalls = 0
    currentHandler = async (url, body) => {
      const system = typeof body.system === 'string' ? body.system : ''
      if (system.includes('匿名方案评审')) {
        critiqueCalls += 1
        return jsonResponse({ content: [{ type: 'text', text: 'should not happen' }] })
      }
      if (url.includes('api.minimax.cn')) {
        return jsonResponse({ error: { message: 'upstream 500' } }, 500)
      }
      if (body.stream === true) {
        return anthropicStream(String(body.model ?? ''), 'only deepseek succeeded')
      }
      return jsonResponse({ content: [{ type: 'text', text: '单源汇总结果' }] })
    }

    const u1: UserMessage = { id: 'u1', role: 'user', content: 'single survivor test', files: [], createdAt: 1 }
    const a1: AssistantMessage = {
      id: 'a1',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      thinking: false,
      search: false,
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    const session = appendBranch(
      { id: 's-skip', title: 'Skip Critique', createdAt: 1, updatedAt: 2, rootMessageId: null, messages: [] },
      null,
      [u1, a1]
    )
    seedSession(session)

    await runSwarm('s-skip', u1, a1, {
      managerProvider: 'deepseek',
      managerModel: 'deepseek-v4-pro',
      crossCritique: true,
      members: [
        { providerId: 'deepseek', model: 'deepseek-flash' },
        { providerId: 'minimax', model: 'MiniMax-M4' },
      ],
    })

    assert.equal(critiqueCalls, 0, 'Round 2 must be skipped when only 1 member succeeded')
    const finalMsg = useChatStore.getState().sessionCache['s-skip'].messages.find((m) => m.id === 'a1')
    assert.equal(finalMsg?.role, 'assistant')
    assert.ok(finalMsg.swarmSnapshot?.critiqueSkippedReason, 'critiqueSkippedReason must be recorded')
    assert.equal(finalMsg.swarmSnapshot?.members.filter((m) => m.status === 'done').length, 1)
    assert.equal(finalMsg.swarmSnapshot?.members.filter((m) => m.status === 'error').length, 1)
  })
})

describe('property: Split-Pane Arena concurrency, out-of-order completion, abort & error isolation', () => {
  it('preserves full multi-turn history, sibling tree integrity, and slot isolation across random failure/abort schedules', async () => {
    resetSettings()
    const rng = makeRng(20260401)
    const pool = [
      { providerId: 'deepseek', model: 'deepseek-flash' },
      { providerId: 'minimax', model: 'MiniMax-M4' },
      { providerId: 'kimi', model: 'kimi-k3' },
    ]

    for (let trial = 0; trial < 10; trial += 1) {
      const slotCount = trial % 2 === 0 ? 3 : 2
      const slots = pool.slice(0, slotCount)
      const modeBySlot = slots.map((_, idx) => {
        const roll = rng()
        if (idx === trial % slotCount && roll < 0.35) {
          return 'error' as const
        }
        if (idx === (trial + 1) % slotCount && roll >= 0.35 && roll < 0.65) {
          return 'abort' as const
        }
        return 'ok' as const
      })
      const delays = slots.map(() => Math.floor(rng() * 18) + 2)
      const receivedHistories = new Map<string, number>()

      const sessionId = `arena-prop-${trial}`
      const groupId = `grp-${trial}`
      const u0: UserMessage = { id: 'u0', role: 'user', content: 'first turn question', files: [], createdAt: 1 }
      const a0: AssistantMessage = {
        id: 'a0',
        role: 'assistant',
        createdAt: 2,
        providerId: 'deepseek',
        model: 'deepseek-v4-pro',
        prefix: true,
        status: 'done',
        stopReason: 'end_turn',
        blocks: [{ type: 'text', text: 'first turn answer' }],
      }
      const u1: UserMessage = { id: 'u1', role: 'user', content: `arena prompt ${trial}`, files: [], createdAt: 3 }
      const replies: AssistantMessage[] = slots.map((slot, index) => ({
        id: `r-${trial}-${index}`,
        role: 'assistant',
        createdAt: 4 + index,
        providerId: slot.providerId,
        model: slot.model,
        thinking: false,
        search: false,
        prefix: true,
        status: 'pending',
        blocks: [],
        arenaGroupId: groupId,
        arenaIndex: index,
        arenaBlind: true,
      }))

      let session: Session = {
        id: sessionId,
        title: `Arena ${trial}`,
        createdAt: 1,
        updatedAt: 4,
        rootMessageId: null,
        messages: [],
      }
      session = appendBranch(session, null, [u0, a0, u1])
      session = appendSiblingBranches(
        session,
        u1.id,
        replies.map((r) => [r]),
        0
      )
      seedSession(session)

      currentHandler = async (_url, body, signal) => {
        const model = String(body.model ?? '')
        const slotIdx = slots.findIndex((s) => s.model === model)
        assert.ok(slotIdx >= 0, `unexpected model ${model}`)
        const msgs = Array.isArray(body.messages) ? body.messages : []
        receivedHistories.set(model, msgs.length)
        const mode = modeBySlot[slotIdx]
        if (mode === 'error') {
          await new Promise((resolve) => setTimeout(resolve, delays[slotIdx]))
          return jsonResponse({ error: { message: `slot ${slotIdx} failed` } }, 500)
        }
        if (mode === 'abort') {
          setTimeout(() => stopArenaSlot(replies[slotIdx].id), 1)
          return anthropicStream(model, `aborted-${slotIdx}`, 25, signal)
        }
        return anthropicStream(model, `answer-${trial}-${slotIdx}`, delays[slotIdx], signal)
      }

      await runArena(sessionId, [u0, a0], u1, replies, { slots, blind: true })

      const finalSession = useChatStore.getState().sessionCache[sessionId]
      const byId = new Map(finalSession.messages.map((m) => [m.id, m]))
      assert.equal(finalSession.messages.length, 3 + slotCount)

      // 验证完整多轮上下文（u0, a0, u1 -> 至少 3 条消息）已下发给每个参赛栏
      for (const slot of slots) {
        assert.ok(
          (receivedHistories.get(slot.model) ?? 0) >= 3,
          `slot ${slot.model} must receive full multi-turn history`
        )
      }

      // 验证主树父子指针与同父兄弟完整性 + 每栏状态互不干扰
      for (let idx = 0; idx < slotCount; idx += 1) {
        const msg = byId.get(replies[idx].id)
        assert.equal(msg?.role, 'assistant')
        assert.equal(msg.parentId, u1.id, 'every arena reply must remain child of u1')
        assert.equal(msg.arenaGroupId, groupId)
        if (modeBySlot[idx] === 'ok') {
          assert.equal(msg.status, 'done')
          assert.equal(getReplyText(msg), `answer-${trial}-${idx}`)
        } else if (modeBySlot[idx] === 'error') {
          assert.equal(msg.status, 'error')
        } else {
          assert.ok(msg.status === 'stopped' || msg.status === 'done')
        }
      }
      assert.equal(useChatStore.getState().streaming[sessionId], undefined)
      for (const reply of replies) {
        assert.equal(useArenaStore.getState().slotControllers[reply.id], undefined)
      }

      // 验证选定胜出栏：揭晓盲测并锁定父节点指针，未选中的仍保留为同父兄弟分支
      const winnerIdx = slotCount - 1
      const picked = pickArenaWinner(sessionId, groupId, replies[winnerIdx].id)
      assert.equal(picked, true)
      const afterPick = useChatStore.getState().sessionCache[sessionId]
      const u1After = afterPick.messages.find((m) => m.id === u1.id)
      assert.equal(u1After?.selectedChildId, replies[winnerIdx].id)
      const groupMsgs = afterPick.messages.filter(
        (m): m is AssistantMessage => m.role === 'assistant' && m.arenaGroupId === groupId
      )
      assert.equal(groupMsgs.length, slotCount, 'losing slots must stay preserved as sibling branches')
      assert.ok(groupMsgs.every((m) => m.arenaBlind === false), 'blind mask must be revealed after picking winner')
      assert.equal(
        groupMsgs.filter((m) => m.arenaWinner === true).map((m) => m.id).join(','),
        replies[winnerIdx].id
      )
    }
  })
})

describe('Swarm v2: per-provider built-in web search & current date reminder', () => {
  const openaiStream = (text: string): Response =>
    sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
      'data: [DONE]\n\n',
    ])

  it('forwards each provider web search parameter and latestReminder when search is enabled, and omits them when disabled', async () => {
    resetSettings()
    useSettings.setState({ search: true })

    const captured: Array<{ url: string; body: Record<string, unknown> }> = []
    currentHandler = async (url, body) => {
      captured.push({ url, body })
      if (url.includes('dashscope.aliyuncs.com')) {
        return openaiStream('qwen searched answer')
      }
      if (body.stream === true) {
        return anthropicStream(String(body.model ?? ''), 'anthropic searched answer')
      }
      return jsonResponse({ content: [{ type: 'text', text: '汇总结果' }] })
    }

    const u1: UserMessage = {
      id: 'u-search',
      role: 'user',
      content: '2026 年最新机器人开源框架有哪些？',
      files: [],
      createdAt: 1,
    }
    const a1: AssistantMessage = {
      id: 'a-search',
      role: 'assistant',
      createdAt: 2,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      thinking: false,
      search: true,
      prefix: true,
      status: 'pending',
      blocks: [],
    }
    const session = appendBranch(
      { id: 's-swarm-search', title: 'Swarm Search', createdAt: 1, updatedAt: 2, rootMessageId: null, messages: [] },
      null,
      [u1, a1]
    )
    seedSession(session)

    await runSwarm('s-swarm-search', u1, a1, {
      managerProvider: 'deepseek',
      managerModel: 'deepseek-v4-pro',
      members: [
        { providerId: 'deepseek', model: 'deepseek-flash' },
        { providerId: 'minimax', model: 'MiniMax-M4' },
        { providerId: 'qwen', model: 'qwen4-max' },
        { providerId: 'deepseek', model: 'deepseek-v4-pro' },
      ],
    })

    const dsFlash = captured.find((c) => c.body.model === 'deepseek-flash' && c.body.stream === true)
    const mm = captured.find((c) => c.body.model === 'MiniMax-M4' && c.body.stream === true)
    const qw = captured.find((c) => c.body.model === 'qwen4-max' && c.body.stream === true)
    const dsPro = captured.find((c) => c.body.model === 'deepseek-v4-pro' && c.body.stream === true)

    assert.ok(dsFlash, 'deepseek-flash request captured')
    assert.ok(
      Array.isArray(dsFlash.body.tools) &&
        dsFlash.body.tools.some((t) => (t as { type?: string }).type === 'deepseek_web_search'),
      'DeepSeek Flash must enable deepseek_web_search'
    )
    assert.ok(
      Array.isArray(dsFlash.body.messages) &&
        dsFlash.body.messages.some((m) => (m as { role?: string }).role === 'latest_reminder'),
      'DeepSeek Flash must receive latest_reminder with current date'
    )

    assert.ok(mm, 'MiniMax-M4 request captured')
    assert.ok(
      Array.isArray(mm.body.tools) &&
        mm.body.tools.some((t) => (t as { type?: string }).type === 'web_search_20250305'),
      'MiniMax M4 must enable web_search_20250305'
    )
    assert.ok(
      typeof mm.body.system === 'string' && mm.body.system.length > 0,
      'MiniMax M4 must receive folded latest_reminder date context in system'
    )

    assert.ok(qw, 'qwen4-max request captured')
    assert.equal(qw.body.enable_search, true, 'Qwen must enable enable_search: true')

    assert.ok(dsPro, 'deepseek-v4-pro request captured')
    assert.equal(dsPro.body.tools, undefined, 'deepseek-v4-pro (serverTools:false) must not send tools')

    // 关闭联网搜索时，各成员不应下发搜索工具/开关
    captured.length = 0
    await runSwarm('s-swarm-search', u1, a1, {
      managerProvider: 'deepseek',
      managerModel: 'deepseek-v4-pro',
      search: false,
      members: [
        { providerId: 'deepseek', model: 'deepseek-flash' },
        { providerId: 'minimax', model: 'MiniMax-M4' },
        { providerId: 'qwen', model: 'qwen4-max' },
      ],
    })
    const dsFlashOff = captured.find((c) => c.body.model === 'deepseek-flash' && c.body.stream === true)
    const mmOff = captured.find((c) => c.body.model === 'MiniMax-M4' && c.body.stream === true)
    const qwOff = captured.find((c) => c.body.model === 'qwen4-max' && c.body.stream === true)

    assert.equal(
      Array.isArray(dsFlashOff?.body.tools) &&
        dsFlashOff.body.tools.some((t) => (t as { type?: string }).type === 'deepseek_web_search'),
      false
    )
    assert.equal(mmOff?.body.tools, undefined)
    assert.equal(qwOff?.body.enable_search, undefined)
  })
})
