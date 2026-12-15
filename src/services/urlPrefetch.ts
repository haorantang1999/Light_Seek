import { rustFetch } from './api/adapters/http.js'
import type { HttpFetcher } from './api/adapters/types.js'

const MAX_URLS_PER_MESSAGE = 3
const MAX_CHARS_PER_URL = 12000
const MAX_TOTAL_CHARS = 18000
const FETCH_TIMEOUT_MS = 8000
const MAX_RAW_BYTES = 512 * 1024

const URL_PATTERN = /https?:\/\/[^\s<>"'`\u3000-\u303f\uff00-\uffef]+/gi
const TRAILING_PUNCT = /[.,;:!?)\]}>'"`]+$/

/** 判断是否为允许抓取的公网 HTTP(S) URL，拦截内网/环回地址防 SSRF */
export const isSafePublicUrl = (raw: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false
  }
  if (parsed.username || parsed.password) {
    return false
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host === '::1' || host.endsWith('.local')) {
    return false
  }
  if (
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return false
  }
  return true
}

/** 从用户文本中提取去重后的公网 URL（最多 3 个） */
export const extractUrls = (text: string, maxUrls = MAX_URLS_PER_MESSAGE): string[] => {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const match of text.match(URL_PATTERN) ?? []) {
    const cleaned = match.replace(TRAILING_PUNCT, '')
    if (!cleaned || seen.has(cleaned) || !isSafePublicUrl(cleaned)) {
      continue
    }
    seen.add(cleaned)
    urls.push(cleaned)
    if (urls.length >= maxUrls) {
      break
    }
  }
  return urls
}

export type GitHubRepoRef = {
  owner: string
  repo: string
  branch?: string
}

/** 识别 GitHub 仓库根链接或分支首页链接（如 https://github.com/owner/repo） */
export const parseGitHubRepoUrl = (raw: string): GitHubRepoRef | null => {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  if (parsed.hostname.toLowerCase() !== 'github.com') {
    return null
  }
  const parts = parsed.pathname.split('/').filter(Boolean)
  if (parts.length < 2) {
    return null
  }
  const [owner, rawRepo, third, fourth] = parts
  const reserved = new Set([
    'settings',
    'orgs',
    'organizations',
    'topics',
    'explore',
    'marketplace',
    'notifications',
    'search',
    'login',
    'signup',
  ])
  if (reserved.has(owner.toLowerCase())) {
    return null
  }
  const repo = rawRepo.replace(/\.git$/i, '')
  if (!repo) {
    return null
  }
  if (parts.length === 2) {
    return { owner, repo }
  }
  if (third === 'tree' && fourth && parts.length === 4) {
    return { owner, repo, branch: fourth }
  }
  return null
}

const decodeHtmlEntities = (text: string): string =>
  text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(parseInt(dec, 10)))

/** 从 HTML 文档抽取标题、描述与可读正文 */
export const extractHtmlText = (html: string): { title: string; text: string } => {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : ''
  const descMatch =
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
    /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']description["']/i.exec(html)
  const description = descMatch ? decodeHtmlEntities(descMatch[1]).trim() : ''

  const body = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:nav|footer|header|aside)[\s\S]*?<\/(?:nav|footer|header|aside)>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')

  const cleaned = decodeHtmlEntities(body)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  const text = description && !cleaned.includes(description) ? `${description}\n\n${cleaned}` : cleaned
  return { title, text }
}

const fetchTextWithTimeout = async (
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  fetcher: HttpFetcher
): Promise<{ ok: boolean; contentType: string; text: string }> => {
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  if (signal) {
    if (signal.aborted) {
      return { ok: false, contentType: '', text: '' }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers,
      signal: ac.signal,
    })
    if (!response.ok) {
      return { ok: false, contentType: '', text: '' }
    }
    const contentType = response.headers.get('Content-Type') ?? ''
    const raw = await response.text()
    return {
      ok: true,
      contentType,
      text: raw.length > MAX_RAW_BYTES ? raw.slice(0, MAX_RAW_BYTES) : raw,
    }
  } catch {
    return { ok: false, contentType: '', text: '' }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

const clipText = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit)}\n…（内容已截断）` : text

const fetchGitHubRepoSummary = async (
  url: string,
  ref: GitHubRepoRef,
  signal: AbortSignal | undefined,
  fetcher: HttpFetcher
): Promise<string | null> => {
  const apiRes = await fetchTextWithTimeout(
    `https://api.github.com/repos/${ref.owner}/${ref.repo}`,
    { Accept: 'application/vnd.github+json', 'User-Agent': 'LightSeek' },
    signal,
    fetcher
  )

  let metaLine = ''
  let defaultBranch = ref.branch ?? 'main'
  if (apiRes.ok) {
    try {
      const meta = JSON.parse(apiRes.text) as {
        full_name?: string
        description?: string | null
        language?: string | null
        stargazers_count?: number
        topics?: string[]
        default_branch?: string
        homepage?: string | null
      }
      if (!ref.branch && meta.default_branch) {
        defaultBranch = meta.default_branch
      }
      const parts = [
        meta.full_name ? `仓库: ${meta.full_name}` : '',
        meta.language ? `主要语言: ${meta.language}` : '',
        typeof meta.stargazers_count === 'number' ? `Stars: ${meta.stargazers_count}` : '',
        meta.topics?.length ? `标签: ${meta.topics.join(', ')}` : '',
        meta.homepage ? `主页: ${meta.homepage}` : '',
      ].filter(Boolean)
      metaLine = parts.join(' | ')
      if (meta.description) {
        metaLine += `\n简介: ${meta.description}`
      }
    } catch {
      // 忽略元信息解析失败，继续尝试 README
    }
  }

  const branches = [...new Set([defaultBranch, 'main', 'master'])]
  let readmeText = ''
  for (const branch of branches) {
    const rawRes = await fetchTextWithTimeout(
      `https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${branch}/README.md`,
      { 'User-Agent': 'LightSeek' },
      signal,
      fetcher
    )
    if (rawRes.ok && rawRes.text.trim()) {
      readmeText = rawRes.text.trim()
      break
    }
  }

  if (!metaLine && !readmeText) {
    return null
  }
  const sections = [`[网页内容参考: ${url}]`]
  if (metaLine) {
    sections.push(metaLine)
  }
  if (readmeText) {
    sections.push(`README.md:\n${clipText(readmeText, MAX_CHARS_PER_URL)}`)
  }
  return sections.join('\n')
}

const fetchSingleUrl = async (
  url: string,
  signal: AbortSignal | undefined,
  fetcher: HttpFetcher
): Promise<string | null> => {
  const gh = parseGitHubRepoUrl(url)
  if (gh) {
    const ghSummary = await fetchGitHubRepoSummary(url, gh, signal, fetcher)
    if (ghSummary) {
      return ghSummary
    }
  }

  const res = await fetchTextWithTimeout(
    url,
    {
      Accept: 'text/html, text/plain, text/markdown, application/json;q=0.9, */*;q=0.1',
      'User-Agent': 'LightSeek',
    },
    signal,
    fetcher
  )
  if (!res.ok || !res.text.trim()) {
    return null
  }

  const ct = res.contentType.toLowerCase()
  if (ct.includes('text/html') || res.text.trimStart().startsWith('<')) {
    const { title, text } = extractHtmlText(res.text)
    if (!text) {
      return null
    }
    const header = title ? `[网页内容参考: ${url} | 标题: ${title}]` : `[网页内容参考: ${url}]`
    return `${header}\n${clipText(text, MAX_CHARS_PER_URL)}`
  }

  if (ct.includes('text/') || ct.includes('json') || ct.includes('xml')) {
    return `[网页内容参考: ${url}]\n${clipText(res.text.trim(), MAX_CHARS_PER_URL)}`
  }

  return null
}

/**
 * 为不具备服务端读链接能力的厂商（非 DeepSeek）预抓取用户消息中的公网 URL 正文。
 * 任何抓取失败均静默跳过，不影响正常发送；总长度截断在安全上限内。
 */
export const prefetchUrlsContext = async (
  userText: string,
  signal?: AbortSignal,
  fetcher: HttpFetcher = rustFetch
): Promise<string> => {
  const urls = extractUrls(userText)
  if (urls.length === 0) {
    return ''
  }
  const results = await Promise.all(urls.map((url) => fetchSingleUrl(url, signal, fetcher)))
  const blocks = results.filter((item): item is string => Boolean(item))
  if (blocks.length === 0) {
    return ''
  }
  const combined = blocks.join('\n\n---\n\n')
  return [
    '以下是客户端已为你直接读取的网页内容（仅供回答用户问题参考）：',
    clipText(combined, MAX_TOTAL_CHARS),
  ].join('\n\n')
}
