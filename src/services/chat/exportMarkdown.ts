import { translate } from '../../i18n/index.js'
import { downloadText } from '../../utils/download.js'
import { formatDate } from '../../utils/format.js'
import { getVisibleMessages } from './branches.js'
import * as db from './db.js'
import { useChatStore } from './store.js'
import type { AssistantMessage, Message, Session } from './types.js'
import { buildReplyView } from './view.js'

/** 导出范围：当前分支（界面上看到的这段对话）或整个会话（含未选中的分支）。 */
export type MarkdownScope = 'branch' | 'session'

const pad = (value: number) => String(value).padStart(2, '0')

/** 项目没有 md 导出的命名规则，按时间戳命名；日期沿用项目现有的 formatDate。 */
const fileName = (date: Date) =>
  `${formatDate(date) ?? ''}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}.md`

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
export const downloadMessageMarkdown = (text: string) => {
  downloadText(fileName(new Date()), stripCitations(text))
}

/** 整段对话（当前分支）或整个会话（全部分支）；会话不在内存缓存时从本地库读取。 */
export const downloadSessionMarkdown = async (id: string, scope: MarkdownScope) => {
  const { sessionCache } = useChatStore.getState()
  const session: Session | undefined = Object.hasOwn(sessionCache, id)
    ? sessionCache[id]
    : await db.loadSession(id)
  if (!session) {
    throw new Error(`Session ${id} is missing from local storage`)
  }
  const messages = scope === 'branch' ? getVisibleMessages(session) : session.messages
  downloadText(fileName(new Date()), toMarkdown(session.title, messages))
}
