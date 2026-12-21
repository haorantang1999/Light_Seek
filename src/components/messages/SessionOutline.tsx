import clsx from 'clsx'
import { memo, useEffect, useMemo, useState, type RefObject } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getReplyText } from '../../services/chat/reply.js'
import type { Message } from '../../services/chat/types.js'
import styles from './SessionOutline.module.css'

export type OutlineEntry = {
  id: string
  kind: 'turn' | 'h1' | 'h2' | 'h3'
  label: string
  selector: string
}

/** 提取单条 Markdown 文本中的 h1–h3 标题（忽略代码块内以 # 开头的注释） */
export const extractMarkdownHeadings = (markdown: string): { depth: 1 | 2 | 3; text: string }[] => {
  const headings: { depth: 1 | 2 | 3; text: string }[] = []
  let inFence = false
  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trimStart()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence
      continue
    }
    if (inFence) {
      continue
    }
    const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(trimmed)
    if (match) {
      const depth = match[1].length as 1 | 2 | 3
      const text = match[2]
        .replace(/\[citation:\d+\]/g, '')
        .replace(/[`*_~]/g, '')
        .trim()
      if (text) {
        headings.push({ depth, text })
      }
    }
  }
  return headings
}

/**
 * 长回复与会话语义大纲（Auto Minimap / Floating TOC）：
 * 当滚动总高度 > 视口 2.5 倍，或任一助手回复包含 >= 3 个 h1–h3 标题时自动显示极简刻度轨，
 * 鼠标移入展开目录浮层，点击平滑滚动到对应轮次或子标题。
 */
export const SessionOutline = memo(function SessionOutline({
  messages,
  scrollRef,
}: {
  messages: Message[]
  scrollRef: RefObject<HTMLDivElement | null>
}) {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const [tallEnough, setTallEnough] = useState(false)

  const { entries, hasRichHeadings } = useMemo(() => {
    const items: OutlineEntry[] = []
    let rich = false
    let turnIndex = 0
    for (const msg of messages) {
      if (msg.role === 'user') {
        turnIndex += 1
        const firstLine = msg.content.split(/\r?\n/)[0]?.trim() || t('tocUserTurn', { index: String(turnIndex) })
        items.push({
          id: `turn-${msg.id}`,
          kind: 'turn',
          label: firstLine.slice(0, 48),
          selector: `[data-message-id="${CSS.escape(msg.id)}"]`,
        })
      } else {
        const text = getReplyText(msg)
        const headings = extractMarkdownHeadings(text)
        if (headings.length >= 3) {
          rich = true
        }
        headings.forEach((heading, idx) => {
          items.push({
            id: `toc-${msg.id}-${idx}`,
            kind: `h${heading.depth}`,
            label: heading.text.slice(0, 56),
            selector: `[data-toc-id="${CSS.escape(`toc-${msg.id}-${idx}`)}"]`,
          })
        })
      }
    }
    return { entries: items, hasRichHeadings: rich }
  }, [messages, t])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    const measure = () => {
      setTallEnough(el.clientHeight > 0 && el.scrollHeight > el.clientHeight * 2.5)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRef, messages.length])

  if (entries.length === 0 || (!tallEnough && !hasRichHeadings)) {
    return null
  }

  const jumpTo = (selector: string) => {
    const target = document.querySelector<HTMLElement>(selector)
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div
      className={styles.rail}
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
    >
      {expanded ? (
        <nav className={styles.popover} aria-label={t('tocTitle')}>
          <div className={styles.title}>{t('tocTitle')}</div>
          {entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={clsx(
                styles.item,
                entry.kind === 'turn' && styles.itemTurn,
                entry.kind === 'h2' && styles.itemH2,
                entry.kind === 'h3' && styles.itemH3
              )}
              title={entry.label}
              onClick={() => jumpTo(entry.selector)}
            >
              {entry.label}
            </button>
          ))}
        </nav>
      ) : (
        <div className={styles.ticks} aria-label={t('tocTitle')}>
          {entries.slice(0, 32).map((entry) => (
            <span
              key={entry.id}
              className={clsx(
                styles.tick,
                entry.kind === 'turn' && styles.tickTurn,
                entry.kind === 'h1' && styles.tickH1,
                entry.kind === 'h2' && styles.tickH2,
                entry.kind === 'h3' && styles.tickH3
              )}
            />
          ))}
        </div>
      )}
    </div>
  )
})
