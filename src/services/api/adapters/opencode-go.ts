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
import type {
  CompleteRequest,
  CompleteResult,
  HttpFetcher,
  InputModality,
  ModelSpec,
  ProviderAdapter,
  RequestContext,
  ThinkingMode,
  UsageSnapshot,
} from './types.js'

const ANTHROPIC_VERSION = '2023-06-01'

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
  if (lower.endsWith(':free') || lower.endsWith('-free') || lower.includes('/free')) {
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

const parseThinkingMode = (record: Record<string, unknown>): ThinkingMode => {
  const capabilities = isRecord(record.capabilities) ? record.capabilities : null
  const reasoning = capabilities?.reasoning ?? record.reasoning
  if (reasoning === false) {
    return 'none'
  }
  if (reasoning === 'forced' || reasoning === 'always') {
    return 'forced'
  }
  return 'toggle'
}

/**
 * 解析 OpenCode Go `/v1/models` 响应：
 * - 有 `type` 字段时仅保留 `type === 'chat'`（排除 `decision`、`embedding` 等）；
 * - 剔除免费 / 贡献者模型（其他客户端调用会 403）；
 * - 提取 `recommended_api`、`modalities`、`limit`、`go.monthly_usage` 到 `ModelSpec`。
 */
export const parseOpenCodeModels = (
  payload: unknown,
  defaultOutputTokens = 32768
): ModelSpec[] => {
  const seen = new Set<string>()
  const specs: ModelSpec[] = []
  for (const item of extractModelList(payload)) {
    if (typeof item === 'string') {
      const id = item.trim()
      if (!id || seen.has(id) || !isChatModel(id) || isFreeOrExcludedGoModel(id, {})) {
        continue
      }
      seen.add(id)
      specs.push({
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
    seen.add(id)

    const limit = isRecord(item.limit) ? item.limit : null
    const goMeta = isRecord(item.go) ? item.go : null
    const recommendedRaw = item.recommended_api ?? item.recommendedApi
    const recommendedLower = typeof recommendedRaw === 'string' ? recommendedRaw.toLowerCase() : ''
    const recommendedApi: 'anthropic' | 'openai' =
      recommendedLower.includes('openai') || recommendedLower.includes('chat')
        ? 'openai'
        : 'anthropic'
    const monthly = readNumber(goMeta?.monthly_usage ?? goMeta?.monthly_limit)

    specs.push({
      id,
      label: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id,
      context:
        readNumber(limit?.context ?? item.context_length ?? item.context_window) ?? 128000,
      output: readNumber(limit?.output ?? item.max_output_tokens) ?? defaultOutputTokens,
      inputModalities: parseInputModalities(item),
      thinking: parseThinkingMode(item),
      search: 'none',
      tools: false,
      recommendedApi,
      ...(monthly !== undefined ? { quota: { monthly, unit: 'USD' as const } } : {}),
      source: 'fetched',
    })
  }
  return specs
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
  const modelsUrl = provider.modelsUrl ?? `${provider.apiOrigin}/v1/models`
  const usageUrl = `${provider.apiOrigin}/v1/usage`

  const buildHeaders = (
    ctx: RequestContext,
    protocol: 'anthropic' | 'openai' | 'meta' = 'anthropic'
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
    return {
      id: modelId,
      label: saved?.label ?? modelId,
      context: 128000,
      output: provider.maxTokens,
      inputModalities: saved?.inputModalities ?? ['text'],
      thinking: saved?.thinking ?? 'toggle',
      search: 'none',
      tools: false,
      recommendedApi: saved?.recommendedApi ?? 'anthropic',
      source: 'fetched',
    }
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
    },

    async verify(ctx, signal) {
      const modelId = ctx.modelId || provider.defaultModel
      const route = resolveModel(modelId).recommendedApi ?? 'anthropic'
      const url = route === 'openai' ? openaiCompletionsUrl : anthropicMessagesUrl
      await verifyEndpoint(url, buildHeaders(ctx, route), modelId, 'rust', signal, options.fetcher)
    },

    async *stream(
      ctx: RequestContext,
      body: CreateMessageRequest,
      signal: AbortSignal
    ): AsyncGenerator<MessageStreamEvent> {
      const route = resolveModel(body.model).recommendedApi ?? 'anthropic'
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
      yield* streamAnthropicEndpoint(
        anthropicMessagesUrl,
        buildHeaders(ctx, 'anthropic'),
        buildAnthropicWireBody(provider, body),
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
