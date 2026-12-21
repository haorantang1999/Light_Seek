import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import type { QuoteItem } from './types.js'

export const MAX_QUOTE_ITEMS = 8
const MAX_QUOTE_TEXT_LENGTH = 4000

const trayKey = (sessionId: string | null): string => sessionId ?? 'new'

type QuoteTrayState = {
  bySession: Record<string, QuoteItem[]>
}

const EMPTY_QUOTES: QuoteItem[] = []

export const useQuoteTray = create<QuoteTrayState>(() => ({ bySession: {} }))

export const useSessionQuotes = (sessionId: string | null): QuoteItem[] =>
  useQuoteTray((state) => state.bySession[trayKey(sessionId)] ?? EMPTY_QUOTES)

export const getSessionQuotes = (sessionId: string | null): QuoteItem[] =>
  useQuoteTray.getState().bySession[trayKey(sessionId)] ?? EMPTY_QUOTES

export type AddQuoteInput = {
  sessionId: string | null
  sourceMessageId: string
  sourceRole: 'user' | 'assistant'
  sourceLabel?: string
  text: string
  language?: string
  lineRange?: [number, number]
}

/** 向当前会话的引用托盘追加一条引用；超过上限返回 false。 */
export const addQuoteItem = (input: AddQuoteInput): boolean => {
  const cleaned = input.text.trim()
  if (!cleaned) {
    return false
  }
  const key = trayKey(input.sessionId)
  const existing = useQuoteTray.getState().bySession[key] ?? []
  if (existing.length >= MAX_QUOTE_ITEMS) {
    return false
  }
  const item: QuoteItem = {
    id: createId(),
    sessionId: key,
    sourceMessageId: input.sourceMessageId,
    sourceRole: input.sourceRole,
    ...(input.sourceLabel ? { sourceLabel: input.sourceLabel } : {}),
    text:
      cleaned.length > MAX_QUOTE_TEXT_LENGTH
        ? `${cleaned.slice(0, MAX_QUOTE_TEXT_LENGTH)}\n…`
        : cleaned,
    ...(input.language ? { language: input.language } : {}),
    ...(input.lineRange ? { lineRange: input.lineRange } : {}),
    createdAt: Date.now(),
  }
  useQuoteTray.setState((state) => ({
    bySession: { ...state.bySession, [key]: [...existing, item] },
  }))
  return true
}

export const removeQuoteItem = (sessionId: string | null, quoteId: string): void => {
  const key = trayKey(sessionId)
  useQuoteTray.setState((state) => {
    const list = state.bySession[key]
    if (!list) {
      return state
    }
    const next = list.filter((item) => item.id !== quoteId)
    if (next.length === 0) {
      return {
        bySession: Object.fromEntries(
          Object.entries(state.bySession).filter(([k]) => k !== key)
        ),
      }
    }
    return { bySession: { ...state.bySession, [key]: next } }
  })
}

export const clearQuoteTray = (sessionId: string | null): void => {
  const key = trayKey(sessionId)
  useQuoteTray.setState((state) => {
    if (!Object.hasOwn(state.bySession, key)) {
      return state
    }
    return {
      bySession: Object.fromEntries(Object.entries(state.bySession).filter(([k]) => k !== key)),
    }
  })
}

export const clearAllQuoteTrays = (): void => {
  useQuoteTray.setState({ bySession: {} })
}

/**
 * 将引用托盘条目序列化为带编号的结构化引用上下文前缀（置于本轮用户提问正文之前）。
 * 供 requestPrep / streamRunner / arenaRunner 共用，主消息原文仍保持纯净。
 */
export const serializeQuotesContext = (quotes: readonly QuoteItem[] | undefined): string => {
  if (!quotes || quotes.length === 0) {
    return ''
  }
  const blocks = quotes.map((quote, idx) => {
    const source = `${quote.sourceRole}#${quote.sourceMessageId}`
    const lineAttr = quote.lineRange
      ? ` lines="${quote.lineRange[0]}-${quote.lineRange[1]}"`
      : ''
    const langAttr = quote.language ? ` lang="${quote.language}"` : ''
    const body = quote.language
      ? `\`\`\`${quote.language}\n${quote.text}\n\`\`\``
      : quote.text
    return `<quoted_context index="${idx + 1}" source="${source}"${langAttr}${lineAttr}>\n${body}\n</quoted_context>`
  })
  return blocks.join('\n\n')
}
