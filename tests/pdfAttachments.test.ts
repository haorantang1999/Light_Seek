import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { extractPdfText } from '../src/services/pdfText.js'
import { ApiError, uploadFile } from '../src/services/api/client.js'
import { readInlineData } from '../src/services/attachments.js'
import { inlineUser, prepareFiles, shouldExtractPdfText } from '../src/services/chat/runtime/requestPrep.js'
import { toFileBlocks } from '../src/services/chat/reply.js'
import { toOpenAIParts } from '../src/services/api/adapters/openai-compatible.js'
import { useSettings } from '../src/services/settings.js'

/** 构造一个最小但完全合规的 PDF（单页或多页），供 pdfjs-dist 真实解析 */
const createMinimalPdf = (pages: string[]): Uint8Array => {
  const objects: string[] = []
  const addObj = (body: string) => {
    objects.push(body)
    return objects.length
  }

  // 1: Catalog, 2: Pages, 3: Helvetica Font
  addObj('<< /Type /Catalog /Pages 2 0 R >>')
  addObj('') // 占位，后面填 Kids
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')

  const pageIds: number[] = []
  for (const text of pages) {
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
    const stream = text ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : ''
    const contentId = addObj(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`
    )
    pageIds.push(pageId)
  }

  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  let out = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (let i = 0; i < objects.length; i++) {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

describe('PDF extraction & OpenAI-compatible (Qwen) PDF support', () => {
  it('extracts multi-page PDF text via pdfjs-dist and passes it through toOpenAIParts', async () => {
    const pdfBytes = createMinimalPdf([
      'Scalable Diffusion Models with Transformers',
      'VLM spatial reasoning benchmark results',
    ])
    const blob = new Blob([pdfBytes], { type: 'application/pdf' })

    const extracted = await extractPdfText(blob)
    assert.equal(extracted.numPages, 2)
    assert.equal(extracted.truncated, false)
    assert.match(extracted.text, /第 1\/2 页/)
    assert.match(extracted.text, /Scalable Diffusion Models with Transformers/)
    assert.match(extracted.text, /第 2\/2 页/)
    assert.match(extracted.text, /VLM spatial reasoning benchmark results/)

    const inline = await readInlineData(blob, 'paper.pdf', undefined, { pdfAsText: true })
    assert.equal(inline.kind, 'text')
    assert.match(inline.text, /Scalable Diffusion Models with Transformers/)

    const blocks = toFileBlocks([
      {
        id: 'f1',
        serverId: null,
        name: 'paper.pdf',
        size: blob.size,
        isImage: false,
        mimeType: 'application/pdf',
        inline,
      },
    ])
    const parts = toOpenAIParts([...blocks, { type: 'text', text: '请总结这篇论文' }])
    assert.equal(parts.length, 2)
    assert.equal(parts[0].type, 'text')
    assert.match(parts[0].text, /【附件：paper\.pdf】/)
    assert.match(parts[0].text, /VLM spatial reasoning benchmark results/)
    assert.equal(parts[1].type, 'text')
    assert.equal(parts[1].text, '请总结这篇论文')
  })

  it('keeps base64 document block for Anthropic-compatible providers when pdfAsText is false', async () => {
    const pdfBytes = createMinimalPdf(['Anthropic native PDF'])
    const blob = new Blob([pdfBytes], { type: 'application/pdf' })

    const inline = await readInlineData(blob, 'native.pdf')
    assert.equal(inline.kind, 'document')
    assert.equal(inline.mediaType, 'application/pdf')
    assert.ok(inline.data.length > 0)
  })

  it('throws localized uploadPdfNoExtractableText for scanned/empty PDFs in text extraction mode', async () => {
    const emptyPdf = createMinimalPdf([''])
    const blob = new Blob([emptyPdf], { type: 'application/pdf' })

    await assert.rejects(
      () => readInlineData(blob, 'scan.pdf', undefined, { pdfAsText: true }),
      (error: unknown) =>
        error instanceof ApiError && error.localMessage?.key === 'uploadPdfNoExtractableText'
    )
  })

  it('extracts PDF text for providers without native PDF support and blocks images locally on non-vision models', async () => {
    assert.equal(shouldExtractPdfText('qwen', 'qwen4-max'), true)
    assert.equal(shouldExtractPdfText('minimax', 'MiniMax-M4'), true)
    assert.equal(shouldExtractPdfText('kimi', 'kimi-k3.1-pro'), true)
    assert.equal(shouldExtractPdfText('glm', 'glm-5.3'), true)
    assert.equal(shouldExtractPdfText('glm', 'glm-5.4'), false)

    const ac = new AbortController()
    const imgQuestion = {
      id: 'u-img',
      role: 'user' as const,
      content: 'see image',
      files: [
        {
          id: 'img-1',
          serverId: null,
          name: 'pic.png',
          size: 128,
          isImage: true,
          mimeType: 'image/png',
        },
      ],
      createdAt: 1,
    }
    await assert.rejects(
      () =>
        inlineUser(imgQuestion, new Map(), ac.signal, async () => undefined, 'glm-5.3', 'glm'),
      (error: unknown) =>
        error instanceof ApiError && error.localMessage?.key === 'uploadModelNoVision'
    )
    await assert.rejects(
      () =>
        prepareFiles(
          's-ds',
          { history: [], question: imgQuestion },
          ac.signal,
          'deepseek',
          'deepseek-v4-pro'
        ),
      (error: unknown) =>
        error instanceof ApiError && error.localMessage?.key === 'uploadModelNoVision'
    )
  })
})

describe('Cross-provider Files API upload (Swarm DeepSeek member when current provider is MiniMax)', () => {
  it('uploads to DeepSeek Files API when providerId is explicitly deepseek despite current provider being minimax', async () => {
    const prevProviderId = useSettings.getState().providerId
    let capturedUrl = ''
    let capturedAuth = ''
    let capturedBeta = ''
    const mockFetch = async (input: string, init?: RequestInit) => {
      capturedUrl = input
      const headers = new Headers(init?.headers)
      capturedAuth = headers.get('x-api-key') ?? ''
      capturedBeta = headers.get('anthropic-beta') ?? ''
      return new Response(
        JSON.stringify({
          id: 'file-api-test-123',
          filename: 'paper.pdf',
          size_bytes: 128,
          mime_type: 'application/pdf',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }
    try {
      useSettings.setState({ providerId: 'minimax' })

      const file = new File([createMinimalPdf(['test'])], 'paper.pdf', {
        type: 'application/pdf',
      })
      const result = await uploadFile(
        'sk-deepseek-key',
        file,
        'rich_layout_recognition',
        undefined,
        'deepseek',
        mockFetch
      )
      assert.equal(result.id, 'file-api-test-123')
      assert.equal(capturedUrl, 'https://api.deepseek.com/anthropic/v1/files')
      assert.equal(capturedAuth, 'sk-deepseek-key')
      assert.equal(capturedBeta, 'files-api-2025-04-14')

      await assert.rejects(
        () =>
          uploadFile(
            'sk-minimax-key',
            file,
            'rich_layout_recognition',
            undefined,
            'minimax',
            mockFetch
          ),
        (error: unknown) =>
          error instanceof ApiError && error.localMessage?.key === 'uploadUnsupportedByProvider'
      )
    } finally {
      useSettings.setState({ providerId: prevProviderId })
    }
  })
})
