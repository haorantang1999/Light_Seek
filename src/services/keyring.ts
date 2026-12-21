import { DEFAULT_PROVIDER_ID, PROVIDERS } from '../config/providers.js'
import {
  setApiKey,
  setKeyringStatuses,
  setProviderApiKeyInMemory,
  useSettings,
} from './settings.js'
import { invokeTauri, isTauriDesktop } from './tauriBridge.js'

/** 固定长度 API Key 掩码，永不通过星号数量暴露真实密钥长度 */
export const FIXED_API_KEY_MASK = '••••••••••••'

export const LEGACY_API_KEYS_STORAGE_KEY = 'chat-demo:api-keys'
export const LEGACY_SINGLE_API_KEY_STORAGE_KEY = 'chat-demo:api-key'

export type KeyringBackend = {
  setProviderKey: (providerId: string, key: string) => Promise<void>
  deleteProviderKey: (providerId: string) => Promise<void>
  getProviderKey: (providerId: string) => Promise<string | null>
  getProviderKeyStatuses: (providerIds: string[]) => Promise<Record<string, boolean>>
}

export type KeyValueStorageLike = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

export const tauriKeyringBackend: KeyringBackend = {
  setProviderKey: async (providerId, key) => {
    await invokeTauri('set_provider_key', { providerId, key })
  },
  deleteProviderKey: async (providerId) => {
    await invokeTauri('delete_provider_key', { providerId })
  },
  getProviderKey: (providerId) =>
    invokeTauri<string | null>('get_provider_key', { providerId }),
  getProviderKeyStatuses: (providerIds) =>
    invokeTauri<Record<string, boolean>>('get_provider_key_statuses', { providerIds }),
}

export type MigrationResult = {
  migratedCount: number
  clearedLegacy: boolean
  failedProviders: string[]
  error?: string
}

const parseLegacyKeys = (storage: KeyValueStorageLike): Record<string, string> => {
  const result: Record<string, string> = {}
  const rawMap = storage.getItem(LEGACY_API_KEYS_STORAGE_KEY)
  if (rawMap) {
    try {
      const parsed: unknown = JSON.parse(rawMap)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [pid, value] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof value === 'string' && value.trim()) {
            result[pid] = value.trim()
          }
        }
      }
    } catch {
      // 忽略损坏 JSON
    }
  }
  const single = storage.getItem(LEGACY_SINGLE_API_KEY_STORAGE_KEY)?.trim()
  if (single && !result[DEFAULT_PROVIDER_ID]) {
    result[DEFAULT_PROVIDER_ID] = single
  }
  return result
}

/**
 * 平滑自动迁移：
 * 读取旧版 localStorage['chat-demo:api-keys'] 与 chat-demo:api-key 中的明文 Key，
 * 逐个写入系统凭据库并回读校验；仅在全部迁移校验成功后才清除 localStorage 明文；
 * 若任意写入或系统凭据服务异常，绝不误删原配置，并返回明确失败信息。
 */
export const migrateLegacyApiKeys = async (
  backend: KeyringBackend = tauriKeyringBackend,
  storage: KeyValueStorageLike = localStorage
): Promise<MigrationResult> => {
  const legacy = parseLegacyKeys(storage)
  const entries = Object.entries(legacy)
  if (entries.length === 0) {
    return { migratedCount: 0, clearedLegacy: false, failedProviders: [] }
  }

  let migratedCount = 0
  const failedProviders: string[] = []
  let firstError: string | undefined

  for (const [providerId, key] of entries) {
    try {
      await backend.setProviderKey(providerId, key)
      const verified = await backend.getProviderKey(providerId)
      if (verified !== key) {
        throw new Error(`verification mismatch for ${providerId}`)
      }
      migratedCount += 1
    } catch (error) {
      failedProviders.push(providerId)
      firstError ??= error instanceof Error ? error.message : String(error)
    }
  }

  if (failedProviders.length > 0) {
    // 迁移未全部成功：严格保留 localStorage 原配置避免用户丢失 API Key
    return {
      migratedCount,
      clearedLegacy: false,
      failedProviders,
      error: firstError ?? 'keyring migration failed',
    }
  }

  storage.removeItem(LEGACY_API_KEYS_STORAGE_KEY)
  storage.removeItem(LEGACY_SINGLE_API_KEY_STORAGE_KEY)
  return {
    migratedCount,
    clearedLegacy: true,
    failedProviders: [],
  }
}

/**
 * 桌面端启动初始化：
 * 1. 自动迁移旧版明文 API Key 至 Windows 凭据管理器并清除明文；
 * 2. 查询各厂商凭据状态，并在内存态回填各已配置厂商 Key 供当次会话发请求（绝不写回 localStorage）；
 * 3. 同步用户配置的全局快问快捷键。
 */
export const initDesktopKeyring = async (): Promise<MigrationResult> => {
  if (!isTauriDesktop()) {
    return { migratedCount: 0, clearedLegacy: false, failedProviders: [] }
  }
  const migration = await migrateLegacyApiKeys(tauriKeyringBackend, localStorage)
  const providerIds = PROVIDERS.map((p) => p.id)
  try {
    const statuses = await tauriKeyringBackend.getProviderKeyStatuses(providerIds)
    setKeyringStatuses(statuses)
    for (const pid of providerIds) {
      if (statuses[pid]) {
        const key = await tauriKeyringBackend.getProviderKey(pid).catch(() => null)
        if (key) {
          setProviderApiKeyInMemory(pid, key, false)
        }
      }
    }
  } catch {
    // 系统凭据库暂不可用时保留现有内存态，不阻断启动
  }
  const savedShortcut = useSettings.getState().quickAskShortcut
  if (savedShortcut) {
    void invokeTauri('set_quick_ask_shortcut', { shortcut: savedShortcut }).catch(() => {})
  }
  return migration
}

/** 保存指定厂商 API Key：桌面端写入系统凭据库（零明文落盘），Web 模式回退 localStorage */
export const saveProviderApiKey = async (providerId: string, key: string): Promise<void> => {
  const trimmed = key.trim()
  if (isTauriDesktop()) {
    await tauriKeyringBackend.setProviderKey(providerId, trimmed)
    setProviderApiKeyInMemory(providerId, trimmed, false)
    const prev = useSettings.getState().keyringConfigured
    setKeyringStatuses({ ...prev, [providerId]: true })
    return
  }
  if (providerId === useSettings.getState().providerId) {
    setApiKey(trimmed)
  } else {
    setProviderApiKeyInMemory(providerId, trimmed, true)
  }
}

/** 清除指定厂商 API Key */
export const removeProviderApiKey = async (providerId: string): Promise<void> => {
  if (isTauriDesktop()) {
    await tauriKeyringBackend.deleteProviderKey(providerId)
    setProviderApiKeyInMemory(providerId, null, false)
    const prev = useSettings.getState().keyringConfigured
    setKeyringStatuses({ ...prev, [providerId]: false })
    return
  }
  if (providerId === useSettings.getState().providerId) {
    setApiKey(null)
  } else {
    setProviderApiKeyInMemory(providerId, null, true)
  }
}
