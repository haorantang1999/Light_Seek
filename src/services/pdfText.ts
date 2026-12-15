import { throwIfAborted } from '../utils/abort.js'

/** 单份 PDF 提取文本的最大字符数，避免超大文档撑爆上下文窗口 */
export const MAX_PDF_TEXT_CHARS = 200_000

export type ExtractedPdfText = {
  text: string
  numPages: number
  truncated: boolean
}

type PdfjsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs')

let pdfjsLoader: Promise<PdfjsModule> | null = null

/**
 * 按需加载 pdfjs-dist（legacy ESM 构建 + 内联 fake worker）。
 * 这样在 Tauri WebView2、普通浏览器和 Node 测试环境下都不依赖外部 worker URL，
 * 且会被 rspack 拆分为异步 chunk，不影响首屏加载体积。
 */
const loadPdfjs = (): Promise<PdfjsModule> => {
  if (!pdfjsLoader) {
    pdfjsLoader = (async () => {
      const worker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs')
      ;(globalThis as Record<string, unknown>).pdfjsWorker = worker
      return import('pdfjs-dist/legacy/build/pdf.mjs')
    })().catch((error: unknown) => {
      pdfjsLoader = null
      throw error
    })
  }
  return pdfjsLoader
}

/** 把 pdfjs 单页的 TextContent items 拼成可读文本，保留换行与合理词间空格 */
const joinPageItems = (items: readonly unknown[]): string => {
  const lines: string[] = []
  let current = ''
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || !('str' in raw)) {
      continue
    }
    const item = raw as { str?: unknown; hasEOL?: unknown }
    const str = typeof item.str === 'string' ? item.str : ''
    if (str) {
      if (
        current &&
        !current.endsWith(' ') &&
        !current.endsWith('-') &&
        !str.startsWith(' ') &&
        /[A-Za-z0-9]$/.test(current) &&
        /^[A-Za-z0-9]/.test(str)
      ) {
        current += ' '
      }
      current += str
    }
    if (item.hasEOL) {
      lines.push(current.trimEnd())
      current = ''
    }
  }
  if (current.trim()) {
    lines.push(current.trimEnd())
  }
  return lines.join('\n').trim()
}

/**
 * 客户端提取 PDF 文本内容，用于不支持原生 PDF document 块的通道（如 Qwen OpenAI 兼容接口）。
 * 纯扫描件若未提取到文本，返回空字符串，由调用方决定报错或提示。
 */
export const extractPdfText = async (
  source: Blob | Uint8Array,
  signal?: AbortSignal
): Promise<ExtractedPdfText> => {
  throwIfAborted(signal)
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer())
  throwIfAborted(signal)

  const pdfjs = await loadPdfjs()
  throwIfAborted(signal)

  const loadingTask = pdfjs.getDocument({
    data: bytes,
    useSystemFonts: true,
    isEvalSupported: false,
    // 0 = ERRORS only，避免 pdfjs 在控制台刷大量字体警告
    verbosity: 0,
  })

  const doc = await loadingTask.promise
  try {
    const numPages = doc.numPages
    const parts: string[] = []
    let totalChars = 0
    let truncated = false

    for (let pageNum = 1; pageNum <= numPages; pageNum++) {
      throwIfAborted(signal)
      const page = await doc.getPage(pageNum)
      try {
        const content = await page.getTextContent()
        const pageText = joinPageItems(content.items)
        if (!pageText) {
          continue
        }
        const section = `--- 第 ${pageNum}/${numPages} 页 ---\n${pageText}`
        if (totalChars + section.length > MAX_PDF_TEXT_CHARS) {
          const remaining = MAX_PDF_TEXT_CHARS - totalChars
          if (remaining > 0) {
            parts.push(section.slice(0, remaining))
          }
          truncated = true
          break
        }
        parts.push(section)
        totalChars += section.length + 2
      } finally {
        page.cleanup()
      }
    }

    let text = parts.join('\n\n').trim()
    if (text && truncated) {
      text += `\n\n[注：该 PDF 共 ${numPages} 页，正文过长已截断至前 ${MAX_PDF_TEXT_CHARS} 字符]`
    }
    return { text, numPages, truncated }
  } finally {
    await doc.destroy().catch(() => {})
  }
}
