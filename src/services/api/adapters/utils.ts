import type { Effort } from './types.js'

/** 统一校验 JSON 对象（排除 null 与数组） */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** 安全读取有限数值 */
export const readNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** 思考强度从低到高的统一排序 */
export const EFFORT_RANK = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/**
 * 将统一思考强度档位映射到模型声明支持的最接近档位：
 * 优先精确匹配，其次向上取最近可用档位，再向下回落。
 */
export const pickSupportedEffort = (effort: Effort, supported?: string[]): string => {
  const usable = supported?.filter((item) => item !== 'none')
  if (!usable || usable.length === 0 || usable.includes(effort)) {
    return effort
  }
  const targetRank = EFFORT_RANK.indexOf(effort)
  for (let i = targetRank + 1; i < EFFORT_RANK.length; i += 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  for (let i = targetRank - 1; i >= 0; i -= 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  return usable[0]
}
