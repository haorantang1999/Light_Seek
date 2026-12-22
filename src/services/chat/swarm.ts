/** 成员数量：太少失去蜂群意义，太多成本与汇总质量都失控 */
export const MIN_MEMBERS = 2
export const MAX_MEMBERS = 6

/** 蜂群成员：同一个 prompt 发给谁（厂商 + 模型） */
export type SwarmMember = { providerId: string; model: string }

/** 本轮阵容：成员 + 主导（汇总）模型 + 可选第二轮匿名交叉质询 + 可选联网搜索 */
export type SwarmRoster = {
  members: SwarmMember[]
  managerProvider: string
  managerModel: string
  /** 开启第二轮匿名交叉质询（+1 轮并发） */
  crossCritique?: boolean
  /** 允许支持内置联网搜索的成员各自联网检索（未传时继承全局 search 开关） */
  search?: boolean
}

const ANONYMOUS_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const

export const anonymousPlanLabel = (index: number): string =>
  `方案 ${ANONYMOUS_LETTERS[index] ?? String(index + 1)}`

/**
 * 汇总：MoA 的 Aggregate-and-Synthesize 改写，保留分歧并署名。
 * 成员各自完整回答同一个任务，主导模型只做综合，不替成员补写没提到的事实。
 */
export const MANAGER_SYSTEM = `你是蜂群的主导者。下面给出同一个任务的多份成员回答（带署名），以及可选的匿名交叉质询意见。
请综合成一份高质量的最终答复，要求：
1. 批判性评估各成员的回答与交叉质询清单，识别其中的事实/API 幻觉、边界遗漏或逻辑矛盾，不要简单复制或拼接；
2. 明确区分「共识」与「分歧」：分歧必须保留，并注明是哪位成员的观点（写成「@成员名：……」）；
3. 结构清晰、结论可执行；不要臆造成员没有提到的事实；
4. 未能完整回答的成员已在输入中标注，不要把它被截断的部分当成完整结论。`

/**
 * 第二轮匿名交叉质询系统提示：聚焦事实幻觉、边界条件遗漏、逻辑自相矛盾，严格限制篇幅避免冗长重写。
 */
export const CRITIQUE_SYSTEM = `你正在参与匿名方案评审（交叉质询环节）。各候选回答已脱敏为「方案 A」「方案 B」等，请严格只做三件事：
1. 指出其中存在的事实或 API 幻觉（引用具体方案编号）；
2. 指出关键边界条件、并发/性能或安全遗漏；
3. 指出逻辑自相矛盾之处。
约束：不要重写完整方案，不要客套寒暄，使用简洁条目输出，总字数控制在 400 字以内。`

/** 成员回答是否完整：失败或中途停止的只提供部分内容，必须让主导模型知道 */
export type ManagerAnswer = {
  name: string
  model: string
  text: string
  /** 该成员本轮没有完整回答 */
  incomplete?: boolean
  /** 若启用第二轮交叉质询，记录其匿名编号（如「方案 A」） */
  anonymousLabel?: string
  /** 该成员在第二轮输出的交叉质询意见 */
  critique?: string
}

export type AnonymousDraftEntry = {
  memberIndex: number
  anonymousLabel: string
  text: string
}

/**
 * 构造第二轮匿名交叉质询映射与脱敏输入：
 * 严格剥离所有厂商名与模型 ID，仅保留匿名编号（方案 A / B / C）与回答正文。
 */
export const buildAnonymousCritiquePlan = (
  task: string,
  drafts: { memberIndex: number; text: string; done: boolean }[]
): {
  entries: AnonymousDraftEntry[]
  labelByMember: Map<number, string>
  promptForMember: (memberIndex: number) => string
} => {
  const completed = drafts.filter((item) => item.done && item.text.trim().length > 0)
  const entries: AnonymousDraftEntry[] = completed.map((item, idx) => ({
    memberIndex: item.memberIndex,
    anonymousLabel: anonymousPlanLabel(idx),
    text: item.text.trim(),
  }))
  const labelByMember = new Map(entries.map((entry) => [entry.memberIndex, entry.anonymousLabel]))
  const promptForMember = (memberIndex: number): string => {
    const ownLabel = labelByMember.get(memberIndex)
    const plansBlock = entries
      .map((entry) => {
        const tag = entry.memberIndex === memberIndex ? `${entry.anonymousLabel}（你的初稿）` : entry.anonymousLabel
        return `### ${tag}\n${entry.text}`
      })
      .join('\n\n')
    const header = ownLabel
      ? `原始任务：\n${task}\n\n以下是所有匿名候选初稿（你提交的是 ${ownLabel}），请重点审视其他方案并指出事实/API 幻觉、边界遗漏与逻辑矛盾：\n\n${plansBlock}`
      : `原始任务：\n${task}\n\n以下是所有匿名候选初稿，请指出其中的事实/API 幻觉、边界遗漏与逻辑矛盾：\n\n${plansBlock}`
    return header
  }
  return { entries, labelByMember, promptForMember }
}

/** 汇总输入：任务 + 带署名与模型的成员回答 + 可选第二轮交叉质询清单 */
export const managerInput = (task: string, answers: ManagerAnswer[]): string => {
  const draftsText = answers
    .map((answer, index) => {
      const body = answer.text.trim()
      const note = answer.incomplete
        ? '（该成员本轮未完整回答，以下是已经收到的部分内容）'
        : ''
      const anonTag = answer.anonymousLabel ? ` [${answer.anonymousLabel}]` : ''
      return `${index + 1}. @${answer.name}（${answer.model}）${anonTag}${note}：\n${body || '（无内容）'}`
    })
    .join('\n\n')

  const critiques = answers
    .filter((answer) => answer.critique?.trim())
    .map((answer) => {
      const anonTag = answer.anonymousLabel ? ` [${answer.anonymousLabel}]` : ''
      return `- 来自 @${answer.name}${anonTag} 的交叉质询：\n${answer.critique?.trim() ?? ''}`
    })

  if (critiques.length === 0) {
    return `任务：\n${task}\n\n成员回答：\n${draftsText}`
  }
  return `任务：\n${task}\n\n一、各成员初稿：\n${draftsText}\n\n二、第二轮匿名交叉质询清单：\n${critiques.join('\n\n')}`
}
