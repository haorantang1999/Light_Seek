import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import type { ChatLens } from './types.js'

const CUSTOM_LENSES_KEY = 'chat-demo:custom-lenses'

export const BUILTIN_LENSES: readonly ChatLens[] = [
  {
    id: 'concise',
    slashCommand: '/concise',
    name: '极简直给',
    icon: '⚡',
    instructionPatch:
      '【对话透镜：极简直给】请省略寒暄、背景复述与客套话，直接给出核心结论、关键步骤或可直接运行的代码。除非用户追问，不展开铺垫。',
    builtin: true,
  },
  {
    id: 'devil',
    slashCommand: '/devil',
    name: '红队挑刺',
    icon: '🔍',
    instructionPatch:
      '【对话透镜：红队挑刺】禁止顺从附和。请扮演严谨的红队评审者，专门寻找用户方案中的隐含假设漏洞、性能瓶颈、并发/安全隐患与边界反例，并逐条给出反证与修正方向。',
    builtin: true,
  },
  {
    id: 'review',
    slashCommand: '/review',
    name: '代码审计',
    icon: '🛡️',
    instructionPatch:
      '【对话透镜：代码审计】请按严重等级（Critical / Major / Minor）输出代码缺陷、并发/内存隐患与边界错误，并优先给出最小修复 Diff，而非整段重写。',
    builtin: true,
  },
  {
    id: 'bilingual',
    slashCommand: '/bilingual',
    name: '双语对照',
    icon: '🌐',
    instructionPatch:
      '【对话透镜：双语对照】请按段落输出精准自然的中英双语对照（学术/技术文档风格），保持专业术语一致性，避免直译腔。',
    builtin: true,
  },
]

const loadCustomLenses = (): ChatLens[] => {
  try {
    const raw = localStorage.getItem(CUSTOM_LENSES_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.flatMap((item): ChatLens[] => {
      if (!item || typeof item !== 'object') {
        return []
      }
      const rec = item as Record<string, unknown>
      if (
        typeof rec.id !== 'string' ||
        typeof rec.slashCommand !== 'string' ||
        typeof rec.name !== 'string' ||
        typeof rec.instructionPatch !== 'string'
      ) {
        return []
      }
      return [
        {
          id: rec.id,
          slashCommand: rec.slashCommand.startsWith('/')
            ? rec.slashCommand
            : `/${rec.slashCommand}`,
          name: rec.name,
          instructionPatch: rec.instructionPatch,
          ...(typeof rec.icon === 'string' ? { icon: rec.icon } : {}),
          ...(typeof rec.preferredProviderId === 'string'
            ? { preferredProviderId: rec.preferredProviderId }
            : {}),
          ...(typeof rec.preferredModelId === 'string'
            ? { preferredModelId: rec.preferredModelId }
            : {}),
          ...(rec.thinkingEffort === 'low' ||
          rec.thinkingEffort === 'medium' ||
          rec.thinkingEffort === 'high' ||
          rec.thinkingEffort === 'max'
            ? { thinkingEffort: rec.thinkingEffort }
            : {}),
          ...(typeof rec.searchEnabled === 'boolean' ? { searchEnabled: rec.searchEnabled } : {}),
          builtin: false,
        },
      ]
    })
  } catch {
    return []
  }
}

const saveCustomLenses = (lenses: ChatLens[]) => {
  try {
    localStorage.setItem(CUSTOM_LENSES_KEY, JSON.stringify(lenses))
  } catch {
    // 内存态回退
  }
}

type LensesState = {
  customLenses: ChatLens[]
  /** 新建会话尚未落盘时暂存的透镜 ID */
  draftLensId: string | null
}

export const useLensesStore = create<LensesState>(() => ({
  customLenses: loadCustomLenses(),
  draftLensId: null,
}))

export const getAllLenses = (): ChatLens[] => [
  ...BUILTIN_LENSES,
  ...useLensesStore.getState().customLenses,
]

export const resolveChatLens = (lensId: string | null | undefined): ChatLens | null => {
  if (!lensId) {
    return null
  }
  return getAllLenses().find((lens) => lens.id === lensId) ?? null
}

/** 匹配输入框开头 `/cmd` 透镜命令，返回命中的透镜与剥离命令后的正文 */
export const matchSlashLensCommand = (
  text: string
): { lens: ChatLens; remainder: string } | null => {
  const trimmed = text.trimStart()
  if (!trimmed.startsWith('/')) {
    return null
  }
  const match = /^(\/[a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) {
    return null
  }
  const cmd = match[1].toLowerCase()
  const lens = getAllLenses().find((item) => item.slashCommand.toLowerCase() === cmd)
  if (!lens) {
    return null
  }
  return { lens, remainder: (match[2] ?? '').trim() }
}

export const setDraftLensId = (lensId: string | null) => {
  useLensesStore.setState({ draftLensId: lensId })
}

export const addCustomLens = (input: {
  slashCommand: string
  name: string
  instructionPatch: string
  icon?: string
}): ChatLens => {
  const cmd = input.slashCommand.trim()
  const normalizedCmd = cmd.startsWith('/') ? cmd : `/${cmd}`
  const lens: ChatLens = {
    id: `custom-${createId()}`,
    slashCommand: normalizedCmd,
    name: input.name.trim(),
    instructionPatch: input.instructionPatch.trim(),
    icon: input.icon?.trim() || '🎯',
    builtin: false,
  }
  const next = [...useLensesStore.getState().customLenses, lens]
  saveCustomLenses(next)
  useLensesStore.setState({ customLenses: next })
  return lens
}

export const deleteCustomLens = (id: string) => {
  const next = useLensesStore.getState().customLenses.filter((item) => item.id !== id)
  saveCustomLenses(next)
  useLensesStore.setState((state) => ({
    customLenses: next,
    draftLensId: state.draftLensId === id ? null : state.draftLensId,
  }))
}
