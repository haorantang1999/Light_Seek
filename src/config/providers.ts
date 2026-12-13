/**
 * 模型提供方配置：API 地址、模型与协议差异的唯一来源。
 *
 * 新增厂商只需在本文件追加一项（或修改现有项），不需要改动任何聊天组件与流式解析逻辑。
 * 五家厂商均提供 Anthropic Messages API 兼容接口，路径统一为 `{apiOrigin}/anthropic/v1/messages`，
 * 因此 SSE 解析完全复用；差异集中在「请求体字段」与「能力」，由 client.ts 按本配置转换。
 */

/** 统一的思考强度档位；各厂商实际取值见 effortMap */
export type Effort = 'low' | 'medium' | 'high' | 'max'

/** 「全部厂商」分组值；其余分组名来自模型列表响应或 id 前缀 */
export const ALL_MODEL_GROUPS = 'all'

/** 拉取到的模型：id 与所属厂商分组（同一端点常能调到多家模型） */
export type FetchedModel = { id: string; group: string }

/** 响应没有厂商字段时按 id 前缀推断分组 */
const GROUP_PREFIXES: [prefix: string, group: string][] = [
  ['qwen', 'Qwen'],
  ['deepseek', 'DeepSeek'],
  ['kimi', 'Kimi'],
  ['moonshot', 'Kimi'],
  ['glm', 'GLM'],
  ['minimax', 'MiniMax'],
  ['doubao', '豆包'],
  ['seed', '豆包'],
  ['yi-', 'Yi'],
  ['baichuan', '百川'],
  ['ernie', '文心'],
  ['hunyuan', '混元'],
  ['mistral', 'Mistral'],
  ['llama', 'Llama'],
  ['gpt', 'OpenAI'],
  ['claude', 'Anthropic'],
  ['gemini', 'Google'],
]

/**
 * 服务端 owner 字段的规范显示名：大小写不敏感匹配，避免拉取到的分组名与预置分组名不一致。
 * 例如 MiniMax 的 `/v1/models` 返回 `owned_by: "minimax"`，若原样采用，
 * 分组下拉里会同时出现「MiniMax」（预置）与「minimax」（拉取）两个看似相同、实际不同的分组。
 */
const OWNER_LABELS: Record<string, string> = {
  ...Object.fromEntries(GROUP_PREFIXES.map(([, group]) => [group.toLowerCase(), group])),
  moonshot: 'Kimi',
  zhipu: 'GLM',
  alibaba: 'Qwen',
  bytedance: '豆包',
  baidu: '文心',
  tencent: '混元',
  meta: 'Llama',
}

/**
 * 模型所属厂商：**owner 绝对优先**。
 * 服务端只要给了 owner 就一律采用（经 OWNER_LABELS 规范化大小写），不再参考 id 前缀；
 * 只有服务端未提供 owner 时才回退到 id 前缀推断，认不出归到「其他」。
 */
export const inferModelGroup = (id: string, owner?: string): string => {
  const trimmed = owner?.trim()
  if (trimmed) {
    return OWNER_LABELS[trimmed.toLowerCase()] ?? trimmed
  }
  const lower = id.toLowerCase()
  return GROUP_PREFIXES.find(([prefix]) => lower.startsWith(prefix))?.[1] ?? '其他'
}

export interface ModelConfig {
  id: string
  label: string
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
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' },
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
