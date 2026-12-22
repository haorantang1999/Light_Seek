import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'

;(globalThis as Record<string, unknown>).document = {
  visibilityState: 'visible',
  querySelector: () => null,
}
// eslint-disable-next-line no-console
console.error = () => {}

const { extractOfficeText, isOfficeTextExt } = await import('../src/services/officeText.js')
const { needsVision, readInlineData, validateInlineFile } = await import(
  '../src/services/attachments.js'
)
const { localMessageFor } = await import('../src/services/api/adapters/http.js')
const { useSettings } = await import('../src/services/settings.js')
const { useChatStore } = await import('../src/services/chat/store.js')
const { runtimeState } = await import('../src/services/chat/runtime/state.js')
const { prepareFiles } = await import('../src/services/chat/runtime/requestPrep.js')
const { appendBranch } = await import('../src/services/chat/branches.js')
import type { UserMessage } from '../src/services/chat/types.js'

const makeZipBlob = (entries: Record<string, string | Uint8Array>, mime: string): Blob => {
  const packed: Record<string, Uint8Array> = {}
  for (const [path, content] of Object.entries(entries)) {
    packed[path] = typeof content === 'string' ? strToU8(content) : content
  }
  const bytes = zipSync(packed)
  return new Blob([Uint8Array.from(bytes)], { type: mime })
}

describe('Office Open XML client-side extraction (.docx / .pptx / .xlsx)', () => {
  it('extracts paragraphs, tables, footnotes, and XML entities from .docx while skipping embedded images', async () => {
    const docxBlob = makeZipBlob(
      {
        'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
          <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:r><w:t>发明专利申请：TriContract &amp; 协议验证</w:t></w:r></w:p>
              <w:tbl>
                <w:tr>
                  <w:tc><w:p><w:r><w:t>权利要求</w:t></w:r></w:p></w:tc>
                  <w:tc><w:p><w:r><w:t>技术特征 &lt;1&gt;</w:t></w:r></w:p></w:tc>
                </w:tr>
              </w:tbl>
            </w:body>
          </w:document>`,
        'word/footnotes.xml': `<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:footnote><w:p><w:r><w:t>实施例说明</w:t></w:r></w:p></w:footnote>
        </w:footnotes>`,
        // 模拟专利附带的大体积图片，提取阶段应被完全跳过
        'word/media/patent_fig1.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]),
      },
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )

    assert.equal(isOfficeTextExt('TriContract_专利.docx'), true)
    assert.equal(needsVision('TriContract_专利.docx', false), false)

    const fileObj = new File([docxBlob], 'TriContract_专利.docx')
    assert.equal(validateInlineFile(fileObj), null, 'non-DeepSeek inline validator must accept .docx')

    const inline = await readInlineData(docxBlob, 'TriContract_专利.docx')
    assert.equal(inline.kind, 'text')
    assert.ok(inline.text.includes('发明专利申请：TriContract & 协议验证'))
    assert.ok(inline.text.includes('权利要求\t技术特征 <1>'))
    assert.ok(inline.text.includes('实施例说明'))
  })

  it('extracts .pptx slides in numeric order and .xlsx sharedStrings + numeric cells', async () => {
    const pptxBlob = makeZipBlob(
      {
        'ppt/slides/slide10.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:t>第十页结论</a:t></a:p></p:sld>',
        'ppt/slides/slide2.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:t>第二页架构</a:t></a:p></p:sld>',
        'ppt/slides/slide1.xml': '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:t>第一页封面</a:t></a:p></p:sld>',
      },
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    )
    const pptxRes = await extractOfficeText(pptxBlob, 'deck.pptx')
    assert.ok(pptxRes.text.indexOf('第一页封面') < pptxRes.text.indexOf('第二页架构'))
    assert.ok(pptxRes.text.indexOf('第二页架构') < pptxRes.text.indexOf('第十页结论'))

    const xlsxBlob = makeZipBlob(
      {
        'xl/sharedStrings.xml':
          '<sst><si><t>指标</t></si><si><r><t>耗时</t></r><r><t>(ms)</t></r></si></sst>',
        'xl/worksheets/sheet1.xml':
          '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c t="inlineStr"><is><t>P99</t></is></c><c><v>42</v></c></row></sheetData></worksheet>',
      },
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
    const xlsxRes = await extractOfficeText(xlsxBlob, 'metrics.xlsx')
    assert.ok(xlsxRes.text.includes('指标\t耗时(ms)'))
    assert.ok(xlsxRes.text.includes('P99\t42'))
  })

  it('throws clear localized ApiError for corrupted or image-only .docx files', async () => {
    const corrupt = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'application/octet-stream' })
    await assert.rejects(
      () => readInlineData(corrupt, 'broken.docx'),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        'localMessage' in error &&
        (error as { localMessage?: { key?: string } }).localMessage?.key === 'uploadOfficeExtractFailed'
    )

    const emptyDocx = makeZipBlob(
      {
        'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>',
      },
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )
    await assert.rejects(
      () => readInlineData(emptyDocx, 'scanned-only.docx'),
      (error: unknown) =>
        typeof error === 'object' &&
        error !== null &&
        'localMessage' in error &&
        (error as { localMessage?: { key?: string } }).localMessage?.key ===
          'uploadOfficeNoExtractableText'
    )
  })
})

describe('DeepSeek text-only model (.docx with images) fallback & error localization', () => {
  it('inlines extracted .docx text for deepseek-v4-pro (vision:false) without mutating persisted serverId', async () => {
    useSettings.setState({
      providerId: 'deepseek',
      model: 'deepseek-v4-pro',
      apiKey: 'sk-ds',
      apiKeys: { deepseek: 'sk-ds' },
      fetchedModels: {},
    })

    const docxBlob = makeZipBlob(
      {
        'word/document.xml':
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>专利说明书正文内容</w:t></w:r></w:p></w:body></w:document>',
        'word/media/fig1.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      },
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    )

    const userMsg: UserMessage = {
      id: 'u-docx',
      role: 'user',
      content: 'review这个专利，找问题',
      files: [
        {
          id: 'file-local-1',
          serverId: 'file-api-rich-layout-123',
          name: 'TriContract_专利.docx',
          size: docxBlob.size,
          isImage: false,
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        },
      ],
      createdAt: 1,
    }
    const session = appendBranch(
      { id: 's-docx', title: '专利审查', createdAt: 1, updatedAt: 1, rootMessageId: null, messages: [] },
      null,
      [userMsg]
    )
    useChatStore.setState({
      ready: true,
      importingHistory: false,
      streaming: {},
      activeId: 's-docx',
      sessionCache: { 's-docx': session },
      sessions: [{ id: 's-docx', title: '专利审查', createdAt: 1, updatedAt: 1 }],
    })
    runtimeState.pendingFiles.set('s-docx', [{ id: 'file-local-1', blob: docxBlob }])

    try {
      const controller = new AbortController()
      // 1. 纯文本模型 deepseek-v4-pro：自动提取纯文本内联，剥离含图 rich_layout serverId
      const forPro = await prepareFiles(
        's-docx',
        { history: [], question: userMsg },
        controller.signal,
        'deepseek',
        'deepseek-v4-pro'
      )
      assert.equal(forPro.question.files[0]?.serverId, null)
      assert.equal(forPro.question.files[0]?.inline?.kind, 'text')
      if (forPro.question.files[0]?.inline?.kind === 'text') {
        assert.ok(forPro.question.files[0].inline.text.includes('专利说明书正文内容'))
      }

      // 2. 会话内持久化的 serverId 必须原样保留，供支持视觉的 deepseek-flash 继续使用版面解析能力
      const persistedFile = useChatStore
        .getState()
        .sessionCache['s-docx'].messages.find((m) => m.id === 'u-docx')
      assert.equal(persistedFile?.role, 'user')
      assert.equal(persistedFile.files[0]?.serverId, 'file-api-rich-layout-123')

      const forFlash = await prepareFiles(
        's-docx',
        { history: [], question: userMsg },
        controller.signal,
        'deepseek',
        'deepseek-flash'
      )
      assert.equal(forFlash.question.files[0]?.serverId, 'file-api-rich-layout-123')
      assert.equal(forFlash.question.files[0]?.inline, undefined)
    } finally {
      runtimeState.pendingFiles.delete('s-docx')
    }
  })

  it('localizes DeepSeek rich_layout_recognition contains-images server error clearly', () => {
    const msg = localMessageFor(
      "messages.0.content.0: file-api-482c6135-95cf-4024-aafd-39a782852125 was parsed with 'rich_layout_recognition' and contains images, which are not supported by this model",
      400
    )
    assert.equal(msg?.key, 'replyRichLayoutContainsImages')
  })
})
