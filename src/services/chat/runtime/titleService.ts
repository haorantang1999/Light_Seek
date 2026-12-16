import { completeOnce } from '../../api/client.js'
import { runtimeState, updateSession, useChatStore } from './state.js'

const TITLE_SYSTEM =
  '根据用户的提问生成一个简短的对话标题。要求：使用与提问相同的语言，不超过 15 个字（英文不超过 6 个词），不要加引号、书名号或标点符号，只输出标题本身。'

/** 标题首尾的引号 / 书名号 / 标点与空白；清洗后再次应用也不会改变结果 */
const TITLE_EDGE = /^["'「『《【\s]+|["'」』》】。.!?？\s]+$/g

const cleanTitleEdges = (value: string): string =>
  value.replace(TITLE_EDGE, '').replace(/\s+/g, ' ').trim()

/** 按 UTF-16 长度限长，但不拆开代理对（emoji 等） */
const truncateTitle = (value: string, limit: number): string => {
  let out = ''
  for (const char of value) {
    if (out.length + char.length > limit) {
      break
    }
    out += char
  }
  return out
}

/**
 * 清洗模型生成的标题：去掉首尾引号/书名号/标点、折叠空白并限长。
 * 先限长再清一次边界，保证结果幂等且不会截断代理对。
 */
export const cleanGeneratedTitle = (raw: string): string =>
  cleanTitleEdges(truncateTitle(cleanTitleEdges(raw), 40))

/** 应用服务端随流返回的自动标题（不覆盖已有标题） */
export const applyStreamTitle = (
  sessionId: string,
  rawTitle: string,
  controller: AbortController
): void => {
  const title = rawTitle.trim()
  if (!title || controller.signal.aborted || useChatStore.getState().importingHistory) {
    return
  }
  updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
  runtimeState.titleRequests.delete(controller)
}

/** 非 DeepSeek 厂商的自动标题生成（后台静默执行，失败不阻塞主回复，不覆盖手动重命名） */
export const triggerFallbackTitle = (
  params: {
    sessionId: string
    providerId: string
    model: string
    apiKey: string
    questionText: string
    answerText: string
  },
  persist: (sessionId: string) => void
): void => {
  const prompt = params.questionText.trim().slice(0, 300)
  if (!prompt || !params.apiKey) {
    return
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 15000)
  const input = params.answerText.trim()
    ? `问题：${prompt}\n回答摘要：${params.answerText.trim().slice(0, 200)}`
    : prompt
  void completeOnce(TITLE_SYSTEM, input, ac.signal, 'low', {
    model: params.model,
    providerId: params.providerId,
    apiKey: params.apiKey,
    sessionId: params.sessionId,
    purpose: 'title',
  })
    .then((raw) => {
      const cleaned = cleanGeneratedTitle(raw)
      if (
        !cleaned ||
        runtimeState.deletingSessions.has(params.sessionId) ||
        useChatStore.getState().importingHistory
      ) {
        return
      }
      let updated = false
      updateSession(params.sessionId, (session) => {
        if (session.title) {
          return session
        }
        updated = true
        return { ...session, title: cleaned }
      })
      if (updated) {
        persist(params.sessionId)
      }
    })
    .catch(() => {
      // 标题生成失败不影响主对话
    })
    .finally(() => clearTimeout(timer))
}
