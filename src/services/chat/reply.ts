import { legacyEventToChatEvent, type ChatEvent } from '../api/events.js'
import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  TextBlockParam,
} from '../api/types.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 不支持 Files API 的厂商走内联：图片与 PDF 用 base64 块，文本文件抽取正文后作为文本块。
 * 两者都没有的附件（本地没有原件的导入附件）不进入请求。
 */
export const toFileBlocks = (files: FileAttachment[]): (FileBlockParam | TextBlockParam)[] =>
  files.flatMap((file): (FileBlockParam | TextBlockParam)[] => {
    if (file.serverId) {
      const block: FileBlockParam = {
        type: file.isImage ? 'image' : 'document',
        source: { type: 'file', file_id: file.serverId },
      }
      return [block]
    }
    const inline = file.inline
    if (!inline) {
      return []
    }
    if (inline.kind === 'text') {
      const block: TextBlockParam = { type: 'text', text: `【附件：${file.name}】\n${inline.text}` }
      return [block]
    }
    const block: FileBlockParam = {
      type: inline.kind,
      source: { type: 'base64', media_type: inline.mediaType, data: inline.data },
    }
    return [block]
  })

const appendBlock = (
  reply: AssistantMessage,
  index: number,
  block: ReplyBlock,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  blockIndexes.set(index, reply.blocks.length)
  return { ...reply, blocks: [...reply.blocks, block] }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个中性流式事件 ChatEvent 合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 续写直接追加到已有内容之后，stop 事件更新结束原因与累计用量。
 */
export const applyChatEvent = (
  reply: AssistantMessage,
  event: ChatEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'start':
      return { ...next, usage: event.usage ?? next.usage }
    case 'text_start':
      blockIndexes.delete(event.index)
      return appendBlock(
        next,
        event.index,
        { type: 'text', text: event.text, citations: event.citations ?? [] },
        blockIndexes
      )
    case 'thinking_start':
      blockIndexes.delete(event.index)
      return appendBlock(
        next,
        event.index,
        {
          type: 'thinking',
          thinking: event.thinking,
          signature: event.signature ?? '',
          startedAt: now,
        },
        blockIndexes
      )
    case 'search_use':
      blockIndexes.delete(event.index)
      return appendBlock(
        next,
        event.index,
        {
          type: 'server_tool_use',
          id: event.id,
          name: event.kind === 'read_link' ? 'deepseek_read_url' : 'deepseek_web_search',
          input: event.input,
          caller: { type: 'direct' },
          kind: event.kind,
        },
        blockIndexes
      )
    case 'search_result':
      blockIndexes.delete(event.index)
      return appendBlock(
        next,
        event.index,
        {
          type: 'web_search_tool_result',
          tool_use_id: event.toolUseId,
          kind: event.kind,
          content: event.results,
        },
        blockIndexes
      )
    case 'fetch_result':
      blockIndexes.delete(event.index)
      return appendBlock(
        next,
        event.index,
        {
          type: 'web_fetch_tool_result',
          tool_use_id: event.toolUseId,
          kind: event.kind,
          content: event.content,
          ...(event.signature !== undefined ? { signature: event.signature } : {}),
        },
        blockIndexes
      )
    case 'client_tool_use':
      blockIndexes.delete(event.index)
      // 客户端工具内容不保存；未完成的工具往返也不能作为续写前缀。
      return { ...next, prefix: false }
    case 'text_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      return updateBlock(next, index, (block) =>
        block.type === 'text' ? { ...block, text: block.text + event.delta } : block
      )
    }
    case 'thinking_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' ? { ...block, thinking: block.thinking + event.delta } : block
      )
    }
    case 'signature_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      return updateBlock(next, index, (block) =>
        block.type === 'thinking'
          ? { ...block, signature: (block.signature ?? '') + event.signature }
          : block
      )
    }
    case 'citation': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      return updateBlock(next, index, (block) =>
        block.type === 'text'
          ? { ...block, citations: [...(block.citations ?? []), event.citation] }
          : block
      )
    }
    case 'block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'stop':
      return {
        ...next,
        stopReason: event.reason,
        stopDetails: event.details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/** 兼容入口：把旧 Anthropic 形状的 MessageStreamEvent 转为 ChatEvent 后合并进回复 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => applyChatEvent(reply, legacyEventToChatEvent(event), now, blockIndexes)

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/** 回复里的思考内容；强制思考的模型会先流式输出思考，再开始正文 */
export const getReplyThinking = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'thinking' ? block.thinking : '')).join('')

/**
 * 只有正常达到输出上限或被停止的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断，拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = ({ content, files }: UserMessage): Extract<MessageParam, { role: 'user' }> => {
  const blocks = toFileBlocks(files)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      // 续写保留本轮思考，历史轮次的思考省略。
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string,
  preamble?: string
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    if (reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  for (const [user, reply] of getContextRounds(history)) {
    // 历史提问没有文字、附件也都没有 serverId 时，提问为空，连同回答一起省略。
    if (!user.content && toFileBlocks(user.files).length === 0) {
      continue
    }
    appendReminder(reply.latestReminder)
    messages.push(toUserParam(user), toAssistantParam(reply))
  }
  appendReminder(latestReminder)
  const current = toUserParam(question)
  // preamble（如蜂群共享黑板）前置到本轮提问，附件块保持在文本之后
  messages.push(
    preamble
      ? {
          role: 'user',
          content:
            typeof current.content === 'string'
              ? `${preamble}\n\n${current.content}`
              : [{ type: 'text', text: preamble }, ...current.content],
        }
      : current
  )
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}
