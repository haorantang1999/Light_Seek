import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { describeReplyError } from '../../services/chat/describe.js'
import { promoteSwarmMemberToBranch } from '../../services/chat/store.js'
import {
  closeSwarmRun,
  swarmKeyOf,
  useSwarmRun,
  type SwarmCard,
  type SwarmCardStatus,
  type SwarmRunStatus,
} from '../../services/chat/swarmState.js'
import type { SwarmSnapshot } from '../../services/chat/types.js'
import { copyText } from '../../utils/clipboard.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './SwarmCards.module.css'

/** 卡片状态文案 */
const CARD_STATUS_LABEL = {
  pending: 'swarmCardWaiting',
  streaming: 'swarmCardStreaming',
  done: 'swarmCardDone',
  error: 'swarmCardError',
  stopped: 'swarmStatusStopped',
} as const satisfies Record<SwarmCardStatus, string>

/** 面板标题文案：按本轮运行阶段变化 */
const HEADER_LABEL = {
  idle: 'swarmRunning',
  running: 'swarmRunning',
  critiquing: 'swarmCritiquing',
  aggregating: 'swarmAggregating',
  done: 'swarmStatusDone',
  failed: 'swarmStatusFailed',
  stopped: 'swarmStatusStopped',
} as const satisfies Record<SwarmRunStatus, string>

/** 成员卡片：支持实时流式态与持久化快照只读态；已完成卡片支持一键「转为独立分支」 */
const SwarmCardView = memo(function SwarmCardView({
  card,
  canPromote,
  onPromote,
}: {
  card: SwarmCard
  canPromote?: boolean
  onPromote?: () => void
}) {
  const t = useTranslate()
  const copy = async () => {
    const ok = await copyText(card.text)
    showToast({ key: ok ? 'copied' : 'copyFailed', type: ok ? undefined : 'error' })
  }
  return (
    <div className={styles.card} data-status={card.status}>
      <div className={styles.cardHeader}>
        <span className={styles.cardTitle} title={card.label}>
          {card.label}
        </span>
        {card.anonymousLabel ? (
          <span className={styles.anonBadge}>{card.anonymousLabel}</span>
        ) : null}
        {card.searchCount && card.searchCount > 0 ? (
          <span
            className={styles.searchBadge}
            title={
              card.searchQueries && card.searchQueries.length > 0
                ? t('swarmCardSearchQueries', { queries: card.searchQueries.join(' · ') })
                : undefined
            }
          >
            {t('swarmCardSearchedCount', { count: String(card.searchCount) })}
          </span>
        ) : card.searchFailed ? (
          <span className={styles.searchFailedBadge}>{t('swarmCardSearchFailed')}</span>
        ) : null}
        {card.text && card.status !== 'streaming' ? (
          <button type="button" className={styles.cardAction} onClick={() => void copy()}>
            {t('copy')}
          </button>
        ) : null}
        <span className={styles.cardStatus}>
          {card.status === 'streaming' && !card.text && card.searching
            ? t('swarmCardSearching')
            : card.status === 'streaming' && !card.text && card.thinking
              ? t('swarmCardThinking')
              : t(CARD_STATUS_LABEL[card.status])}
        </span>
      </div>
      {card.searchQueries && card.searchQueries.length > 0 ? (
        <div
          className={styles.searchQueriesBar}
          title={card.searchQueries.join(' · ')}
        >
          {t('swarmCardSearchQueries', { queries: card.searchQueries.join(' · ') })}
        </div>
      ) : null}
      <div className={styles.cardBody}>
        {card.text ? (
          <>
            <Markdown
              className="ds-swarm-card-markdown"
              content={card.text}
              loading={card.status === 'streaming'}
              cacheKey={card.id}
              disableLink={false}
            />
            {card.critique ? (
              <div className={styles.critiqueBox}>
                <div className={styles.critiqueLabel}>{t('swarmCritiqueSection')}</div>
                <Markdown
                  className="ds-swarm-card-markdown"
                  content={card.critique}
                  loading={false}
                  cacheKey={`${card.id}-critique`}
                  disableLink={false}
                />
              </div>
            ) : null}
          </>
        ) : card.status === 'streaming' && card.searching ? (
          <span className={styles.placeholder}>{t('swarmCardSearching')}</span>
        ) : card.status === 'streaming' && card.thinking ? (
          <div className={styles.thinking}>
            <div className={styles.thinkingLabel}>{t('swarmCardThinkingLabel')}</div>
            <div className={styles.thinkingText}>{card.thinking}</div>
          </div>
        ) : card.status === 'error' && card.error ? (
          <span className={styles.error}>{describeReplyError(card.error)}</span>
        ) : card.status === 'stopped' ? (
          <span className={styles.placeholder}>{t('swarmStatusStopped')}</span>
        ) : card.status === 'done' ? (
          <span className={styles.placeholder}>{t('swarmCardEmpty')}</span>
        ) : card.status === 'streaming' ? (
          <span className={styles.placeholder}>{t('swarmCardGenerating')}</span>
        ) : (
          <span className={styles.placeholder}>{t('swarmCardWaiting')}</span>
        )}
      </div>
      {canPromote && onPromote && card.status === 'done' && card.text.trim() ? (
        <div className={styles.cardFooter}>
          <button type="button" className={styles.promoteBtn} onClick={onPromote}>
            {t('swarmPromoteBranch')}
          </button>
        </div>
      ) : null}
    </div>
  )
})

/**
 * 持久化蜂群快照折叠横幅：挂载在主导模型汇总消息顶部，
 * 支持随时回看所有成员初稿、交叉质询意见，并将任意成员回答一键「转为独立分支」。
 */
export const SwarmSnapshotBanner = memo(function SwarmSnapshotBanner({
  sessionId,
  hostMessageId,
  snapshot,
  busy,
}: {
  sessionId: string
  hostMessageId: string
  snapshot: SwarmSnapshot
  busy: boolean
}) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const cards: SwarmCard[] = snapshot.members.map((member) => ({
    id: member.id,
    providerId: member.providerId,
    model: member.model,
    label: member.label,
    status: member.status,
    text: member.text,
    thinking: member.thinking,
    error: member.error,
    anonymousLabel: member.anonymousLabel,
    critique: member.critique,
    searchCount: member.searchCount,
    searchQueries: member.searchQueries,
    searchSources: member.searchSources,
    searchFailed: member.searchFailed,
  }))

  return (
    <div className={styles.snapshotWrap}>
      <button
        type="button"
        className={styles.snapshotBanner}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className={styles.snapshotTitle}>
          {t('swarmSnapshotBanner', { count: String(snapshot.members.length) })}
        </span>
        <span className={styles.snapshotToggle}>
          {expanded ? t('swarmSnapshotCollapse') : t('swarmSnapshotExpand')}
        </span>
      </button>
      {expanded ? (
        <div className={styles.snapshotBody}>
          {snapshot.critiqueSkippedReason ? (
            <div className={styles.skipBanner}>{t('swarmCritiqueSkipped')}</div>
          ) : null}
          <div className={styles.cards}>
            {cards.map((card) => (
              <SwarmCardView
                key={card.id}
                card={card}
                canPromote={!busy}
                onPromote={() => {
                  const id = promoteSwarmMemberToBranch(sessionId, hostMessageId, {
                    providerId: card.providerId,
                    model: card.model,
                    text: card.text,
                    thinking: card.thinking,
                  })
                  if (id) {
                    showToast({ key: 'swarmPromotedToast' })
                  }
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
})

/**
 * 蜂群成员卡片浮层：卡内流式显示各成员的完整回答与可选第二轮交叉质询。
 */
export const SwarmCards = memo(function SwarmCards({ sessionId }: { sessionId: string | null }) {
  const t = useTranslate()
  const sessionKey = swarmKeyOf(sessionId)
  const run = useSwarmRun(sessionKey)
  const [collapsed, setCollapsed] = useState(false)
  if (run.status === 'idle' || run.cards.length === 0) {
    return null
  }
  const running =
    run.status === 'running' || run.status === 'critiquing' || run.status === 'aggregating'
  const doneCount = run.cards.filter((card) => card.status === 'done').length
  return (
    <div className={clsx(styles.panel, collapsed && styles.collapsed)}>
      <div className={styles.header}>
        <span className={styles.dot} data-state={run.status} aria-hidden />
        <span className={styles.headerText}>{t(HEADER_LABEL[run.status])}</span>
        <span className={styles.headerCount}>
          {t('swarmMemberCount', {
            done: String(doneCount),
            total: String(run.cards.length),
          })}
        </span>
        <button
          type="button"
          className={styles.headerButton}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? t('swarmExpand') : t('swarmCollapse')}
        </button>
        {running ? null : (
          <button
            type="button"
            className={styles.headerButton}
            onClick={() => closeSwarmRun(sessionKey)}
          >
            {t('close')}
          </button>
        )}
      </div>
      {collapsed ? null : (
        <>
          {run.critiqueSkippedReason ? (
            <div className={styles.skipBanner}>{t('swarmCritiqueSkipped')}</div>
          ) : null}
          <div className={styles.cards}>
            {run.cards.map((card) => (
              <SwarmCardView
                key={card.id}
                card={card}
                canPromote={!running && Boolean(sessionId && run.hostMessageId)}
                onPromote={
                  sessionId && run.hostMessageId
                    ? () => {
                        const id = promoteSwarmMemberToBranch(sessionId, run.hostMessageId ?? '', {
                          providerId: card.providerId,
                          model: card.model,
                          text: card.text,
                          thinking: card.thinking,
                        })
                        if (id) {
                          closeSwarmRun(sessionKey)
                          showToast({ key: 'swarmPromotedToast' })
                        }
                      }
                    : undefined
                }
              />
            ))}
          </div>
        </>
      )}
    </div>
  )
})
