import type { Effort } from '../config/providers.js'
import { completeOnce } from './api/client.js'

/** 提示词增强的系统指令：只做改写，不回答问题 */
const ENHANCE_SYSTEM = `你是一个提示词优化助手。用户会给你一段原始提示词，请你把它改写得更清晰、具体、结构化，便于大模型准确理解。

要求：
1. 保留用户的原始意图和语言（中文输入就用中文输出）。
2. 补全缺失的上下文、约束与期望的输出格式，但不要虚构事实。
3. 直接输出改写后的提示词正文，不要输出任何解释、前后缀、标题或代码块标记。`

/**
 * 增强任务固定用中等思考强度：改写本身不需要长链推理，过高只会拖慢响应。
 * 与聊天框里用户选的档位解耦，切换模型档位不影响增强行为。
 */
const ENHANCE_EFFORT: Effort = 'medium'

/**
 * 增强输入框中的提示词。
 *
 * 使用与聊天相同的模型与 API Key，但请求完全隔离：
 * 不携带会话历史、不写入会话、不产生消息记录。返回的文本直接回填输入框，
 * 由用户决定是否发送。
 */
export const enhancePrompt = async (text: string, signal: AbortSignal): Promise<string> =>
  completeOnce(ENHANCE_SYSTEM, text, signal, ENHANCE_EFFORT)
