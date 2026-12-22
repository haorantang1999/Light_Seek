import { strFromU8, unzipSync } from 'fflate'
import { throwIfAborted } from '../utils/abort.js'

/** 单份 Office 文档提取文本的最大字符数，避免超大文档撑爆上下文窗口 */
export const MAX_OFFICE_TEXT_CHARS = 200_000

/** 支持客户端纯文本提取的 Office Open XML 扩展名 */
export const OFFICE_TEXT_EXTS = new Set(['docx', 'pptx', 'xlsx'])

export type ExtractedOfficeText = {
  text: string
  truncated: boolean
}

const getExt = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export const isOfficeTextExt = (name: string): boolean => OFFICE_TEXT_EXTS.has(getExt(name))

/** 解码 XML 命名与数字字符实体 */
const decodeXmlEntities = (value: string): string =>
  value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default: {
        const code =
          entity.startsWith('#x') || entity.startsWith('#X')
            ? Number.parseInt(entity.slice(2), 16)
            : Number.parseInt(entity.slice(1), 10)
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
          return match
        }
        try {
          return String.fromCodePoint(code)
        } catch {
          return match
        }
      }
    }
  })

/** 清理多余空行并去首尾空白 */
const normalizeExtractedText = (raw: string): string =>
  raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/** 提取 WordprocessingML（document.xml / header / footer / footnotes）正文与表格文本 */
const extractWordXmlText = (xml: string): string => {
  const out: string[] = []
  let inText = false
  let inTableCell = false
  let cellHasText = false
  const tagRegex = /<[^>]+>|[^<]+/g
  let match: RegExpExecArray | null

  while ((match = tagRegex.exec(xml)) !== null) {
    const token = match[0]
    if (!token.startsWith('<')) {
      if (inText) {
        out.push(decodeXmlEntities(token))
        if (inTableCell) {
          cellHasText = true
        }
      }
      continue
    }

    if (/^<w:t(?:\s|>)/.test(token) && !token.endsWith('/>')) {
      inText = true
    } else if (/^<\/w:t\s*>/.test(token)) {
      inText = false
    } else if (/^<w:tc(?:\s|>)/.test(token)) {
      inTableCell = true
      cellHasText = false
    } else if (/^<\/w:tc\s*>/.test(token)) {
      if (out.at(-1) === ' ') {
        out.pop()
      }
      if (cellHasText) {
        out.push('\t')
      }
      inTableCell = false
      cellHasText = false
    } else if (/^<\/w:tr\s*>/.test(token)) {
      while (out.at(-1) === '\t' || out.at(-1) === ' ') {
        out.pop()
      }
      out.push('\n')
    } else if (/^<\/w:p\s*>/.test(token)) {
      if (!inTableCell) {
        out.push('\n')
      } else if (cellHasText) {
        out.push(' ')
      }
    } else if (/^<w:(?:br|cr)\b/.test(token)) {
      out.push('\n')
    } else if (/^<w:tab\b/.test(token)) {
      out.push('\t')
    }
  }
  return normalizeExtractedText(out.join(''))
}

/** 提取 DrawingML（PPTX 幻灯片）文本 */
const extractPresentationXmlText = (xml: string): string => {
  const out: string[] = []
  let inText = false
  const tagRegex = /<[^>]+>|[^<]+/g
  let match: RegExpExecArray | null

  while ((match = tagRegex.exec(xml)) !== null) {
    const token = match[0]
    if (!token.startsWith('<')) {
      if (inText) {
        out.push(decodeXmlEntities(token))
      }
      continue
    }
    if (/^<a:t(?:\s|>)/.test(token) && !token.endsWith('/>')) {
      inText = true
    } else if (/^<\/a:t\s*>/.test(token)) {
      inText = false
    } else if (/^<\/a:p\s*>/.test(token) || /^<a:br\b/.test(token)) {
      out.push('\n')
    }
  }
  return normalizeExtractedText(out.join(''))
}

/** 解析 XLSX sharedStrings.xml */
const parseSharedStrings = (xml: string): string[] => {
  const strings: string[] = []
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g
  let siMatch: RegExpExecArray | null
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const body = siMatch[1]
    const parts: string[] = []
    const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
    let tMatch: RegExpExecArray | null
    while ((tMatch = tRegex.exec(body)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]))
    }
    strings.push(parts.join(''))
  }
  return strings
}

/** 解析单张 XLSX worksheet XML 为按行 TSV */
const extractWorksheetXmlText = (xml: string, sharedStrings: readonly string[]): string => {
  const rows: string[] = []
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch: RegExpExecArray | null
  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const cells: string[] = []
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellRegex.exec(rowMatch[1])) !== null) {
      const attrs = cellMatch[1]
      const content = cellMatch[2]
      const typeMatch = /\bt="([^"]+)"/.exec(attrs)
      const cellType = typeMatch?.[1] ?? ''
      if (cellType === 's') {
        const vMatch = /<v>(\d+)<\/v>/.exec(content)
        const idx = vMatch ? Number.parseInt(vMatch[1], 10) : -1
        cells.push(sharedStrings[idx] ?? '')
      } else if (cellType === 'inlineStr') {
        const parts: string[] = []
        const tRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
        let tMatch: RegExpExecArray | null
        while ((tMatch = tRegex.exec(content)) !== null) {
          parts.push(decodeXmlEntities(tMatch[1]))
        }
        cells.push(parts.join(''))
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(content)
        cells.push(vMatch ? decodeXmlEntities(vMatch[1]) : '')
      }
    }
    const line = cells.join('\t').trimEnd()
    if (line.trim()) {
      rows.push(line)
    }
  }
  return rows.join('\n')
}

const numericSort = (paths: string[]): string[] =>
  [...paths].sort((a, b) => {
    const numA = Number.parseInt(/(\d+)\.xml$/i.exec(a)?.[1] ?? '0', 10)
    const numB = Number.parseInt(/(\d+)\.xml$/i.exec(b)?.[1] ?? '0', 10)
    return numA - numB || a.localeCompare(b)
  })

const shouldUnzipEntry = (ext: string, path: string): boolean => {
  const lower = path.toLowerCase()
  if (ext === 'docx') {
    return (
      lower === 'word/document.xml' ||
      lower === 'word/footnotes.xml' ||
      lower === 'word/endnotes.xml' ||
      /^word\/(?:header|footer)\d*\.xml$/.test(lower)
    )
  }
  if (ext === 'pptx') {
    return /^ppt\/slides\/slide\d+\.xml$/.test(lower)
  }
  if (ext === 'xlsx') {
    return lower === 'xl/sharedstrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(lower)
  }
  return false
}

/**
 * 客户端零外部依赖提取 Office Open XML（.docx / .pptx / .xlsx）纯文本：
 * - 借助 fflate 的 filter 仅解压文字 XML，完全跳过内嵌图片（word/media/*），兼顾速度与内存；
 * - 用于不支持 Files API 的厂商，以及 DeepSeek 纯文本模型（如 deepseek-v4-pro）规避含图文档报错。
 */
export const extractOfficeText = async (
  source: Blob | Uint8Array,
  name: string,
  signal?: AbortSignal
): Promise<ExtractedOfficeText> => {
  throwIfAborted(signal)
  const ext = getExt(name)
  if (!OFFICE_TEXT_EXTS.has(ext)) {
    throw new Error(`Unsupported Office extension: ${ext}`)
  }
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(await source.arrayBuffer())
  throwIfAborted(signal)

  const entries = unzipSync(bytes, {
    filter: (file) => shouldUnzipEntry(ext, file.name),
  })
  throwIfAborted(signal)

  const keys = Object.keys(entries)
  const sections: string[] = []

  if (ext === 'docx') {
    const headers = numericSort(keys.filter((k) => /^word\/header\d*\.xml$/i.test(k)))
    const main = keys.find((k) => k.toLowerCase() === 'word/document.xml')
    const footnotes = keys.find((k) => k.toLowerCase() === 'word/footnotes.xml')
    const endnotes = keys.find((k) => k.toLowerCase() === 'word/endnotes.xml')
    const footers = numericSort(keys.filter((k) => /^word\/footer\d*\.xml$/i.test(k)))

    for (const h of headers) {
      const txt = extractWordXmlText(strFromU8(entries[h]))
      if (txt) {
        sections.push(txt)
      }
    }
    if (main) {
      const txt = extractWordXmlText(strFromU8(entries[main]))
      if (txt) {
        sections.push(txt)
      }
    }
    if (footnotes) {
      const txt = extractWordXmlText(strFromU8(entries[footnotes]))
      if (txt) {
        sections.push(`--- 脚注 ---\n${txt}`)
      }
    }
    if (endnotes) {
      const txt = extractWordXmlText(strFromU8(entries[endnotes]))
      if (txt) {
        sections.push(`--- 尾注 ---\n${txt}`)
      }
    }
    for (const f of footers) {
      const txt = extractWordXmlText(strFromU8(entries[f]))
      if (txt) {
        sections.push(txt)
      }
    }
  } else if (ext === 'pptx') {
    const slides = numericSort(keys.filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k)))
    slides.forEach((slidePath, idx) => {
      const txt = extractPresentationXmlText(strFromU8(entries[slidePath]))
      if (txt) {
        sections.push(`--- 幻灯片 ${idx + 1}/${slides.length} ---\n${txt}`)
      }
    })
  } else if (ext === 'xlsx') {
    const sharedKey = keys.find((k) => k.toLowerCase() === 'xl/sharedstrings.xml')
    const sharedStrings = sharedKey ? parseSharedStrings(strFromU8(entries[sharedKey])) : []
    const sheets = numericSort(keys.filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)))
    sheets.forEach((sheetPath, idx) => {
      const txt = extractWorksheetXmlText(strFromU8(entries[sheetPath]), sharedStrings)
      if (txt) {
        sections.push(`--- 工作表 ${idx + 1}/${sheets.length} ---\n${txt}`)
      }
    })
  }

  let text = normalizeExtractedText(sections.join('\n\n'))
  let truncated = false
  if (text.length > MAX_OFFICE_TEXT_CHARS) {
    text = `${text.slice(0, MAX_OFFICE_TEXT_CHARS)}\n\n[注：该文档正文过长，已截断至前 ${MAX_OFFICE_TEXT_CHARS} 字符]`
    truncated = true
  }
  return { text, truncated }
}
