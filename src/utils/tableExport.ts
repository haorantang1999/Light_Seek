import type { PhrasingContent, Table as TableNode } from 'mdast'
import { downloadText, type DownloadResult } from './download.js'

export const UTF8_BOM = '\uFEFF'

const stripCitations = (text: string): string => text.replace(/\[citation:\d+\]/g, '')

/** 从 mdast PhrasingContent 提取可读纯文本：剥离 citation 角标，保留行内公式可读文本 */
export const extractPhrasingText = (nodes: PhrasingContent[]): string => {
  const parts: string[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        parts.push(stripCitations(node.value))
        break
      case 'inlineCode':
        parts.push(node.value)
        break
      case 'inlineMath':
        parts.push(node.value)
        break
      case 'break':
        parts.push('\n')
        break
      case 'html':
        if (/^<br\s*\/?>$/i.test(node.value)) {
          parts.push('\n')
        }
        break
      case 'citation':
        // 剥离 [citation:N] 角标
        break
      case 'image':
        if (node.alt) {
          parts.push(node.alt)
        }
        break
      case 'strong':
      case 'emphasis':
      case 'link':
      case 'delete':
        if ('children' in node && Array.isArray(node.children)) {
          parts.push(extractPhrasingText(node.children as PhrasingContent[]))
        }
        break
      default:
        break
    }
  }
  return parts.join('').trim()
}

/** 将 mdast Table 转为等宽二维字符串矩阵 */
export const tableNodeToMatrix = (node: TableNode): string[][] => {
  const colCount = node.children.reduce((max, row) => Math.max(max, row.children.length), 0)
  return node.children.map((row) => {
    const cells = row.children.map((cell) => extractPhrasingText(cell.children))
    while (cells.length < colCount) {
      cells.push('')
    }
    return cells
  })
}

/** 按 RFC 4180 规则转义单个单元格（含分隔符、引号或换行时用双引号包裹并双写内部引号） */
const escapeDelimitedCell = (value: string, delimiter: '\t' | ','): string => {
  const normalized = value.replace(/\r\n/g, '\n')
  const needsQuotes =
    normalized.includes(delimiter) ||
    normalized.includes('"') ||
    normalized.includes('\n') ||
    normalized.includes('\r')
  if (!needsQuotes) {
    return normalized
  }
  return `"${normalized.replace(/"/g, '""')}"`
}

/** 序列化为 Excel / WPS / 飞书直粘友好的 TSV */
export const serializeTsv = (rows: string[][]): string =>
  rows.map((row) => row.map((cell) => escapeDelimitedCell(cell, '\t')).join('\t')).join('\r\n')

/** 序列化为带 UTF-8 BOM 的 RFC 4180 CSV（避免 Windows Excel 双击中文乱码） */
export const serializeCsvWithBom = (rows: string[][]): string =>
  UTF8_BOM +
  rows.map((row) => row.map((cell) => escapeDelimitedCell(cell, ',')).join(',')).join('\r\n')

/** 序列化为标准 GFM Markdown 表格 */
export const serializeMarkdownTable = (rows: string[][]): string => {
  if (rows.length === 0) {
    return ''
  }
  const escapeMdCell = (cell: string) => cell.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
  const header = `| ${rows[0].map(escapeMdCell).join(' | ')} |`
  const divider = `| ${rows[0].map(() => '---').join(' | ')} |`
  const body = rows.slice(1).map((row) => `| ${row.map(escapeMdCell).join(' | ')} |`)
  return [header, divider, ...body].join('\n')
}

export const downloadTableCsv = (rows: string[][], baseName = 'table'): Promise<DownloadResult> => {
  const safeName = baseName.replace(/[\\/:*?"<>|]/g, '_').slice(0, 48).trim() || 'table'
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return downloadText(`${safeName}_${stamp}.csv`, serializeCsvWithBom(rows), 'CSV', {
    mimeType: 'text/csv;charset=utf-8',
    extensions: ['.csv'],
  })
}
