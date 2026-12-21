import { create } from 'zustand'
import { getAncestorPath, getVisibleMessages } from '../chat/branches.js'
import * as db from '../chat/db.js'
import { getReplyText } from '../chat/reply.js'
import type { SearchEntry, Session } from '../chat/types.js'

const MAX_INDEX_TEXT = 24_000
const MAX_CODE_TEXT = 12_000
const MAX_RESULTS = 50
const BACKFILL_BATCH_SIZE = 10

export type SearchTimeRange = 'all' | '7d' | '30d'

export type SearchFilters = {
  providerId?: string
  model?: string
  hasCode?: boolean
  timeRange?: SearchTimeRange
}

export type SearchHit = {
  entry: SearchEntry
  score: number
  snippet: string
  matchTerm: string
  isHiddenBranch: boolean
}

type SearchIndexState = {
  entries: SearchEntry[]
  loaded: boolean
  indexing: boolean
  backfillDone: number
  backfillTotal: number
  /** 由 Ctrl+K 跳转触发的目标消息高亮（滚动定位后自动清空） */
  pendingHighlight: { sessionId: string; messageId: string; nonce: number } | null
}

export const useSearchIndexStore = create<SearchIndexState>(() => ({
  entries: [],
  loaded: false,
  indexing: false,
  backfillDone: 0,
  backfillTotal: 0,
  pendingHighlight: null,
}))

export const requestMessageHighlight = (sessionId: string, messageId: string) => {
  useSearchIndexStore.setState({
    pendingHighlight: { sessionId, messageId, nonce: Date.now() },
  })
}

export const clearMessageHighlight = () => {
  useSearchIndexStore.setState({ pendingHighlight: null })
}

const extractCodeBlocks = (text: string): string => {
  const blocks: string[] = []
  const regex = /```[^\n]*\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    if (match[1]?.trim()) {
      blocks.push(match[1].trim())
    }
  }
  return blocks.join('\n').slice(0, MAX_CODE_TEXT)
}

/**
 * 为单个会话的所有分支消息构造轻量全文检索记录：
 * 剥离 Base64 与二进制附件原始字节，保留正文、标题、代码片段、附件文件名与完整 ancestorPath。
 */
export const buildSessionSearchEntries = (session: Session): SearchEntry[] => {
  const entries: SearchEntry[] = []
  const visibleIds = new Set(getVisibleMessages(session).map((m) => m.id))
  for (const message of session.messages) {
    const rawText = message.role === 'user' ? message.content : getReplyText(message)
    const attachmentNames =
      message.role === 'user' ? message.files.map((file) => file.name).filter(Boolean) : []
    const text = rawText.replace(/\[citation:\d+\]/g, '').slice(0, MAX_INDEX_TEXT)
    if (!text.trim() && attachmentNames.length === 0) {
      continue
    }
    const codeText = extractCodeBlocks(text)
    const ancestorPath = getAncestorPath(session, message.id)
    entries.push({
      messageKey: `${session.id}:${message.id}`,
      sessionId: session.id,
      sessionTitle: session.title,
      messageId: message.id,
      role: message.role,
      text,
      codeText,
      attachmentNames,
      ...(message.role === 'assistant' && message.providerId
        ? { providerId: message.providerId }
        : {}),
      ...(message.role === 'assistant' && message.model ? { model: message.model } : {}),
      hasCode: codeText.length > 0 || text.includes('```'),
      ancestorPath: ancestorPath.length > 0 ? ancestorPath : [message.id],
      createdAt: message.createdAt,
      updatedAt: visibleIds.has(message.id) ? session.updatedAt : message.createdAt,
    })
  }
  return entries
}

/** 同步更新某个会话的本地检索索引（落盘 IndexedDB + 内存缓存同步） */
export const indexSessionIncremental = async (session: Session): Promise<void> => {
  const nextEntries = buildSessionSearchEntries(session)
  if (useSearchIndexStore.getState().loaded) {
    useSearchIndexStore.setState((state) => ({
      entries: [
        ...state.entries.filter((item) => item.sessionId !== session.id),
        ...nextEntries,
      ],
    }))
  }
  try {
    await db.replaceSessionSearchEntries(session.id, nextEntries)
  } catch (error) {
    db.reportStorageError('update search index')(error)
  }
}

export const removeSessionSearchEntriesMemory = (sessionId: string): void => {
  if (!useSearchIndexStore.getState().loaded) {
    return
  }
  useSearchIndexStore.setState((state) => ({
    entries: state.entries.filter((item) => item.sessionId !== sessionId),
  }))
}

export const resetSearchIndexMemory = (): void => {
  useSearchIndexStore.setState({ entries: [], loaded: false })
}

export const ensureSearchEntriesLoaded = async (): Promise<SearchEntry[]> => {
  const state = useSearchIndexStore.getState()
  if (state.loaded) {
    return state.entries
  }
  try {
    const entries = await db.loadAllSearchEntries()
    useSearchIndexStore.setState({ entries, loaded: true })
    return entries
  } catch (error) {
    db.reportStorageError('load search index')(error)
    return []
  }
}

let backfillRunning = false

/**
 * 历史索引惰性回填：应用空闲后按每批 10 个会话异步扫描存量会话并填充 searchEntries，
 * 绝不阻塞启动；界面可实时订阅 backfillDone / backfillTotal。
 */
export const scheduleSearchIndexBackfill = async (sessionIds: readonly string[]): Promise<void> => {
  if (backfillRunning || sessionIds.length === 0) {
    return
  }
  backfillRunning = true
  try {
    const missing: string[] = []
    for (const id of sessionIds) {
      const count = await db.countSearchEntriesForSession(id).catch(() => 0)
      if (count === 0) {
        missing.push(id)
      }
    }
    if (missing.length === 0) {
      return
    }
    useSearchIndexStore.setState({
      indexing: true,
      backfillDone: 0,
      backfillTotal: missing.length,
    })
    for (let i = 0; i < missing.length; i += BACKFILL_BATCH_SIZE) {
      const batch = missing.slice(i, i + BACKFILL_BATCH_SIZE)
      for (const id of batch) {
        const session = await db.loadSession(id).catch(() => undefined)
        if (session && session.messages.length > 0) {
          await indexSessionIncremental(session)
        }
      }
      useSearchIndexStore.setState({
        backfillDone: Math.min(i + batch.length, missing.length),
      })
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
  } finally {
    backfillRunning = false
    useSearchIndexStore.setState({ indexing: false })
  }
}

/** 中英文双模分词：英文按空白/词元拆前缀，中日韩保留连续短语并辅助双字切分 */
const tokenizeQuery = (raw: string): string[] => {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) {
    return []
  }
  const parts = normalized.split(/\s+/).filter(Boolean)
  const tokens: string[] = []
  for (const part of parts) {
    tokens.push(part)
    // CJK 长串同时提取双字组提高召回（仅在精确子串外辅助评分）
    if (/[\u4e00-\u9fff]{3,}/.test(part)) {
      for (let i = 0; i < part.length - 1 && tokens.length < 16; i += 1) {
        tokens.push(part.slice(i, i + 2))
      }
    }
  }
  return [...new Set(tokens)]
}

const buildSnippet = (text: string, term: string): string => {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) {
    return ''
  }
  const lower = cleaned.toLowerCase()
  const idx = lower.indexOf(term.toLowerCase())
  if (idx < 0) {
    return cleaned.slice(0, 140)
  }
  const start = Math.max(0, idx - 48)
  const end = Math.min(cleaned.length, idx + term.length + 80)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < cleaned.length ? '…' : ''
  return `${prefix}${cleaned.slice(start, end)}${suffix}`
}

/** 毫秒级纯内存检索 + 过滤器（返回按相关性与时间排序的 Top 50 命中） */
export const searchLocalEntries = (
  entries: readonly SearchEntry[],
  query: string,
  filters: SearchFilters = {},
  activeVisibleIdsBySession?: ReadonlyMap<string, ReadonlySet<string>>,
  now = Date.now()
): SearchHit[] => {
  const trimmed = query.trim()
  const rawTerms = trimmed
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (rawTerms.length === 0 && !filters.hasCode && !filters.providerId && !filters.model && (!filters.timeRange || filters.timeRange === 'all')) {
    return []
  }
  const tokens = tokenizeQuery(trimmed)
  const cutoff =
    filters.timeRange === '7d'
      ? now - 7 * 24 * 60 * 60 * 1000
      : filters.timeRange === '30d'
        ? now - 30 * 24 * 60 * 60 * 1000
        : 0

  const hits: SearchHit[] = []
  for (const entry of entries) {
    if (cutoff > 0 && entry.createdAt < cutoff) {
      continue
    }
    if (filters.hasCode && !entry.hasCode) {
      continue
    }
    if (filters.providerId && entry.providerId !== filters.providerId) {
      continue
    }
    if (filters.model && entry.model !== filters.model) {
      continue
    }

    const titleLower = entry.sessionTitle.toLowerCase()
    const textLower = entry.text.toLowerCase()
    const codeLower = entry.codeText.toLowerCase()
    const filesLower = entry.attachmentNames.join(' ').toLowerCase()

    let score = 0
    let matchedAllRequired = true
    let bestTerm = rawTerms[0] ?? ''

    for (const term of rawTerms) {
      let termScore = 0
      if (titleLower.includes(term)) {
        termScore += 60
      }
      if (textLower.includes(term)) {
        termScore += 40
      }
      if (codeLower.includes(term)) {
        termScore += 30
      }
      if (filesLower.includes(term)) {
        termScore += 25
      }
      if (termScore === 0) {
        matchedAllRequired = false
        break
      }
      score += termScore
    }
    if (!matchedAllRequired) {
      continue
    }

    // 完整短语加权与 CJK 双字辅助加权
    if (trimmed.length >= 2 && textLower.includes(trimmed.toLowerCase())) {
      score += 45
      bestTerm = trimmed
    } else if (tokens.length > rawTerms.length) {
      for (const tok of tokens) {
        if (textLower.includes(tok)) {
          score += 5
        }
      }
    }

    const visibleSet = activeVisibleIdsBySession?.get(entry.sessionId)
    const isHiddenBranch = visibleSet ? !visibleSet.has(entry.messageId) : false

    hits.push({
      entry,
      score,
      snippet: buildSnippet(entry.text || entry.attachmentNames.join(', '), bestTerm),
      matchTerm: bestTerm,
      isHiddenBranch,
    })
  }

  hits.sort((a, b) => b.score - a.score || b.entry.createdAt - a.entry.createdAt)
  return hits.slice(0, MAX_RESULTS)
}
