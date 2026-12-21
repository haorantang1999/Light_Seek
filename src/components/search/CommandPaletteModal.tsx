import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { PROVIDERS } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import { ensureSessionLoaded } from '../../services/chat/runtime/sessionPersistence.js'
import {
  activateSessionBranchPath,
  selectSession,
  useChatStore,
} from '../../services/chat/store.js'
import {
  ensureSearchEntriesLoaded,
  requestMessageHighlight,
  searchLocalEntries,
  useSearchIndexStore,
  type SearchHit,
  type SearchTimeRange,
} from '../../services/search/localSearchIndex.js'
import { IconSearchOutline16 } from '../base/icons.js'
import styles from './CommandPaletteModal.module.css'

const renderHighlighted = (text: string, term: string) => {
  if (!term.trim()) {
    return text
  }
  const idx = text.toLowerCase().indexOf(term.toLowerCase())
  if (idx < 0) {
    return text
  }
  return (
    <>
      {text.slice(0, idx)}
      <mark className={styles.mark}>{text.slice(idx, idx + term.length)}</mark>
      {text.slice(idx + term.length)}
    </>
  )
}

/**
 * Ctrl+K 全分支本地全文检索弹窗：
 * - 从 IndexedDB `searchEntries` 毫秒级检索所有会话及非活跃历史分支；
 * - 支持按厂商 / 仅含代码 / 时间范围过滤；
 * - 命中隐藏分支时自动切换会话、沿 `ancestorPath` 拨正父节点指针并滚至视口中央高亮提示。
 */
export const CommandPaletteModal = ({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) => {
  const t = useTranslate()
  const entries = useSearchIndexStore((state) => state.entries)
  const indexing = useSearchIndexStore((state) => state.indexing)
  const backfillDone = useSearchIndexStore((state) => state.backfillDone)
  const backfillTotal = useSearchIndexStore((state) => state.backfillTotal)
  const sessionCache = useChatStore((state) => state.sessionCache)

  const [query, setQuery] = useState('')
  const [hasCode, setHasCode] = useState(false)
  const [providerId, setProviderId] = useState('')
  const [timeRange, setTimeRange] = useState<SearchTimeRange>('all')
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    if (open) {
      void ensureSearchEntriesLoaded()
      setSelectedIndex(0)
    }
  }, [open])

  const activeVisibleIdsBySession = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const [id, session] of Object.entries(sessionCache)) {
      map.set(id, new Set(getVisibleMessages(session).map((m) => m.id)))
    }
    return map
  }, [sessionCache])

  const hits = useMemo(
    () =>
      searchLocalEntries(
        entries,
        query,
        {
          hasCode,
          ...(providerId ? { providerId } : {}),
          timeRange,
        },
        activeVisibleIdsBySession
      ),
    [entries, query, hasCode, providerId, timeRange, activeVisibleIdsBySession]
  )

  useEffect(() => {
    setSelectedIndex(0)
  }, [query, hasCode, providerId, timeRange])

  if (!open) {
    return null
  }

  const jumpToHit = async (hit: SearchHit) => {
    onClose()
    selectSession(hit.entry.sessionId)
    await ensureSessionLoaded(hit.entry.sessionId)
    if (hit.entry.ancestorPath.length > 0) {
      activateSessionBranchPath(hit.entry.sessionId, hit.entry.ancestorPath)
    }
    requestMessageHighlight(hit.entry.sessionId, hit.entry.messageId)
  }

  const hasQueryOrFilter = Boolean(query.trim() || hasCode || providerId || timeRange !== 'all')

  return (
    <div
      className={styles.backdrop}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('searchPaletteTitle')}
        className={styles.dialog}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          } else if (event.key === 'ArrowDown' && hits.length > 0) {
            event.preventDefault()
            setSelectedIndex((idx) => (idx + 1) % hits.length)
          } else if (event.key === 'ArrowUp' && hits.length > 0) {
            event.preventDefault()
            setSelectedIndex((idx) => (idx - 1 + hits.length) % hits.length)
          } else if (event.key === 'Enter' && hits[selectedIndex]) {
            event.preventDefault()
            void jumpToHit(hits[selectedIndex])
          }
        }}
      >
        <div className={styles.inputRow}>
          <IconSearchOutline16 />
          <input
            type="text"
            autoFocus
            className={styles.input}
            placeholder={t('searchPalettePlaceholder')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <span className={styles.kbd}>ESC</span>
        </div>

        <div className={styles.filters}>
          <button
            type="button"
            className={clsx(styles.chip, hasCode && styles.chipActive)}
            onClick={() => setHasCode((value) => !value)}
          >
            {t('searchPaletteFilterCode')}
          </button>
          <button
            type="button"
            className={clsx(styles.chip, timeRange === 'all' && styles.chipActive)}
            onClick={() => setTimeRange('all')}
          >
            {t('searchPaletteFilterAll')}
          </button>
          <button
            type="button"
            className={clsx(styles.chip, timeRange === '7d' && styles.chipActive)}
            onClick={() => setTimeRange('7d')}
          >
            {t('searchPaletteFilter7d')}
          </button>
          <button
            type="button"
            className={clsx(styles.chip, timeRange === '30d' && styles.chipActive)}
            onClick={() => setTimeRange('30d')}
          >
            {t('searchPaletteFilter30d')}
          </button>
          <select
            aria-label={t('chatModelGroup')}
            className={styles.select}
            value={providerId}
            onChange={(event) => setProviderId(event.target.value)}
          >
            <option value="">{t('searchPaletteProviderAll')}</option>
            {PROVIDERS.filter((item) => item.enabled).map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          {indexing ? (
            <span className={styles.indexing}>
              {t('searchPaletteIndexing', {
                done: String(backfillDone),
                total: String(backfillTotal),
              })}
            </span>
          ) : null}
        </div>

        <div className={styles.list}>
          {!hasQueryOrFilter ? (
            <div className={styles.empty}>{t('searchPaletteNoQuery')}</div>
          ) : hits.length === 0 ? (
            <div className={styles.empty}>{t('searchPaletteEmpty')}</div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={hit.entry.messageKey}
                type="button"
                className={clsx(styles.item, idx === selectedIndex && styles.itemSelected)}
                onMouseEnter={() => setSelectedIndex(idx)}
                onClick={() => void jumpToHit(hit)}
              >
                <div className={styles.itemTop}>
                  <span className={styles.itemTitle}>
                    {hit.entry.sessionTitle || t('untitledChat')}
                  </span>
                  <span className={styles.badge}>
                    {hit.entry.role === 'user'
                      ? t('exportRoleUser')
                      : (hit.entry.model ?? t('exportRoleAssistant'))}
                  </span>
                  {hit.isHiddenBranch ? (
                    <span className={clsx(styles.badge, styles.branchBadge)}>
                      {t('searchPaletteHiddenBranch')}
                    </span>
                  ) : null}
                </div>
                <div className={styles.snippet}>
                  {renderHighlighted(hit.snippet, hit.matchTerm)}
                </div>
              </button>
            ))
          )}
        </div>

        <div className={styles.footer}>
          <span>
            {hasQueryOrFilter
              ? t('searchPaletteResultsCount', { count: String(hits.length) })
              : t('searchPaletteTitle')}
          </span>
          <span>↑↓ / Enter</span>
        </div>
      </div>
    </div>
  )
}
