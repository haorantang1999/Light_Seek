import clsx from 'clsx'
import { memo, useRef, useState } from 'react'
import { getProvider } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import {
  ARENA_CANDIDATE_LABELS,
  setActiveArenaGroup,
  stopArenaSlot,
  useArenaStore,
} from '../../services/chat/arenaState.js'
import { describeReply } from '../../services/chat/describe.js'
import { pickArenaWinner } from '../../services/chat/runtime/arenaRunner.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Markdown } from '../markdown/Markdown.js'
import { ReplyArea } from './ReplyArea.js'
import { useReplyView } from './useReplyView.js'
import styles from './ArenaSplitView.module.css'

const ArenaPane = memo(function ArenaPane({
  sessionId,
  message,
  index,
  allDone,
  groupId,
  scrollElRef,
  onSyncScroll,
}: {
  sessionId: string
  message: AssistantMessage
  index: number
  allDone: boolean
  groupId: string
  scrollElRef: (el: HTMLDivElement | null) => void
  onSyncScroll: (source: HTMLDivElement) => void
}) {
  const t = useTranslate()
  const streaming = useArenaStore((state) => Object.hasOwn(state.slotControllers, message.id))
  const view = useReplyView(message, streaming)
  const notice = streaming ? null : describeReply(message)
  const letter = ARENA_CANDIDATE_LABELS[index] ?? String(index + 1)
  const title = message.arenaBlind
    ? t('arenaCandidateLabel', { label: letter })
    : `${getProvider(message.providerId ?? '').label} · ${message.model ?? ''}`

  return (
    <div className={clsx(styles.pane, message.arenaWinner && styles.paneWinner)}>
      <div className={styles.paneHeader}>
        <span className={styles.paneName} title={title}>
          {title}
        </span>
        {streaming ? (
          <Button size="s" variant="outlined" onClick={() => stopArenaSlot(message.id)}>
            {t('chatInputStopButtonTooltip')}
          </Button>
        ) : null}
      </div>
      <div
        ref={scrollElRef}
        className={styles.paneBody}
        onScroll={(event) => onSyncScroll(event.currentTarget)}
      >
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={Boolean(view.answer?.text)}
        />
        {view.answer ? (
          <Markdown
            className="ds-swarm-card-markdown"
            content={view.answer.markdown}
            loading={streaming}
            cacheKey={`arena-${message.id}`}
            disableLink={false}
            sources={view.sources}
            messageContext={{
              sessionId,
              messageId: message.id,
              role: 'assistant',
              label: title,
            }}
          />
        ) : notice ? (
          <div className={styles.error}>{notice.text}</div>
        ) : streaming ? (
          <div className={styles.status}>{t('swarmCardGenerating')}</div>
        ) : null}
      </div>
      <div className={styles.paneFooter}>
        <span className={styles.status}>
          {streaming
            ? t('swarmCardStreaming')
            : message.status === 'done'
              ? t('swarmCardDone')
              : message.status === 'stopped'
                ? t('swarmStatusStopped')
                : t('swarmCardError')}
        </span>
        <Button
          size="s"
          disabled={!allDone}
          onClick={() => pickArenaWinner(sessionId, groupId, message.id)}
        >
          {message.arenaWinner ? t('arenaWinnerBadge') : t('arenaPickWinner')}
        </Button>
      </div>
    </div>
  )
})

/** 双栏 / 三栏并排竞技场视图（支持同步滚动 / 独立滚动开关、盲测揭晓与选为主线） */
export const ArenaSplitView = memo(function ArenaSplitView({
  sessionId,
  groupId,
  messages,
}: {
  sessionId: string
  groupId: string
  messages: AssistantMessage[]
}) {
  const t = useTranslate()
  const [syncScroll, setSyncScroll] = useState(true)
  const paneRefs = useRef<(HTMLDivElement | null)[]>([])
  const syncingRef = useRef(false)
  const slotControllers = useArenaStore((state) => state.slotControllers)
  const allDone = messages.every((msg) => !Object.hasOwn(slotControllers, msg.id))

  const handleScroll = (source: HTMLDivElement) => {
    if (!syncScroll || syncingRef.current) {
      return
    }
    const maxSource = source.scrollHeight - source.clientHeight
    if (maxSource <= 0) {
      return
    }
    const ratio = source.scrollTop / maxSource
    syncingRef.current = true
    for (const el of paneRefs.current) {
      if (!el || el === source) {
        continue
      }
      const maxTarget = el.scrollHeight - el.clientHeight
      if (maxTarget > 0) {
        el.scrollTop = ratio * maxTarget
      }
    }
    requestAnimationFrame(() => {
      syncingRef.current = false
    })
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.toolbar}>
        <span className={styles.title}>{t('arenaMode')}</span>
        <div className={styles.toolbarActions}>
          <button
            type="button"
            className={clsx(styles.toggleBtn, syncScroll && styles.toggleActive)}
            onClick={() => setSyncScroll((value) => !value)}
          >
            {syncScroll ? t('arenaSyncScroll') : t('arenaIndependentScroll')}
          </button>
          {allDone ? (
            <button
              type="button"
              className={styles.toggleBtn}
              onClick={() => setActiveArenaGroup(sessionId, null)}
            >
              {t('close')}
            </button>
          ) : null}
        </div>
      </div>
      <div className={clsx(styles.grid, messages.length >= 3 && styles.gridThree)}>
        {messages.map((msg, index) => (
          <ArenaPane
            key={msg.id}
            sessionId={sessionId}
            message={msg}
            index={index}
            allDone={allDone}
            groupId={groupId}
            scrollElRef={(el) => {
              paneRefs.current[index] = el
            }}
            onSyncScroll={handleScroll}
          />
        ))}
      </div>
    </div>
  )
})
