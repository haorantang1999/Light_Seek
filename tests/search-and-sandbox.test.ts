import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { Table as TableNode } from 'mdast'
import { activateBranchPath, appendBranch, getVisibleMessages } from '../src/services/chat/branches.js'
import {
  buildSessionSearchEntries,
  searchLocalEntries,
} from '../src/services/search/localSearchIndex.js'
import {
  SANDBOX_IFRAME_ATTRS,
  buildSandboxSrcdoc,
  detectPreviewKind,
  isInlineSvgPreviewable,
  referencesExternalAssets,
} from '../src/utils/sandboxHtml.js'
import {
  UTF8_BOM,
  serializeCsvWithBom,
  serializeMarkdownTable,
  serializeTsv,
  tableNodeToMatrix,
} from '../src/utils/tableExport.js'
import { diffLines, extractCleanAddedDiffCode } from '../src/utils/diff.js'
import { BUILTIN_LENSES, matchSlashLensCommand } from '../src/services/chat/lenses.js'
import { composeSystemPrompt } from '../src/services/chat/runtime/requestPrep.js'
import { SYSTEM_PROMPT } from '../src/services/chat/runtime/state.js'
import type { AssistantMessage, Session, UserMessage } from '../src/services/chat/types.js'

describe('Local Full-Text Search & Hidden Branch Path Activation', () => {
  it('indexes hidden branches without binary bloat and flips every ancestor pointer on activation', () => {
    const u1: UserMessage = {
      id: 'u1',
      role: 'user',
      content: '分析分布式事务方案',
      files: [
        {
          id: 'f1',
          serverId: null,
          name: 'design-spec.pdf',
          size: 4096,
          isImage: false,
          mimeType: 'application/pdf',
        },
      ],
      createdAt: 1000,
    }
    const a1Active: AssistantMessage = {
      id: 'a1-active',
      role: 'assistant',
      createdAt: 2000,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: '主线使用两阶段提交。' }],
    }
    const u2Active: UserMessage = { id: 'u2-active', role: 'user', content: '继续主线', files: [], createdAt: 3000 }
    const a2Active: AssistantMessage = {
      id: 'a2-active',
      role: 'assistant',
      createdAt: 4000,
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: '主线第二轮回复。' }],
    }

    const a1Hidden: AssistantMessage = {
      id: 'a1-hidden',
      role: 'assistant',
      createdAt: 2500,
      providerId: 'minimax',
      model: 'MiniMax-M4',
      prefix: true,
      status: 'done',
      blocks: [{ type: 'text', text: '备选分支建议 Saga 模式。' }],
    }
    const u2Hidden: UserMessage = {
      id: 'u2-hidden',
      role: 'user',
      content: '请给出 Saga 补偿代码示例',
      files: [],
      createdAt: 3500,
    }
    const a2Hidden: AssistantMessage = {
      id: 'a2-hidden',
      role: 'assistant',
      createdAt: 4500,
      providerId: 'minimax',
      model: 'MiniMax-M4',
      prefix: true,
      status: 'done',
      blocks: [
        {
          type: 'text',
          text: '下面是 HIDDEN_SAGA_TOKEN 的补偿逻辑：\n```ts\nexport const compensate = () => "rollback"\n```',
        },
      ],
    }

    let session: Session = {
      id: 's-tree',
      title: '分布式事务',
      createdAt: 1000,
      updatedAt: 4500,
      rootMessageId: null,
      messages: [],
    }
    // 先挂隐藏分支，再挂活跃分支使活跃分支占据 selectedChildId
    session = appendBranch(session, null, [u1, a1Hidden, u2Hidden, a2Hidden])
    session = appendBranch(session, u1.id, [a1Active, u2Active, a2Active])

    // 验证初始可见路径不含隐藏节点
    assert.deepEqual(
      getVisibleMessages(session).map((m) => m.id),
      ['u1', 'a1-active', 'u2-active', 'a2-active']
    )

    const entries = buildSessionSearchEntries(session)
    assert.equal(entries.length, 7)

    // 验证附件文件名入索引且无二进制内容
    const u1Entry = entries.find((e) => e.messageId === 'u1')
    assert.deepEqual(u1Entry?.attachmentNames, ['design-spec.pdf'])

    const visibleMap = new Map<string, Set<string>>([
      ['s-tree', new Set(getVisibleMessages(session).map((m) => m.id))],
    ])
    const hits = searchLocalEntries(
      entries,
      'HIDDEN_SAGA_TOKEN',
      { hasCode: true, providerId: 'minimax' },
      visibleMap,
      5000
    )
    assert.equal(hits.length, 1)
    assert.equal(hits[0].entry.messageId, 'a2-hidden')
    assert.equal(hits[0].isHiddenBranch, true)
    assert.deepEqual(hits[0].entry.ancestorPath, ['u1', 'a1-hidden', 'u2-hidden', 'a2-hidden'])

    // 激活祖先路径：所有父节点指针精准拨正，使深层隐藏节点可见
    const activated = activateBranchPath(session, hits[0].entry.ancestorPath)
    assert.deepEqual(
      getVisibleMessages(activated).map((m) => m.id),
      ['u1', 'a1-hidden', 'u2-hidden', 'a2-hidden']
    )
  })
})

describe('Read-Only Sandbox Preview Security & CSP', () => {
  it('forbids allow-same-origin and sets no-referrer on sandbox iframe attributes', () => {
    assert.equal(SANDBOX_IFRAME_ATTRS.sandbox, 'allow-scripts')
    assert.equal(SANDBOX_IFRAME_ATTRS.sandbox.includes('allow-same-origin'), false)
    assert.equal(SANDBOX_IFRAME_ATTRS.sandbox.includes('allow-top-navigation'), false)
    assert.equal(SANDBOX_IFRAME_ATTRS.referrerPolicy, 'no-referrer')
  })

  it('blocks external network by default in CSP and gates static HTTPS CDN behind explicit allowCdn flag', () => {
    const html = '<html><head><title>Demo</title></head><body><script src="https://cdn.example.com/lib.js"></script></body></html>'
    assert.equal(detectPreviewKind('html', html), 'html')
    assert.equal(referencesExternalAssets(html), true)

    const strictDoc = buildSandboxSrcdoc(html, 'html', { allowCdn: false })
    assert.ok(strictDoc.includes("default-src 'none'"))
    assert.ok(strictDoc.includes("connect-src 'none'"))
    assert.equal(strictDoc.includes("script-src 'unsafe-inline' 'unsafe-eval' https:"), false)

    const cdnDoc = buildSandboxSrcdoc(html, 'html', { allowCdn: true })
    assert.ok(cdnDoc.includes("script-src 'unsafe-inline' 'unsafe-eval' https:"))
    assert.ok(cdnDoc.includes("connect-src 'none'"), 'fetch/XHR must remain blocked even with CDN enabled')

    const svg = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" /></svg>'
    assert.equal(detectPreviewKind('svg', svg), 'svg')
    assert.equal(isInlineSvgPreviewable('svg', svg), true)
    assert.equal(isInlineSvgPreviewable('svg', `<svg>${'x'.repeat(70_000)}</svg>`), false)
  })
})

describe('Table Export (UTF-8 BOM CSV, TSV, Markdown) & Diff Clean Code', () => {
  it('exports RFC 4180 CSV with UTF-8 BOM and strips citations while preserving math in TSV', () => {
    const tableNode = {
      type: 'table',
      children: [
        {
          type: 'tableRow',
          children: [
            { type: 'tableCell', children: [{ type: 'text', value: '字段,名称' }] },
            { type: 'tableCell', children: [{ type: 'text', value: '说明"带引号"' }] },
            { type: 'tableCell', children: [{ type: 'text', value: '公式' }] },
          ],
        },
        {
          type: 'tableRow',
          children: [
            {
              type: 'tableCell',
              children: [
                { type: 'text', value: '第一行' },
                { type: 'break' },
                { type: 'text', value: '第二行[citation:2]' },
              ],
            },
            { type: 'tableCell', children: [{ type: 'text', value: '纯文本[citation:1]' }] },
            { type: 'tableCell', children: [{ type: 'inlineMath', value: 'E = mc^2' }] },
          ],
        },
      ],
    } as unknown as TableNode

    const matrix = tableNodeToMatrix(tableNode)
    assert.deepEqual(matrix, [
      ['字段,名称', '说明"带引号"', '公式'],
      ['第一行\n第二行', '纯文本', 'E = mc^2'],
    ])

    const csv = serializeCsvWithBom(matrix)
    assert.ok(csv.startsWith(UTF8_BOM), 'CSV must start with UTF-8 BOM (\\uFEFF)')
    const csvLines = csv.slice(1).split('\r\n')
    assert.equal(csvLines[0], '"字段,名称","说明""带引号""",公式')
    assert.equal(csvLines[1], '"第一行\n第二行",纯文本,E = mc^2')

    const tsv = serializeTsv(matrix)
    assert.equal(tsv.includes('[citation:'), false)
    assert.ok(tsv.includes('E = mc^2'))

    const md = serializeMarkdownTable(matrix)
    assert.ok(md.includes('| 字段,名称 | 说明"带引号" | 公式 |'))
    assert.ok(md.includes('第一行<br>第二行'))
  })

  it('extracts clean updated code from unified diff and computes line/word diffs', () => {
    const diffSample = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,4 @@',
      ' const x = 1',
      '-const y = 2',
      '+const y = 20',
      '+const z = x + y',
      ' export { y }',
    ].join('\n')

    assert.equal(
      extractCleanAddedDiffCode(diffSample),
      ['const x = 1', 'const y = 20', 'const z = x + y', 'export { y }'].join('\n')
    )

    const diff = diffLines('hello old world\nkeep', 'hello new world\nkeep')
    assert.equal(diff.some((d) => d.op === 'remove' && Boolean(d.wordTokens?.length)), true)
    assert.equal(diff.some((d) => d.op === 'add' && Boolean(d.wordTokens?.length)), true)
  })
})

describe('Chat Lenses & DeepSeek System Prompt Isolation', () => {
  it('isolates DeepSeek SYSTEM_PROMPT strictly to deepseek while applying lens patches to all providers', () => {
    const concise = BUILTIN_LENSES.find((lens) => lens.id === 'concise')
    assert.ok(concise)

    const deepseekSys = composeSystemPrompt('deepseek', concise)
    assert.ok(deepseekSys.includes(SYSTEM_PROMPT), 'DeepSeek must retain SYSTEM_PROMPT')
    assert.ok(deepseekSys.includes(concise.instructionPatch), 'DeepSeek must append active lens patch')

    for (const providerId of ['minimax', 'kimi', 'qwen', 'glm', 'opencode-go']) {
      const otherSys = composeSystemPrompt(providerId, concise)
      assert.equal(
        otherSys.includes(SYSTEM_PROMPT),
        false,
        `${providerId} must NEVER receive DeepSeek SYSTEM_PROMPT`
      )
      assert.equal(otherSys, concise.instructionPatch)
      assert.equal(composeSystemPrompt(providerId, null), '')
    }

    const parsed = matchSlashLensCommand('/concise 总结这三个方案的取舍')
    assert.equal(parsed?.lens.id, 'concise')
    assert.equal(parsed?.remainder, '总结这三个方案的取舍')
    assert.equal(matchSlashLensCommand('normal text'), null)
  })
})
