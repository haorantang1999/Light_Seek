import { create } from 'zustand'
import {
  DEFAULT_PROVIDER_ID,
  getModelSpec,
  getProvider,
  type Effort,
  type FetchedModel,
} from '../config/providers.js'
import type { SwarmMember } from './chat/swarm.js'
import type { TtsVoice } from '../types/common.js'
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
  /** 思考强度档位 */
  effort: Effort
  /** 各提供方通过「一键获取模型」拉到的模型，与预置列表合并后供聊天框选择 */
  fetchedModels: Record<string, FetchedModel[]>
  /** 蜂群模式开关：发送时走多成员并行 + 汇总 */
  swarm: boolean
  /** 蜂群成员阵容（厂商 + 模型）；跨轮复用，空表示还没选过 */
  swarmMembers: SwarmMember[]
  /** 蜂群主导（汇总）模型；null 表示尚未选择 */
  swarmManagerModel: string | null
  /** 蜂群汇总模型所属厂商；null 表示沿用当前厂商 */
  swarmManagerProvider: string | null
  /** 蜂群第二轮匿名交叉质询开关（默认关闭） */
  swarmCrossCritique: boolean
  /** 悬浮快问窗全局快捷键（默认 Alt+Space） */
  quickAskShortcut: string
  /** 悬浮快问窗偏好厂商与模型（null 表示回退当前会话厂商/模型） */
  quickAskProviderId: string | null
  quickAskModel: string | null
  /** Qwen 是否也走桌面原生 Rust HTTP 通道（便于统一系统代理与收紧 CSP） */
  qwenRustChannel: boolean
  /** 各厂商在系统凭据管理器中的配置状态（桌面端有值，避免 UI 依赖明文长度） */
  keyringConfigured: Record<string, boolean>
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
  effort: 'chat-demo:effort',
  fetchedModels: 'chat-demo:fetched-models',
  swarm: 'chat-demo:swarm',
  swarmManagerModel: 'chat-demo:swarm-manager-model',
  swarmMembers: 'chat-demo:swarm-members',
  swarmManagerProvider: 'chat-demo:swarm-manager-provider',
  swarmCrossCritique: 'chat-demo:swarm-cross-critique',
  quickAskShortcut: 'chat-demo:quick-ask-shortcut',
  quickAskProviderId: 'chat-demo:quick-ask-provider',
  quickAskModel: 'chat-demo:quick-ask-model',
  qwenRustChannel: 'chat-demo:qwen-rust-channel',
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
 * 兼容旧版只存 id 的字符串数组，以及旧版带 group 字段的对象（group 已废弃，直接丢弃）。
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
          return [{ id: item.trim() }]
        }
        if (item && typeof item === 'object') {
          const record = item as {
            id?: unknown
            label?: unknown
            recommendedApi?: unknown
            thinking?: unknown
            thinkingApi?: unknown
            effortValues?: unknown
            inputModalities?: unknown
          }
          if (typeof record.id !== 'string' || !record.id.trim()) {
            return []
          }
          const model: FetchedModel = { id: record.id.trim() }
          if (typeof record.label === 'string' && record.label.trim()) {
            model.label = record.label.trim()
          }
          if (
            record.recommendedApi === 'anthropic' ||
            record.recommendedApi === 'openai' ||
            record.recommendedApi === 'responses' ||
            record.recommendedApi === 'gemini'
          ) {
            model.recommendedApi = record.recommendedApi
          }
          if (
            record.thinking === 'toggle' ||
            record.thinking === 'forced' ||
            record.thinking === 'none'
          ) {
            model.thinking = record.thinking
          }
          if (record.thinkingApi === 'adaptive' || record.thinkingApi === 'budget') {
            model.thinkingApi = record.thinkingApi
          }
          if (Array.isArray(record.effortValues)) {
            const efforts = record.effortValues.filter(
              (v): v is string => typeof v === 'string' && v.trim().length > 0
            )
            if (efforts.length > 0) {
              model.effortValues = efforts
            }
          }
          if (Array.isArray(record.inputModalities)) {
            const allowed = new Set(['text', 'image', 'pdf', 'audio', 'video', 'file'])
            const mods = record.inputModalities.filter(
              (m): m is NonNullable<FetchedModel['inputModalities']>[number] =>
                typeof m === 'string' && allowed.has(m)
            )
            if (mods.length > 0) {
              model.inputModalities = mods
            }
          }
          return [model]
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

/** 读取记住的蜂群成员阵容；结构不合法时按空处理 */
const initialSwarmMembers = (): SwarmMember[] => {
  try {
    const parsed: unknown = JSON.parse(read(KEYS.swarmMembers) ?? 'null')
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((item): SwarmMember[] => {
      const { providerId, model } = (item ?? {}) as { providerId?: unknown; model?: unknown }
      return typeof providerId === 'string' && typeof model === 'string' && providerId && model
        ? [{ providerId, model }]
        : []
    })
  } catch {
    return []
  }
}

/** 某提供方当前可选的模型：预置在前（带中文标签），拉取到的补在后（id 即标签），重合的只留预置 */
const allModelOptions = (
  providerId: string,
  fetched: Record<string, FetchedModel[]>
): { value: string; label: string }[] => {
  const provider = getProvider(providerId)
  const preset = provider.models.map((item) => ({ value: item.id, label: item.label }))
  const known = new Set(preset.map((item) => item.value))
  const extra = (fetched[provider.id] ?? [])
    .filter((item) => !known.has(item.id))
    .map((item) => ({ value: item.id, label: item.label ?? item.id }))
  return [...preset, ...extra]
}

export const useSettings = create<Settings>(() => {
  const apiKeys = initialApiKeys()
  const providerId = initialProviderId()
  const fetchedModels = initialFetchedModels()
  // 存量的模型可能已不在该厂商的列表里（如重新拉取过模型），回落到第一个，避免下拉显示占位符
  const options = allModelOptions(providerId, fetchedModels)
  const savedModel = read(KEYS.model)
  const model = options.some((item) => item.value === savedModel)
    ? savedModel
    : (options[0]?.value ?? null)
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
    effort: initialEffort(),
    fetchedModels,
    swarm: read(KEYS.swarm) === 'true',
    swarmMembers: initialSwarmMembers(),
    swarmManagerModel: read(KEYS.swarmManagerModel),
    swarmManagerProvider: read(KEYS.swarmManagerProvider),
    swarmCrossCritique: read(KEYS.swarmCrossCritique) === 'true',
    quickAskShortcut: read(KEYS.quickAskShortcut) || 'Alt+Space',
    quickAskProviderId: read(KEYS.quickAskProviderId),
    quickAskModel: read(KEYS.quickAskModel),
    qwenRustChannel: read(KEYS.qwenRustChannel) === 'true',
    keyringConfigured: {},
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

/** 切换提供方：清空模型选择，并切换到该厂商自己的 API Key */
export const setProviderId = (providerId: string) => {
  const next = getProvider(providerId).id
  const { apiKeys } = useSettings.getState()
  write(KEYS.providerId, next)
  write(KEYS.model, null)
  // 蜂群汇总模型属于上一家厂商，换厂商后必须重新选择
  write(KEYS.swarmManagerModel, null)
  write(KEYS.swarmManagerProvider, null)
  useSettings.setState({
    providerId: next,
    model: null,
    apiKey: apiKeys[next] ?? null,
    swarmManagerModel: null,
    swarmManagerProvider: null,
  })
}

export const setModel = (model: string | null) => {
  write(KEYS.model, model)
  useSettings.setState({ model })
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
  const { fetchedModels, model, providerId: currentProviderId } = useSettings.getState()
  const seen = new Set<string>()
  const unique = models.filter((item) => {
    const id = item.id.trim()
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
  // 异步拉取完成时用户可能已切到其他厂商，只更新当前厂商的选中模型
  if (providerId === currentProviderId) {
    const options = allModelOptions(providerId, next)
    const nextModel = options.some((item) => item.value === model)
      ? model
      : (options[0]?.value ?? null)
    if (nextModel !== model) {
      write(KEYS.model, nextModel)
    }
    useSettings.setState({ fetchedModels: next, model: nextModel })
  } else {
    useSettings.setState({ fetchedModels: next })
  }
}

/** 聊天框可选的模型：当前厂商的预置模型 + 该厂商拉取到的模型 */
export const modelOptions = (
  providerId: string,
  fetched = useSettings.getState().fetchedModels
): { value: string; label: string }[] => allModelOptions(providerId, fetched)

/**
 * 某提供方的回退默认模型：优先使用预置 defaultModel；
 * 无预置的动态模型提供方（如 OpenCode Go）回落到已拉取列表的第一项，未拉取时返回空串。
 */
export const defaultModelFor = (
  providerId: string,
  fetched = useSettings.getState().fetchedModels
): string => {
  const provider = getProvider(providerId)
  if (provider.defaultModel) {
    return provider.defaultModel
  }
  return fetched[provider.id]?.[0]?.id ?? ''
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

/**
 * 模型是否支持图片 / 原生 PDF 输入。
 * 统一读取 ModelSpec（融合预置标注与拉取元数据 inputModalities），不支持时在发送前本地拦截。
 */
export const modelSupportsVision = (modelId?: string, providerId?: string): boolean => {
  const state = useSettings.getState()
  const pid = providerId ?? state.providerId
  const id =
    modelId ??
    (pid === state.providerId ? state.model : null) ??
    defaultModelFor(pid, state.fetchedModels)
  const fetched = state.fetchedModels[pid]?.find((item) => item.id === id)
  return getModelSpec(pid, id, fetched).inputModalities.includes('image')
}

export const setSwarm = (swarm: boolean) => {
  write(KEYS.swarm, String(swarm))
  useSettings.setState({ swarm })
}

/** 记住蜂群成员阵容，下一次打开弹窗时默认带上 */
export const setSwarmMembers = (swarmMembers: SwarmMember[]) => {
  write(KEYS.swarmMembers, JSON.stringify(swarmMembers))
  useSettings.setState({ swarmMembers })
}

/** 记住蜂群主导模型及其厂商；传 null 表示清除，之后发送前需要重新选择 */
export const setSwarmManagerModel = (swarmManagerModel: string | null, providerId?: string) => {
  write(KEYS.swarmManagerModel, swarmManagerModel)
  write(KEYS.swarmManagerProvider, swarmManagerModel ? (providerId ?? null) : null)
  useSettings.setState({ swarmManagerModel, swarmManagerProvider: providerId ?? null })
}

export const setSwarmCrossCritique = (swarmCrossCritique: boolean) => {
  write(KEYS.swarmCrossCritique, String(swarmCrossCritique))
  useSettings.setState({ swarmCrossCritique })
}

export const setQuickAskShortcut = (quickAskShortcut: string) => {
  write(KEYS.quickAskShortcut, quickAskShortcut)
  useSettings.setState({ quickAskShortcut })
}

export const setQuickAskPreference = (providerId: string | null, model: string | null) => {
  write(KEYS.quickAskProviderId, providerId)
  write(KEYS.quickAskModel, model)
  useSettings.setState({ quickAskProviderId: providerId, quickAskModel: model })
}

export const setQwenRustChannel = (qwenRustChannel: boolean) => {
  write(KEYS.qwenRustChannel, String(qwenRustChannel))
  useSettings.setState({ qwenRustChannel })
}

/** 更新某个厂商的 API Key（用于系统凭据库回填或清除，支持指定 providerId） */
export const setProviderApiKeyInMemory = (
  providerId: string,
  apiKey: string | null,
  persistLocal = true
) => {
  const state = useSettings.getState()
  const entries = Object.entries(state.apiKeys).filter(([id]) => id !== providerId)
  if (apiKey !== null && apiKey !== '') {
    entries.push([providerId, apiKey])
  }
  const next = Object.fromEntries(entries)
  if (persistLocal) {
    write(KEYS.apiKeys, JSON.stringify(next))
  }
  useSettings.setState({
    apiKeys: next,
    ...(providerId === state.providerId ? { apiKey: next[providerId] ?? null } : {}),
  })
}

export const setKeyringStatuses = (statuses: Record<string, boolean>) => {
  useSettings.setState({ keyringConfigured: { ...statuses } })
}
