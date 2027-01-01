/**
 * 模型提供方配置：API 地址、模型与协议差异的唯一来源。
 *
 * 新增厂商只需在本文件追加一项（或修改现有项），不需要改动任何聊天组件与流式解析逻辑。
 * 五家厂商均提供 Anthropic Messages API 兼容接口，路径统一为 `{apiOrigin}/anthropic/v1/messages`，
 * 因此 SSE 解析完全复用；差异集中在「请求体字段」与「能力」，由 client.ts 按本配置转换。
 */

import type {
  Channel,
  Effort,
  ModelSpec,
  SearchMode,
  ThinkingMode,
} from '../types/common.js'

export type { Effort, ModelSpec, ThinkingMode }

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

/** 拉取到的模型；兼容旧版只存 id，同时可选保留元数据（如 OpenCode Go 的 recommendedApi / thinking / inputModalities） */
export type FetchedModel = {
  id: string
  label?: string
  recommendedApi?: 'anthropic' | 'openai' | 'responses' | 'gemini'
  thinking?: ThinkingMode
  thinkingApi?: 'adaptive' | 'budget'
  effortValues?: string[]
  inputModalities?: ModelSpec['inputModalities']
}

export interface ModelConfig {
  id: string
  label: string
  /**
   * 是否支持图片与 PDF 输入；缺省表示未知（按支持处理）。
   * 明确设为 false 时，图片（及未转文本的 PDF）会在发送前被本地拦截并提示。
   */
  vision?: boolean
  /** 明确标注支持的输入模态；缺省时由 vision 与通道推断 */
  inputModalities?: ModelSpec['inputModalities']
  /**
   * 是否支持 DeepSeek 服务端工具（联网搜索 / 阅读链接）与标题生成；缺省按支持处理。
   * 明确设为 false 时请求体不再带 tools 与 title，否则接口会直接报错。
   */
  serverTools?: boolean
  /**
   * 思考模式：toggle 表示可开关，forced 表示模型强制思考、不能传 disabled。
   * 缺省时按提供方配置推断（见 modelThinkingMode）。
   */
  thinking?: 'toggle' | 'forced'
  /** 多协议厂商（如 OpenCode Go）按模型推荐的接口协议 */
  recommendedApi?: 'anthropic' | 'openai' | 'responses' | 'gemini'
  /** 上下文窗口上限（token） */
  context?: number
  /** 输出上限（token） */
  output?: number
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
  /**
   * HTTP 通道：默认有 openai 走 browser，其余走 rust；
   * 显式指定可表达「OpenAI 协议 + Rust 通道」（如 OpenCode Go）。
   */
  channel?: Channel
  /** 是否为实验性 BYOK 接入（UI 展示风险与非官方提示） */
  experimental?: boolean
  /** 模型列表端点是否无需 API Key 即可拉取（如 OpenCode Go 的公开 /v1/models） */
  publicModels?: boolean
  /**
   * 当前通道内置联网搜索的实现方式：
   * - deepseek：DeepSeek 服务端工具（deepseek_web_search）；
   * - qwen：OpenAI 兼容通道的 enable_search 参数；
   * - anthropic：Anthropic Messages API 的 web_search_20250305 服务端工具。
   * 缺省表示当前通道不支持内置联网搜索。
   */
  search?: 'deepseek' | 'qwen' | 'anthropic'
}

// 标准 Chat Completions 只发通用参数，走桌面 HTTP 通道，不启用 Qwen 扩展。
const standardChat = (
  id: string,
  label: string,
  apiOrigin: string,
  models: ModelConfig[]
): ProviderConfig => ({
  id,
  label,
  apiOrigin,
  defaultModel: models[0].id,
  enabled: true,
  models,
  channel: 'rust',
  auth: 'bearer',
  effortField: 'output_config',
  effortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
  maxTokens: 16000,
  files: false,
  thinkingToggle: false,
  deepseekExtensions: false,
  modelsUrl: null,
  openai: {
    base: `${apiOrigin}/v1`,
    thinkingBudget: { low: 0, medium: 0, high: 0, max: 0 },
  },
})

export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash', vision: true },
      // 接口明确返回：该模型为纯文本模型，不支持图片与服务端工具/标题生成
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', vision: false, serverTools: false },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,
    thinkingToggle: true,
    deepseekExtensions: true,
    modelsUrl: 'https://api.deepseek.com/models',
    search: 'deepseek',
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    apiOrigin: 'https://api.minimax.cn',
    defaultModel: 'MiniMax-M4',
    enabled: true,
    models: [
      {
        id: 'MiniMax-M4',
        label: 'MiniMax M4',
        thinking: 'forced',
        vision: true,
        inputModalities: ['text', 'image'],
      },
      {
        id: 'MiniMax-M3.1-Flash',
        label: 'MiniMax M3.1 Flash',
        thinking: 'forced',
        vision: true,
        inputModalities: ['text', 'image'],
      },
      {
        id: 'MiniMax-M3',
        label: 'MiniMax M3',
        vision: true,
        inputModalities: ['text', 'image'],
      },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
    maxTokens: 131072,
    files: false,
    // Anthropic 兼容接口支持 thinking 参数；M4 / M3.1-Flash 强制思考，其余模型可开关
    thinkingToggle: true,
    deepseekExtensions: false,
    modelsUrl: 'https://api.minimax.cn/v1/models',
    search: 'anthropic',
  },
  {
    id: 'kimi',
    label: 'Kimi',
    apiOrigin: 'https://api.moonshot.cn',
    defaultModel: 'kimi-k3.1-pro',
    enabled: true,
    models: [
      {
        id: 'kimi-k3.1-pro',
        label: 'Kimi K3.1 Pro',
        vision: true,
        inputModalities: ['text', 'image'],
      },
      {
        id: 'kimi-k3.1-pro-highspeed',
        label: 'Kimi K3.1 Pro 高速',
        vision: true,
        inputModalities: ['text', 'image'],
      },
      {
        id: 'kimi-k3',
        label: 'Kimi K3',
        vision: true,
        inputModalities: ['text', 'image'],
      },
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
      { id: 'qwen4-max', label: 'Qwen4 Max', vision: true },
      { id: 'qwen3.8-max', label: 'Qwen3.8 Max', vision: true },
      { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash', vision: true },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'xhigh' },
    maxTokens: 32768,
    files: false,
    thinkingToggle: true,
    deepseekExtensions: false,
    modelsUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/models',
    search: 'qwen',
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
      {
        id: 'glm-5.4',
        label: 'GLM 5.4',
        thinking: 'forced',
        vision: true,
        inputModalities: ['text', 'image', 'pdf'],
      },
      { id: 'glm-5.3', label: 'GLM 5.3', thinking: 'forced', vision: false },
      { id: 'glm-5.2', label: 'GLM 5.2', vision: false },
    ],
    auth: 'both',
    effortField: 'reasoning_effort',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 131072,
    files: false,
    // Anthropic 兼容接口支持 thinking 参数；glm-5.4 / 5.3 强制思考，其余模型可开关
    thinkingToggle: true,
    deepseekExtensions: false,
    modelsUrl: 'https://open.bigmodel.cn/api/paas/v4/models',
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go (Beta)',
    apiOrigin: 'https://opencode.ai/inference/go',
    // OpenCode Go 模型目录动态轮换，不硬编码易过期预置；统一从公开 /v1/models 拉取
    defaultModel: '',
    enabled: true,
    experimental: true,
    publicModels: true,
    channel: 'rust',
    models: [],
    auth: 'bearer',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: false,
    thinkingToggle: true,
    deepseekExtensions: false,
    modelsUrl: 'https://opencode.ai/inference/go/v1/models',
  },
  standardChat('cheaper-inference', 'Cheaper Inference', 'https://api.cheaperinference.com', [
    { id: 'claude-haiku-4.5', label: 'Claude Haiku 4.5', context: 200000, vision: false },
    { id: 'gpt-5.4-mini', label: 'GPT-5.4 mini', context: 400000, vision: false },
  ]),
  standardChat('freeai', 'FreeAI', 'https://www.freeai.com/api', [
    { id: 'auto/chat:free', label: 'Auto Chat', context: 128000, vision: false },
    { id: 'auto/coding:free', label: 'Auto Coding', context: 128000, vision: false },
    { id: 'auto/reasoning:free', label: 'Auto Reasoning', context: 128000, vision: false },
  ]),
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

/**
 * Qwen 通道只有 qwen3 及以上模型支持 enable_thinking / thinking_budget；
 * 旧 qwen 与托管第三方模型下发该参数会被服务端拒绝。
 */
export const supportsQwenThinkingControl = (modelId: string): boolean => {
  const match = /^qwen(\d+(?:\.\d+)?)/i.exec(modelId)
  return match !== null && Number(match[1]) >= 3
}

/** Qwen 兼容通道的 enable_search 支持范围（据官方支持的模型表做了保守判断） */
export const supportsQwenSearch = (modelId: string): boolean => {
  const id = modelId.toLowerCase()
  if (id.includes('omni') || id.includes('realtime')) {
    return false
  }
  return id.startsWith('qwen') || (id.includes('deepseek') && /v4(?:\.\d+)?/.test(id))
}

/**
 * 当前模型是否可开关深度思考：
 * toggle 显示开关并下发 thinking；forced 表示模型强制思考，不能传 disabled；
 * none 表示该模型在当前通道不支持思考参数。
 */
export const modelThinkingMode = (
  providerId: string,
  modelId?: string,
  fetched?: FetchedModel
): ThinkingMode => {
  const provider = getProvider(providerId)
  const id = modelId ?? provider.defaultModel
  const model = provider.models.find((item) => item.id === id)
  if (model?.thinking === 'forced') {
    return 'forced'
  }
  if (model?.thinking === 'toggle') {
    return 'toggle'
  }
  if (fetched?.thinking) {
    return fetched.thinking
  }
  if (provider.openai) {
    return supportsQwenThinkingControl(id) ? 'toggle' : 'none'
  }
  return provider.thinkingToggle ? 'toggle' : 'forced'
}

/** 当前模型在当前通道是否支持内置联网搜索 */
export const modelSupportsSearch = (providerId: string, modelId?: string): boolean => {
  const provider = getProvider(providerId)
  const id = modelId ?? provider.defaultModel
  switch (provider.search) {
    case 'deepseek':
      return modelSupportsServerTools(provider.id, id)
    case 'qwen':
      return supportsQwenSearch(id)
    case 'anthropic':
      return true
    default:
      return false
  }
}

/** 将预置 ModelConfig 与可选的拉取元数据合并为统一的 ModelSpec（能力单一真源） */
export const getModelSpec = (
  providerId: string,
  modelId?: string,
  fetched?: FetchedModel
): ModelSpec => {
  const provider = getProvider(providerId)
  const id = modelId ?? provider.defaultModel
  const preset = provider.models.find((item) => item.id === id)
  const recommendedApi =
    preset?.recommendedApi ?? fetched?.recommendedApi ?? (provider.openai ? 'openai' : 'anthropic')
  const searchMode: SearchMode = modelSupportsSearch(provider.id, id)
    ? (provider.search ?? 'none')
    : 'none'
  const inputModalities: ModelSpec['inputModalities'] =
    preset?.inputModalities ??
    (preset?.vision === false
      ? ['text']
      : fetched?.inputModalities ??
        (recommendedApi === 'openai' ? ['text', 'image'] : ['text', 'image', 'pdf']))
  return {
    id,
    label: preset?.label ?? fetched?.label ?? id,
    context: preset?.context ?? 128000,
    output: preset?.output ?? provider.maxTokens,
    inputModalities,
    thinking: preset ? modelThinkingMode(provider.id, id) : (fetched?.thinking ?? modelThinkingMode(provider.id, id)),
    ...(fetched?.thinkingApi ? { thinkingApi: fetched.thinkingApi } : {}),
    ...(fetched?.effortValues ? { effortValues: fetched.effortValues } : {}),
    search: searchMode,
    tools: provider.deepseekExtensions ? modelSupportsServerTools(provider.id, id) : false,
    recommendedApi,
    source: preset ? 'preset' : 'fetched',
  }
}

/** 获取指定提供方全部预置模型的 ModelSpec 列表 */
export const modelSpecsFor = (providerId: string): ModelSpec[] =>
  getProvider(providerId).models.map((item) => getModelSpec(providerId, item.id))
