import { isTranslationKey, translate } from '../../i18n/index.js'
import { classifyStatus } from '../api/errors.js'
import type { AssistantMessage } from './types.js'

export type Notice = {
  text: string
  /** 模板答复使用正文样式；其余统一为红色错误提示。 */
  presentation?: 'response'
  /** 需要用户处理的问题附带的操作 */
  action?: 'apiKey' | 'topUp'
}

const getTemplateText = (reply: AssistantMessage) =>
  reply.blocks
    .map((block) => (block.type === 'text' && block.isTemplate ? block.text : ''))
    .join('')

type ReplyError = NonNullable<AssistantMessage['error']>

/**
 * 错误的可读文案：优先用本地化说明，其次服务端原文，最后给一条兜底说明。
 * 主对话回复与蜂群成员卡片共用这一套，避免两处文案不一致。
 */
export const describeReplyError = (error: ReplyError): string => {
  const { kind, status, localMessage } = error
  // 导入的历史可能来自不同版本；不识别的文案沿用保存时的原文。
  const message =
    localMessage && isTranslationKey(localMessage.key)
      ? translate(localMessage.key, localMessage.params)
      : error.message
  // 历史补传错误刷新后仍需说明原因，恢复沿用附件卡片或重新生成。
  if (kind === 'upload') {
    return message || translate('uploadFileStatusFailed')
  }
  if (kind === 'network') {
    return translate('commonNetworkErrorToast')
  }
  switch (classifyStatus(status)) {
    case 'unauthorized':
      return translate('replyInvalidApiKey')
    case 'insufficientBalance':
      return translate('replyInsufficientBalance')
    case 'rateLimited':
      return translate('replyRateLimited')
    case 'serverBusy':
      return translate('completionServerBusyToast')
    default:
      return message || translate('unknownError')
  }
}

/** 错误是否需要用户去改设置：决定提示里是否附带操作入口 */
const getErrorAction = (error: ReplyError): Notice['action'] => {
  if (error.kind === 'upload' || error.kind === 'network') {
    return undefined
  }
  switch (classifyStatus(error.status)) {
    case 'unauthorized':
      return 'apiKey'
    case 'insufficientBalance':
      return 'topUp'
    default:
      return undefined
  }
}

/** 回复出错或未正常结束时展示的提示 */
export const describeReply = (reply: AssistantMessage): Notice | null => {
  if (reply.status === 'error' && reply.error) {
    return { text: describeReplyError(reply.error), action: getErrorAction(reply.error) }
  }
  const template = getTemplateText(reply)
  // 归档不带结构化错误，错误文案保存在模板中，仍按错误提示展示。
  if (reply.status === 'error' && template) {
    return { text: template }
  }
  if (reply.stopReason === 'refusal') {
    // 导入的拒绝回复优先展示归档中的模板，普通正文仍不可展示。
    return { text: template || translate('replyRefused'), presentation: 'response' }
  }
  if (template) {
    return { text: template, presentation: 'response' }
  }
  return null
}
