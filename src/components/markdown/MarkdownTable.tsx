import { memo, useMemo, type ReactNode } from 'react'
import type { Table as TableNode } from 'mdast'
import { useTranslate } from '../../i18n/index.js'
import { copyText } from '../../utils/clipboard.js'
import {
  downloadTableCsv,
  serializeMarkdownTable,
  serializeTsv,
  tableNodeToMatrix,
} from '../../utils/tableExport.js'
import { showToast } from '../base/toastState.js'
import styles from './MarkdownTable.module.css'

/** GFM 表格增强容器：悬停浮现「复制 TSV / 导出 CSV (UTF-8 BOM) / 复制 Markdown」工具条 */
export const MarkdownTable = memo(function MarkdownTable({
  node,
  children,
}: {
  node: TableNode
  children: ReactNode
}) {
  const t = useTranslate()
  const rows = useMemo(() => tableNodeToMatrix(node), [node])

  const onCopyTsv = async () => {
    const ok = await copyText(serializeTsv(rows))
    showToast({ key: ok ? 'copied' : 'copyFailed', type: ok ? undefined : 'error' })
  }

  const onCopyMarkdown = async () => {
    const ok = await copyText(serializeMarkdownTable(rows))
    showToast({ key: ok ? 'copied' : 'copyFailed', type: ok ? undefined : 'error' })
  }

  const onExportCsv = async () => {
    const baseName = rows[0]?.[0] || 'table'
    const result = await downloadTableCsv(rows, baseName)
    if (result === 'cancelled') {
      return
    }
    showToast(
      result === 'failed'
        ? { key: 'tableCsvFailed', type: 'error' }
        : { key: result === 'saved' ? 'tableCsvSaved' : 'markdownDownloadStarted' }
    )
  }

  return (
    <div className={styles.wrapper}>
      <div className={styles.toolbar}>
        <button type="button" className={styles.btn} onClick={() => void onCopyTsv()}>
          {t('tableCopyTsv')}
        </button>
        <button type="button" className={styles.btn} onClick={() => void onExportCsv()}>
          {t('tableExportCsv')}
        </button>
        <button type="button" className={styles.btn} onClick={() => void onCopyMarkdown()}>
          {t('tableCopyMarkdown')}
        </button>
      </div>
      <div className="markdown-table-wrapper">{children}</div>
    </div>
  )
})
