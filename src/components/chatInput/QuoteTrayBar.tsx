import { useTranslate } from '../../i18n/index.js'
import {
  clearQuoteTray,
  removeQuoteItem,
  useSessionQuotes,
} from '../../services/chat/quoteTray.js'
import { IconCloseFill14 } from '../base/icons.js'
import styles from './QuoteTrayBar.module.css'

const scrollToMessage = (messageId: string) => {
  const target = document.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(messageId)}"]`
  )
  if (!target) {
    return
  }
  target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  target.classList.add('ls-search-highlight')
  window.setTimeout(() => target.classList.remove('ls-search-highlight'), 1800)
}

/** 跨消息多段引用托盘：横向紧凑胶囊，悬停看全文，点击滚回原消息位置 */
export const QuoteTrayBar = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const quotes = useSessionQuotes(sessionId)
  if (quotes.length === 0) {
    return null
  }
  return (
    <div className={styles.bar} aria-label={t('quoteTrayTitle')}>
      {quotes.map((quote) => {
        const firstLine = quote.text.split(/\r?\n/)[0]?.trim() || quote.text
        const sourceText = quote.lineRange
          ? `${quote.language ?? quote.sourceLabel ?? t('quoteTraySourceAssistant')} L${quote.lineRange[0]}–${quote.lineRange[1]}`
          : (quote.sourceLabel ??
            t(quote.sourceRole === 'user' ? 'quoteTraySourceUser' : 'quoteTraySourceAssistant'))
        return (
          <div key={quote.id} className={styles.pill} title={quote.text}>
            <button
              type="button"
              className={styles.pillBody}
              onClick={() => scrollToMessage(quote.sourceMessageId)}
            >
              <span className={styles.source}>{sourceText}</span>
              <span className={styles.preview}>{firstLine}</span>
            </button>
            <button
              type="button"
              className={styles.remove}
              aria-label={t('close')}
              onClick={() => removeQuoteItem(sessionId, quote.id)}
            >
              <IconCloseFill14 />
            </button>
          </div>
        )
      })}
      {quotes.length > 1 ? (
        <button
          type="button"
          className={styles.clearAll}
          onClick={() => clearQuoteTray(sessionId)}
        >
          {t('quoteTrayClear')}
        </button>
      ) : null}
    </div>
  )
}
