import type {
  AuthScheme,
  Channel,
  Effort,
  InputModality,
  ModelSpec,
  SearchMode,
  ThinkingMode,
} from '../../../types/common.js'
import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageStreamEvent,
  TextBlockParam,
} from '../types.js'

export type { AuthScheme, Channel, Effort, InputModality, ModelSpec, SearchMode, ThinkingMode }

export type RequestPurpose =
  | 'chat'
  | 'title'
  | 'enhance'
  | 'swarm_member'
  | 'swarm_manager'
  | 'verify'
  | 'models'
  | 'usage'

export type RequestContext = {
  providerId: string
  modelId: string
  apiKey: string
  /** 会话级稳定 ID；仅声明 requiresSession 的 adapter（如 OpenCode Go）发送，绝不泄漏给其他厂商 */
  sessionId: string
  userAgent: string
  appVersion: string
  purpose?: RequestPurpose
}

export type CompleteRequest = {
  system: string
  userText: string
  effort: Effort
  files?: (FileBlockParam | TextBlockParam)[]
}

export type CompleteResult = {
  text: string
}

export type UsageSnapshot = {
  providerId: string
  used?: number
  limit?: number
  unit?: 'USD' | 'tokens' | 'percent'
  resetAt?: string
  raw?: unknown
}

export type HttpFetcher = typeof fetch

/** 协议适配层统一契约（Phase 1 先产出 MessageStreamEvent，Phase 2 再中性化为 ChatEvent） */
export interface ProviderAdapter {
  readonly id: string
  readonly label: string
  readonly channel: Channel
  readonly auth: AuthScheme
  readonly models: ModelSpec[]
  /** 仅 true 时在请求头中发送厂商会话标识（例如 x-opencode-session） */
  readonly requiresSession?: boolean
  resolveModel?(modelId: string): ModelSpec
  listModels?(ctx: { apiKey?: string; signal?: AbortSignal }): Promise<ModelSpec[]>
  verify(ctx: RequestContext, signal?: AbortSignal): Promise<void>
  stream(
    ctx: RequestContext,
    req: CreateMessageRequest,
    signal: AbortSignal
  ): AsyncIterable<MessageStreamEvent>
  completeOnce?(
    ctx: RequestContext,
    req: CompleteRequest,
    signal: AbortSignal
  ): Promise<CompleteResult>
  readUsage?(ctx: RequestContext, signal?: AbortSignal): Promise<UsageSnapshot>
  buildHeaders?(ctx: RequestContext): Record<string, string>
}
