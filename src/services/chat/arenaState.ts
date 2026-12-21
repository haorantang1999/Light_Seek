import { create } from 'zustand'
import type { Effort } from '../../config/providers.js'

export const MIN_ARENA_SLOTS = 2
export const MAX_ARENA_SLOTS = 3
export const ARENA_CANDIDATE_LABELS = ['A', 'B', 'C'] as const

export type ArenaSlot = {
  providerId: string
  model: string
  effort?: Effort
  lensId?: string
}

export type ArenaConfig = {
  slots: ArenaSlot[]
  blind: boolean
}

const ARENA_CONFIG_KEY = 'chat-demo:arena-config'

const loadSavedArenaConfig = (): ArenaConfig | null => {
  try {
    const raw = localStorage.getItem(ARENA_CONFIG_KEY)
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Partial<ArenaConfig>
    if (!Array.isArray(parsed.slots) || parsed.slots.length < MIN_ARENA_SLOTS) {
      return null
    }
    const slots: ArenaSlot[] = parsed.slots
      .slice(0, MAX_ARENA_SLOTS)
      .flatMap((slot): ArenaSlot[] => {
        if (
          slot &&
          typeof slot.providerId === 'string' &&
          typeof slot.model === 'string' &&
          slot.providerId &&
          slot.model
        ) {
          return [
            {
              providerId: slot.providerId,
              model: slot.model,
              ...(slot.effort ? { effort: slot.effort } : {}),
              ...(slot.lensId ? { lensId: slot.lensId } : {}),
            },
          ]
        }
        return []
      })
    if (slots.length < MIN_ARENA_SLOTS) {
      return null
    }
    return { slots, blind: Boolean(parsed.blind) }
  } catch {
    return null
  }
}

export const saveArenaConfig = (config: ArenaConfig) => {
  try {
    localStorage.setItem(ARENA_CONFIG_KEY, JSON.stringify(config))
  } catch {
    // 忽略存储不可用
  }
  useArenaStore.setState({ savedConfig: config })
}

type ArenaState = {
  /** 当前打开配置弹窗的输入框 sessionKey（'new' 或 sessionId） */
  configModalKey: string | null
  savedConfig: ArenaConfig | null
  /** 正在并排审阅中的 Arena 组：sessionId -> arenaGroupId */
  activeGroupBySession: Record<string, string>
  /** 每个参赛消息的独立中止控制器：messageId -> AbortController */
  slotControllers: Record<string, AbortController>
}

export const useArenaStore = create<ArenaState>(() => ({
  configModalKey: null,
  savedConfig: loadSavedArenaConfig(),
  activeGroupBySession: {},
  slotControllers: {},
}))

export const arenaKeyOf = (sessionId: string | null): string => sessionId ?? 'new'

export const openArenaConfig = (sessionKey: string) =>
  useArenaStore.setState({ configModalKey: sessionKey })

export const closeArenaConfig = () => useArenaStore.setState({ configModalKey: null })

export const setActiveArenaGroup = (sessionId: string, groupId: string | null) =>
  useArenaStore.setState((state) => {
    if (groupId === null) {
      return {
        activeGroupBySession: Object.fromEntries(
          Object.entries(state.activeGroupBySession).filter(([k]) => k !== sessionId)
        ),
      }
    }
    return { activeGroupBySession: { ...state.activeGroupBySession, [sessionId]: groupId } }
  })

export const stopArenaSlot = (messageId: string) => {
  useArenaStore.getState().slotControllers[messageId]?.abort()
}
