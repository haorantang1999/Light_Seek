export type DownloadResult = 'saved' | 'downloaded' | 'cancelled' | 'failed'

type Writable = {
  write(data: Blob | string): Promise<void>
  close(): Promise<void>
}

type FileHandle = {
  createWritable(): Promise<Writable>
}

type SaveFilePicker = (options: {
  suggestedName?: string
  types?: { description?: string; accept: Record<string, string[]> }[]
}) => Promise<FileHandle>

export type DownloadFileOptions = {
  description?: string
  mimeType?: string
  extensions?: string[]
}

/**
 * 通用 Blob 下载：优先 showSaveFilePicker 另存为，回退 Blob + <a download>。
 */
export const downloadBlob = async (
  name: string,
  blob: Blob,
  options: DownloadFileOptions = {}
): Promise<DownloadResult> => {
  const description = options.description ?? 'File'
  const mimeType = options.mimeType ?? (blob.type || 'application/octet-stream')
  const extensions = options.extensions ?? []
  const saveFilePicker = (
    window as unknown as { showSaveFilePicker?: SaveFilePicker }
  ).showSaveFilePicker
  if (typeof saveFilePicker === 'function') {
    try {
      const handle = await saveFilePicker({
        suggestedName: name,
        ...(extensions.length > 0
          ? { types: [{ description, accept: { [mimeType.split(';')[0]]: extensions } }] }
          : {}),
      })
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      return 'saved'
    } catch (error) {
      if ((error as { name?: string } | null)?.name === 'AbortError') {
        return 'cancelled'
      }
      // 其他错误（浏览器未实现或权限受限）回退到默认下载方式
    }
  }
  try {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    link.style.display = 'none'
    // 部分 WebView 只对已挂载到文档中的链接触发下载
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
    return 'downloaded'
  } catch {
    return 'failed'
  }
}

/**
 * 下载文本文件（默认 Markdown；支持指定 CSV/SVG 等类型与扩展名）：
 * 1. 环境支持 File System Access API 时弹出「另存为」对话框，让用户选择保存位置；
 * 2. 不支持或对话框不可用时，回退到 Blob + <a download>，由浏览器保存到默认下载目录；
 * 3. 用户主动取消不算失败。
 */
export const downloadText = async (
  name: string,
  text: string,
  description = 'Markdown',
  options?: Pick<DownloadFileOptions, 'mimeType' | 'extensions'>
): Promise<DownloadResult> => {
  const mimeType = options?.mimeType ?? 'text/markdown;charset=utf-8'
  const extensions = options?.extensions ?? ['.md']
  const blob = new Blob([text], { type: mimeType })
  return downloadBlob(name, blob, { description, mimeType, extensions })
}
