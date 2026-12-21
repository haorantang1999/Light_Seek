import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { createMarginThread } from '../../services/chat/marginThreads.js'
import { addQuoteItem, MAX_QUOTE_ITEMS } from '../../services/chat/quoteTray.js'
import { copyText } from '../../utils/clipboard.js'
import { showToast } from '../base/toastState.js'
import { openMarginDrawer } from '../drawer/drawerState.js'
import styles from './SelectionToolbar.module.css'

type SelectionPayload = {
  text: string
  prefixContext: string
  suffixContext: string
  messageId: string
  role: 'user' | 'assistant'
  label?: string
  x: number
  y: number
}

const findMessageContainer = (node: Node | null): HTMLElement | null => {
  let current: Node | null = node
  while (current) {
    if (current instanceof HTMLElement && current.dataset.assistantBodyId) {
      return current
    }
    current = current.parentNode
  }
  return null
}

/**
 * 划词轻量浮动工具条：在助手回复内划选正文/代码块/公式时浮现「旁注追问 | 加入引用 | 复制」。
 */
export const SelectionToolbar = ({ sessionId }: { sessionId: string }) => {
  const t = useTranslate()
  const [selection, setSelection] = useState<SelectionPayload | null>(null)

  useEffect(() => {
    const update = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelection(null)
        return
      }
      const text = sel.toString().trim()
      if (!text) {
        setSelection(null)
        return
      }
      const range = sel.getRangeAt(0)
      const host = findMessageContainer(range.commonAncestorContainer)
      if (!host || !host.dataset.assistantBodyId) {
        setSelection(null)
        return
      }
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) {
        setSelection(null)
        return
      }
      const fullText = host.textContent ?? ''
      const idx = fullText.indexOf(text)
      const prefixContext = idx > 0 ? fullText.slice(Math.max(0, idx - 32), idx) : ''
      const suffixContext =
        idx >= 0 ? fullText.slice(idx + text.length, idx + text.length + 32) : ''
      const x = Math.min(Math.max(rect.left + rect.width / 2, 120), window.innerWidth - 120)
      const y = Math.max(rect.top - 8, 46)
      setSelection({
        text,
        prefixContext,
        suffixContext,
        messageId: host.dataset.assistantBodyId,
        role: 'assistant',
        label: host.dataset.assistantLabel || undefined,
        x,
        y,
      })
    }

    const onMouseUp = () => {
      window.setTimeout(update, 10)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelection(null)
        return
      }
      if (event.shiftKey) {
        update()
      }
    }
    const onScroll = () => setSelection(null)

    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keyup', onKeyUp)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [sessionId])

  if (!selection) {
    return null
  }

  const clearSel = () => {
    window.getSelection()?.removeAllRanges()
    setSelection(null)
  }

  const onAskMargin = () => {
    const thread = createMarginThread(sessionId, selection.messageId, {
      quoteText: selection.text,
      prefixContext: selection.prefixContext,
      suffixContext: selection.suffixContext,
    })
    openMarginDrawer(thread.id)
    clearSel()
  }

  const onAddQuote = () => {
    const ok = addQuoteItem({
      sessionId,
      sourceMessageId: selection.messageId,
      sourceRole: selection.role,
      sourceLabel: selection.label,
      text: selection.text,
    })
    if (!ok) {
      showToast({ key: 'quoteTrayFull', params: { max: String(MAX_QUOTE_ITEMS) }, type: 'error' })
    }
    clearSel()
  }

  const onCopy = async () => {
    const ok = await copyText(selection.text)
    showToast({ key: ok ? 'copied' : 'copyFailed', type: ok ? undefined : 'error' })
    clearSel()
  }

  return (
    <div
      className={styles.toolbar}
      style={{ left: `${selection.x}px`, top: `${selection.y}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button type="button" className={styles.btn} onClick={onAskMargin}>
        {t('selectionAskMargin')}
      </button>
      <span className={styles.divider} aria-hidden="true" />
      <button type="button" className={styles.btn} onClick={onAddQuote}>
        {t('selectionAddQuote')}
      </button>
      <span className={styles.divider} aria-hidden="true" />
      <button type="button" className={styles.btn} onClick={() => void onCopy()}>
        {t('copy')}
      </button>
    </div>
  )
}
