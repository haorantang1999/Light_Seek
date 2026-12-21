import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { useArenaStore } from '../../services/chat/arenaState.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { loadSessionMarginThreads } from '../../services/chat/marginThreads.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import type { AssistantMessage as AssistantMessageType, Message, Session } from '../../services/chat/types.js'
import {
  clearMessageHighlight,
  useSearchIndexStore,
} from '../../services/search/localSearchIndex.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { ArenaSplitView } from './ArenaSplitView.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { SelectionToolbar } from './SelectionToolbar.js'
import { SessionOutline } from './SessionOutline.js'
import { UserMessage } from './UserMessage.js'
import styles from './MessageList.module.css'

const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const activeArenaGroupId = useArenaStore(
    (state) => state.activeGroupBySession[session.id] ?? null
  )
  const pendingHighlight = useSearchIndexStore((state) => state.pendingHighlight)

  const messages = getVisibleMessages(session)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }

  // 加载本会话的页边旁注角标
  useEffect(() => {
    void loadSessionMarginThreads(session.id)
  }, [session.id])

  // 处理来自 Ctrl+K 检索的目标消息定位与高亮闪烁
  useEffect(() => {
    if (!pendingHighlight || pendingHighlight.sessionId !== session.id) {
      return
    }
    const targetId = pendingHighlight.messageId
    const timer = window.setTimeout(() => {
      const target = document.querySelector<HTMLElement>(
        `[data-message-id="${CSS.escape(targetId)}"]`
      )
      if (target) {
        stickyRef.current = false
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        target.classList.add('ls-search-highlight')
        window.setTimeout(() => target.classList.remove('ls-search-highlight'), 2200)
      }
      clearMessageHighlight()
    }, 60)
    return () => window.clearTimeout(timer)
  }, [pendingHighlight, session.id, messages.length])

  const activeArenaMessages = useMemo(() => {
    if (!activeArenaGroupId) {
      return []
    }
    return session.messages
      .filter(
        (msg): msg is AssistantMessageType =>
          msg.role === 'assistant' && msg.arenaGroupId === activeArenaGroupId
      )
      .sort((a, b) => (a.arenaIndex ?? 0) - (b.arenaIndex ?? 0))
  }, [session.messages, activeArenaGroupId])

  const lastMessageId = messages.at(-1)?.id
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    if (el && stickyRef.current) {
      el.scrollTop = el.scrollHeight
      scrollTopRef.current = el.scrollTop
    }
  }, [])

  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(scrollToBottom)
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [isMobile, scrollToBottom])

  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      return
    }
    stickyRef.current = true
    scrollToBottom()
  }, [session.id, lastMessageId, scrollToBottom])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    const onScroll = () => {
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      if (nearBottom) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
        <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {messages.map((message, index) => {
              if (message.role === 'user') {
                return (
                  <UserMessage
                    key={message.id}
                    sessionId={session.id}
                    message={message}
                    retryUploadId={uploadRetryId}
                    isFirst={index === 0}
                    isLast={index === lastIndex || index === lastIndex - 1}
                    busy={streaming}
                    versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                    onSelectVersion={selectVersion}
                  />
                )
              }
              // 若该助手回复属于当前激活的并排竞技场组，直接就地切换为双栏/三栏并排对比视图
              if (
                activeArenaGroupId &&
                message.arenaGroupId === activeArenaGroupId &&
                activeArenaMessages.length >= 2
              ) {
                return (
                  <ArenaSplitView
                    key={`arena-${activeArenaGroupId}`}
                    sessionId={session.id}
                    groupId={activeArenaGroupId}
                    messages={activeArenaMessages}
                  />
                )
              }
              return (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={index === lastIndex}
                  streaming={streaming && index === lastIndex}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              )
            })}
          </div>
        </div>
        <SessionOutline messages={messages} scrollRef={scrollRef} />
        <SelectionToolbar sessionId={session.id} />
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
