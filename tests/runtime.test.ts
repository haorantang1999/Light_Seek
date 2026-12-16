import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { shouldExtractPdfText } from '../src/services/chat/runtime/requestPrep.js'
import {
  runtimeState,
  settleInterrupted,
  sortSessions,
  touchSession,
  trimSessionCache,
  useChatStore,
} from '../src/services/chat/runtime/state.js'
import { cleanGeneratedTitle } from '../src/services/chat/runtime/titleService.js'
import { useSettings } from '../src/services/settings.js'
import type { Session } from '../src/services/chat/types.js'

describe('Phase 3: runtime modules (titleService, state, requestPrep)', () => {
  it('cleans generated titles by stripping quotes, punctuation, and extra whitespace', () => {
    assert.equal(cleanGeneratedTitle('「查询 LLM 内核项目。」'), '查询 LLM 内核项目')
    assert.equal(cleanGeneratedTitle('  "Hello   World!"  '), 'Hello World')
    assert.equal(cleanGeneratedTitle('《测试》？').length > 0, true)
  })

  it('settles pending/streaming replies to stopped when loading interrupted sessions', () => {
    const session: Session = {
      id: 's1',
      title: 'Test',
      createdAt: 1,
      updatedAt: 100,
      rootMessageId: 'u1',
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: 'hi',
          files: [],
          createdAt: 1,
          parentId: null,
          selectedChildId: 'a1',
        },
        {
          id: 'a1',
          role: 'assistant',
          createdAt: 2,
          parentId: 'u1',
          selectedChildId: null,
          status: 'streaming',
          blocks: [{ type: 'text', text: 'partial' }],
          model: 'deepseek-flash',
          thinking: false,
          search: false,
        },
      ],
    }
    const settled = settleInterrupted(session)
    assert.equal(settled.messages[1].role === 'assistant' ? settled.messages[1].status : '', 'stopped')
  })

  it('evicts oldest idle sessions beyond SESSION_CACHE_LIMIT while preserving active session', () => {
    const prevState = useChatStore.getState()
    try {
      const cache: Record<string, Session> = {}
      for (let i = 1; i <= 7; i++) {
        const id = `cache-${i}`
        cache[id] = {
          id,
          title: id,
          createdAt: i,
          updatedAt: i,
          rootMessageId: null,
          messages: [],
        }
        touchSession(id)
      }
      useChatStore.setState({ sessionCache: cache, activeId: 'cache-1', streaming: {} })
      trimSessionCache()
      const kept = Object.keys(useChatStore.getState().sessionCache)
      assert.equal(kept.length, 5)
      assert.ok(kept.includes('cache-1'))
      assert.ok(!kept.includes('cache-2'))
      assert.ok(!kept.includes('cache-3'))
    } finally {
      runtimeState.sessionAccess.clear()
      useChatStore.setState(prevState)
    }
  })

  it('sorts summaries descending by updatedAt and resolves shouldExtractPdfText via ModelSpec', () => {
    const sorted = sortSessions([
      { id: 'a', title: 'A', createdAt: 1, updatedAt: 10 },
      { id: 'b', title: 'B', createdAt: 1, updatedAt: 30 },
      { id: 'c', title: 'C', createdAt: 1, updatedAt: 20 },
    ])
    assert.deepEqual(
      sorted.map((s) => s.id),
      ['b', 'c', 'a']
    )

    const prevFetched = useSettings.getState().fetchedModels
    try {
      useSettings.setState({
        fetchedModels: {
          ...prevFetched,
          'opencode-go': [{ id: 'go-openai-m', recommendedApi: 'openai' }],
        },
      })
      assert.equal(shouldExtractPdfText('qwen', 'qwen4-max'), true)
      assert.equal(shouldExtractPdfText('minimax', 'MiniMax-M4'), true)
      assert.equal(shouldExtractPdfText('glm', 'glm-5.4'), false)
      assert.equal(shouldExtractPdfText('opencode-go', 'go-openai-m'), true)
    } finally {
      useSettings.setState({ fetchedModels: prevFetched })
    }
  })
})
