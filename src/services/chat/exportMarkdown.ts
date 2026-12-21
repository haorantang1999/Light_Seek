import { translate } from '../../i18n/index.js'
import { downloadText, type DownloadResult } from '../../utils/download.js'
import { formatDate } from '../../utils/format.js'
import { getVisibleMessages } from './branches.js'
import * as db from './db.js'
import { useChatStore } from './store.js'
import type { AssistantMessage, MarginThread, Message, Session } from './types.js'
import { buildReplyView } from './view.js'

/** 导出范围：当前分支（界面上看到的这段对话）或整个会话（含未选中的分支）。 */
export type MarkdownScope = 'branch' | 'session'

export type MarkdownExportOptions = {
  includeSwarmMembers?: boolean
  includeMarginThreads?: boolean
}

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

const formatSwarmDetails = (message: AssistantMessage): string => {
  const snapshot = message.swarmSnapshot
  if (!snapshot || snapshot.members.length === 0) {
    return ''
  }
  const parts = snapshot.members.map((member) => {
    const title = member.anonymousLabel
      ? `${member.label} (${member.anonymousLabel})`
      : member.label
    const body = member.text.trim() || '（无内容）'
    const critique = member.critique?.trim()
      ? `\n\n> 交叉质询：\n>\n${member.critique
          .trim()
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')}`
      : ''
    return `### ${title}\n\n${body}${critique}`
  })
  return `\n<details>\n<summary>${translate('swarmSnapshotBanner', { count: String(snapshot.members.length) })}</summary>\n\n${parts.join('\n\n')}\n\n</details>\n`
}

const formatMarginDetails = (threads: MarginThread[]): string => {
  if (threads.length === 0) {
    return ''
  }
  const sections = threads.map((thread, index) => {
    const quote = thread.anchor.quoteText
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    const turns = thread.turns
      .map((turn) => {
        const who = translate(turn.role === 'user' ? 'exportRoleUser' : 'exportRoleAssistant')
        return `**${who}**：${turn.content}`
      })
      .join('\n\n')
    return `### ${translate('marginThreadExportTitle', { index: String(index + 1) })}\n\n${quote}\n\n${turns}`
  })
  return `\n<details>\n<summary>${translate('marginThreadsExportSummary', { count: String(threads.length) })}</summary>\n\n${sections.join('\n\n---\n\n')}\n\n</details>\n`
}

export const formatSessionMarkdown = (
  title: string,
  messages: Message[],
  options: MarkdownExportOptions = {},
  marginThreads: MarginThread[] = []
): string => {
  const threadsByHost = new Map<string, MarginThread[]>()
  if (options.includeMarginThreads) {
    for (const thread of marginThreads) {
      const list = threadsByHost.get(thread.hostMessageId)
      if (list) {
        list.push(thread)
      } else {
        threadsByHost.set(thread.hostMessageId, [thread])
      }
    }
  }
  const sections = messages.map((message) => {
    const text = message.role === 'user' ? message.content : replyText(message)
    if (!text.trim()) {
      return ''
    }
    const role = translate(message.role === 'user' ? 'exportRoleUser' : 'exportRoleAssistant')
    let section = `## ${role}\n\n${text}\n`
    if (message.role === 'assistant' && options.includeSwarmMembers) {
      section += formatSwarmDetails(message)
    }
    if (message.role === 'assistant' && options.includeMarginThreads) {
      section += formatMarginDetails(threadsByHost.get(message.id) ?? [])
    }
    return section
  })
  return [`# ${title || translate('untitledChat')}`, ...sections.filter(Boolean)].join('\n')
}

/** 单条回复：内容与复制按钮一致，去掉引用标记后原样写成 md。 */
export const downloadMessageMarkdown = (text: string): Promise<DownloadResult> => {
  const content = stripCitations(text)
  return downloadText(fileName(new Date(), firstHeading(content)), content)
}

/** 整段对话（当前分支）或整个会话（全部分支）；可选附带蜂群成员原始回答与页边旁注记录。 */
export const downloadSessionMarkdown = async (
  id: string,
  scope: MarkdownScope,
  options: MarkdownExportOptions = {}
): Promise<DownloadResult> => {
  const { sessionCache } = useChatStore.getState()
  const session: Session | undefined = Object.hasOwn(sessionCache, id)
    ? sessionCache[id]
    : await db.loadSession(id)
  if (!session) {
    throw new Error(`Session ${id} is missing from local storage`)
  }
  const messages = scope === 'branch' ? getVisibleMessages(session) : session.messages
  const threads = options.includeMarginThreads
    ? await db.loadMarginThreadsBySession(id).catch(() => [] as MarginThread[])
    : []
  return downloadText(
    fileName(new Date(), session.title),
    formatSessionMarkdown(session.title, messages, options, threads)
  )
}
