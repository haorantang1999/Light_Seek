import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import * as db from './db.js'
import type { MarginAnchor, MarginThread } from './types.js'

const MAX_ANCHOR_QUOTE_CHARS = 4000

const EMPTY_THREADS: MarginThread[] = []

type MarginThreadsState = {
  bySession: Record<string, MarginThread[]>
  loadedSessions: Record<string, boolean>
  streaming: Record<string, AbortController>
}

export const useMarginThreadsStore = create<MarginThreadsState>(() => ({
  bySession: {},
  loadedSessions: {},
  streaming: {},
}))

export const useSessionMarginThreads = (sessionId: string | null): MarginThread[] =>
  useMarginThreadsStore((state) => (sessionId ? (state.bySession[sessionId] ?? EMPTY_THREADS) : EMPTY_THREADS))

export const getSessionMarginThreads = (sessionId: string): MarginThread[] =>
  useMarginThreadsStore.getState().bySession[sessionId] ?? EMPTY_THREADS

export const getMarginThread = (sessionId: string, threadId: string): MarginThread | undefined =>
  getSessionMarginThreads(sessionId).find((item) => item.id === threadId)

export const loadSessionMarginThreads = async (sessionId: string): Promise<MarginThread[]> => {
  if (useMarginThreadsStore.getState().loadedSessions[sessionId]) {
    return getSessionMarginThreads(sessionId)
  }
  try {
    const loaded = await db.loadMarginThreadsBySession(sessionId)
    loaded.sort((a, b) => b.updatedAt - a.updatedAt)
    useMarginThreadsStore.setState((state) => ({
      bySession: { ...state.bySession, [sessionId]: loaded },
      loadedSessions: { ...state.loadedSessions, [sessionId]: true },
    }))
    return loaded
  } catch (error) {
    db.reportStorageError('load margin threads')(error)
    return EMPTY_THREADS
  }
}

export const upsertMarginThread = (thread: MarginThread, persistToDb = true): void => {
  useMarginThreadsStore.setState((state) => {
    const list = state.bySession[thread.sessionId] ?? []
    const exists = list.some((item) => item.id === thread.id)
    const next = exists
      ? list.map((item) => (item.id === thread.id ? thread : item))
      : [thread, ...list]
    return {
      bySession: { ...state.bySession, [thread.sessionId]: next },
      loadedSessions: { ...state.loadedSessions, [thread.sessionId]: true },
    }
  })
  if (persistToDb) {
    void db.saveMarginThread(thread).catch(db.reportStorageError('save margin thread'))
  }
}

export const createMarginThread = (
  sessionId: string,
  hostMessageId: string,
  anchor: MarginAnchor
): MarginThread => {
  const now = Date.now()
  const quoteText =
    anchor.quoteText.length > MAX_ANCHOR_QUOTE_CHARS
      ? `${anchor.quoteText.slice(0, MAX_ANCHOR_QUOTE_CHARS)}…`
      : anchor.quoteText
  const thread: MarginThread = {
    id: createId(),
    sessionId,
    hostMessageId,
    anchor: {
      ...anchor,
      quoteText,
      ...(anchor.prefixContext ? { prefixContext: anchor.prefixContext.slice(-32) } : {}),
      ...(anchor.suffixContext ? { suffixContext: anchor.suffixContext.slice(0, 32) } : {}),
    },
    turns: [],
    createdAt: now,
    updatedAt: now,
  }
  upsertMarginThread(thread, true)
  return thread
}

export const removeMarginThread = (sessionId: string, threadId: string): void => {
  useMarginThreadsStore.getState().streaming[threadId]?.abort()
  useMarginThreadsStore.setState((state) => {
    const list = state.bySession[sessionId] ?? []
    return {
      bySession: {
        ...state.bySession,
        [sessionId]: list.filter((item) => item.id !== threadId),
      },
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== threadId)
      ),
    }
  })
  void db.deleteMarginThread(threadId).catch(db.reportStorageError('delete margin thread'))
}

export const clearSessionMarginThreadsMemory = (sessionId: string): void => {
  const state = useMarginThreadsStore.getState()
  const threads = state.bySession[sessionId] ?? []
  const ids = new Set(threads.map((item) => item.id))
  for (const id of ids) {
    state.streaming[id]?.abort()
  }
  useMarginThreadsStore.setState((prev) => ({
    bySession: Object.fromEntries(Object.entries(prev.bySession).filter(([k]) => k !== sessionId)),
    loadedSessions: Object.fromEntries(
      Object.entries(prev.loadedSessions).filter(([k]) => k !== sessionId)
    ),
    streaming: Object.fromEntries(Object.entries(prev.streaming).filter(([k]) => !ids.has(k))),
  }))
}

export const clearAllMarginThreadsMemory = (): void => {
  for (const controller of Object.values(useMarginThreadsStore.getState().streaming)) {
    controller.abort()
  }
  useMarginThreadsStore.setState({ bySession: {}, loadedSessions: {}, streaming: {} })
}
