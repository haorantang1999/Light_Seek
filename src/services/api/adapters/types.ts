import type {
  CreateMessageRequest,
  FileBlockParam,
  MessageStreamEvent,
  TextBlockParam,
} from '../types.js'

/** 统一的思考强度档位；各厂商实际取值见各自适配器映射 */
export type Effort = 'low' | 'medium' | 'high' | 'max'

/** 模型级思考模式：可开关 / 强制思考 / 当前通道不支持 */
export type ThinkingMode = 'toggle' | 'forced' | 'none'

/** 模型级内置联网搜索实现 */
export type SearchMode = 'deepseek' | 'qwen' | 'anthropic' | 'native' | 'none'

/** HTTP 通道：Rust 侧（tauri-plugin-http）或浏览器直连 */
export type Channel = 'rust' | 'browser'

/** 认证头策略 */
export type AuthScheme = 'x-api-key' | 'bearer' | 'both'

/** 输入模态，用于附件前置拦截与能力提示 */
export type InputModality = 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'file'

/** 模型能力的单一来源 */
export type ModelSpec = {
  id: string
  label: string
  context: number
  output: number
  inputModalities: InputModality[]
  thinking: ThinkingMode
  effortSupport?: Effort[]
  search: SearchMode
  tools: boolean
  /** 多协议厂商（如 OpenCode Go）按模型推荐的协议路由 */
  recommendedApi?: 'anthropic' | 'openai'
  price?: {
    input: number
    output: number
    cacheRead?: number
    currency: 'USD' | 'CNY'
  }
  quota?: {
    monthly?: number
    unit?: 'USD' | 'tokens' | 'percent'
  }
  source: 'preset' | 'fetched'
}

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
