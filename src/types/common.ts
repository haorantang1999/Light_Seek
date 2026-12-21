/**
 * 底层共享基础类型（无任何内部模块依赖），用于打破 config / adapters / api / settings 之间的类型环。
 */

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

/** TTS 音色标识 */
export type TtsVoice = 'stella' | 'tide'

/** 模型能力的单一来源 */
export type ModelSpec = {
  id: string
  label: string
  context: number
  output: number
  inputModalities: InputModality[]
  thinking: ThinkingMode
  /** Anthropic Messages 思考协议形态：adaptive（Claude 4.6/5.x）或 budget（budget_tokens） */
  thinkingApi?: 'adaptive' | 'budget'
  effortSupport?: Effort[]
  /** 服务端声明支持的具体 effort 档位（如 low/medium/high/xhigh/max） */
  effortValues?: string[]
  search: SearchMode
  tools: boolean
  /** 多协议厂商（如 OpenCode Go）按模型推荐的协议路由 */
  recommendedApi?: 'anthropic' | 'openai' | 'responses' | 'gemini'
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
