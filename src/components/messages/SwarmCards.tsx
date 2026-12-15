import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { describeReplyError } from '../../services/chat/describe.js'
import {
  closeSwarmRun,
  swarmKeyOf,
  useSwarmRun,
  type SwarmCard,
  type SwarmCardStatus,
  type SwarmRunStatus,
} from '../../services/chat/swarmState.js'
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
  aggregating: 'swarmAggregating',
  done: 'swarmStatusDone',
  failed: 'swarmStatusFailed',
  stopped: 'swarmStatusStopped',
} as const satisfies Record<SwarmRunStatus, string>

/** 成员卡片：失败与停止都保留已经收到的内容，避免一轮的产出凭空消失 */
const SwarmCardView = memo(function SwarmCardView({ card }: { card: SwarmCard }) {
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
        {card.text && card.status !== 'streaming' ? (
          <button type="button" className={styles.cardAction} onClick={() => void copy()}>
            {t('copy')}
          </button>
        ) : null}
        <span className={styles.cardStatus}>
          {card.status === 'streaming' && !card.text && card.thinking
            ? t('swarmCardThinking')
            : t(CARD_STATUS_LABEL[card.status])}
        </span>
      </div>
      <div className={styles.cardBody}>
        {card.text ? (
          <Markdown
            className="ds-swarm-card-markdown"
            content={card.text}
            loading={card.status === 'streaming'}
            cacheKey={card.id}
            disableLink={false}
          />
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
    </div>
  )
})

/**
 * 蜂群成员卡片：卡内流式显示各成员的完整回答。
 * 面板只显示「当前会话」的运行状态，切换会话不会串到别的对话；
 * 汇总成功后面板自动关闭，汇总失败或用户停止时保留，便于回看与复制成员回答。
 */
export const SwarmCards = memo(function SwarmCards({ sessionId }: { sessionId: string | null }) {
  const t = useTranslate()
  const sessionKey = swarmKeyOf(sessionId)
  const run = useSwarmRun(sessionKey)
  const [collapsed, setCollapsed] = useState(false)
  if (run.status === 'idle' || run.cards.length === 0) {
    return null
  }
  const running = run.status === 'running' || run.status === 'aggregating'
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
        <div className={styles.cards}>
          {run.cards.map((card) => (
            <SwarmCardView key={card.id} card={card} />
          ))}
        </div>
      )}
    </div>
  )
})
