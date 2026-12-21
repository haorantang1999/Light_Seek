import clsx from 'clsx'
import { memo, useMemo, useState } from 'react'
import { getProvider } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { describeReply } from '../../services/chat/describe.js'
import { downloadMessageMarkdown } from '../../services/chat/exportMarkdown.js'
import { useSessionMarginThreads } from '../../services/chat/marginThreads.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { continueReply, regenerateReply, useChatStore } from '../../services/chat/store.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { useSettings } from '../../services/settings.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { Button } from '../base/Button.js'
import { IconDownloadOutline16, IconRefreshOutline16, IconWarningOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'
import { openMarginDrawer } from '../drawer/drawerState.js'
import { Markdown } from '../markdown/Markdown.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { BranchDiffModal } from './BranchDiffModal.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { CopyButton } from './CopyButton.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { ReplyArea } from './ReplyArea.js'
import { SwarmSnapshotBanner } from './SwarmCards.js'
import { useReplyView } from './useReplyView.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const currentProviderId = useSettings((state) => state.providerId)
  const readAloudAvailable = (message.providerId ?? currentProviderId) === 'deepseek'
  const sessionThreads = useSessionMarginThreads(sessionId)
  const hostThreads = useMemo(
    () => sessionThreads.filter((thread) => thread.hostMessageId === message.id),
    [sessionThreads, message.id]
  )
  const [diffOpen, setDiffOpen] = useState(false)
  const sessionMessages = useChatStore(
    (state) => state.sessionCache[sessionId]?.messages ?? null
  )
  const siblingAssistants = useMemo(() => {
    if (!diffOpen || !sessionMessages || versions.ids.length < 2) {
      return []
    }
    const idSet = new Set(versions.ids)
    return sessionMessages.filter(
      (item): item is AssistantMessageType => item.role === 'assistant' && idSet.has(item.id)
    )
  }, [diffOpen, sessionMessages, versions.ids])

  const notice = streaming ? null : describeReply(message)
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const copyText = responseText || notice?.text
  const waiting = streaming && view.steps.length === 0 && !view.answer && !message.thinking
  const summaryEntry = `${message.id}-summary`
  const modelLabel = message.model
    ? `${getProvider(message.providerId ?? currentProviderId).label} · ${message.model}`
    : undefined

  return (
    <div className={styles.message} data-message-id={message.id}>
      {message.swarmSnapshot ? (
        <SwarmSnapshotBanner
          sessionId={sessionId}
          hostMessageId={message.id}
          snapshot={message.swarmSnapshot}
          busy={busy}
        />
      ) : null}
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
        />
      )}
      {answer ? (
        <div
          data-assistant-body-id={message.id}
          data-assistant-label={modelLabel ?? ''}
        >
          <Markdown
            className="ds-assistant-message-main-content"
            content={answer.markdown}
            loading={streaming}
            cacheKey={message.id}
            disableLink={false}
            sources={view.sources}
            messageContext={{
              sessionId,
              messageId: message.id,
              role: 'assistant',
              label: modelLabel,
            }}
          />
        </div>
      ) : null}
      {waiting ? (
        <div className={styles.waiting}>
          {[0, 1, 2].map((index) => (
            <span key={index} className={styles.waitingDot} />
          ))}
        </div>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('general')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
          </span>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher
            versions={versions}
            disabled={busy}
            onSelect={onSelectVersion}
            onOpenDiff={versions.ids.length >= 2 ? () => setDiffOpen(true) : undefined}
          />
          {hostThreads.length > 0 ? (
            <button
              type="button"
              className={styles.marginBadge}
              onClick={() => openMarginDrawer(hostThreads[0].id)}
            >
              {t('marginThreadCount', { count: String(hostThreads.length) })}
            </button>
          ) : null}
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? <CopyButton text={copyText} /> : null}
            {copyText ? (
              <IconButton
                icon={<IconDownloadOutline16 />}
                tooltip={t('downloadMarkdown')}
                tooltipPlacement="bottom"
                onClick={() => {
                  void downloadMessageMarkdown(copyText).then((result) => {
                    if (result === 'cancelled') {
                      return
                    }
                    showToast(
                      result === 'failed'
                        ? { key: 'exportMarkdownFailed', type: 'error' }
                        : {
                            key: result === 'saved' ? 'markdownSaved' : 'markdownDownloadStarted',
                          }
                    )
                  })
                }}
              />
            ) : null}
            {responseText && !refused && readAloudAvailable ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
        </div>
      )}
      {diffOpen && siblingAssistants.length >= 2 ? (
        <BranchDiffModal
          siblings={siblingAssistants}
          currentId={message.id}
          onClose={() => setDiffOpen(false)}
        />
      ) : null}
    </div>
  )
})
