import { rustFetch } from './api/adapters/http.js'
import type { HttpFetcher } from './api/adapters/types.js'
import { isRecord } from './api/adapters/utils.js'

export const DEEPSEEK_SEARCH_URL = 'https://api.deepseek.com/v1/tools/search'

const MAX_QUERIES_PER_MEMBER = 3
const RESULTS_PER_QUERY = 6
const MAX_MERGED_RESULTS = 12
const MAX_QUERY_LEN = 200
const MAX_CONTEXT_CHARS = 12000
const SEARCH_TIMEOUT_MS = 12000

export type DeepSeekSearchResult = {
  title: string
  url: string
  snippet: string
  summary: string
  siteName: string | null
  date: string | null
  rerankScore: number
}

export type DeepSeekSearchSourceSummary = {
  title: string
  url: string
  siteName?: string | null
}

export type DeepSeekSearchBundle = {
  queries: string[]
  results: DeepSeekSearchResult[]
}

/** 构造成员独立规划检索词的系统提示；要求仅输出 JSON 字符串数组 */
export const buildSearchQuerySystemPrompt = (latestReminder?: string): string => {
  const base = [
    '你是蜂群中的一名独立成员。请基于当前问题（以及附带的图片/文档内容，如有），从你自己的分析视角独立提出 2 到 3 个互补、精准的联网搜索关键词短语，用来覆盖不同信息维度（例如核心事实/人物背景、具体作品或实践案例、权威报道或最新动态）。',
    '要求：',
    '1. 只输出一个合法的 JSON 字符串数组，例如：["关键词一", "关键词二", "关键词三"]；',
    '2. 不要输出任何解释、标题或多余文字；',
    '3. 每个关键词简明扼要（不超过 40 字），语言与问题匹配；',
    '4. 尽量避免泛泛而谈，包含专有名词、机构名、时间或关键主题词。',
  ].join('\n')
  return latestReminder ? `${base}\n\n${latestReminder}` : base
}

const normalizeQuery = (raw: string): string =>
  raw
    .replace(/^[-*•\d.)、\s]+/, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const dedupeQueries = (candidates: string[], maxQueries: number): string[] => {
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of candidates) {
    const cleaned = normalizeQuery(item)
    if (!cleaned || cleaned.length > MAX_QUERY_LEN) {
      continue
    }
    const key = cleaned.toLowerCase()
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push(cleaned)
    if (result.length >= maxQueries) {
      break
    }
  }
  return result
}

/**
 * 解析模型生成的检索词：优先解析 JSON 字符串数组（兼容 Markdown 代码块包裹），
 * 失败时按换行拆解；仍为空时回退为用户原始文本。
 */
export const parsePlannedQueries = (
  raw: string,
  fallbackQuery: string,
  maxQueries = MAX_QUERIES_PER_MEMBER
): string[] => {
  const trimmed = raw.trim()
  if (trimmed) {
    const unfenced = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim()
    const jsonMatch = /\[[\s\S]*\]/.exec(unfenced)
    if (jsonMatch) {
      try {
        const parsed: unknown = JSON.parse(jsonMatch[0])
        if (Array.isArray(parsed)) {
          const strings = parsed.filter((item): item is string => typeof item === 'string')
          const queries = dedupeQueries(strings, maxQueries)
          if (queries.length > 0) {
            return queries
          }
        }
      } catch {
        // 忽略非法 JSON，回退按行拆解
      }
    }
    const lineQueries = dedupeQueries(
      unfenced
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && line !== '[' && line !== ']' && !line.startsWith('```')),
      maxQueries
    )
    if (lineQueries.length > 0) {
      return lineQueries
    }
  }
  const fallback = fallbackQuery.replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY_LEN)
  return fallback ? [fallback] : []
}

const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value)

/** 调用 DeepSeek 独立联网搜索接口 `POST /v1/tools/search`（无全局缓存，调用间完全隔离） */
export const runDeepSeekSearchQuery = async (
  apiKey: string,
  query: string,
  options: {
    oriQuestion?: string
    count?: number
    signal?: AbortSignal
    fetcher?: HttpFetcher
  } = {}
): Promise<DeepSeekSearchResult[]> => {
  const key = apiKey.trim()
  const cleanQuery = query.trim()
  if (!key || !cleanQuery) {
    return []
  }
  const activeFetcher = options.fetcher ?? rustFetch
  const count = Math.min(50, Math.max(1, Math.round(options.count ?? RESULTS_PER_QUERY)))
  const body: Record<string, unknown> = {
    query: cleanQuery.slice(0, 10000),
    count,
    need_content: false,
  }
  const ori = options.oriQuestion?.trim()
  if (ori) {
    body.ori_question = ori.slice(0, 10000)
  }

  const ac = new AbortController()
  const onAbort = () => ac.abort()
  if (options.signal) {
    if (options.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
    options.signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => ac.abort(), SEARCH_TIMEOUT_MS)
  try {
    const response = await activeFetcher(DEEPSEEK_SEARCH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    })
    if (!response.ok) {
      throw new Error(`DeepSeek search failed: HTTP ${response.status}`)
    }
    const payload: unknown = await response.json().catch(() => null)
    const rawResults = isRecord(payload) && Array.isArray(payload.results) ? payload.results : []
    return rawResults.flatMap((item): DeepSeekSearchResult[] => {
      if (!isRecord(item) || typeof item.url !== 'string' || !isHttpUrl(item.url)) {
        return []
      }
      const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : item.url
      const snippet = typeof item.snippet === 'string' ? item.snippet.trim() : ''
      const summary = typeof item.summary === 'string' ? item.summary.trim() : ''
      const siteName =
        typeof item.site_name === 'string' && item.site_name.trim() ? item.site_name.trim() : null
      const date = typeof item.date === 'string' && item.date.trim() ? item.date.trim() : null
      const rerankScore =
        typeof item.rerank_score === 'number' && Number.isFinite(item.rerank_score)
          ? item.rerank_score
          : 0
      return [{ title, url: item.url, snippet, summary, siteName, date, rerankScore }]
    })
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}

/**
 * 为单个蜂群成员并发执行其独立检索词，并仅在该成员内部按 URL 去重、按相关性排序。
 * 绝不与任何其他成员共享检索词或返回结果。
 */
export const executeMemberDeepSeekSearch = async (
  apiKey: string,
  queries: string[],
  options: {
    oriQuestion?: string
    count?: number
    maxResults?: number
    signal?: AbortSignal
    fetcher?: HttpFetcher
  } = {}
): Promise<DeepSeekSearchBundle> => {
  const uniqueQueries = dedupeQueries(queries, MAX_QUERIES_PER_MEMBER)
  if (uniqueQueries.length === 0 || !apiKey.trim()) {
    return { queries: [], results: [] }
  }
  const settled = await Promise.allSettled(
    uniqueQueries.map((query) =>
      runDeepSeekSearchQuery(apiKey, query, {
        oriQuestion: options.oriQuestion,
        count: options.count ?? RESULTS_PER_QUERY,
        signal: options.signal,
        fetcher: options.fetcher,
      })
    )
  )
  if (options.signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError')
  }
  const successes = settled.filter(
    (item): item is PromiseFulfilledResult<DeepSeekSearchResult[]> => item.status === 'fulfilled'
  )
  if (successes.length === 0) {
    const firstError = settled.find((item): item is PromiseRejectedResult => item.status === 'rejected')
    throw firstError?.reason instanceof Error
      ? firstError.reason
      : new Error('DeepSeek search failed')
  }
  const byUrl = new Map<string, DeepSeekSearchResult>()
  for (const outcome of successes) {
    for (const hit of outcome.value) {
      const existing = byUrl.get(hit.url)
      if (!existing || hit.rerankScore > existing.rerankScore) {
        byUrl.set(hit.url, hit)
      }
    }
  }
  const limit = Math.max(1, options.maxResults ?? MAX_MERGED_RESULTS)
  const results = [...byUrl.values()]
    .sort((a, b) => b.rerankScore - a.rerankScore)
    .slice(0, limit)
  return { queries: uniqueQueries, results }
}

export const toSearchSourceSummaries = (
  results: DeepSeekSearchResult[]
): DeepSeekSearchSourceSummary[] =>
  results.map((item) => ({
    title: item.title,
    url: item.url,
    ...(item.siteName ? { siteName: item.siteName } : {}),
  }))

/** 把单个成员自己的检索结果格式化为带来源标注的隔离上下文 */
export const formatMemberSearchContext = (bundle: DeepSeekSearchBundle): string => {
  if (bundle.results.length === 0) {
    return ''
  }
  const queryLine = bundle.queries.length > 0 ? `检索词：${bundle.queries.join(' | ')}` : ''
  const entries = bundle.results.map((hit, idx) => {
    const meta = [hit.siteName, hit.date?.slice(0, 10)].filter(Boolean).join(' · ')
    const body = hit.summary || hit.snippet
    const header = meta ? `[${idx + 1}] ${hit.title}（${meta}）` : `[${idx + 1}] ${hit.title}`
    return [header, `URL: ${hit.url}`, body ? `摘要: ${body}` : ''].filter(Boolean).join('\n')
  })
  const header = [
    '<web_search_results>',
    '以下是专为你的本次回答独立执行联网检索获得的最新网页结果（请据此核实事实、注明来源链接，若结果未涵盖所需细节请如实说明）：',
    queryLine,
  ]
    .filter(Boolean)
    .join('\n')
  const body = entries.join('\n\n')
  const clipped =
    body.length > MAX_CONTEXT_CHARS ? `${body.slice(0, MAX_CONTEXT_CHARS)}\n…（部分结果已截断）` : body
  return `${header}\n\n${clipped}\n</web_search_results>`
}
