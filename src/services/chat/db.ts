import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {
  toSessionSummary,
  type MarginThread,
  type SearchEntry,
  type Session,
  type SessionSummary,
} from './types.js'

/** IndexedDB 存储结构版本；v12 新增 marginThreads、searchEntries 与 marginThreadsStaging。 */
export const DB_VERSION = 12

/** 文件原件按附件的本地 id 存储，所有引用同一 id 的消息共用一份；用于缩略图、打开查看，以及没有 serverId 时补传。 */
export type StoredFile = {
  id: string
  blob: Blob
}

/** 文件引用留在摘要中，删除会话时通过索引判断原件是否仍被引用。 */
type StoredSessionSummary = SessionSummary & { fileIds: string[] }

interface ChatDB extends DBSchema {
  /** 当前使用的会话，界面读写都在这里 */
  sessions: { key: string; value: Session }
  sessionSummaries: {
    key: string
    value: StoredSessionSummary
    indexes: { fileIds: string }
  }
  /** 当前使用的文件原件 */
  files: { key: string; value: StoredFile }
  /** 划词页边旁注微会话（按会话与宿主消息索引，删除会话时级联清理） */
  marginThreads: {
    key: string
    value: MarginThread
    indexes: { by_session: string; by_host_msg: string }
  }
  /** 剥离二进制附件后的轻量全文检索索引表 */
  searchEntries: {
    key: string
    value: SearchEntry
    indexes: { by_session: string; by_updated: number }
  }
  /**
   * 历史导入的暂存：导入过程中会话、原件与旁注只写入暂存存储，正式表保持不变；
   * 全部校验通过后在一个事务中原子替换正式数据并清空暂存，失败时只清空暂存。
   */
  sessionsStaging: { key: string; value: Session }
  filesStaging: { key: string; value: StoredFile }
  marginThreadsStaging: {
    key: string
    value: MarginThread
    indexes: { by_session: string; by_host_msg: string }
  }
}

let dbPromise: Promise<IDBPDatabase<ChatDB>> | null = null

const storedSummary = (session: Session): StoredSessionSummary => ({
  ...toSessionSummary(session),
  fileIds: [
    ...new Set(
      session.messages.flatMap((message) =>
        message.role === 'user' ? message.files.map((file) => file.id) : []
      )
    ),
  ],
})

const abortTransaction = (tx: { abort(): void }) => {
  try {
    tx.abort()
  } catch {
    // 事务已因请求失败中止。
  }
}

// 每个操作拿到连接后立即创建事务；IndexedDB 按创建顺序执行范围重叠的事务，读取总能看到之前发起的写入。
const getDB = () =>
  (dbPromise ??= openDB<ChatDB>('chat-demo', DB_VERSION, {
    upgrade(db, _oldVersion, _newVersion, tx) {
      // 纯增量、非破坏性建表与补索引，保留所有老会话与附件。
      for (const name of ['sessions', 'files', 'sessionsStaging', 'filesStaging'] as const) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' })
        }
      }
      const summaries = db.objectStoreNames.contains('sessionSummaries')
        ? tx.objectStore('sessionSummaries')
        : db.createObjectStore('sessionSummaries', { keyPath: 'id' })
      if (!summaries.indexNames.contains('fileIds')) {
        summaries.createIndex('fileIds', 'fileIds', { multiEntry: true })
      }
      for (const name of ['marginThreads', 'marginThreadsStaging'] as const) {
        const store = db.objectStoreNames.contains(name)
          ? tx.objectStore(name)
          : db.createObjectStore(name, { keyPath: 'id' })
        if (!store.indexNames.contains('by_session')) {
          store.createIndex('by_session', 'sessionId')
        }
        if (!store.indexNames.contains('by_host_msg')) {
          store.createIndex('by_host_msg', 'hostMessageId')
        }
      }
      const searchStore = db.objectStoreNames.contains('searchEntries')
        ? tx.objectStore('searchEntries')
        : db.createObjectStore('searchEntries', { keyPath: 'messageKey' })
      if (!searchStore.indexNames.contains('by_session')) {
        searchStore.createIndex('by_session', 'sessionId')
      }
      if (!searchStore.indexNames.contains('by_updated')) {
        searchStore.createIndex('by_updated', 'updatedAt')
      }
    },
  }).catch((error: unknown) => {
    // 打开失败后允许界面重试，避免一直复用已拒绝的 Promise。
    dbPromise = null
    throw error
  }))

export const loadSessionSummaries = async (): Promise<SessionSummary[]> =>
  (await (await getDB()).getAll('sessionSummaries')).map(toSessionSummary)

export const loadSession = async (id: string): Promise<Session | undefined> =>
  (await getDB()).get('sessions', id)

export const saveSession = async (session: Session, files: StoredFile[] = []): Promise<void> => {
  const summary = storedSummary(session)
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries', 'files'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const file of files) {
          await tx.objectStore('files').put(file)
        }
        await tx.objectStore('sessions').put(session)
        await tx.objectStore('sessionSummaries').put(summary)
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 未打开的会话也可重命名，只读取该会话，原子更新详情和列表。 */
export const renameSession = async (id: string, title: string): Promise<void> => {
  const tx = (await getDB()).transaction(['sessions', 'sessionSummaries'], 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const sessions = tx.objectStore('sessions')
        const session = await sessions.get(id)
        if (session) {
          session.title = title
          await sessions.put(session)
          await tx.objectStore('sessionSummaries').put(storedSummary(session))
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/** 删除会话，级联清理页边旁注、全文检索索引与无其他会话引用的本地原件；远端文件不删。 */
export const deleteSession = async (sessionId: string): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['sessions', 'sessionSummaries', 'files', 'marginThreads', 'searchEntries'],
    'readwrite'
  )
  await Promise.all([
    (async () => {
      try {
        const summaries = tx.objectStore('sessionSummaries')
        const summary = await summaries.get(sessionId)
        await tx.objectStore('sessions').delete(sessionId)
        await summaries.delete(sessionId)
        for (const id of summary?.fileIds ?? []) {
          if ((await summaries.index('fileIds').count(id)) === 0) {
            await tx.objectStore('files').delete(id)
          }
        }
        const marginStore = tx.objectStore('marginThreads')
        for (const key of await marginStore.index('by_session').getAllKeys(sessionId)) {
          await marginStore.delete(key)
        }
        const searchStore = tx.objectStore('searchEntries')
        for (const key of await searchStore.index('by_session').getAllKeys(sessionId)) {
          await searchStore.delete(key)
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

const putFiles = async (store: 'files' | 'filesStaging', files: StoredFile[]) => {
  if (!files.length) {
    return
  }
  const tx = (await getDB()).transaction(store, 'readwrite')
  await Promise.all([...files.map((file) => tx.store.put(file)), tx.done])
}

export const saveFiles = (files: StoredFile[]): Promise<void> => putFiles('files', files)

export const loadFile = async (id: string): Promise<Blob | undefined> =>
  (await (await getDB()).get('files', id))?.blob

/* ---------- 页边旁注（marginThreads） ---------- */

export const loadMarginThreadsBySession = async (sessionId: string): Promise<MarginThread[]> =>
  (await getDB()).getAllFromIndex('marginThreads', 'by_session', sessionId)

export const loadMarginThreadsByHostMessage = async (
  hostMessageId: string
): Promise<MarginThread[]> =>
  (await getDB()).getAllFromIndex('marginThreads', 'by_host_msg', hostMessageId)

export const loadAllMarginThreads = async (): Promise<MarginThread[]> =>
  (await getDB()).getAll('marginThreads')

export const saveMarginThread = async (thread: MarginThread): Promise<void> => {
  const tx = (await getDB()).transaction('marginThreads', 'readwrite')
  await Promise.all([tx.store.put(thread), tx.done])
}

export const deleteMarginThread = async (id: string): Promise<void> => {
  const tx = (await getDB()).transaction('marginThreads', 'readwrite')
  await Promise.all([tx.store.delete(id), tx.done])
}

/* ---------- 本地全文检索索引（searchEntries） ---------- */

export const replaceSessionSearchEntries = async (
  sessionId: string,
  entries: SearchEntry[]
): Promise<void> => {
  const tx = (await getDB()).transaction('searchEntries', 'readwrite')
  await Promise.all([
    (async () => {
      try {
        const store = tx.objectStore('searchEntries')
        const existingKeys = await store.index('by_session').getAllKeys(sessionId)
        const nextKeys = new Set(entries.map((item) => item.messageKey))
        for (const key of existingKeys) {
          if (!nextKeys.has(key)) {
            await store.delete(key)
          }
        }
        for (const entry of entries) {
          await store.put(entry)
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

export const loadAllSearchEntries = async (): Promise<SearchEntry[]> =>
  (await getDB()).getAll('searchEntries')

export const countSearchEntriesForSession = async (sessionId: string): Promise<number> =>
  (await getDB()).countFromIndex('searchEntries', 'by_session', sessionId)

export const clearSearchEntries = async (): Promise<void> => {
  const tx = (await getDB()).transaction('searchEntries', 'readwrite')
  await Promise.all([tx.store.clear(), tx.done])
}

/* ---------- 导入暂存与原子提交 ---------- */

/** 清空导入暂存：开始导入前清除上次中断（如关闭页面）遗留的数据，导入失败后清除本次写入。 */
export const clearStaging = async (): Promise<void> => {
  const tx = (await getDB()).transaction(
    ['sessionsStaging', 'filesStaging', 'marginThreadsStaging'],
    'readwrite'
  )
  await Promise.all([
    tx.objectStore('sessionsStaging').clear(),
    tx.objectStore('filesStaging').clear(),
    tx.objectStore('marginThreadsStaging').clear(),
    tx.done,
  ])
}

export const addStagingSessions = async (sessions: Session[]): Promise<void> => {
  if (!sessions.length) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([...sessions.map((session) => tx.store.add(session)), tx.done])
}

export const saveStagingFiles = (files: StoredFile[]): Promise<void> =>
  putFiles('filesStaging', files)

export const addStagingMarginThreads = async (threads: MarginThread[]): Promise<void> => {
  if (!threads.length) {
    return
  }
  const tx = (await getDB()).transaction('marginThreadsStaging', 'readwrite')
  await Promise.all([...threads.map((thread) => tx.store.put(thread)), tx.done])
}

/** 回填 MIME，保留归档中的 isImage 标识。 */
export const updateStagingFileTypes = async (
  types: ReadonlyMap<string, string>,
  sessionIds: ReadonlySet<string>
): Promise<void> => {
  if (sessionIds.size === 0) {
    return
  }
  const tx = (await getDB()).transaction('sessionsStaging', 'readwrite')
  await Promise.all([
    (async () => {
      try {
        for (const id of sessionIds) {
          const session = await tx.store.get(id)
          if (!session) {
            continue
          }
          let changed = false
          for (const message of session.messages) {
            if (message.role !== 'user') {
              continue
            }
            for (const file of message.files) {
              const type = types.get(file.id) ?? ''
              if (file.mimeType !== type) {
                file.mimeType = type
                changed = true
              }
            }
          }
          if (changed) {
            await tx.store.put(session)
          }
        }
      } catch (error) {
        abortTransaction(tx)
        throw error
      }
    })(),
    tx.done,
  ])
}

/**
 * 导入完成后用暂存替换正式数据：同一事务中替换会话、摘要、原件、页边旁注，
 * 清空旧全文检索索引（随后由后台增量回填）并清空暂存；事务失败时整体回滚，正式数据不变。
 */
export const commitStaging = async (): Promise<SessionSummary[]> => {
  const summaries: SessionSummary[] = []
  const tx = (await getDB()).transaction(
    [
      'sessions',
      'sessionSummaries',
      'files',
      'marginThreads',
      'searchEntries',
      'sessionsStaging',
      'filesStaging',
      'marginThreadsStaging',
    ],
    'readwrite'
  )
  const move = async (
    from: 'sessionsStaging' | 'filesStaging' | 'marginThreadsStaging',
    to: 'sessions' | 'files' | 'marginThreads'
  ) => {
    try {
      const target = tx.objectStore(to)
      await target.clear()
      if (to === 'sessions') {
        await tx.objectStore('sessionSummaries').clear()
        await tx.objectStore('searchEntries').clear()
      }
      for (
        let cursor = await tx.objectStore(from).openCursor();
        cursor;
        cursor = await cursor.continue()
      ) {
        if (to === 'sessions') {
          const session = cursor.value as Session
          await tx.objectStore('sessions').put(session)
          const summary = storedSummary(session)
          await tx.objectStore('sessionSummaries').put(summary)
          summaries.push(toSessionSummary(summary))
        } else if (to === 'files') {
          await tx.objectStore('files').put(cursor.value as StoredFile)
        } else {
          await tx.objectStore('marginThreads').put(cursor.value as MarginThread)
        }
      }
      await tx.objectStore(from).clear()
    } catch (error) {
      // 同步抛出的错误不会让事务自动回滚，需显式中止，避免只提交清空和部分移入。
      abortTransaction(tx)
      throw error
    }
  }
  await Promise.all([
    move('sessionsStaging', 'sessions'),
    move('filesStaging', 'files'),
    move('marginThreadsStaging', 'marginThreads'),
    tx.done,
  ])
  // 直接返回本次提交的列表，调用方无需在替换成功后再发起可能失败的读取。
  return summaries
}

/** 本地存储失败不打断对话，只在控制台留痕 */
export const reportStorageError = (action: string) => (error: unknown) => {
  // eslint-disable-next-line no-console
  console.error(`[storage] ${action} failed`, error)
}
