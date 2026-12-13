import { create } from 'zustand'
import {
  ALL_MODEL_GROUPS,
  DEFAULT_PROVIDER_ID,
  getProvider,
  inferModelGroup,
  type Effort,
  type FetchedModel,
} from '../config/providers.js'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 主题色预设；blue 为上游默认蓝色，其余见 app/theme.css 的 data-accent 规则 */
export type Accent = 'blue' | 'teal' | 'emerald' | 'amber' | 'violet' | 'rose' | 'graphite'

export const ACCENTS: Accent[] = ['blue', 'teal', 'emerald', 'amber', 'violet', 'rose', 'graphite']

export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'max']

/** 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  /** 当前提供方的 API Key；由 apiKeys 与 providerId 派生 */
  apiKey: string | null
  /** 各提供方独立的 API Key */
  apiKeys: Record<string, string>
  locale: Locale
  themePreference: ThemePreference
  accent: Accent
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
  /** 当前模型提供方 id，见 src/config/providers.ts */
  providerId: string
  /** 当前模型；null 表示沿用提供方的 defaultModel */
  model: string | null
  /** 模型厂商分组筛选；ALL_MODEL_GROUPS 表示不筛选 */
  modelGroup: string
  /** 思考强度档位 */
  effort: Effort
  /** 各提供方通过「一键获取模型」拉到的模型，与预置列表合并后供聊天框选择 */
  fetchedModels: Record<string, FetchedModel[]>
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  apiKeys: 'chat-demo:api-keys',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  accent: 'chat-demo:accent',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  providerId: 'chat-demo:provider',
  model: 'chat-demo:model',
  modelGroup: 'chat-demo:model-group',
  effort: 'chat-demo:effort',
  fetchedModels: 'chat-demo:fetched-models',
} as const

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过或取值非法时使用上游默认蓝色 */
const initialAccent = (): Accent => {
  const saved = read(KEYS.accent)
  return ACCENTS.includes(saved as Accent) ? (saved as Accent) : 'blue'
}

/** 未保存过或提供方已被移除时回退到默认提供方 */
const initialProviderId = (): string => getProvider(read(KEYS.providerId) ?? '').id

/**
 * 读取各提供方的 API Key。
 * 旧版只有一个 `chat-demo:api-key`，首次升级时迁移到默认提供方名下。
 */
const initialApiKeys = (): Record<string, string> => {
  try {
    const raw = read(KEYS.apiKeys)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return { ...(parsed as Record<string, string>) }
      }
    }
  } catch {
    // 解析失败按无 Key 处理
  }
  const legacy = read(KEYS.apiKey)
  return legacy ? { [DEFAULT_PROVIDER_ID]: legacy } : {}
}

/** 未保存过或取值非法时使用 high（DeepSeek 官方默认档位） */
const initialEffort = (): Effort => {
  const saved = read(KEYS.effort)
  return EFFORTS.includes(saved as Effort) ? (saved as Effort) : 'high'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

/**
 * 读取各提供方拉取到的模型列表；结构不合法时按空处理。
 * 兼容旧版只存 id 的字符串数组，分组按 id 前缀补齐。
 */
const initialFetchedModels = (): Record<string, FetchedModel[]> => {
  try {
    const parsed: unknown = JSON.parse(read(KEYS.fetchedModels) ?? 'null')
    if (!parsed || typeof parsed !== 'object') {
      return {}
    }
    const result: Record<string, FetchedModel[]> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) {
        continue
      }
      const models = value.flatMap((item): FetchedModel[] => {
        if (typeof item === 'string' && item.trim()) {
          return [{ id: item.trim(), group: inferModelGroup(item.trim()) }]
        }
        if (item && typeof item === 'object') {
          const { id: modelId, group } = item as { id?: unknown; group?: unknown }
          if (typeof modelId === 'string' && modelId.trim()) {
            return [
              {
                id: modelId.trim(),
                group:
                  typeof group === 'string' && group.trim()
                    ? group.trim()
                    : inferModelGroup(modelId.trim()),
              },
            ]
          }
        }
        return []
      })
      if (models.length > 0) {
        result[id] = models
      }
    }
    return result
  } catch {
    return {}
  }
}

/** 某提供方当前可选的模型：预置在前（带中文标签），拉取到的补在后（id 即标签），重合的只留预置 */
const allModelOptions = (
  providerId: string,
  fetched: Record<string, FetchedModel[]>
): { value: string; label: string; group: string }[] => {
  const provider = getProvider(providerId)
  const preset = provider.models.map((item) => ({
    value: item.id,
    label: item.label,
    group: provider.label,
  }))
  const known = new Set(preset.map((item) => item.value))
  const extra = (fetched[provider.id] ?? [])
    .filter((item) => !known.has(item.id))
    .map((item) => ({ value: item.id, label: item.id, group: item.group }))
  return [...preset, ...extra]
}

export const useSettings = create<Settings>(() => {
  const apiKeys = initialApiKeys()
  const providerId = initialProviderId()
  const fetchedModels = initialFetchedModels()
  const modelGroup = read(KEYS.modelGroup) ?? ALL_MODEL_GROUPS
  // 存量的模型可能已不在当前分组里（如重新拉取过模型），回落到该分组第一个，避免下拉显示占位符
  const visible = allModelOptions(providerId, fetchedModels).filter(
    (item) => modelGroup === ALL_MODEL_GROUPS || item.group === modelGroup
  )
  const savedModel = read(KEYS.model)
  const model = visible.some((item) => item.value === savedModel)
    ? savedModel
    : (visible[0]?.value ?? null)
  return {
    apiKeys,
    apiKey: apiKeys[providerId] ?? null,
    locale: initialLocale(),
    location: initialLocation(),
    themePreference: initialThemePreference(),
    accent: initialAccent(),
    ttsVoice: initialTtsVoice(),
    thinking: read(KEYS.thinking) === 'true',
    search: read(KEYS.search) === 'true',
    siderCollapsed: read(KEYS.siderCollapsed) === 'true',
    providerId,
    model,
    modelGroup,
    effort: initialEffort(),
    fetchedModels,
  }
})

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setAccent = (accent: Accent) => {
  write(KEYS.accent, accent)
  useSettings.setState({ accent })
}

/** 切换提供方：清空模型与分组筛选，并切换到该厂商自己的 API Key */
export const setProviderId = (providerId: string) => {
  const next = getProvider(providerId).id
  const { apiKeys } = useSettings.getState()
  write(KEYS.providerId, next)
  write(KEYS.model, null)
  write(KEYS.modelGroup, null)
  useSettings.setState({
    providerId: next,
    model: null,
    modelGroup: ALL_MODEL_GROUPS,
    apiKey: apiKeys[next] ?? null,
  })
}

export const setModel = (model: string | null) => {
  write(KEYS.model, model)
  useSettings.setState({ model })
}

/** 切换厂商分组；当前模型不在新分组里时落到该分组第一个模型 */
export const setModelGroup = (modelGroup: string) => {
  const { providerId, model } = useSettings.getState()
  const options = modelOptions(providerId, modelGroup)
  const next = options.some((option) => option.value === model) ? model : (options[0]?.value ?? null)
  write(KEYS.modelGroup, modelGroup)
  write(KEYS.model, next)
  useSettings.setState({ modelGroup, model: next })
}

export const setEffort = (effort: Effort) => {
  write(KEYS.effort, effort)
  useSettings.setState({ effort })
}

/**
 * 记录某提供方拉取到的模型（去重、剔除空串），供聊天框的模型选择器合并展示。
 * 传空数组表示清除该提供方的拉取结果，回落到预置列表。
 */
export const setFetchedModels = (providerId: string, models: FetchedModel[]) => {
  const { fetchedModels } = useSettings.getState()
  const seen = new Set<string>()
  const unique = models.filter((model) => {
    const id = model.id.trim()
    if (!id || seen.has(id)) {
      return false
    }
    seen.add(id)
    return true
  })
  const entries = Object.entries(fetchedModels).filter(([id]) => id !== providerId)
  if (unique.length > 0) {
    entries.push([providerId, unique])
  }
  const next = Object.fromEntries(entries)
  write(KEYS.fetchedModels, JSON.stringify(next))
  useSettings.setState({ fetchedModels: next })
}

/**
 * 聊天框可选的模型；group 为 ALL_MODEL_GROUPS 时不筛选，否则只留该厂商分组的模型。
 */
export const modelOptions = (
  providerId: string,
  group = ALL_MODEL_GROUPS,
  fetched = useSettings.getState().fetchedModels
): { value: string; label: string }[] =>
  allModelOptions(providerId, fetched)
    .filter((item) => group === ALL_MODEL_GROUPS || item.group === group)
    .map(({ value, label }) => ({ value, label }))

/** 可选的厂商分组：预置与拉取结果里出现过的分组，按模型数量从多到少 */
export const modelGroups = (
  providerId: string,
  fetched = useSettings.getState().fetchedModels
): string[] => {
  const counts = new Map<string, number>()
  for (const item of allModelOptions(providerId, fetched)) {
    counts.set(item.group, (counts.get(item.group) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([group]) => group)
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

/** 写入当前提供方的 Key；传 null 表示清除该提供方的 Key，不影响其他厂商 */
export const setApiKey = (apiKey: string | null) => {
  const { providerId, apiKeys } = useSettings.getState()
  const entries = Object.entries(apiKeys).filter(([id]) => id !== providerId)
  if (apiKey !== null) {
    entries.push([providerId, apiKey])
  }
  const next = Object.fromEntries(entries)
  write(KEYS.apiKeys, JSON.stringify(next))
  useSettings.setState({ apiKeys: next, apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
