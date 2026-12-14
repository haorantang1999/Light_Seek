/**
 * 模型提供方配置：API 地址、模型与协议差异的唯一来源。
 *
 * 新增厂商只需在本文件追加一项（或修改现有项），不需要改动任何聊天组件与流式解析逻辑。
 * 五家厂商均提供 Anthropic Messages API 兼容接口，路径统一为 `{apiOrigin}/anthropic/v1/messages`，
 * 因此 SSE 解析完全复用；差异集中在「请求体字段」与「能力」，由 client.ts 按本配置转换。
 */

/** 统一的思考强度档位；各厂商实际取值见 effortMap */
export type Effort = 'low' | 'medium' | 'high' | 'max'

/**
 * 非对话模型的 id 关键词：语音与实时、向量与重排、图像与视频生成、文字识别等。
 * 这些模型走不了聊天接口，「一键获取模型」拉取后直接剔除，避免聊天模型下拉被撑爆。
 * 视觉理解模型（vl / omni / vision）属于对话模型，保留。
 */
const NON_CHAT_KEYWORDS = [
  'asr',
  'tts',
  's2s',
  'speech',
  'audio',
  'voice',
  'realtime',
  'livetranslate',
  'embedding',
  'embed',
  'rerank',
  'image',
  'img',
  'video',
  'ocr',
]

/** 机器翻译模型（qwen-mt-uni、qwen-mt-plus）用边界匹配，避免误伤普通模型名 */
const TRANSLATION_PATTERN = /(^|[-_/])mt([-_]|$)/

/**
 * 该模型能否走聊天接口：按 id 关键词判断，认不出的一律保留（宁可多留，不可误删）。
 * 只在「一键获取模型」拉取时使用，已写入配置的模型不会被改动。
 */
export const isChatModel = (id: string): boolean => {
  const lower = id.toLowerCase()
  if (TRANSLATION_PATTERN.test(lower)) {
    return false
  }
  return !NON_CHAT_KEYWORDS.some((keyword) => lower.includes(keyword))
}

/** 拉取到的模型：只有 id；模型归属由「当前厂商」决定，不再按厂商分组 */
export type FetchedModel = { id: string }

export interface ModelConfig {
  id: string
  label: string
  /**
   * 是否支持图片与 PDF 输入；缺省表示未知（按支持处理）。
   * 明确设为 false 时，内联图片/PDF 会在发送前被拦截并提示。
   */
  vision?: boolean
  /**
   * 是否支持 DeepSeek 服务端工具（联网搜索 / 阅读链接）与标题生成；缺省按支持处理。
   * 明确设为 false 时请求体不再带 tools 与 title，否则接口会直接报错。
   */
  serverTools?: boolean
}

export interface ProviderConfig {
  id: string
  label: string
  apiOrigin: string
  defaultModel: string
  enabled: boolean
  /** 可选模型；聊天框的模型选择器据此渲染 */
  models: ModelConfig[]
  /** 认证头：x-api-key、Bearer，或两者都发以提高兼容性 */
  auth: 'x-api-key' | 'bearer' | 'both'
  /** effort 参数所在字段：多数厂商是 output_config.effort，GLM 是顶层 reasoning_effort */
  effortField: 'output_config' | 'reasoning_effort'
  /** 统一档位到该厂商实际取值的映射；缺失档位向上取整 */
  effortMap: Record<Effort, string>
  /** max_tokens；Qwen 与 Kimi 必填，其余厂商给出安全上限 */
  maxTokens: number
  /** 是否提供 POST {apiOrigin}/anthropic/v1/files 附件上传 */
  files: boolean
  /** 是否支持 thinking.type 开关；强制思考的模型传 disabled 会返回 400 */
  thinkingToggle: boolean
  /** 是否支持 DeepSeek 扩展字段（safety_check / title / latest_reminder / deepseek_* 服务端工具） */
  deepseekExtensions: boolean
  /**
   * 官方模型列表端点的完整 URL；「一键获取模型」据此拉取。
   * null 表示该厂商不提供模型发现接口，只能使用预置列表。
   */
  modelsUrl: string | null
  /**
   * 改走 OpenAI 兼容的 /chat/completions，且由浏览器直连（不经 Rust 侧）。
   * 用于「Anthropic 兼容端点不放行浏览器跨域、但 chat completions 放行」的厂商。
   * 设置后该厂商不再使用 Anthropic 兼容端点。
   */
  openai?: {
    /** 不含 /chat/completions 的 base */
    base: string
    /** 统一档位映射到 thinking_budget；关闭思考时不下发 */
    thinkingBudget: Record<Effort, number>
  }
}

export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash' },
      // 接口明确返回：该模型不支持服务端工具与标题生成，需改用 deepseek-flash
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', serverTools: false },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,
    thinkingToggle: true,
    deepseekExtensions: true,
    modelsUrl: 'https://api.deepseek.com/models',
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    apiOrigin: 'https://api.minimax.cn',
    defaultModel: 'MiniMax-M4',
    enabled: true,
    models: [
      { id: 'MiniMax-M4', label: 'MiniMax M4' },
      { id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash' },
      { id: 'MiniMax-M3', label: 'MiniMax M3' },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
    maxTokens: 131072,
    files: false,
    // M4 / M3.1-Flash 强制思考，传 disabled 会返回 400
    thinkingToggle: false,
    deepseekExtensions: false,
    modelsUrl: 'https://api.minimax.cn/v1/models',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    apiOrigin: 'https://api.moonshot.cn',
    defaultModel: 'kimi-k3.1-pro',
    enabled: true,
    models: [
      { id: 'kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
      { id: 'kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro 高速' },
      { id: 'kimi-k3', label: 'Kimi K3' },
    ],
    auth: 'bearer',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 131072,
    files: false,
    // K3 系列始终思考，不支持 thinking 参数
    thinkingToggle: false,
    deepseekExtensions: false,
    modelsUrl: 'https://api.moonshot.cn/v1/models',
  },
  {
    id: 'qwen',
    label: 'Qwen',
    apiOrigin: 'https://dashscope.aliyuncs.com/apps',
    defaultModel: 'qwen4-max',
    enabled: true,
    models: [
      { id: 'qwen4-max', label: 'Qwen4 Max' },
      { id: 'qwen3.8-max', label: 'Qwen3.8 Max' },
      { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash' },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'xhigh' },
    maxTokens: 32768,
    files: false,
    thinkingToggle: true,
    deepseekExtensions: false,
    modelsUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
    // Anthropic 兼容端点 /apps/anthropic 预检直接 403，不放行浏览器；
    // OpenAI 兼容的 chat completions 返回 access-control-allow-origin: *，可直连
    openai: {
      base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      thinkingBudget: { low: 1024, medium: 4096, high: 8192, max: 16384 },
    },
  },
  {
    id: 'glm',
    label: 'GLM',
    apiOrigin: 'https://open.bigmodel.cn/api',
    defaultModel: 'glm-5.4',
    enabled: true,
    models: [
      { id: 'glm-5.4', label: 'GLM 5.4' },
      { id: 'glm-5.3', label: 'GLM 5.3' },
      { id: 'glm-5.2', label: 'GLM 5.2' },
    ],
    auth: 'both',
    effortField: 'reasoning_effort',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 131072,
    files: false,
    // glm-5.4 / 5.3 强制思考，传 disabled 会报错
    thinkingToggle: false,
    deepseekExtensions: false,
    modelsUrl: 'https://open.bigmodel.cn/api/paas/v4/models',
  },
]

export const DEFAULT_PROVIDER_ID = 'deepseek'

/** 当前生效的提供方；id 找不到或被禁用时回退到第一项。 */
export const DEFAULT_PROVIDER: ProviderConfig =
  PROVIDERS.find((provider) => provider.id === DEFAULT_PROVIDER_ID && provider.enabled) ??
  PROVIDERS[0]

export const getProvider = (id: string): ProviderConfig =>
  PROVIDERS.find((provider) => provider.id === id && provider.enabled) ?? DEFAULT_PROVIDER

/**
 * 该模型是否支持 DeepSeek 服务端工具与标题生成。
 * 只有预置表里明确标注 serverTools: false 的模型会被拦下，拉取到的模型按支持处理。
 */
export const modelSupportsServerTools = (providerId: string, modelId: string): boolean =>
  getProvider(providerId).models.find((item) => item.id === modelId)?.serverTools !== false
