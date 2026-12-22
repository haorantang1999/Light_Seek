import { create } from 'zustand'
import type { LinkedMessage, TranslationMessage } from '../i18n/index.js'
import { getAbortReason, throwIfAborted } from '../utils/abort.js'
import { isUploadImageOversized, resizeUploadImage } from '../utils/resizeUploadImage.js'
import { ApiError, uploadFile } from './api/client.js'
import { classifyApiError, getUploadErrorInfo, isRetryableApiError } from './api/errors.js'
import type { FilePurpose, InlineData } from './api/types.js'
import { loadFile } from './chat/db.js'
import type { FileAttachment } from './chat/types.js'
import { extractOfficeText, isOfficeTextExt } from './officeText.js'
import { extractPdfText } from './pdfText.js'
import { ACCEPT_FILE_EXTS, INLINE_IMAGE_TYPES, INLINE_TEXT_EXTS } from './uploadExts.js'

/** 允许上传的扩展名，按扩展名白名单过滤，清单见 uploadExts.ts */
export const ACCEPTED_EXTS = ACCEPT_FILE_EXTS
/** 选择文件对话框的过滤条件 */
export const ACCEPT = ACCEPTED_EXTS.map((ext) => `.${ext}`).join(',')
/** 单文件大小上限与 Files API 一致 */
export const MAX_SIZE_MB = 64
/** 按 user_data 上传的文件（纯文本、代码、表格、电子书）原文件上限更小 */
export const MAX_USER_DATA_SIZE_MB = 32
export const MAX_COUNT = 50
/** 同时上传的文件数 */
const MAX_CONCURRENT = 3

/** 文件扩展名（小写，不含点）；没有扩展名时为空 */
export const getFileExt = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export const isAcceptedExt = (name: string) => ACCEPTED_EXTS.includes(getFileExt(name))

/** 需要服务端做版面解析的文档；其余非图片文件（纯文本、代码、表格、电子书）无需解析 */
const LAYOUT_RECOGNITION_EXTS = new Set(['pdf', 'doc', 'docx', 'ppt', 'pptx'])

/** 上传时的 purpose：图片不传，PDF 与 Word、PPT 做版面解析，其余按 user_data 上传 */
export const getUploadPurpose = (name: string, isImage: boolean): FilePurpose | null => {
  if (isImage) {
    return null
  }
  return LAYOUT_RECOGNITION_EXTS.has(getFileExt(name)) ? 'rich_layout_recognition' : 'user_data'
}

/** 文件允许的最大体积（MB），按上传时的 purpose 区分 */
const getMaxSizeMB = (file: File) =>
  getUploadPurpose(file.name, isImage(resolveMimeType(file))) === 'user_data'
    ? MAX_USER_DATA_SIZE_MB
    : MAX_SIZE_MB

/** 内联体积上限（MB）：图片、PDF、Office 文档与文本分别限制，超出的只能走 Files API */
export const INLINE_MAX_MB = { image: 5, document: 10, office: 32, text: 1 } as const

type InlineKind = keyof typeof INLINE_MAX_MB

/** 内联类型：图片与 PDF 走 base64 内容块，Office 文档（docx/pptx/xlsx）与文本抽取正文 */
const inlineKind = (name: string): InlineKind | null => {
  const ext = getFileExt(name)
  if (Object.hasOwn(INLINE_IMAGE_TYPES, ext)) {
    return 'image'
  }
  if (ext === 'pdf') {
    return 'document'
  }
  if (isOfficeTextExt(name)) {
    return 'office'
  }
  return INLINE_TEXT_EXTS.has(ext) ? 'text' : null
}

/** 该附件是否需要模型具备图片 / 文档理解能力；PDF 转为纯文本发送时不需要视觉能力 */
export const needsVision = (name: string, pdfAsText = false): boolean => {
  const kind = inlineKind(name)
  return kind === 'image' || (!pdfAsText && kind === 'document')
}

/** 单个附件的内联可行性：类型与体积；可内联返回 null */
export const validateInlineFile = (file: File): TranslationMessage | null => {
  const kind = inlineKind(file.name)
  if (!kind) {
    return { key: 'uploadInlineUnsupportedType' }
  }
  const limit = INLINE_MAX_MB[kind]
  return file.size > limit * 1024 * 1024
    ? { key: 'uploadInlineTooLarge', params: { name: file.name, limit } }
    : null
}

const toBase64 = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  // 分块拼接，避免一次性展开超长数组触发调用栈上限
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary)
}

/** 读取附件的内联内容；类型不支持或超限时抛出带本地文案的 ApiError */
export const readInlineData = async (
  blob: Blob,
  name: string,
  signal?: AbortSignal,
  options?: { pdfAsText?: boolean }
): Promise<InlineData> => {
  const kind = inlineKind(name)
  if (!kind) {
    throw new ApiError('http', { key: 'uploadInlineUnsupportedType' })
  }
  const extractPdf = kind === 'document' && options?.pdfAsText === true
  // OpenAI 兼容通道（如 Qwen）客户端提取 PDF 文本，仅发送纯文本，放宽至单文件上限（64MB）
  const limit = extractPdf ? MAX_SIZE_MB : INLINE_MAX_MB[kind]
  if (blob.size > limit * 1024 * 1024) {
    throw new ApiError('http', { key: 'uploadInlineTooLarge', params: { name, limit } })
  }
  throwIfAborted(signal)
  if (kind === 'text') {
    return { kind, text: await blob.text() }
  }
  if (kind === 'office') {
    let extracted: Awaited<ReturnType<typeof extractOfficeText>>
    try {
      extracted = await extractOfficeText(blob, name, signal)
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
      throw new ApiError('http', { key: 'uploadOfficeExtractFailed', params: { name } })
    }
    if (!extracted.text.trim()) {
      throw new ApiError('http', { key: 'uploadOfficeNoExtractableText', params: { name } })
    }
    return { kind: 'text', text: extracted.text }
  }
  if (kind === 'image') {
    const file = blob instanceof File ? blob : new File([blob], name, { type: blob.type })
    // 复用上传前的长边压缩；压缩后可能转成 PNG，媒体类型以实际编码为准
    const resized = await resizeUploadImage(file, signal)
    return {
      kind,
      mediaType: resized.type || INLINE_IMAGE_TYPES[getFileExt(name)],
      data: await toBase64(resized),
    }
  }
  if (extractPdf) {
    let extracted: Awaited<ReturnType<typeof extractPdfText>>
    try {
      extracted = await extractPdfText(blob, signal)
    } catch (error) {
      if (signal?.aborted) {
        throw error
      }
      throw new ApiError('http', { key: 'uploadPdfExtractFailed', params: { name } })
    }
    if (!extracted.text.trim()) {
      throw new ApiError('http', { key: 'uploadPdfNoExtractableText', params: { name } })
    }
    return { kind: 'text', text: extracted.text }
  }
  return { kind, mediaType: 'application/pdf', data: await toBase64(blob) }
}

/** 添加前校验：格式 → 大小 → 数量，任一不满足即整批不添加；inline 时按内联上限校验 */
export const validateFiles = (
  files: File[],
  currentCount: number,
  inline = false
): TranslationMessage | null => {
  if (files.some((file) => !isAcceptedExt(file.name))) {
    return { key: 'uploadUnsupportedFormat' }
  }
  if (inline) {
    const rejected = files.map(validateInlineFile).find((error) => error !== null)
    if (rejected) {
      return rejected
    }
  }
  const oversized = files.find((file) => file.size > getMaxSizeMB(file) * 1024 * 1024)
  if (oversized) {
    return { key: 'uploadMaxMBSize', params: { size: getMaxSizeMB(oversized) } }
  }
  if (currentCount + files.length > MAX_COUNT) {
    return { key: 'uploadMaxFiles', params: { count: MAX_COUNT } }
  }
  return null
}

/**
 * 上传失败在附件上显示的文案：与设计稿状态对应的用具体原因，其余统一「上传失败」。
 * 服务端原文多为英文且较长，不直接展示。
 */
export const describeUploadError = (error: unknown): TranslationMessage => {
  // 厂商不支持、类型不支持、超出内联上限等本地原因直接透出，不吞成笼统的「上传失败」
  if (error instanceof ApiError && error.localMessage) {
    return error.localMessage
  }
  if (classifyApiError(error) === 'serverBusy') {
    return { key: 'uploadServerBusy' }
  }
  if (getUploadErrorInfo(error)?.code === 'parseFailed') {
    return { key: 'uploadParseFailed' }
  }
  return { key: 'uploadFileStatusFailed' }
}

type NoticeListener = (notice: LinkedMessage) => void
const noticeListeners = new Set<NoticeListener>()

/** 订阅需要额外提示的上传失败（配额达到上限），由界面层转成 toast */
export const onUploadNotice = (listener: NoticeListener) => {
  noticeListeners.add(listener)
  return () => {
    noticeListeners.delete(listener)
  }
}

/** 删除已上传文件的接口文档 */
const DELETE_FILE_DOCS_URL = 'https://api-docs.deepseek.com/api/delete-file'

/** 文件数或存储空间达到上限：附件上只放得下「上传失败」，原因另用 toast 说明并引导删除旧文件 */
export const describeUploadQuota = (error: unknown): LinkedMessage | undefined => {
  const info = getUploadErrorInfo(error)
  const link = { key: 'uploadDeleteFiles', href: DELETE_FILE_DOCS_URL } as const
  if (info?.code === 'fileCountLimit') {
    return { type: 'error', key: 'uploadFileCountLimit', params: { limit: info.limit ?? '' }, link }
  }
  if (info?.code === 'storageLimit') {
    return { type: 'error', key: 'uploadStorageLimit', params: { limit: info.limit ?? '' }, link }
  }
  return undefined
}

type Job = () => Promise<void>
const queue: Job[] = []
let running = 0

const next = () => {
  while (running < MAX_CONCURRENT) {
    const job = queue.shift()
    if (!job) {
      return
    }
    running++
    void job().finally(() => {
      running--
      next()
    })
  }
}

/** 排队上传，最多同时上传 MAX_CONCURRENT 个；排队期间中止的任务不会发出请求 */
const enqueueUpload = (
  apiKey: string,
  file: Blob,
  name: string,
  isImage: boolean,
  signal: AbortSignal,
  providerId?: string
) =>
  new Promise<string>((resolve, reject) => {
    queue.push(async () => {
      if (signal.aborted) {
        reject(getAbortReason(signal))
        return
      }
      try {
        const body = file instanceof File ? file : new File([file], name, { type: file.type })
        resolve(
          (await uploadFile(apiKey, body, getUploadPurpose(name, isImage), signal, providerId)).id
        )
      } catch (error) {
        reject(error)
      }
    })
    next()
  })

/**
 * 上传任务按附件的本地 id 登记：输入框选中即开始上传，全部成功后携带 serverId 发送，
 * 不会重复上传；导入的历史附件没有任务，发送前按本地原件补传。
 * 任务只在内存里，历史附件补传未完成时，刷新后会在下次请求前重新上传。
 */
export type UploadTask =
  | { status: 'uploading' }
  | { status: 'done'; serverId: string }
  | { status: 'error'; error: TranslationMessage; retryable: boolean }

type UploadState = { tasks: Record<string, UploadTask> }

export const useUploads = create<UploadState>(() => ({ tasks: {} }))

const setTask = (id: string, task: UploadTask | null) =>
  useUploads.setState((state) => ({
    tasks: task
      ? { ...state.tasks, [id]: task }
      : Object.fromEntries(Object.entries(state.tasks).filter(([key]) => key !== id)),
  }))

const pending = new Map<string, { promise: Promise<string>; controller: AbortController }>()

/** 开始（或复用进行中的）上传，返回服务端 file_id；失败时任务记为 error 并抛出原错误 */
export const uploadAttachment = (
  apiKey: string,
  id: string,
  blob: Blob,
  name: string,
  isImage: boolean,
  providerId?: string
): Promise<string> => {
  const current = pending.get(id)
  if (current) {
    return current.promise
  }
  const controller = new AbortController()
  setTask(id, { status: 'uploading' })
  const promise = enqueueUpload(apiKey, blob, name, isImage, controller.signal, providerId)
    .then((serverId) => {
      setTask(id, { status: 'done', serverId })
      return serverId
    })
    .catch((error: unknown) => {
      if (controller.signal.aborted) {
        setTask(id, null)
      } else {
        setTask(id, {
          status: 'error',
          error: describeUploadError(error),
          retryable: isRetryableApiError(error),
        })
        const notice = describeUploadQuota(error)
        if (notice) {
          for (const listener of noticeListeners) {
            listener(notice)
          }
        }
      }
      throw error
    })
    .finally(() => pending.delete(id))
  pending.set(id, { promise, controller })
  return promise
}

export const cancelUpload = (id: string) => {
  pending.get(id)?.controller.abort()
  setTask(id, null)
}

/** 检查旧图片的 file_id。超限返回 null 以触发补传，无法读取原件时保留原 ID。 */
export const checkImageFileIds = async (files: FileAttachment[], signal: AbortSignal) => {
  const checked = new Map<string, string | null>()
  for (const file of files) {
    if (!file.isImage || !file.serverId || file.imageSizeChecked || checked.has(file.id)) {
      continue
    }
    throwIfAborted(signal)
    const oversized = await loadFile(file.id)
      .then((blob) => blob && isUploadImageOversized(blob))
      .catch(() => undefined)
    if (oversized === undefined) {
      continue
    }
    throwIfAborted(signal)
    const task = useUploads.getState().tasks[file.id]
    if (oversized && task?.status === 'done' && task.serverId === file.serverId) {
      cancelUpload(file.id)
    }
    checked.set(file.id, oversized ? null : file.serverId)
  }
  return checked
}

/** 各扩展名对应的 MIME：部分系统（如 Windows）给不出 file.type，按扩展名补齐 */
const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

const VIEW_MIME_BY_EXT: Record<string, string> = {
  ...MIME_BY_EXT,
  apng: 'image/png',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  pjp: 'image/jpeg',
  pjpeg: 'image/jpeg',
  bmp: 'image/bmp',
  dib: 'image/bmp',
  ico: 'image/x-icon',
  cur: 'image/x-icon',
  avif: 'image/avif',
  avifs: 'image/avif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
}

/** 展示附件时只按后缀确定类型。 */
export const getFileViewType = (name: string) => {
  const ext = getFileExt(name)
  return Object.hasOwn(VIEW_MIME_BY_EXT, ext) ? VIEW_MIME_BY_EXT[ext] : ''
}

/** 取文件的 MIME：优先用浏览器给出的类型，缺失时按扩展名推断 */
export const resolveMimeType = (file: File) => file.type || MIME_BY_EXT[getFileExt(file.name)] || ''

export const isImage = (mimeType: string) => mimeType.startsWith('image/')

/** 文件扩展名（大写），用于卡片元信息 */
export const getExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : ''
}

export const formatSize = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
