/** 成员数量：太少失去蜂群意义，太多成本与汇总质量都失控 */
export const MIN_MEMBERS = 2
export const MAX_MEMBERS = 6

/** 蜂群成员：同一个 prompt 发给谁（厂商 + 模型） */
export type SwarmMember = { providerId: string; model: string }

/** 本轮阵容：成员 + 主导（汇总）模型 */
export type SwarmRoster = {
  members: SwarmMember[]
  managerProvider: string
  managerModel: string
}

/**
 * 汇总：MoA 的 Aggregate-and-Synthesize 改写，保留分歧并署名。
 * 成员各自完整回答同一个任务，主导模型只做综合，不替成员补写没提到的事实。
 */
export const MANAGER_SYSTEM = `你是蜂群的主导者。下面给出同一个任务的多份成员回答（带署名）。
请综合成一份高质量的最终答复，要求：
1. 批判性评估各成员的回答，识别其中可能有偏见或错误的内容，不要简单复制或拼接；
2. 明确区分「共识」与「分歧」：分歧必须保留，并注明是哪位成员的观点（写成「@成员名：……」）；
3. 结构清晰、结论可执行；不要臆造成员没有提到的事实；
4. 未能完整回答的成员已在输入中标注，不要把它被截断的部分当成完整结论。`

/** 成员回答是否完整：失败或中途停止的只提供部分内容，必须让主导模型知道 */
export type ManagerAnswer = {
  name: string
  model: string
  text: string
  /** 该成员本轮没有完整回答 */
  incomplete?: boolean
}

/** 汇总输入：任务 + 带署名与模型的成员回答 */
export const managerInput = (task: string, answers: ManagerAnswer[]): string =>
  `任务：\n${task}\n\n成员回答：\n${answers
    .map((answer, index) => {
      const body = answer.text.trim()
      const note = answer.incomplete
        ? '（该成员本轮未完整回答，以下是已经收到的部分内容）'
        : ''
      return `${index + 1}. @${answer.name}（${answer.model}）${note}：\n${body || '（无内容）'}`
    })
    .join('\n\n')}`
