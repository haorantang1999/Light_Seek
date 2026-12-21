import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

const sseResponse = (text: string): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        const chunks = [
          `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model: 'MiniMax-M4' } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
        ]
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk))
        }
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  )

const marginRequests: Array<{ url: string; body: Record<string, unknown> }> = []

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
  marginRequests.push({ url, body })
  return sseResponse('MARGIN_ONLY_REPLY_999')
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
const { useChatStore } = await import('../src/services/chat/store.js')
const { appendBranch, getVisibleMessages } = await import('../src/services/chat/branches.js')
const {
  MAX_QUOTE_ITEMS,
  addQuoteItem,
  clearAllQuoteTrays,
  getSessionQuotes,
  serializeQuotesContext,
} = await import('../src/services/chat/quoteTray.js')
const {
  clearAllMarginThreadsMemory,
  createMarginThread,
  getMarginThread,
} = await import('../src/services/chat/marginThreads.js')
const { mergeMarginThreadToMain, sendMarginTurn } = await import(
  '../src/services/chat/runtime/marginRunner.js'
)
const { applyQuotesToUserMessage, buildMainBranchRequestMessages } = await import(
  '../src/services/chat/runtime/requestPrep.js'
)
const { exportArchive } = await import('../src/services/chat/history/exportArchive.js')
const { importArchive } = await import('../src/services/chat/history/importArchive.js')
import type { ImportStagingStorage } from '../src/services/chat/history/importArchive.js'
const { writeArchive } = await import('../src/services/chat/history/zipWriter.js')
const { toIndexEntry, toSessionFile } = await import('../src/services/chat/history/toArchive.js')
const { formatSessionMarkdown } = await import('../src/services/chat/exportMarkdown.js')
const { INDEX_PATH, MANIFEST_PATH, sessionPath } = await import(
  '../src/services/chat/history/paths.js'
)
import type { AssistantMessage, MarginThread, Session, UserMessage } from '../src/services/chat/types.js'

const resetRuntime = () => {
  marginRequests.length = 0
  clearAllQuoteTrays()
  clearAllMarginThreadsMemory()
  useSettings.setState({
    providerId: 'minimax',
    model: 'MiniMax-M4',
    apiKey: 'sk-mm',
    apiKeys: { deepseek: 'sk-ds', minimax: 'sk-mm' },
    effort: 'high',
    thinking: false,
    search: false,
    swarm: false,
    fetchedModels: {},
    locale: 'zh-CN',
    location: null,
  })
}

describe('Margin Threads: main-branch zero-pollution invariant & Merge-to-Main', () => {
  it('strictly excludes unmerged margin thread turns from main-branch requests until explicitly merged', async () => {
    resetRuntime()
    const u1: UserMessage = { id: 'u1', role: 'user', content: '解释 B+ 树分裂', files: [], createdAt: 1 }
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
      blocks: [{ type: 'text', text: 'B+ 树分裂时会涉及 SECRET_MARGIN_ANCHOR 节点键提升。' }],
    }
    const session = appendBranch(
      { id: 's-margin', title: 'B+ Tree', createdAt: 1, updatedAt: 2, rootMessageId: null, messages: [] },
      null,
      [u1, a1]
    )
    useChatStore.setState({
      ready: true,
      importingHistory: false,
      streaming: {},
      activeId: 's-margin',
      sessionCache: { 's-margin': session },
      sessions: [{ id: 's-margin', title: 'B+ Tree', createdAt: 1, updatedAt: 2 }],
    })

    const thread = createMarginThread('s-margin', 'a1', {
      quoteText: 'SECRET_MARGIN_ANCHOR',
      prefixContext: '涉及 ',
      suffixContext: ' 节点键提升',
    })

    const sent = await sendMarginTurn('s-margin', thread.id, 'MARGIN_ONLY_QUESTION_XYZ')
    assert.equal(sent, true)
    assert.equal(marginRequests.length, 1)

    // 验证旁注请求携带锚点上下文与追问
    const marginPayload = JSON.stringify(marginRequests[0].body)
    assert.ok(marginPayload.includes('<margin_anchor>'))
    assert.ok(marginPayload.includes('SECRET_MARGIN_ANCHOR'))
    assert.ok(marginPayload.includes('MARGIN_ONLY_QUESTION_XYZ'))

    // 验证未点击「并入主线」前，主消息树与下一轮主线请求严格零污染
    const sessionBeforeMerge = useChatStore.getState().sessionCache['s-margin']
    assert.equal(sessionBeforeMerge.messages.length, 2, 'session.messages must remain untouched before merge')

    const u2: UserMessage = { id: 'u2', role: 'user', content: '继续讲删除合并', files: [], createdAt: 3 }
    const mainReqBeforeMerge = buildMainBranchRequestMessages(getVisibleMessages(sessionBeforeMerge), u2)
    const serializedBefore = JSON.stringify(mainReqBeforeMerge)
    assert.equal(serializedBefore.includes('MARGIN_ONLY_QUESTION_XYZ'), false)
    assert.equal(serializedBefore.includes('MARGIN_ONLY_REPLY_999'), false)
    assert.equal(serializedBefore.includes('<margin_anchor>'), false)

    // 点击「并入主线」后，合成为一对正式的 User -> Assistant 消息节点并保留实际模型归属
    const mergedId = mergeMarginThreadToMain('s-margin', thread.id)
    assert.ok(mergedId)
    const updatedThread = getMarginThread('s-margin', thread.id)
    assert.equal(updatedThread?.mergedToMessageId, mergedId)

    const sessionAfterMerge = useChatStore.getState().sessionCache['s-margin']
    assert.equal(sessionAfterMerge.messages.length, 4)
    const mergedAssistant = sessionAfterMerge.messages.find((m) => m.id === mergedId)
    assert.equal(mergedAssistant?.role, 'assistant')
    assert.equal(mergedAssistant.providerId, 'minimax')
    assert.equal(mergedAssistant.model, 'MiniMax-M4')

    const u3: UserMessage = { id: 'u3', role: 'user', content: '基于刚才并入的结论总结', files: [], createdAt: 10 }
    const mainReqAfterMerge = buildMainBranchRequestMessages(getVisibleMessages(sessionAfterMerge), u3)
    assert.ok(JSON.stringify(mainReqAfterMerge).includes('MARGIN_ONLY_REPLY_999'))
  })
})

describe('Multi-Snippet Quote Tray', () => {
  it('enforces MAX_QUOTE_ITEMS limit and serializes structured <quoted_context> without mutating original content', () => {
    clearAllQuoteTrays()
    for (let i = 0; i < MAX_QUOTE_ITEMS; i += 1) {
      const ok = addQuoteItem({
        sessionId: 's-quote',
        sourceMessageId: `m${i}`,
        sourceRole: 'assistant',
        text: `snippet ${i}`,
        language: i === 0 ? 'ts' : undefined,
        lineRange: i === 0 ? [10, 12] : undefined,
      })
      assert.equal(ok, true)
    }
    const overflow = addQuoteItem({
      sessionId: 's-quote',
      sourceMessageId: 'm99',
      sourceRole: 'assistant',
      text: 'overflow snippet',
    })
    assert.equal(overflow, false, 'should reject items beyond MAX_QUOTE_ITEMS')
    assert.equal(getSessionQuotes('s-quote').length, MAX_QUOTE_ITEMS)
    assert.equal(getSessionQuotes('other-session').length, 0, 'quote trays must be isolated per session')

    const quotes = getSessionQuotes('s-quote').slice(0, 2)
    const serialized = serializeQuotesContext(quotes)
    assert.ok(serialized.includes('<quoted_context index="1" source="assistant#m0" lang="ts" lines="10-12">'))
    assert.ok(serialized.includes('```ts\nsnippet 0\n```'))
    assert.ok(serialized.includes('<quoted_context index="2" source="assistant#m1">'))

    const msg: UserMessage = {
      id: 'uq',
      role: 'user',
      content: '请对比以上两段',
      files: [],
      quotes,
      createdAt: 1,
    }
    const hydrated = applyQuotesToUserMessage(msg)
    assert.ok(hydrated.content.startsWith('<quoted_context'))
    assert.ok(hydrated.content.endsWith('请对比以上两段'))
    assert.equal(msg.content, '请对比以上两段', 'stored UserMessage.content must remain pure')
  })
})

describe('ZIP Archive v4 round-trip, v3 compatibility & rollback safety', () => {
  const createMemoryStores = () => {
    const official = {
      sessions: [] as Session[],
      marginThreads: [] as MarginThread[],
    }
    const staging = {
      sessions: [] as Session[],
      marginThreads: [] as MarginThread[],
    }
    const storage: ImportStagingStorage = {
      addStagingSessions: async (sessions) => {
        staging.sessions.push(...sessions)
      },
      saveStagingFiles: async () => {},
      updateStagingFileTypes: async () => {},
      addStagingMarginThreads: async (threads) => {
        staging.marginThreads.push(...threads)
      },
    }
    const commit = () => {
      official.sessions = [...staging.sessions]
      official.marginThreads = [...staging.marginThreads]
    }
    return { official, staging, storage, commit }
  }

  it('round-trips sessions, swarmSnapshot, quotes, activeLensId, and remapped marginThreads losslessly in v4', async () => {
    const u1: UserMessage = {
      id: 'uuid-u1',
      role: 'user',
      content: '设计方案',
      files: [],
      quotes: [
        {
          id: 'q1',
          sessionId: 'sess-v4',
          sourceMessageId: 'uuid-a1',
          sourceRole: 'assistant',
          text: '关键约束',
          createdAt: 1000,
        },
      ],
      createdAt: 1000,
    }
    const a1: AssistantMessage = {
      id: 'uuid-a1',
      role: 'assistant',
      createdAt: 2000,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      thinking: false,
      search: false,
      prefix: true,
      status: 'done',
      stopReason: 'end_turn',
      lensId: 'review',
      blocks: [{ type: 'text', text: '汇总后的完整结论' }],
      swarmSnapshot: {
        task: '设计方案',
        managerProvider: 'deepseek',
        managerModel: 'deepseek-v4-pro',
        crossCritique: true,
        createdAt: 2000,
        members: [
          {
            id: 'c1',
            providerId: 'deepseek',
            model: 'deepseek-flash',
            label: 'DeepSeek · deepseek-flash',
            status: 'done',
            text: '初稿 A',
            anonymousLabel: '方案 A',
            critique: '方案 B 缺少边界校验',
          },
          {
            id: 'c2',
            providerId: 'minimax',
            model: 'MiniMax-M4',
            label: 'MiniMax · MiniMax-M4',
            status: 'done',
            text: '初稿 B',
            anonymousLabel: '方案 B',
            critique: '方案 A 未考虑并发锁',
          },
        ],
      },
    }
    const session: Session = {
      ...appendBranch(
        { id: 'sess-v4', title: 'v4 归档测试', createdAt: 1000, updatedAt: 2000, rootMessageId: null, messages: [] },
        null,
        [u1, a1]
      ),
      activeLensId: 'review',
    }
    const marginThread: MarginThread = {
      id: 'mt-1',
      sessionId: 'sess-v4',
      hostMessageId: 'uuid-a1',
      anchor: { quoteText: '汇总后的完整结论' },
      turns: [
        { id: 't1', role: 'user', content: '为什么这样设计？', status: 'completed', createdAt: 2100 },
        {
          id: 't2',
          role: 'assistant',
          content: '因为可维护性最高',
          providerId: 'minimax',
          model: 'MiniMax-M4',
          status: 'completed',
          createdAt: 2200,
        },
      ],
      createdAt: 2100,
      updatedAt: 2200,
    }

    // 同时验证 Markdown 导出选项（swarm <details> 与 margin <details>）
    const mdWithAll = formatSessionMarkdown(
      session.title,
      session.messages,
      { includeSwarmMembers: true, includeMarginThreads: true },
      [marginThread]
    )
    assert.ok(mdWithAll.includes('<details>'))
    assert.ok(mdWithAll.includes('初稿 A'))
    assert.ok(mdWithAll.includes('因为可维护性最高'))
    const mdPlain = formatSessionMarkdown(
      session.title,
      session.messages,
      { includeSwarmMembers: false, includeMarginThreads: false },
      [marginThread]
    )
    assert.equal(mdPlain.includes('<details>'), false)

    const zipBlob = await exportArchive([session], {
      marginThreads: [marginThread],
      loadFile: async () => undefined,
    })

    const { official, storage, commit } = createMemoryStores()
    await importArchive(zipBlob, undefined, storage)
    commit()

    assert.equal(official.sessions.length, 1)
    const restored = official.sessions[0]
    assert.equal(restored.id, 'sess-v4')
    assert.equal(restored.activeLensId, 'review')
    assert.equal(restored.messages.length, 2)

    const restoredUser = restored.messages.find((m) => m.role === 'user')
    const restoredAssistant = restored.messages.find((m) => m.role === 'assistant')
    assert.equal(restoredUser?.quotes?.[0]?.text, '关键约束')
    assert.equal(restoredAssistant?.providerId, 'deepseek')
    assert.equal(restoredAssistant?.model, 'deepseek-v4-pro')
    assert.equal(restoredAssistant?.lensId, 'review')
    assert.equal(restoredAssistant?.swarmSnapshot?.crossCritique, true)
    assert.equal(restoredAssistant?.swarmSnapshot?.members.length, 2)
    assert.equal(restoredAssistant?.swarmSnapshot?.members[0]?.critique, '方案 B 缺少边界校验')

    assert.equal(official.marginThreads.length, 1)
    const restoredThread = official.marginThreads[0]
    assert.equal(restoredThread.id, 'mt-1')
    assert.equal(
      restoredThread.hostMessageId,
      restoredAssistant?.id,
      'remapped MarginThread.hostMessageId must match restored assistant message id'
    )
    assert.equal(restoredThread.turns[1]?.content, '因为可维护性最高')
  })

  it('imports legacy v3 archive cleanly and keeps official store intact on mid-import failure', async () => {
    const u1: UserMessage = { id: 'u1', role: 'user', content: 'legacy v3', files: [], createdAt: 1000 }
    const s3 = appendBranch(
      { id: 'sess-v3', title: 'Legacy v3', createdAt: 1000, updatedAt: 1000, rootMessageId: null, messages: [] },
      null,
      [u1]
    )
    const sessionFile = toSessionFile(s3, () => null)
    const v3Zip = await writeArchive([
      {
        name: MANIFEST_PATH,
        blob: new Blob([JSON.stringify({ export_format_version: 3 })], { type: 'application/json' }),
      },
      {
        name: sessionPath(s3.id),
        blob: new Blob([JSON.stringify(sessionFile)], { type: 'application/json' }),
      },
      {
        name: INDEX_PATH,
        blob: new Blob([JSON.stringify([toIndexEntry(sessionFile)])], { type: 'application/json' }),
      },
    ])

    const { official, storage, commit } = createMemoryStores()
    await importArchive(v3Zip, undefined, storage)
    commit()
    assert.equal(official.sessions.length, 1)
    assert.equal(official.sessions[0].id, 'sess-v3')
    assert.equal(official.marginThreads.length, 0)

    // 模拟导入中途异常：正式库已有数据必须完好保留，不得被破坏
    const failingStorage: ImportStagingStorage = {
      addStagingSessions: async () => {
        throw new Error('simulated disk quota exceeded')
      },
      saveStagingFiles: async () => {},
      updateStagingFileTypes: async () => {},
      addStagingMarginThreads: async () => {},
    }
    await assert.rejects(() => importArchive(v3Zip, undefined, failingStorage), /simulated disk quota/)
    assert.equal(official.sessions.length, 1)
    assert.equal(official.sessions[0].id, 'sess-v3', 'official store must remain untouched after failed import')
  })
})
