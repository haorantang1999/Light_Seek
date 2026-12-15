import { translate } from '../../i18n/index.js'
import { downloadText, type DownloadResult } from '../../utils/download.js'
import { formatDate } from '../../utils/format.js'
import { getVisibleMessages } from './branches.js'
import * as db from './db.js'
import { useChatStore } from './store.js'
import type { AssistantMessage, Message, Session } from './types.js'
import { buildReplyView } from './view.js'

/** 导出范围：当前分支（界面上看到的这段对话）或整个会话（含未选中的分支）。 */
export type MarkdownScope = 'branch' | 'session'

const pad = (value: number) => String(value).padStart(2, '0')

/** 文件名里不能出现的字符（Windows 限制）与控制字符 */
const stripFileNameChars = (value: string) =>
  Array.from(value)
    .map((char) => {
      const code = char.charCodeAt(0)
      return code < 32 || code === 127 ? ' ' : char
    })
    .join('')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')

/** 标题过长时截断，避免路径超长；没有可用标题时只用时间戳 */
const fileName = (date: Date, title?: string) => {
  const stamp = `${formatDate(date) ?? ''}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const safeTitle = stripFileNameChars(title ?? '').slice(0, 60).trim()
  return `${safeTitle ? `${safeTitle}_` : ''}${stamp}.md`
}

/** 取正文里第一个 Markdown 标题作为默认文件名；没有标题时用时间戳 */
const firstHeading = (text: string): string | undefined => {
  const match = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/m.exec(text)
  if (!match) {
    return undefined
  }
  return match[1]
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 剥掉模型原样输出的引用标记，导出里不保留引用来源。 */
const stripCitations = (text: string) => text.replace(/\[citation:\d+\]/g, '')

/** 回复正文与复制按钮同源（answer.text），不含思考过程与工具步骤。 */
const replyText = (message: AssistantMessage) =>
  stripCitations(buildReplyView(message, false).answer?.text ?? '')

const toMarkdown = (title: string, messages: Message[]) => {
  const sections = messages.map((message) => {
    const text = message.role === 'user' ? message.content : replyText(message)
    if (!text.trim()) {
      return ''
    }
    const role = translate(message.role === 'user' ? 'exportRoleUser' : 'exportRoleAssistant')
    return `## ${role}\n\n${text}\n`
  })
  return [`# ${title || translate('untitledChat')}`, ...sections.filter(Boolean)].join('\n')
}

/** 单条回复：内容与复制按钮一致，去掉引用标记后原样写成 md。 */
export const downloadMessageMarkdown = (text: string): Promise<DownloadResult> => {
  const content = stripCitations(text)
  return downloadText(fileName(new Date(), firstHeading(content)), content)
}

/** 整段对话（当前分支）或整个会话（全部分支）；会话不在内存缓存时从本地库读取。 */
export const downloadSessionMarkdown = async (
  id: string,
  scope: MarkdownScope
): Promise<DownloadResult> => {
  const { sessionCache } = useChatStore.getState()
  const session: Session | undefined = Object.hasOwn(sessionCache, id)
    ? sessionCache[id]
    : await db.loadSession(id)
  if (!session) {
    throw new Error(`Session ${id} is missing from local storage`)
  }
  const messages = scope === 'branch' ? getVisibleMessages(session) : session.messages
  return downloadText(fileName(new Date(), session.title), toMarkdown(session.title, messages))
}
