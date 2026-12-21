import { setActiveArenaGroup } from '../arenaState.js'
import { normalizeSession } from '../branches.js'
import * as db from '../db.js'
import { clearAllDrafts, clearDraft } from '../drafts.js'
import {
  clearAllMarginThreadsMemory,
  clearSessionMarginThreadsMemory,
} from '../marginThreads.js'
import { clearAllQuoteTrays, clearQuoteTray } from '../quoteTray.js'
import { closeSwarmRun } from '../swarmState.js'
import type { SessionSummary } from '../types.js'
import {
  indexSessionIncremental,
  removeSessionSearchEntriesMemory,
  resetSearchIndexMemory,
  scheduleSearchIndexBackfill,
} from '../../search/localSearchIndex.js'
import {
  getSession,
  getStreamController,
  runtimeState,
  sameSummary,
  settleInterrupted,
  sortSessions,
  touchSession,
  trimSessionCache,
  useChatStore,
  type ChatState,
} from './state.js'

const { getState: get, setState: set } = useChatStore

export const persist = (sessionId: string): void => {
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  runtimeState.unsavedSessions.add(sessionId)
  if (runtimeState.deletingSessions.has(sessionId)) {
    return
  }
  const epoch = runtimeState.historyEpoch
  const files = runtimeState.pendingFiles.get(sessionId)
  void db
    .saveSession(session, files)
    .then(() => {
      if (epoch !== runtimeState.historyEpoch || !getSession(sessionId)) {
        return
      }
      if (runtimeState.pendingFiles.get(sessionId) === files) {
        runtimeState.pendingFiles.delete(sessionId)
      }
      if (getSession(sessionId) === session) {
        runtimeState.unsavedSessions.delete(sessionId)
        set((state) => ({
          sessionSaveErrors: Object.fromEntries(
            Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
          ),
        }))
        void indexSessionIncremental(session)
        trimSessionCache()
      }
    })
    .catch((error: unknown) => {
      db.reportStorageError('save session')(error)
      if (epoch === runtimeState.historyEpoch && getSession(sessionId)) {
        set((state) => ({
          sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
        }))
      }
    })
}

export const retrySaveSessions = (): void => {
  if (!get().importingHistory) {
    runtimeState.unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = (): (() => void) => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of runtimeState.streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of runtimeState.unsavedSessions) {
      if (!runtimeState.streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (runtimeState.initTask) {
    return runtimeState.initTask
  }
  const epoch = runtimeState.historyEpoch
  set({ initError: false })
  runtimeState.initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === runtimeState.historyEpoch) {
        const sorted = sortSessions(summaries)
        set({ ready: true, sessions: sorted })
        // 后台空闲惰性回填存量会话的全文索引，不阻塞启动
        window.setTimeout(() => {
          void scheduleSearchIndexBackfill(sorted.map((item) => item.id))
        }, 600)
      }
    } catch (error) {
      if (epoch === runtimeState.historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === runtimeState.historyEpoch) {
        runtimeState.initTask = undefined
      }
    }
  })()
  return runtimeState.initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
export const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = runtimeState.sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = runtimeState.historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  runtimeState.sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== runtimeState.historyEpoch || runtimeState.sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === runtimeState.historyEpoch && runtimeState.sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (runtimeState.sessionLoads.get(id) === load) {
        runtimeState.sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(runtimeState.deletionTasks)
    runtimeState.historyEpoch += 1
    runtimeState.initTask = undefined
    runtimeState.sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    runtimeState.sessionAccess.clear()
    runtimeState.unsavedSessions.clear()
    runtimeState.pendingFiles.clear()
    clearAllDrafts()
    clearAllQuoteTrays()
    clearAllMarginThreadsMemory()
    resetSearchIndexMemory()
    const sortedSummaries = sortSessions(summaries)
    set({
      ready: true,
      initError: false,
      sessions: sortedSummaries,
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    if (sortedSummaries.length > 0 && typeof setTimeout === 'function') {
      setTimeout(() => {
        void scheduleSearchIndexBackfill(sortedSummaries.map((item) => item.id))
      }, 200)
    }
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || runtimeState.deletingSessions.has(id)) {
    return false
  }
  const epoch = runtimeState.historyEpoch
  runtimeState.deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== runtimeState.historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== runtimeState.historyEpoch) {
      return true
    }
    runtimeState.sessionLoads.delete(id)
    runtimeState.sessionAccess.delete(id)
    runtimeState.unsavedSessions.delete(id)
    runtimeState.pendingFiles.delete(id)
    clearDraft(id)
    clearQuoteTray(id)
    clearSessionMarginThreadsMemory(id)
    removeSessionSearchEntriesMemory(id)
    setActiveArenaGroup(id, null)
    // 会话没了，它的蜂群卡片也不该留在内存里
    closeSwarmRun(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    runtimeState.deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        runtimeState.unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => runtimeState.deletionTasks.delete(task))
  runtimeState.deletionTasks.add(task)
  return task
}
