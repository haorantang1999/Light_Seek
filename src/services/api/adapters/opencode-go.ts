import {
  isChatModel,
  modelSpecsFor,
  type FetchedModel,
  type ProviderConfig,
} from '../../../config/providers.js'
import type { CreateMessageRequest, MessageStreamEvent } from '../types.js'
import {
  buildAnthropicWireBody,
  completeAnthropicEndpoint,
  streamAnthropicEndpoint,
} from './anthropic.js'
import {
  ApiError,
  authHeaders,
  DEFAULT_USER_AGENT,
  extractModelList,
  sendRequest,
  verifyEndpoint,
} from './http.js'
import {
  buildOpenAIBody,
  completeOpenAIEndpoint,
  streamOpenAIEndpoint,
  toOpenAIMessages,
} from './openai-compatible.js'
import {
  buildOpenAIResponsesBody,
  completeOpenAIResponsesEndpoint,
  streamOpenAIResponsesEndpoint,
  toResponsesInput,
} from './openai-responses.js'
import {
  buildGeminiBody,
  completeGeminiEndpoint,
  streamGeminiEndpoint,
  toGeminiContents,
} from './gemini.js'
import type {
  CompleteRequest,
  CompleteResult,
  Effort,
  HttpFetcher,
  InputModality,
  ModelSpec,
  ProviderAdapter,
  RequestContext,
  ThinkingMode,
  UsageSnapshot,
} from './types.js'

const ANTHROPIC_VERSION = '2023-06-01'

/** Anthropic Messages budget 模式档位预算（严格 >= 1024 且留足正文输出余量） */
const ANTHROPIC_BUDGET_TOKENS: Record<Effort, number> = {
  low: 1024,
  medium: 4096,
  high: 8192,
  max: 16384,
}

const EFFORT_RANK = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

type GoProtocol = 'anthropic' | 'openai' | 'responses' | 'gemini'

const pickSupportedEffort = (effort: Effort, supported?: string[]): string => {
  const usable = supported?.filter((item) => item !== 'none')
  if (!usable || usable.length === 0 || usable.includes(effort)) {
    return effort
  }
  const targetRank = EFFORT_RANK.indexOf(effort)
  for (let i = targetRank + 1; i < EFFORT_RANK.length; i += 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  for (let i = targetRank - 1; i >= 0; i -= 1) {
    if (usable.includes(EFFORT_RANK[i])) {
      return EFFORT_RANK[i]
    }
  }
  return usable[0]
}

/** 兼容旧版缓存（缺少 thinkingApi 字段）：Claude 走 adaptive，其余 Anthropic 模型走 budget */
const inferAnthropicThinkingApi = (
  modelId: string,
  recommendedApi: GoProtocol
): 'adaptive' | 'budget' | undefined => {
  if (recommendedApi !== 'anthropic') {
    return undefined
  }
  return /^claude/i.test(modelId) ? 'adaptive' : 'budget'
}

const parseEffortValues = (record: Record<string, unknown>): string[] | undefined => {
  const capabilities = isRecord(record.capabilities) ? record.capabilities : null
  const reasoning = isRecord(capabilities?.reasoning) ? capabilities.reasoning : null
  if (!Array.isArray(reasoning?.effort)) {
    return undefined
  }
  const values = reasoning.effort.filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0
  )
  return values.length > 0 ? values : undefined
}

const parseThinkingApi = (
  record: Record<string, unknown>,
  recommendedApi: GoProtocol
): 'adaptive' | 'budget' | undefined => {
  if (recommendedApi !== 'anthropic') {
    return undefined
  }
  const capabilities = isRecord(record.capabilities) ? record.capabilities : null
  const reasoning = isRecord(capabilities?.reasoning) ? capabilities.reasoning : null
  if (!reasoning) {
    return undefined
  }
  if (reasoning.supported === false) {
    return undefined
  }
  if (isRecord(reasoning.budget)) {
    return 'budget'
  }
  const effort = parseEffortValues(record)?.filter((item) => item !== 'none')
  if (effort && effort.length > 0) {
    return 'adaptive'
  }
  return 'budget'
}

/**
 * 构造 OpenCode Go 的 Anthropic Messages 请求体：
 * - adaptive 模型（如 Claude 4.6/5.x）开启思考时传 `thinking: { type: 'adaptive' }` + `output_config.effort`；
 * - budget 模型（如 Qwen / MiniMax 的 Anthropic 路由）开启思考时传 `thinking: { type: 'enabled', budget_tokens }`，不传可能冲突的 `output_config`；
 * - 关闭思考时仅传 `thinking: { type: 'disabled' }`，不下发 `output_config.effort`（Claude 禁止 disabled 与 max/xhigh 同时出现）。
 */
export const buildOpenCodeAnthropicBody = (
  provider: ProviderConfig,
  body: CreateMessageRequest,
  spec: ModelSpec
): Record<string, unknown> => {
  const wire = buildAnthropicWireBody(provider, body, spec.thinking)
  const thinkingApi = spec.thinkingApi ?? inferAnthropicThinkingApi(body.model, 'anthropic')
  const thinkingEnabled =
    spec.thinking === 'forced' ||
    (spec.thinking === 'toggle' && body.thinking.type === 'enabled')

  delete wire.thinking
  delete wire.output_config

  if (spec.thinking === 'none') {
    return wire
  }

  if (!thinkingEnabled) {
    wire.thinking = { type: 'disabled' }
    return wire
  }

  if (thinkingApi === 'adaptive') {
    wire.thinking = { type: 'adaptive' }
    if (body.effort) {
      wire.output_config = {
        effort: pickSupportedEffort(body.effort, spec.effortValues),
      }
    }
    return wire
  }

  const maxTokens = typeof wire.max_tokens === 'number' ? wire.max_tokens : provider.maxTokens
  const desired = body.effort ? ANTHROPIC_BUDGET_TOKENS[body.effort] : ANTHROPIC_BUDGET_TOKENS.high
  const budgetTokens = Math.max(1024, Math.min(desired, Math.max(1024, maxTokens - 1024)))
  wire.thinking = { type: 'enabled', budget_tokens: budgetTokens }
  return wire
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const normalizeModality = (raw: string): InputModality | null => {
  const lower = raw.trim().toLowerCase()
  if (lower === 'image' || lower.startsWith('image/')) {
    return 'image'
  }
  if (lower === 'pdf' || lower === 'application/pdf') {
    return 'pdf'
  }
  if (lower === 'audio' || lower.startsWith('audio/')) {
    return 'audio'
  }
  if (lower === 'video' || lower.startsWith('video/')) {
    return 'video'
  }
  if (lower === 'text' || lower.startsWith('text/')) {
    return 'text'
  }
  if (lower === 'file') {
    return 'file'
  }
  return null
}

const parseInputModalities = (record: Record<string, unknown>): InputModality[] => {
  const modalities = isRecord(record.modalities) ? record.modalities : null
  const input = Array.isArray(modalities?.input) ? modalities.input : null
  if (!input) {
    return ['text']
  }
  const seen = new Set<InputModality>()
  for (const item of input) {
    if (typeof item !== 'string') {
      continue
    }
    const normalized = normalizeModality(item)
    if (normalized) {
      seen.add(normalized)
    }
  }
  return seen.size > 0 ? [...seen] : ['text']
}

const isFreeOrExcludedGoModel = (id: string, record: Record<string, unknown>): boolean => {
  const lower = id.toLowerCase()
  // 仅排除明确标注为非 Go / 公开免费层的条目；OpenCode Go 目录中含 go 对象且启用的零额度/贡献者对话模型保留可用
  if (lower.endsWith(':free') || lower.includes('/free')) {
    return true
  }
  if (record.free === true || record.is_free === true) {
    return true
  }
  if (typeof record.tier === 'string' && record.tier.toLowerCase() === 'free') {
    return true
  }
  if (record.contributor === true || record.contributor_only === true) {
    return true
  }
  if (record.go === false) {
    return true
  }
  if (isRecord(record.go) && record.go.included === false) {
    return true
  }
  return false
}

const resolveSupportedApi = (record: Record<string, unknown>): GoProtocol | null => {
  const apiMap = isRecord(record.api) ? record.api : null
  const recommendedRaw = record.recommended_api ?? record.recommendedApi
  const recommendedLower = typeof recommendedRaw === 'string' ? recommendedRaw.toLowerCase() : ''
  const prefersOpenAI = recommendedLower.includes('openai') || recommendedLower.includes('chat')
  const prefersAnthropic =
    recommendedLower.includes('anthropic') || recommendedLower.includes('messages')
  const prefersResponses = recommendedLower.includes('responses')
  const prefersGemini =
    recommendedLower.includes('generate-content') ||
    recommendedLower.includes('gemini') ||
    recommendedLower.includes('interactions')

  if (apiMap) {
    const keys = Object.keys(apiMap).map((key) => key.toLowerCase())
    if (keys.length > 0) {
      const supportsOpenAI = keys.some((key) => key === 'chat-completions' || key === 'openai')
      const supportsAnthropic = keys.some((key) => key === 'messages' || key === 'anthropic')
      const supportsResponses = keys.some((key) => key === 'responses')
      const supportsGemini = keys.some((key) => key === 'generate-content' || key === 'gemini')

      if (prefersOpenAI && supportsOpenAI) {
        return 'openai'
      }
      if (prefersAnthropic && supportsAnthropic) {
        return 'anthropic'
      }
      if (prefersResponses && supportsResponses) {
        return 'responses'
      }
      if (prefersGemini && supportsGemini) {
        return 'gemini'
      }
      if (supportsOpenAI) {
        return 'openai'
      }
      if (supportsAnthropic) {
        return 'anthropic'
      }
      if (supportsResponses) {
        return 'responses'
      }
      if (supportsGemini) {
        return 'gemini'
      }
      // 仅支持 systemone / embeddings 等非对话协议
      return null
    }
  }

  if (prefersResponses) {
    return 'responses'
  }
  if (prefersGemini) {
    return 'gemini'
  }
  if (prefersOpenAI) {
    return 'openai'
  }
  if (
    recommendedLower &&
    !prefersAnthropic &&
    (recommendedLower.includes('systemone') || recommendedLower.includes('embedding'))
  ) {
    return null
  }
  return 'anthropic'
}

const parseThinkingMode = (record: Record<string, unknown>): ThinkingMode => {
  const capabilities = isRecord(record.capabilities) ? record.capabilities : null
  const reasoning = capabilities?.reasoning ?? record.reasoning
  if (reasoning === false) {
    return 'none'
  }
  if (reasoning === 'forced' || reasoning === 'always') {
    return 'forced'
  }
  if (isRecord(reasoning)) {
    if (reasoning.supported === false) {
      return 'none'
    }
    if (reasoning.toggle === true) {
      return 'toggle'
    }
    const effort = Array.isArray(reasoning.effort) ? reasoning.effort : null
    if (effort && effort.some((item) => item === 'none')) {
      return 'toggle'
    }
    if (reasoning.toggle === false || (effort && effort.length > 0)) {
      return 'forced'
    }
  }
  return 'toggle'
}

/**
 * 解析 OpenCode Go `/v1/models` 响应：
 * - 有 `type` 字段时仅保留 `type === 'chat'`（排除 `decision`、`embedding` 等）；
 * - 剔除免费 / 贡献者模型（其他客户端调用会 403）；
 * - 剔除仅支持未实现协议（如 responses / interactions）的模型；
 * - 提取 `recommended_api`、`modalities`、`limit`、`go.monthly_usage` 到 `ModelSpec`，featured 模型置前。
 */
export const parseOpenCodeModels = (
  payload: unknown,
  defaultOutputTokens = 32768
): ModelSpec[] => {
  const seen = new Set<string>()
  const featuredSpecs: ModelSpec[] = []
  const regularSpecs: ModelSpec[] = []
  for (const item of extractModelList(payload)) {
    if (typeof item === 'string') {
      const id = item.trim()
      if (!id || seen.has(id) || !isChatModel(id) || isFreeOrExcludedGoModel(id, {})) {
        continue
      }
      seen.add(id)
      regularSpecs.push({
        id,
        label: id,
        context: 128000,
        output: defaultOutputTokens,
        inputModalities: ['text'],
        thinking: 'toggle',
        search: 'none',
        tools: false,
        recommendedApi: 'anthropic',
        source: 'fetched',
      })
      continue
    }
    if (!isRecord(item)) {
      continue
    }
    const rawId = item.id ?? item.model ?? item.name
    if (typeof rawId !== 'string' || !rawId.trim()) {
      continue
    }
    const id = rawId.trim()
    if (seen.has(id)) {
      continue
    }
    // 明确带 type 时严格按 type === 'chat' 过滤
    if (typeof item.type === 'string') {
      if (item.type.toLowerCase() !== 'chat') {
        continue
      }
    } else if (!isChatModel(id)) {
      continue
    }
    if (isFreeOrExcludedGoModel(id, item)) {
      continue
    }
    const recommendedApi = resolveSupportedApi(item)
    if (!recommendedApi) {
      continue
    }
    seen.add(id)

    const limit = isRecord(item.limit) ? item.limit : null
    const goMeta = isRecord(item.go) ? item.go : null
    const monthlyRaw = goMeta?.monthly_usage ?? goMeta?.monthly_limit
    const monthly =
      readNumber(monthlyRaw) ??
      (isRecord(monthlyRaw) ? readNumber(monthlyRaw.go) : undefined)

    const thinkingApi = parseThinkingApi(item, recommendedApi)
    const effortValues = parseEffortValues(item)
    const spec: ModelSpec = {
      id,
      label: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      context:
        readNumber(limit?.context ?? item.context_length ?? item.context_window) ?? 128000,
      output: readNumber(limit?.output ?? item.max_output_tokens) ?? defaultOutputTokens,
      inputModalities: parseInputModalities(item),
      thinking: parseThinkingMode(item),
      ...(thinkingApi ? { thinkingApi } : {}),
      ...(effortValues ? { effortValues } : {}),
      search: 'none',
      tools: false,
      recommendedApi,
      ...(monthly !== undefined ? { quota: { monthly, unit: 'USD' as const } } : {}),
      source: 'fetched',
    }
    if (goMeta?.featured === true) {
      featuredSpecs.push(spec)
    } else {
      regularSpecs.push(spec)
    }
  }
  return [...featuredSpecs, ...regularSpecs]
}

export type OpenCodeGoAdapterOptions = {
  fetcher?: HttpFetcher
  /** 从持久化配置读取已拉取模型的元数据（解决重启后 recommendedApi 丢失） */
  getSavedModel?: (modelId: string) => FetchedModel | undefined
}

/**
 * OpenCode Go BYOK 实验性适配器：
 * - 强制走 Rust 通道（浏览器 CORS 预检不通且不能自定义 User-Agent）；
 * - 仅本适配器发送 `x-opencode-session` 与 `User-Agent`，同会话稳定、跨会话隔离；
 * - 按模型 `recommendedApi` 路由到 `/anthropic/v1/messages`（默认）或 `/openai/v1/chat/completions`。
 */
export const createOpenCodeGoAdapter = (
  provider: ProviderConfig,
  options: OpenCodeGoAdapterOptions = {}
): ProviderAdapter => {
  const presetModels = modelSpecsFor(provider.id)
  const specCache = new Map<string, ModelSpec>(presetModels.map((spec) => [spec.id, spec]))
  const anthropicMessagesUrl = `${provider.apiOrigin}/anthropic/v1/messages`
  const openaiCompletionsUrl = `${provider.apiOrigin}/openai/v1/chat/completions`
  const openaiResponsesUrl = `${provider.apiOrigin}/openai/v1/responses`
  const geminiModelUrl = (modelId: string, action: 'streamGenerateContent?alt=sse' | 'generateContent') =>
    `${provider.apiOrigin}/google/v1beta/models/${encodeURIComponent(modelId)}:${action}`
  const modelsUrl = provider.modelsUrl ?? `${provider.apiOrigin}/v1/models`
  const usageUrl = `${provider.apiOrigin}/v1/usage`

  const buildHeaders = (
    ctx: RequestContext,
    protocol: GoProtocol | 'meta' = 'anthropic'
  ): Record<string, string> => {
    const includeSession =
      protocol !== 'meta' &&
      ctx.purpose !== 'models' &&
      ctx.purpose !== 'usage' &&
      Boolean(ctx.sessionId)
    return {
      ...authHeaders('bearer', ctx.apiKey),
      'User-Agent': ctx.userAgent,
      ...(includeSession ? { 'x-opencode-session': ctx.sessionId } : {}),
      ...(protocol === 'anthropic' ? { 'anthropic-version': ANTHROPIC_VERSION } : {}),
    }
  }

  const resolveModel = (modelId: string): ModelSpec => {
    const cached = specCache.get(modelId)
    if (cached) {
      return cached
    }
    const saved = options.getSavedModel?.(modelId)
    const recommendedApi = saved?.recommendedApi ?? 'anthropic'
    const thinkingApi =
      saved?.thinkingApi ?? inferAnthropicThinkingApi(modelId, recommendedApi)
    return {
      id: modelId,
      label: saved?.label ?? modelId,
      context: 128000,
      output: provider.maxTokens,
      inputModalities: saved?.inputModalities ?? ['text'],
      thinking: saved?.thinking ?? 'toggle',
      ...(thinkingApi ? { thinkingApi } : {}),
      ...(saved?.effortValues ? { effortValues: saved.effortValues } : {}),
      search: 'none',
      tools: false,
      recommendedApi,
      source: 'fetched',
    }
  }

  const fetchModelSpecs = async (apiKey = '', signal?: AbortSignal): Promise<ModelSpec[]> => {
    const response = await sendRequest(
      modelsUrl,
      {
        method: 'GET',
        headers: {
          ...authHeaders('bearer', apiKey),
          'User-Agent': DEFAULT_USER_AGENT,
        },
        signal,
      },
      'rust',
      options.fetcher
    )
    const payload: unknown = await response.json().catch(() => null)
    const models = parseOpenCodeModels(payload, provider.maxTokens)
    if (models.length === 0) {
      throw new ApiError('protocol', { key: 'modelsEmptyResponse' })
    }
    for (const spec of models) {
      specCache.set(spec.id, spec)
    }
    return models
  }

  return {
    id: provider.id,
    label: provider.label,
    channel: 'rust',
    auth: 'bearer',
    models: presetModels,
    requiresSession: true,
    resolveModel,
    buildHeaders: (ctx) => buildHeaders(ctx, resolveModel(ctx.modelId).recommendedApi ?? 'anthropic'),

    async listModels({ apiKey = '', signal }) {
      return fetchModelSpecs(apiKey, signal)
    },

    async verify(ctx, signal) {
      // 优先通过 /v1/usage 校验 Key 与 OpenCode Go 订阅权限：
      // 不依赖任何易过期的预置模型名，且不产生推理消耗。
      try {
        await sendRequest(
          usageUrl,
          {
            method: 'GET',
            headers: buildHeaders(ctx, 'meta'),
            signal,
          },
          'rust',
          options.fetcher
        )
        return
      } catch (usageError) {
        if (signal?.aborted) {
          throw usageError
        }
        // 401（无效 Key）或网络/服务端异常直接抛出；
        // 仅 403/404（例如受限 Key 缺少 Usage:Read 权限）时，拉取实时 /v1/models 挑一个当前可用模型校验。
        if (
          !(usageError instanceof ApiError) ||
          (usageError.status !== 403 && usageError.status !== 404)
        ) {
          throw usageError
        }
        let liveModels: ModelSpec[]
        try {
          liveModels = await fetchModelSpecs(ctx.apiKey, signal)
        } catch {
          throw usageError
        }
        const isDirectVerifyModel = (item: ModelSpec) =>
          item.recommendedApi === 'openai' || item.recommendedApi === 'anthropic'
        const candidate =
          (ctx.modelId
            ? liveModels.find((item) => item.id === ctx.modelId && isDirectVerifyModel(item))
            : undefined) ??
          liveModels.find((item) => item.quota?.monthly !== undefined && isDirectVerifyModel(item)) ??
          liveModels.find(isDirectVerifyModel)
        if (!candidate) {
          throw usageError
        }
        const route = candidate.recommendedApi === 'openai' ? 'openai' : 'anthropic'
        const url = route === 'openai' ? openaiCompletionsUrl : anthropicMessagesUrl
        await verifyEndpoint(
          url,
          buildHeaders({ ...ctx, modelId: candidate.id }, route),
          candidate.id,
          'rust',
          signal,
          options.fetcher
        )
      }
    },

    async *stream(
      ctx: RequestContext,
      body: CreateMessageRequest,
      signal: AbortSignal
    ): AsyncGenerator<MessageStreamEvent> {
      if (!body.model) {
        throw new ApiError('http', { key: 'chatModelRequired' })
      }
      const spec = resolveModel(body.model)
      const route = spec.recommendedApi ?? 'anthropic'
      if (route === 'openai') {
        yield* streamOpenAIEndpoint(
          openaiCompletionsUrl,
          buildHeaders(ctx, 'openai'),
          buildOpenAIBody(provider, body, true, 'standard'),
          body.model,
          'rust',
          signal,
          options.fetcher
        )
        return
      }
      if (route === 'responses') {
        yield* streamOpenAIResponsesEndpoint(
          openaiResponsesUrl,
          buildHeaders(ctx, 'responses'),
          buildOpenAIResponsesBody(provider, body, spec, true),
          body.model,
          'rust',
          signal,
          options.fetcher
        )
        return
      }
      if (route === 'gemini') {
        yield* streamGeminiEndpoint(
          geminiModelUrl(body.model, 'streamGenerateContent?alt=sse'),
          buildHeaders(ctx, 'gemini'),
          buildGeminiBody(provider, body, spec),
          body.model,
          'rust',
          signal,
          options.fetcher
        )
        return
      }
      yield* streamAnthropicEndpoint(
        anthropicMessagesUrl,
        buildHeaders(ctx, 'anthropic'),
        buildOpenCodeAnthropicBody(provider, body, spec),
        'rust',
        signal,
        options.fetcher
      )
    },

    async completeOnce(
      ctx: RequestContext,
      req: CompleteRequest,
      signal: AbortSignal
    ): Promise<CompleteResult> {
      const modelId = ctx.modelId || provider.defaultModel
      if (!modelId) {
        throw new ApiError('http', { key: 'chatModelRequired' })
      }
      const route = resolveModel(modelId).recommendedApi ?? 'anthropic'
      const files = req.files ?? []
      const userContent =
        files.length > 0 ? [...files, { type: 'text' as const, text: req.userText }] : req.userText
      if (route === 'openai') {
        return completeOpenAIEndpoint(
          openaiCompletionsUrl,
          buildHeaders(ctx, 'openai'),
          {
            model: modelId,
            messages: toOpenAIMessages(req.system, [{ role: 'user', content: userContent }]),
            max_tokens: provider.maxTokens,
          },
          'rust',
          signal,
          options.fetcher
        )
      }
      if (route === 'responses') {
        const { instructions, input } = toResponsesInput(req.system, [
          { role: 'user', content: userContent },
        ])
        return completeOpenAIResponsesEndpoint(
          openaiResponsesUrl,
          buildHeaders(ctx, 'responses'),
          {
            model: modelId,
            ...(instructions ? { instructions } : {}),
            input,
            max_output_tokens: provider.maxTokens,
          },
          'rust',
          signal,
          options.fetcher
        )
      }
      if (route === 'gemini') {
        const { systemInstruction, contents } = toGeminiContents(req.system, [
          { role: 'user', content: userContent },
        ])
        return completeGeminiEndpoint(
          geminiModelUrl(modelId, 'generateContent'),
          buildHeaders(ctx, 'gemini'),
          {
            ...(systemInstruction ? { systemInstruction } : {}),
            contents,
            generationConfig: { maxOutputTokens: provider.maxTokens },
          },
          'rust',
          signal,
          options.fetcher
        )
      }
      return completeAnthropicEndpoint(
        anthropicMessagesUrl,
        buildHeaders(ctx, 'anthropic'),
        {
          model: modelId,
          max_tokens: provider.maxTokens,
          ...(req.system ? { system: req.system } : {}),
          messages: [{ role: 'user', content: userContent }],
        },
        'rust',
        signal,
        options.fetcher
      )
    },

    async readUsage(ctx: RequestContext, signal?: AbortSignal): Promise<UsageSnapshot> {
      const response = await sendRequest(
        usageUrl,
        {
          method: 'GET',
          headers: buildHeaders(ctx, 'meta'),
          signal,
        },
        'rust',
        options.fetcher
      )
      const raw: unknown = await response.json().catch(() => null)
      const record = isRecord(raw) ? raw : {}
      const monthly = isRecord(record.monthly) ? record.monthly : null
      return {
        providerId: provider.id,
        used: readNumber(record.used ?? record.monthly_usage ?? monthly?.used),
        limit: readNumber(record.limit ?? record.allowance ?? monthly?.limit),
        unit: 'USD',
        resetAt: typeof record.reset_at === 'string' ? record.reset_at : undefined,
        raw,
      }
    },
  }
}
