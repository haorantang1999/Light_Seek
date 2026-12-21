import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import type { Effort } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { describeReplyError } from '../../services/chat/describe.js'
import {
  removeMarginThread,
  useMarginThreadsStore,
  useSessionMarginThreads,
} from '../../services/chat/marginThreads.js'
import {
  mergeMarginThreadToMain,
  sendMarginTurn,
  stopMarginTurn,
} from '../../services/chat/runtime/marginRunner.js'
import { lowerEffortOneNotch } from '../../services/chat/runtime/requestPrep.js'
import { useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { openMarginDrawer, useRightDrawer } from './drawerState.js'
import styles from './MarginThreadPanel.module.css'

const scrollToHost = (messageId: string) => {
  const target = document.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(messageId)}"]`
  )
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target.classList.add('ls-search-highlight')
    window.setTimeout(() => target.classList.remove('ls-search-highlight'), 1800)
  }
}

/** 划词页边旁注追问面板（挂载于 RightUtilityDrawer） */
export const MarginThreadPanel = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const threads = useSessionMarginThreads(sessionId)
  const selectedId = useRightDrawer((state) => state.marginThreadId)
  const streamingMap = useMarginThreadsStore((state) => state.streaming)
  const globalEffort = useSettings((state) => state.effort)

  const activeThread =
    threads.find((item) => item.id === selectedId) ?? threads[0] ?? null
  const streaming = activeThread ? Object.hasOwn(streamingMap, activeThread.id) : false

  const [input, setInput] = useState('')
  const [effort, setEffort] = useState<Effort>(() => lowerEffortOneNotch(globalEffort))
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setEffort(lowerEffortOneNotch(globalEffort))
  }, [globalEffort, activeThread?.id])

  useEffect(() => {
    const el = listRef.current
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  }, [activeThread?.turns.length, activeThread?.updatedAt])

  if (!sessionId || !activeThread) {
    return <div className={styles.empty}>{t('marginThreadEmpty')}</div>
  }

  const canMerge =
    !streaming &&
    activeThread.turns.some(
      (turn) =>
        turn.role === 'assistant' &&
        (turn.status === 'completed' || turn.status === 'stopped') &&
        turn.content.trim().length > 0
    )

  const submit = () => {
    const trimmed = input.trim()
    if (!trimmed || streaming || !ensureApiKey()) {
      return
    }
    setInput('')
    void sendMarginTurn(sessionId, activeThread.id, trimmed, { effort })
  }

  const onMerge = (turnId?: string) => {
    const mergedId = mergeMarginThreadToMain(sessionId, activeThread.id, turnId)
    if (mergedId) {
      showToast({ key: 'marginThreadMergedToast' })
    }
  }

  return (
    <div className={styles.panel}>
      {threads.length > 1 ? (
        <div className={styles.threadBar}>
          {threads.map((thread) => (
            <button
              key={thread.id}
              type="button"
              className={clsx(
                styles.threadChip,
                thread.id === activeThread.id && styles.threadChipActive
              )}
              title={thread.anchor.quoteText}
              onClick={() => openMarginDrawer(thread.id)}
            >
              {thread.anchor.quoteText.slice(0, 24)}
            </button>
          ))}
        </div>
      ) : null}

      <div className={styles.anchorCard}>
        <div className={styles.anchorTop}>
          <button
            type="button"
            className={styles.anchorLabel}
            onClick={() => scrollToHost(activeThread.hostMessageId)}
          >
            {t('marginThreadAnchorLabel')}
          </button>
          <div className={styles.anchorActions}>
            <button
              type="button"
              className={styles.actionBtn}
              disabled={!canMerge}
              onClick={() => onMerge()}
            >
              {activeThread.mergedToMessageId ? t('marginThreadMerged') : t('marginThreadMerge')}
            </button>
            <button
              type="button"
              className={clsx(styles.actionBtn, styles.dangerBtn)}
              onClick={() => removeMarginThread(sessionId, activeThread.id)}
            >
              {t('delete')}
            </button>
          </div>
        </div>
        <blockquote className={styles.anchorQuote}>{activeThread.anchor.quoteText}</blockquote>
      </div>

      <div ref={listRef} className={styles.turns}>
        {activeThread.turns.length === 0 ? (
          <div className={styles.empty}>{t('marginThreadEmpty')}</div>
        ) : (
          activeThread.turns.map((turn) =>
            turn.role === 'user' ? (
              <div key={turn.id} className={styles.userTurn}>
                {turn.content}
              </div>
            ) : (
              <div key={turn.id} className={styles.assistantTurn}>
                <div className={styles.turnMeta}>
                  <span>{turn.model ?? turn.providerId ?? ''}</span>
                  {turn.status !== 'streaming' && turn.content.trim() ? (
                    <button
                      type="button"
                      className={styles.actionBtn}
                      onClick={() => onMerge(turn.id)}
                    >
                      {t('marginThreadMerge')}
                    </button>
                  ) : null}
                </div>
                {turn.reasoningContent ? (
                  <div className={styles.reasoning}>{turn.reasoningContent}</div>
                ) : null}
                {turn.content ? (
                  <Markdown
                    className="ds-swarm-card-markdown"
                    content={turn.content}
                    loading={turn.status === 'streaming'}
                    cacheKey={`margin-${turn.id}`}
                    disableLink={false}
                  />
                ) : turn.status === 'error' && turn.error ? (
                  <div className={styles.turnError}>{describeReplyError(turn.error)}</div>
                ) : turn.status === 'streaming' ? (
                  <div className={styles.turnMeta}>{t('swarmCardGenerating')}</div>
                ) : null}
              </div>
            )
          )
        )}
      </div>

      <div className={styles.composer}>
        <textarea
          className={styles.textarea}
          placeholder={t('marginThreadPlaceholder')}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
        />
        <div className={styles.composerRow}>
          <div className={styles.effortGroup}>
            <span>{t('marginThreadEffort')}</span>
            <Select
              ariaLabel={t('marginThreadEffort')}
              value={effort}
              options={[
                { value: 'low', label: t('effortLow') },
                { value: 'medium', label: t('effortMedium') },
                { value: 'high', label: t('effortHigh') },
                { value: 'max', label: t('effortMax') },
              ]}
              onChange={setEffort}
            />
          </div>
          {streaming ? (
            <Button size="s" variant="outlined" onClick={() => stopMarginTurn(activeThread.id)}>
              {t('chatInputStopButtonTooltip')}
            </Button>
          ) : (
            <Button size="s" disabled={!input.trim()} onClick={submit}>
              {t('send')}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
