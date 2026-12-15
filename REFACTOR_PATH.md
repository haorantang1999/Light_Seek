# Light_Seek 三接缝重构路径

> 文档状态：评审稿 v1，2026-12-15。
> 基线：`ef010e3` + 当前未提交的功能改动（以 `git status` 为准；见第 1.4 节）。
> 配套交接文档：[`REFACTOR_HANDOVER.md`](./REFACTOR_HANDOVER.md)；日常开发交接见 [`HANDOVER.md`](./HANDOVER.md)；变更记录见 [`CHANGES.md`](./CHANGES.md)。
> 重构范围：**协议适配 → 内部事件 → 会话编排** 三个接缝；不是全量重写，不改产品“专精聊天、不做 Agent 工作台”的定位。

---

## 0. 结论与决策

### 0.1 一句话

把上游 `deepseek-ai/chat-demo` 架构中混在 `providers.ts` / `client.ts` / `parseEvent.ts` / `store.ts` 里的**厂商差异、外部协议形状、会话运行时职责**拆成三层有序边界：

1. **协议适配层**：谁在说话（provider / model / 通道 / 鉴权 / 请求体 / 流式翻译 / 能力与额度）；
2. **内部事件层**：模型说了什么（文本、思考、搜索、引用、用量、停止、错误），不再伪装成 DeepSeek 专有事件；
3. **会话编排层**：一次对话如何运行（会话运行时、流式消费、重试、标题、蜂群、持久化）。

每层有独立契约、独立验收、可独立回滚；UI 与 IndexedDB 现有数据契约尽量不动。

### 0.2 为什么是现在

| 证据 | 说明 |
| --- | --- |
| 上游原则已实际失效 | `git diff --stat cdf9617 HEAD -- src`：36 个 src 文件变化（含 10 个新增），不再是“只在配置外围加适配” |
| 核心文件膨胀 | 当前 `store.ts` 1505 行、`client.ts` 863 行、`reply.ts` 377 行；`store.ts` 同时管会话缓存、持久化、流式、重试、标题、蜂群、停止 |
| 厂商差异漏进上层 | `ProviderConfig.search`、`ModelConfig.thinking`、`supportsQwenThinkingControl`、`supportsQwenSearch`、`modelThinkingMode`、`modelSupportsSearch` 等模型级规则已开始堆在 `providers.ts`；`client.ts` 中已出现 `provider.search === 'anthropic' / 'qwen'` 分支 |
| 事件仍是 DeepSeek 形状 | 当前未提交改动把 Anthropic 标准 `web_search` / `web_search_tool_result` 规范成内部 `deepseek_web_search` / `kind: 'search'`；短期省事，长期会让每接一家都往 `parseEvent.ts` 加转换 |
| OpenCode Go 的异构性 | Go 订阅包含 30+ 个 chat 模型，`recommended_api`、thinking/effort、模态、上下文、额度各不相同；厂商级 flag 与 ID 正则无法支撑 |
| 新功能都卡在同一处 | 记忆、会话全文搜索、成本/额度、回复保险、引用核验、多模型对比、自定义端点/本地模型，都需要 provider 元数据、中性事件和可拆的会话运行时 |
| 无自动化测试 | 目前只有手工 + CDP harness，`tsc`/`oxlint` 抓不到 TDZ 等运行时问题；越晚拆，回归面越大 |

### 0.3 方案选择

| 方案 | 内容 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A. 保守补丁 | 继续在 `providers.ts` / `client.ts` / `store.ts` 里加分支与特判 | 快、改动小 | 技术债累积；Go/记忆/成本会继续把启发式塞进核心文件；后期不可维护 | 仅适合救火，不推荐作为主线 |
| B. 三接缝重构（本方案） | 先抽适配层，再中性化事件，再拆会话编排；每阶段保留旧 API facade | 风险可控、可回滚；数据与 UI 改动小；一次解决 Go、多厂商、记忆/成本的前置条件 | 需要 3–5 周；需要补测试/基线；需要冻结新功能 | **推荐** |
| C. 全量重写 | 重做 UI + store + 存储 + 协议 | 架构最干净 | 8–12 周以上；数据迁移、回归、验证成本高；无测试体系下不可控 | 仅在决定重置产品/数据模型时考虑 |

### 0.4 目标与非目标

**目标**

- 厂商/模型差异只存在于适配层与模型元数据中，`store.ts` / `reply.ts` / UI 不再出现 provider 特判；
- 内部事件与块不再以 DeepSeek 命名/结构为中心，支持搜索、引用、思考、用量、错误、停止等统一语义；
- `store.ts` 拆为可测试的会话运行时、流式执行器、持久化、蜂群、标题服务，并保留现有 `useChatStore` 对外 API；
- 数据兼容：既有 localStorage、IndexedDB、历史 ZIP 可读；新字段可叠加、可迁移、可回滚；
- 接入 OpenCode Go（BYOK 实验性）与 OpenCode Console 按量（推荐正式路线）时，不需要改 UI/事件消费；
- 后续记忆、会话搜索、成本面板、回复保险、引用核验有明确落点。

**非目标（本重构不做）**

- 不做全量 UI 重设计、不换技术栈（仍 React + zustand + rspack + Tauri）；
- 不改变“专精聊天”的产品定位，不引入 Agent 工作台、任务看板、工具编排、自动改本地文件；
- 不把 OpenCode Go 做成内置/共享额度、不代充、不代理、不逆向；不做 CLI/SDK agent 桥接；
- 不先做云账号/云同步、团队/企业 SSO/审计、插件市场、图像/视频/3D/PPT 工作室；
- 不重构 Markdown/KaTeX/Mermaid 渲染器、主题系统、Tauri 窗口与打包；Rust 只做必要扩展；
- 不强行一次改完 `api/types.ts`（上游协议类型）——它可作为 Anthropic 适配器的内部类型保留。

---

## 1. 现状基线

### 1.1 当前请求链路

```
ChatInput / Welcome
   └─ store.sendMessage / regenerateReply / continueReply / retryUpload / sendMessage(roster)
        └─ streamReply / runSwarm
             ├─ prepareRequest（草稿、附件、Files API / 内联、latestReminder）
             ├─ reply.toRequestMessages（历史上下文组装）
             ├─ client.streamMessage(apiKey, body, signal, providerId?)
             │    ├─ 无 openai 通道 → POST {apiOrigin}/anthropic/v1/messages → SSE → parseEvent
             │    └─ 有 openai 通道 → POST {openai.base}/chat/completions → streamOpenAI 翻译成 Anthropic 事件
             ├─ reply.applyEvent → 累积 ReplyBlock / usage / thinking
             └─ persist / updateReply / settleReply
```

- 通道选择：`client.ts` 的 `fetchFor()` 只看 `provider.openai`：有则浏览器直连 `webFetch`，否则 Rust 侧 `rustFetch`。
- 错误：`ApiError` 五种 `kind` + 统一错误体解析 + 文案映射。
- 模型能力：`providers.ts` 的 `ModelConfig.vision/serverTools/thinking`、`ProviderConfig.files/search/thinkingToggle/openai`，以及 `modelThinkingMode()` / `modelSupportsSearch()` 等函数；部分能力仍由 ID 正则推断。
- 持久化：`store.ts` 直接调用 `db.ts`；`db.ts` 的 IndexedDB 名 `chat-demo`，当前 `DB_VERSION = 11`；`sessions`、`sessionSummaries`、`files` 三个正式 store + 两个导入暂存 store。
- 导入导出：历史 ZIP 的 `EXPORT_FORMAT_VERSION = 3`；Markdown 单条/分支/整会话导出。
- 附件：`attachments.ts` + `drafts.ts` + `reply.ts`；DeepSeek 走 Files API，其余内联。
- 蜂群：`store.ts` 的 `runSwarm` + `swarm.ts` + `swarmState.ts` + 两个组件；成员只收当前 prompt，结果不落库。

### 1.2 三个接缝的现状

| 接缝 | 主要文件 | 现状问题 | 目标 |
| --- | --- | --- | --- |
| **协议适配** | `src/config/providers.ts`、`src/services/api/client.ts` | 配置与执行耦合；厂商特判散落在 `toWireBody`、`toOpenAI*`、`completeOnce`、`verifyApiKey`、`fetchModels`；无自定义头/UA/session 上下文；无模型级元数据；Quota/Cost 未建模 | Registry + `ProviderAdapter` + `ModelSpec`；所有厂商走同一契约；`client.ts` 保留薄 facade |
| **内部事件** | `src/services/api/types.ts`、`parseEvent.ts`、`src/services/chat/types.ts`、`reply.ts` | 内部块是 `deepseek_web_search` / `server_tool_use` / `web_search_tool_result` 形状；`parseEvent` 把别家搜索伪装成 DeepSeek 块；搜索/引用/阅读/用量语义与 DeepSeek 专有字段耦合；`SYSTEM_PROMPT` 对所有厂商都写 DeepSeek | 中性 `ChatEvent` + 中性 `ReplyBlock`；旧仓库块在读取时归一化；DeepSeek 扩展只在 DeepSeek adapter |
| **会话编排** | `src/services/chat/store.ts` | 1505 行；状态/缓存/落盘/流式/重试/标题/蜂群/文件补传耦合；无法单测；改一处容易影响会话切换、停止、蜂群隔离；Go 的 session 上下文无统一注入点 | 拆 `sessionRuntime` / `streamRunner` / `sessionPersistence` / `swarmRunner` / `titleService`；`store.ts` 作为兼容 facade；会话级 `RequestContext` 统一注入 |

### 1.3 具体债务与证据（当前代码）

1. **厂商能力规则膨胀**
   - `ModelConfig.thinking` + `modelThinkingMode()`、`ProviderConfig.search` + `modelSupportsSearch()`、`supportsQwenThinkingControl()`、`supportsQwenSearch()` 已经出现在 `providers.ts`；
   - `client.ts` 的 `toWireBody` / `toOpenAIBody` 中按 `provider.search`、`provider.openai`、模型 ID 分支；
   - 接 Go 时还会多出：UA、`x-opencode-session`、`/v1/usage`、`recommended_api`、按模型 effort/thinking/模态、Decision/Embedding 过滤等。继续用厂商级 flag + 正则无法支撑。
2. **DeepSeek 形状的泄漏**
   - `AssistantMessage` 的 `blocks` 包含 `server_tool_use` / `web_search_tool_result` / `web_fetch_tool_result`，名称与 `kind` 来自 DeepSeek 协议；`reply.toAssistantParam`、`view.ts`、搜索相关组件都按这套结构消费；
   - 当前未提交改动在 `parseEvent.ts` 中把 Anthropic `web_search` 映射为 `deepseek_web_search`，并补 `kind: 'search'`；这是“协议泛化”被塞进消息模型的典型症状；
   - `SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'`（`store.ts:62`）仍用于所有提供方；非 DeepSeek 的自动标题、语音、搜索、朗读、充值链接都仍带 DeepSeek 假设。
3. **存储与导出契约重**
   - localStorage 键名是 `chat-demo:*`；IndexedDB 名为 `chat-demo`，版本 11；ZIP 格式 v3；分支用 `parentId` / `selectedChildId` / `rootMessageId` 表示消息树；
   - `SessionSummary` 仅有 `id/title/createdAt/updatedAt`，侧栏只按时间分组；`pinned` 在归档中恒为 `false`；
   - 导入为暂存后整体替换（`replaceHistory`），不是合并；
   - `db.ts` 的 upgrade 当前只创建 store/index，不做旧消息迁移——任何 schema 变化必须显式设计迁移，不能假设自动升级。
4. **没有测试框架**
   - `tsc` / `oxlint` / `rspack build` 是静态检查，不能替代运行时验证；
   - 目前只有临时 CDP harness 与手工验证；重构需要至少补“适配器请求体/事件翻译”和“reply/分支纯函数”的基线测试。
5. **并发/状态边界复杂**
   - 每会话一个 `AbortController`；`streaming` 按会话隔离；`streamFlushes` 按会话刷新；`titleRequests` 控制自动标题；`pendingFiles` / `unsavedSessions` / `deletingSessions` / `sessionLoads` 等生命周期状态；这些必须在拆分时显式建模并回归。
6. **产品一致性欠账**（重构不应扩大）
   - `store.ts` 的 system prompt、自动标题、搜索/语音/朗读、充值链接仍与 DeepSeek 绑定；Go 接入后这些问题会从“国产模型的小瑕疵”变成“所有 Go 模型都缺能力”。修复其中与重构强相关的部分（system prompt、标题、搜索事件、`effort` 记录）应纳入 Phase 2/3。

### 1.4 当前未提交的功能改动（基线快照）

截至 2026-12-15 本文生成时，工作区已有 15 个文件的未提交改动（非本重构文档引入；另有本重构新增的 `REFACTOR_PATH.md`、`REFACTOR_HANDOVER.md` 与 `DOCS.md` 索引更新），主要是：

| 文件 | 改动要点 |
| --- | --- |
| `src/config/providers.ts` | 新增 `ModelConfig.thinking`、`ProviderConfig.search`、`modelThinkingMode`、`modelSupportsSearch`、`supportsQwenThinkingControl`、`supportsQwenSearch`；MiniMax/GLM 部分模型标 `forced` |
| `src/services/api/types.ts` | `CreateMessageRequest.search?`；`StopReason` 增加 `pause_turn` |
| `src/services/api/client.ts` | 按模型切思考参数；MiniMax Anthropic `web_search_20250305`；Qwen `enable_search`；`supportsQwen*` 迁移 |
| `src/services/api/parseEvent.ts` | 把 Anthropic `web_search` / `web_search_tool_result` 规范成内部搜索块；接受 `pause_turn` |
| `src/services/chat/store.ts` | `createReply` 记录实际思考/搜索；`search` 透传；蜂群成员 `search: false` |
| `src/components/chatInput/ChatInput.tsx` + CSS | 按模型显示思考开关（可开关/强制/无）与搜索按钮 |
| `src/components/base/Menu.tsx`、`anchored.ts`、`SessionItem.*` | 菜单锚点不可见时的定位修复、菜单打开时保持按钮显示 |
| `src/i18n/zh.ts`、`en.ts` | `forcedThinkingTooltip` |
| `CHANGES.md`、`HANDOVER.md` | 记录上述改动 |

**处理原则**：这些改动是 Phase 1 的第一批迁移素材，不要回滚；但开始重构前应先单独提交（或由负责人确认提交策略），否则重构 diff 无法与新功能 diff 区分。提交时按仓库约定排除 `.workbuddy/`：

```powershell
git add -A -- ':!.workbuddy'
git commit -m "feat: 模型级思考/搜索能力与菜单定位修复"
```

### 1.5 不可破坏的契约

**数据层**

- localStorage 的 `chat-demo` 前缀键名不可改；新增键沿用该前缀；旧格式（单 key、带 `group` 的模型数组等）继续可读。
- IndexedDB 名 `chat-demo`、既有 store/keyPath、`DB_VERSION` 的递增规则；`sessions`/`sessionSummaries`/`files` + 暂存 store 的事务语义。
- 历史 ZIP 的旧版本可读；`EXPORT_FORMAT_VERSION` 升级时提供旧版读取；会话/消息/附件字段向后兼容。
- 分支树不变量：`rootMessageId`、`parentId`、`selectedChildId`、`appendBranch` / `selectVersion` / `getVisibleMessages` 语义。

**行为层**

- `useChatStore` 及现有导出：`initChat`、`newChat`、`selectSession`、`renameSession`、`removeSession`、`stopReply`、`sendMessage`、`regenerateReply`、`editMessage`、`selectMessageVersion`、`continueReply`、`retryUpload`、`replaceHistory`、`retrySaveSessions`、`bindChatPersistence`。
- 每个会话同时只有一个生成流；停止/失败/断流后的 `status` 与 `stopReason` 语义；`message_delta` 后缺 `message_stop` 的收尾规则；`file_id` 失效补传重试（最多 2 次 + 退避）。
- 回复归属：`AssistantMessage.providerId` 决定 Key/端点/附件路径；续写/重生成/重传不能把别家模型 ID 发给当前厂商。
- 蜂群：成员只收当前 prompt、无上下文、成员不写会话；按会话隔离卡片与弹窗；失败/停止保留卡片；汇总成功才关闭面板。
- 隐私边界：`x-opencode-session`、自定义 UA、User-Agent、Key 只发送给目标厂商；不得泄漏给其他厂商或出现在日志/导出中。
- 构建/验证：`tsc`、`oxlint`、`rspack build`、CDP mock、真实 WebView2 调试、打包验证；详细命令见 `HANDOVER.md` 第六节。

---

## 2. 目标架构

### 2.1 分层图

```
┌────────────────────────────── UI 层（增量改造，不重写） ─────────────────────────────┐
│ ChatInput / MessageList / AssistantMessage / SearchPanel / Sider / Settings / 新面板   │
└───────────────────────────────▲──────────────────────────────────────────────────────┘
                                │ 仍通过 useChatStore + 既有导出函数（facade）
┌────────────────────────────── 会话编排层（Phase 3） ──────────────────────────────────┐
│ sessionStore(facade)  streamRunner  sessionPersistence  swarmRunner  titleService      │
│ 职责：会话生命周期/缓存/并发/中断/重试/落盘/标题/蜂群隔离；不感知任何厂商协议        │
└───────────────────────────────▲──────────────────────────────────────────────────────┘
                                │ ChatRequest / ChatEvent / ReplyBlock / Usage / RequestContext
┌────────────────────────────── 内部事件层（Phase 2） ──────────────────────────────────┐
│ ChatEvent（start/text/thinking/search/citation/usage/stop/error）                       │
│ ReplyBlock（中性块）+ legacy 块归一化 + view model                                       │
└───────────────────────────────▲──────────────────────────────────────────────────────┘
                                │
┌────────────────────────────── 协议适配层（Phase 1） ──────────────────────────────────┐
│ ProviderRegistry + ProviderAdapter + ModelSpec                                        │
│  ├ anthropic-adapter（DeepSeek / MiniMax / Kimi / GLM 等 Anthropic 兼容）              │
│  ├ openai-compatible-adapter（Qwen 等；可选 OpenRouter/Ollama）                        │
│  ├ opencode-go-adapter（BYOK 实验性；Anthropic 或 OpenAI 路由 + session/UA）           │
│  └ opencode-console-adapter（按量；可选，推荐正式接入）                                 │
└───────────────────────────────▲──────────────────────────────────────────────────────┘
                                │ HTTP（Rust/tauri-plugin-http 或浏览器直连）
                    各厂商 API / OpenCode Go / OpenCode Console
```

> 分期说明：Phase 1 允许 adapter 暂时仍产出当前的 Anthropic 形状事件（以便 `store.ts`/`reply.ts` 零改动）；Phase 2 再把内部事件中性化。不要在 Phase 1 同时重写 UI 与事件消费。

### 2.2 核心契约

#### 2.2.1 `ModelSpec`：模型能力单一来源

```ts
export type Effort = 'low' | 'medium' | 'high' | 'max'

export type ModelSpec = {
  id: string
  label: string
  context: number
  output: number
  /** 输入模态；用于附件/图片/PDF 的前置拦截与 UI 能力提示 */
  inputModalities: Array<'text' | 'image' | 'pdf' | 'audio' | 'video' | 'file'>
  /** 思考是否可关；none 表示当前通道不支持该参数 */
  thinking: 'toggle' | 'forced' | 'none'
  /** 支持的 effort 档位；缺省按 provider 默认映射 */
  effortSupport?: Effort[]
  /** 联网搜索实现；none 表示不支持内置搜索 */
  search: 'deepseek' | 'qwen' | 'anthropic' | 'native' | 'none'
  /** 是否支持服务端工具/函数调用 */
  tools: boolean
  /** 单价/额度展示用；缺失时走 provider 默认或“未提供” */
  price?: {
    input: number
    output: number
    cacheRead?: number
    currency: 'USD' | 'CNY'
  }
  quota?: {
    /** 例如 Go 的 monthly_usage 金额；单位按 provider 定义 */
    monthly?: number
    unit?: 'USD' | 'tokens' | 'percent'
  }
  source: 'preset' | 'fetched'
}
```

- 静态预置模型放配置；`一键获取模型` 返回的元数据（`type`、`modalities`、`limit`、`capabilities`、`go`、`price`）合并进 `ModelSpec`。
- `FetchedModel` 从“只有 id”升级为可选元数据对象；读取旧 `chat-demo:fetched-models`（字符串数组/`{id}` 对象）继续兼容。
- `isChatModel()` 保留为兜底；若模型列表带 `type`，优先按 `type === 'chat'` 过滤，排除 `decision`、`embedding`。

#### 2.2.2 `ProviderAdapter`

```ts
export type RequestContext = {
  providerId: string
  modelId: string
  apiKey: string
  /** 会话级稳定 ID；由会话运行时/调用方提供，只有声明需要 session 的 adapter 才发送 */
  sessionId: string
  userAgent: string
  appVersion: string
}

export interface ProviderAdapter {
  id: string
  label: string
  /** Rust 侧（tauri-plugin-http）或浏览器直连；Go 必须 Rust */
  channel: 'rust' | 'browser'
  auth: 'x-api-key' | 'bearer' | 'both'
  models: ModelSpec[]
  listModels?(ctx: { apiKey?: string }): Promise<ModelSpec[]>
  verify(ctx: RequestContext): Promise<void>
  stream(
    ctx: RequestContext,
    req: ChatRequest,
    signal: AbortSignal
  ): AsyncIterable<ChatEvent>  // Phase 1 可先返回当前 MessageStreamEvent
  completeOnce?(
    ctx: RequestContext,
    req: CompleteRequest,
    signal: AbortSignal
  ): Promise<CompleteResult>
  readUsage?(ctx: RequestContext): Promise<UsageSnapshot>
  buildHeaders?(ctx: RequestContext): Record<string, string>
}
```

要点：

- **通道选择内聚到 adapter**：不再由 `provider.openai` 单一字段决定；Go 需要 `channel: 'rust'`，同时允许 OpenAI 协议，所以必须能表达“OpenAI 协议 + Rust 通道”。
- **自定义头统一由 adapter 注入**：`x-opencode-session`、`User-Agent`、`anthropic-version` 等只在该 adapter 内出现；其他 adapter 不会看到 session。
- **请求/响应契约按家族**：`ChatRequest` 保留 `model/system/messages/thinking/effort/search/tools` 等中性字段；Anthropic adapter 映射到 `output_config` / `thinking` / `web_search_20250305`；OpenAI adapter 映射到 `enable_thinking` / `reasoning_effort` / `enable_search` 等。
- **`completeOnce` 的用途**：标题生成、提示词增强、蜂群汇总、可能的总结压缩；必须可通过 `RequestContext` 传入 session/用途，且不携带会话历史（除非调用方明确传入）。
- **错误**：adapter 抛出的仍是 `ApiError`（或统一 `ProviderError` 后映射到 `ApiError`）；错误映射集中处理，UI 只展示本地化文案。

#### 2.2.3 中性事件 `ChatEvent`

Phase 2 引入；核心事件（可按实现增量扩展）：

```ts
export type ChatEvent =
  | { type: 'start'; id: string; model: string }
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string; signature?: string }
  | { type: 'search_use'; id: string; query?: string; queries: string[] }
  | { type: 'search_result'; toolUseId: string; results: SearchResult[]; error?: string }
  | { type: 'citation'; url: string; title: string | null; citedText: string }
  | { type: 'fetch_result'; toolUseId: string; url: string; title?: string | null; content?: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'stop'; reason: StopReason; details?: StopDetails }
  | { type: 'error'; error: ApiError }
```

- 旧 `MessageStreamEvent`（Anthropic 形状）在 Phase 2 以 `legacyEventToChatEvent()` / `chatEventToLegacyEvent()` 双读/双写过渡；`reply.applyEvent` 先兼容两套，确认无回归后再删旧路径。
- 搜索、引用、阅读链接用**中性块**（如 `{ type: 'search_use' }` / `{ type: 'search_result' }` / `{ type: 'fetch_result' }`），不再要求 `name: 'deepseek_web_search'`。DeepSeek 专有扩展字段只存在于其 adapter 和 `ProviderConfig.extensions` 中。
- 持久化兼容：旧 `web_search_tool_result` / `server_tool_use` 块读取时归一化；新块写入前要确认导出/导入 schema 兼容；不要强制迁移所有历史会话，除非有版本化迁移。
- `StopReason` 需要覆盖 `end_turn / max_tokens / tool_use / refusal / pause_turn` 等中立原因；UI 对未知 stop reason 安全降级。

#### 2.2.4 会话运行时与 `RequestContext`

```ts
export type SessionRuntime = {
  start(): Promise<void>
  dispose(): void
  send(sessionId: string, request: SendRequest): Promise<void>
  stop(sessionId: string): void
  regenerate(...): Promise<void>
  continue(...): Promise<void>
  retryUpload(...): Promise<void>
}
```

- **session ID 规则**：
  - 普通对话 / 重生成 / 续写 / 文件补传：`session.id`；
  - 自动标题：同会话 `session.id`（在同一会话内稳定）；
  - 提示词增强：一次性上下文，可 `enhance:<sessionId>` 或随机，不共享主会话缓存；
  - 蜂群成员：每个成员 `swarm:<sessionId>:<memberIndex>`；主导汇总 `swarm:<sessionId>:manager`；
  - 密钥校验 / 模型列表：若 adapter 不需要 session 则不发送；若必须发送（如 verify 用聊天端点），用随机 `verify:<uuid>`；
  - **只向声明需要 session 的 adapter 发送**；禁止写入日志/导出；切换厂商时不得复用旧 session。
- **请求归属**：`AssistantMessage.providerId` / `model` / `effort` / `search` / `thinking` 随消息保存；续写/重生成使用消息自己的 provider/model/effort，不用“当前选中”覆盖（除用户显式重选）。
- **流式写入**：保持“按会话一个 controller、按动画帧刷新内存、完成/失败/停止后落盘”的现有语义；Phase 3 拆出 runner 后用测试固定该顺序；不要在 Phase 1/2 改变刷新策略。
- **标题**：DeepSeek 可继续用服务端 `title`；其他 provider 用 `completeOnce` 独立生成（隔离上下文），标题生成失败不能阻塞回复或把会话卡在无标题；手动重命名要继续取消自动标题写入。

### 2.3 目标目录建议

```
src/
├── config/
│   ├── providers.ts            # 兼容入口：PROVIDERS / getProvider / 能力查询（逐步变薄）
│   ├── models.ts               # 预置 ModelSpec（或按 provider 拆分）
│   └── providers/
│       ├── deepseek.ts
│       ├── minimax.ts
│       ├── kimi.ts
│       ├── qwen.ts
│       ├── glm.ts
│       └── opencode.ts         # Go / Console（按产品决策启用）
├── services/
│   ├── api/
│   │   ├── adapters/
│   │   │   ├── types.ts        # ProviderAdapter / RequestContext / ChatRequest / ChatEvent
│   │   │   ├── anthropic.ts
│   │   │   ├── openai-compatible.ts
│   │   │   ├── opencode-go.ts
│   │   │   └── index.ts        # registry + 旧导出 facade
│   │   ├── events.ts           # ChatEvent 与 legacy 映射
│   │   ├── types.ts            # 上游 Anthropic 类型（保留；作为 Anthropic adapter 内部类型）
│   │   ├── parseEvent.ts       # Anthropic 解析器（逐步只服务于 Anthropic adapter）
│   │   ├── sse.ts              # 保留
│   │   └── errors.ts           # 保留 + 扩展错误映射
│   └── chat/
│       ├── runtime/
│       │   ├── sessionRuntime.ts
│       │   ├── streamRunner.ts
│       │   ├── sessionPersistence.ts
│       │   ├── swarmRunner.ts
│       │   └── titleService.ts
│       ├── store.ts            # 兼容 facade：导出不变，内部委托 runtime
│       ├── reply.ts            # 事件合并/上下文组装（消费中性事件）
│       ├── types.ts            # Session/Message/ReplyBlock（增量扩展）
│       ├── db.ts               # 低层 IndexedDB（只做增量）
│       └── ...
└── ...
```

> 目录名可调整；关键不是路径，而是**依赖方向**：`UI → store facade → runtime → events → adapters`，反向依赖禁止。

---

## 3. 重构路径（按顺序）

### Phase 0：基线与冻结（0.5–1 人日）

**目标**：让重构可比较、可回滚、可验证。

- [ ] 由负责人提交/暂存当前未提交的功能改动（或明确保留在独立分支）；记录 `HEAD`。
- [ ] 备份一份当前用户数据（`Settings → 导出历史`）；准备至少一个旧版归档样本用于导入回归。
- [ ] 用现有 CDP mock 方法录基线：普通聊天、思考/搜索、附件、分支/重生成/续写、蜂群、停止、错误、导出/导入、会话切换、标题。
- [ ] 建立“重构前必过”清单（见第 6 节），并明确哪些行为属于 bug、哪些是必须保留的现状。
- [ ] 约定分支与提交：`refactor/01-adapter`、`refactor/02-events`、`refactor/03-runtime`，每阶段可独立评审。
- [ ] 声明冻结：重构期间不合并新功能 PR（除修 bug），避免 diff 交叉；当前 Go/搜索/记忆需求排入 Phase 1/4。

**退出条件**：基线提交可构建、CDP 基线全部通过、旧数据样本已保存、重构范围/负责人/排期确认。

### Phase 1：协议适配层（4–6 人日）

**目标**：所有厂商（含 Go 实验性）通过统一 adapter 契约；UI 与 store 行为不变；`client.ts` 只保留 facade。

**步骤**

1. **定义契约**：新建 `services/api/adapters/types.ts`，落 `ModelSpec`、`RequestContext`、`ChatRequest`、`ProviderAdapter`、`UsageSnapshot`；决定 `ChatEvent` 的最终形状（Phase 2 前可先用现有 `MessageStreamEvent`）。
2. **搬 Anthropic 适配器**：
   - 从 `client.ts` 抽出 `anthropicBase`、`authHeaders`、`toWireBody`、Anthropic 分支的 `streamMessage` / `completeOnce` / `verifyApiKey` / `fetchModels`；
   - 把 DeepSeek 扩展（`safety_check`、`title`、`latest_reminder`、`deepseek_*` 工具）收进 DeepSeek 的扩展配置；`toWireBody` 不再写死 `deepseekExtensions` 以外的厂商分支；
   - 迁移 `modelThinkingMode` / `supportsQwen*` 等下放到对应 adapter 或 `ModelSpec`。
3. **搬 OpenAI 兼容适配器**：
   - 从 `client.ts` 抽出 `toOpenAIMessages`、`toOpenAI*`、`streamOpenAI`；
   - 支持 `channel: 'rust'`（Go 必需）与 `channel: 'browser'`（Qwen 现有行为）；
   - 迁移 Qwen 思考/搜索参数到模型元数据/适配器；
   - 明确 PDF/`file_id` 的降级策略并输出统一错误/提示。
4. **抽 Registry 与 facade**：
   - `providers.ts` 保留 `PROVIDERS`、`getProvider`、`DEFAULT_PROVIDER`、`isChatModel`、`modelSupportsServerTools`、`modelThinkingMode`、`modelSupportsSearch` 等兼容导出（由 registry 生成）；
   - `client.ts` 保留 `streamMessage`、`completeOnce`、`fetchModels`、`verifyApiKey`、`uploadFile`、`deleteFile`、`request`、`API_ORIGIN`、`ApiError` 等导出，但内部委托 adapter；
   - 保证 `store.ts`、`settings.ts`、`speech.ts`、`errors.ts` 的 import 路径/签名不破。
5. **加入请求上下文/自定义头**：
   - `streamMessage` / `completeOnce` 增加可选 `RequestContext`（或由调用方传 `sessionId` / `purpose`）；
   - adapter 决定是否发送 `x-opencode-session`、`User-Agent`；其他厂商不发送；
   - `verifyApiKey` 不发会话 header（或使用一次性 `verify:<uuid>`）；`fetchModels` 先确认是否需要 session（Go 模型端点无需 key/session；其他厂商按现状）。
6. **接入 OpenCode Go（实验性 BYOK）**：
   - 配置：`id: 'opencode-go'`，`apiOrigin: 'https://opencode.ai/inference/go'`，`modelsUrl: 'https://opencode.ai/inference/go/v1/models'`，`auth: 'bearer'`，`channel: 'rust'`，`files: false`，`deepseekExtensions: false`；
   - 首选 Anthropic Messages 路由（`/anthropic/v1/messages`）复用现有事件解析；或按 `recommended_api` 分派到 OpenAI/Anthropic 路由（推荐后续实现）；
   - 头部：`User-Agent: LightSeek/<version>`、`x-opencode-session: <stable session id>`；`tauri-plugin-http` 是否允许自定义 UA 必须实测，否则加最小 Rust command；
   - 模型列表按 `type === 'chat'` 过滤，排除 `decision`/`embedding`、免费/贡献者模型；保留 `go.monthly_usage`、`go.training/zdr`、`modalities` 等元数据；
   - `usage.opencode.allowance`、`/v1/usage` 可入 `UsageSnapshot`；错误映射 `MissingSessionID`、`EntitlementError`、免费模型 403、额度 429 等；
   - UI 明示实验性、BYOK、非官方支持、可能限流/停权；不内置额度、不共享 key、不代充、不代理；默认不设为默认 provider。
7. **OpenCode Console 按量（可选，建议同期做）**：
   - 如果产品决定正式支持，新增 `opencode-console`：`apiOrigin: 'https://opencode.ai/inference'`，`modelsUrl: 'https://opencode.ai/inference/v1/models'`；付费模型可供其他客户端使用，不需要 Go 的 `x-opencode-session` 强制要求；免费模型仍 403；
   - 与 Go 共享 adapter 实现，仅 base/session 策略不同。
8. **Rust/Tauri**：
   - `src-tauri/capabilities/default.json` 增加 `https://opencode.ai/*`（或最小精确路径）；不改系统代理逻辑；
   - 验证 `tauri-plugin-http` 自定义 UA；若不行，新增最小 command 封装请求（仅 Go 需要时）；
   - 构建与干净机器验证。

**验收**

- 现有五家厂商在 mock 与真实 key 下行为不回退；当前未提交的“模型级思考/搜索、MiniMax web_search、Qwen enable_search、pause_turn”作为回归项保留；
- 请求体/响应事件与重构前基线逐项对照通过（尤其 Qwen 思考、MiniMax 搜索、GLM 强制思考、DeepSeek tools）；
- Go BYOK：用真实 Go key 完成普通对话、流式、停止、429/403/400 错误、模型列表、额度读取；**`x-opencode-session` 只出现在 Go 请求中**；
- `tsc` / `oxlint` / `rspack build` 通过；CDP 基线通过；
- 没有 UI 组件行为变化（除 Go 实验性入口/提示）。

**回滚**：旧 `client.ts` 实现保留在分支历史中；Phase 1 可先用内部 flag 切新/旧 adapter；通过提交回退即可，不涉及数据迁移。

### Phase 2：内部事件与模型（8–12 人日）

**目标**：`reply` / `view` / UI 消费中性事件与块；不再要求“所有厂商都伪装成 DeepSeek 事件”。

**步骤**

1. **定义中性事件与块**：`ChatEvent`（见 2.2.3）+ 中性 `ReplyBlock`（`text` / `thinking` / `search_use` / `search_result` / `fetch_result` / `citation`）；保留 `citation` 与文本块的挂载规则（沿用现有 `TextCitation` 语义）。
2. ***兼容优先***：
   - 先让 adapter 可输出 `ChatEvent`，但 `store.ts` / `reply.ts` 仍可用 `legacyEventToChatEvent` 适配；
   - 读取旧会话时，把 `server_tool_use` / `web_search_tool_result` / `web_fetch_tool_result` 归一化为中性块；写入/导出暂时保持旧结构或按版本开关；
   - `ChatEvent` 到 legacy 的反向转换只保留一个过渡周期，避免两套逻辑长期并存。
3. **迁移 `parseEvent.ts`**：保留为 Anthropic adapter 的解析器（可继续严格校验）；把当前的 `web_search` → `deepseek_web_search` 映射挪到 Anthropic adapter 内，并输出中性搜索事件；`api/types.ts` 保持上游类型，不再扩展 DeepSeek 语义到通用层。
4. **迁移 `reply.ts`**：
   - `applyEvent` 接受中性事件；`toRequestMessages` / `toAssistantParam` 按中性块处理搜索/引用/阅读；
   - 上下文规则保持不变：只取“可用回复”的轮次、历史思考不回传、`read_link` 签名保留规则、续写前缀规则等；
   - `latestReminder`、`safety_check`、`title` 等 DeepSeek 扩展移入请求上下文/扩展层，不进入中性事件契约。
5. **迁移视图**：`view.ts`、`useReplyView`、`ReplyArea`、`SearchPanel`、`SourceCard`、`SwarmCards` 按中性块渲染；现有搜索面板/来源卡片体验保持不变。
6. **补跨厂商能力**：
   - system prompt：按 provider/model 生成中性或可配置的 system prompt（不再固定 DeepSeek 身份）；
   - 非 DeepSeek 自动标题：`completeOnce` 隔离生成；失败不影响主回复；
   - 记录 `effort` / `search` / `thinking` 的真实值；后续成本/对比需要；
   - 语音 key 修正：语音输入显式取 DeepSeek key（现有 `useVoiceInput` 读当前 provider key）；
   - Qwen 通道 PDF 丢失：明确拦截提示或支持内联 PDF（按实测结果）。
7. **导出/导入**：如需新块字段，导出格式升 v4；实现旧 v3 读取与归一化；在 Phase 2 不要做破坏性 DB 迁移。

**验收**

- 回归矩阵覆盖：DeepSeek 搜索/读链/标题；MiniMax web_search；Qwen enable_search/思考；思考块/停止原因; 引用/来源面板；搜索失败/空结果；
- 旧会话（含旧 `server_tool_use` 块）能正常打开、继续、导出；新旧归档互读；
- 无“把别家事件改写为 `deepseek_web_search` 才能显示”的路径（过渡期除外）；UI 文案不出现错误厂商身份；
- CDP 场景 + 真实 key 抽测通过。

**回滚**：通过 legacy translator 旧路径开关回退；数据未强制迁移时可直接回退代码。

### Phase 3：会话编排拆分（8–12 人日）

**目标**：`store.ts` 从“上帝模块”拆为可测试运行时；对外 API 与行为不变；为 Go、记忆、成本、回复保险提供稳定注入点。

**步骤**

1. **列出 `store.ts` 现状职责与不变量**（见 1.5）：状态字段、`sessionAccess`、`unsavedSessions`、`pendingFiles`、`deletingSessions`、`streamFlushes`、`titleRequests`、`sessionLoads`、`historyEpoch`、`initTask`。
2. **抽 `sessionPersistence`**：`initChat`、`ensureSessionLoaded`、`persist`、`trimSessionCache`、`retrySaveSessions`、`replaceHistory`、`removeSessionData`；保持 IndexedDB 事务与暂存/提交语义。
3. **抽 `streamRunner`**：
   - 输入：`sessionId`、`initial`、`request`、`providerId`；
   - 负责 `prepareRequest`、`streamMessage`、`applyEvent`、`settleReply`、`file_id` 重传重试、错误映射、`titleRequests` 触发；
   - 输出：事件/状态回调；提供统一 `abort`；
   - 保持“一个会话一个 controller”“按动画帧刷新”“完成/失败/停止后落盘”的顺序。
4. **抽 `swarmRunner`**：`runSwarm` 的成员准备、并行调用、卡片状态更新、汇总调用；保留按会话隔离与失败/停止保留卡片规则；成员/主导的 `RequestContext` 注入。
5. **抽 `titleService`**：标题触发、请求取消、手动重命名取消、非 DeepSeek 标题生成；避免主流程把标题写入当作回答事件。
6. **`store.ts` 变 facade**：`useChatStore` + 所有现有导出保持名称/签名；内部委托 runtime；UI 不感知拆分。允许新增可选参数/导出，不做破坏性改名。
7. **补元数据与修正**：
   - 消息保存真实 `providerId`/`model`/`effort`/`search`/`thinking`/`usage`（成本后续加入）；
   - `SYSTEM_PROMPT` 中性化/按模型；
   - 标题、语音 key、Qwen PDF、余额/充值链接按 provider 处理；
   - `sessionId` / `purpose` 从运行时统一传给 `RequestContext`（Go 专用字段不出现在其他 adapter）。
8. **会话级扩展点**（接口预留，不实现）：`memoryResolver`（注入记忆/项目简报）、`contextBudget`（上下文预算/摘要）、`usageRecorder`（成本/额度）、`sessionSearch`（索引/检索）。先定义薄接口，Phase 4 再实现，避免 `store.ts` 再次膨胀。

**验收**

- 现有 CDP 全量场景 + 新增并发场景：多会话同时流式、会话切换、停止、标题生成、上传失败重试、`file_id` 失效重传、蜂群运行中切换会话、错误体解析；
- `useChatStore` 的渲染行为/选择器不回归（注意 zustand selector 的引用稳定性）；
- 所有导出仍可用，无 UI 改写；`tsc`/`oxlint`/build 通过；
- Go session ID 稳定性测试：同会话多轮一致、不同会话不同、切厂商重新生成、绝不发给其他厂商；
- 对话内容/分支/导出/导入行为与 Phase 0 基线一致。

**回滚**：facade 可切换回旧 `store.ts` 实现；分阶段提交，每步独立可回退；DB 未强制迁移前风险低。

### Phase 4：功能接入（按产品优先级拆分，2–4 周+）

只在三接缝稳定后按独立 PR 做；每项都要有验收指标。建议顺序与落点：

| 功能 | 落点 | 关键契约 |
| --- | --- | --- |
| 记忆/项目简报（可控、可编辑、可溯源） | `memoryResolver` + 新 store + UI 面板 | 记忆注入只走 `RequestContext`；可关闭；导出格式版本化 |
| 会话全文搜索/标签/置顶/导入合并 | `sessionSearch` + `SessionSummary` 增量字段 + `history/*` | 先按需扫描；量大再加索引 store；旧归档可读 |
| 成本/额度面板 | `usageRecorder` + `ProviderAdapter.readUsage` + UI | Go `/v1/usage`、OpenRouter credits、DeepSeek 余额；不阻塞回复 |
| 回复保险（断线续答/失败降级） | `streamRunner` | 逐块持久化/续传；降级需显式标注；不静默换更贵模型 |
| 引用核验/第二意见 | `ChatEvent` + `swarmRunner` | 来源摘录/快照；交叉核验作为可选动作 |
| 多模型对比持久化 | `swarmRunner` + `AssistantMessage` 扩展 | 成员结果可回看；分支/导出兼容 |
| 隐私与安全 | Rust/设置/DB | Key 入系统凭据；临时会话；无广告/零遥测说明 |
| 跨厂商语音 | `ProviderAdapter` 之外独立 `speech` 服务 | ASR/TTS 不绑定 DeepSeek；先输入+朗读 |
| 自定义兼容端点/本地模型 | 新 adapter | 自定义 base/headers/UA；可配模型列表；默认关闭 |

### Phase 5：收尾（3–5 人日）

- 删除 legacy 转换路径（确认没有调用方）；更新 `HANDOVER.md`、`CHANGES.md`、`README*`、`DOCS.md`；
- 清理死代码（如未使用的 `deleteFile`、`withInlineData`、`__API_ORIGIN__` 等，逐个确认后处理）；
- 补测试/基线脚本到仓库或文档化；更新验证方法与 CDP 场景清单；
- 性能/内存检查：长会话、多会话、蜂群、搜索、附件；
- 版本、Release、安装包干净机器验证；
- 回顾：记录哪些边界有效、哪些入口又长出特判，作为下一轮约束。

---

## 4. 文件级改动清单

| 文件/目录 | 动作 | 阶段 | 说明/风险 |
| --- | --- | --- | --- |
| `src/config/providers.ts` | 改造 | 1 | 保留兼容导出；新数据可移到 `config/providers/*` + `models.ts`；避免继续堆模型 ID 启发式 |
| `src/services/api/client.ts` | 改造 | 1 | 变薄 facade；保留所有对外导出签名；迁移完成后可进一步拆文件 |
| `src/services/api/adapters/*` | 新增 | 1 | 类型、Anthropic、OpenAI 兼容、Go、Console、registry；纯函数优先易测 |
| `src/services/api/types.ts` | 保留/少改 | 1–2 | 上游 Anthropic 类型；不要让通用层继续依赖 DeepSeek 命名 |
| `src/services/api/parseEvent.ts` | 改造 | 2 | 移入 Anthropic adapter 语义；输出中性事件；保留严格校验 |
| `src/services/api/events.ts` | 新增 | 2 | `ChatEvent` 与 legacy 映射、规范化 |
| `src/services/api/errors.ts` | 扩展 | 1–2 | 增加 Go/额度/401/403/429 映射；保持错误分类 API |
| `src/services/chat/types.ts` | 增量改造 | 2–3 | 可选字段 + 中性块；旧数据可读；避免破坏 `SessionSummary` |
| `src/services/chat/reply.ts` | 改造 | 2 | 消费中性事件；上下文/续写/签名规则不变 |
| `src/services/chat/store.ts` | 拆分 | 3 | 保留 facade；拆 runtime 文件；不改 UI 调用方式 |
| `src/services/chat/runtime/*` | 新增 | 3 | `sessionRuntime`、`streamRunner`、`sessionPersistence`、`swarmRunner`、`titleService` |
| `src/services/chat/db.ts` | 增量 | 3–4 | 只做版本化新增 store/index；不重命名现有 store；迁移显式化 |
| `src/services/chat/history/*` | 增量 | 2–4 | 导出 v4 + 读 v3；新字段可选；合并导入另做 |
| `src/services/settings.ts` | 增量 | 1–4 | `FetchedModel` 扩展；Key/模型/会话设置兼容；新键沿用 `chat-demo:` |
| `src/components/chatInput/ChatInput.tsx` | 小改 | 1/4 | Phase 1 保持现状；Phase 4 再加新入口；不要在 Phase 1 大改样式 |
| `src/components/messages/*`、`search/*` | 小改 | 2 | 仅随中性块/标题/成本展示做必要调整 |
| `src/components/sider/*` | 增量 | 4 | 搜索/文件夹/置顶；避免在 Phase 3 动 |
| `src-tauri/capabilities/default.json` | 配置 | 1 | 加 `https://opencode.ai/*`；仅走 Rust 的新域名才需要 |
| `src-tauri/src/lib.rs` | 尽量不动 | 1（条件） | 仅当 `tauri-plugin-http` 不能自定义 UA 或需安全凭据时才加 command |
| `src-tauri/tauri.conf.json` | 后置 | 4 | CSP 收紧需先验证渲染；不在 Phase 1 动 |
| `docs/history/*` / `backup.ts` | 增量 | 4 | 导出/备份兼容；不做账号云 |

---

## 5. 数据兼容与迁移

### 5.1 localStorage

- 保留所有既有 `chat-demo:*` 键名与读取兼容（见 `DOCS.md` 的键表）。
- 新增键继续使用 `chat-demo:` 前缀；读取时给默认值，不因缺字段报错。
- `chat-demo:fetched-models`：旧值为字符串数组/`{id}`；新值可带 `ModelSpec` 可选字段；旧读取器只取 id 的逻辑要保留（或统一在读取端归一化）。
- 敏感信息：如果后期把 Key 迁移到系统凭据管理器，保留旧键迁移路径与回退；不要把 Key 写进日志/导出。

### 5.2 IndexedDB

- DB 名 `chat-demo` 不改；`DB_VERSION` 11 → 12/13；每次升级只做**新增 store/index** 或**显式、可测试的数据迁移**。
- 现状 `upgrade` 只创建 store 与索引、不迁移旧消息；新字段优先用**读取端默认值**兼容，避免全库重写。
- 建议新增 store（按需）：
  - `memories`：项目/全局记忆卡（id、scope、text、locked、sourceMessageId、createdAt、updatedAt）；
  - 若会话搜索需要索引：`sessionSearch` / 或者先在内存按需扫描 `sessions`（MVP 推荐扫描，避免提前建索引）；
  - 会话标签/置顶：优先在 `Session`/`SessionSummary` 增加可选字段（`pinned?`、`tags?`、`projectId?`），并随 `sessionSummaries` 更新；旧值缺省视为 false/空。
- 任何 schema 变化前：导出备份；测试“旧库升级 → 读写 → 导出 → 重新导入”；不要删除旧 DB 或重建同名 store。
- 面积较大的迁移（如消息块中性化）先做读时归一化，确认稳定后再在后续版本写回。

### 5.3 导出/导入格式

- 当前 `EXPORT_FORMAT_VERSION = 3`；新增字段/块类型时升 v4（或按最小必要版本）。
- 读取端同时接受 v3/v4；旧字段缺失时用默认值；`schema.ts` 的严格校验必须覆盖新字段，未知字段策略要明确（拒绝或忽略）。
- 导入仍是“全量替换”还是支持“合并”：Phase 4 做 merge 时提供显式选项，不悄悄改变现有替换语义；合并需去重策略（session id / message id）与冲突提示。
- 导出不含 API Key/设置；记忆若导出，需用户可见并可关闭/脱敏。

### 5.4 消息/块兼容

- 旧 `ReplyBlock` 中的 `server_tool_use`、`web_search_tool_result`、`web_fetch_tool_result`（含 `kind`、`deepseek_*` 名称）继续可读；
- 读时归一化到中性视图；续写/重传仍按原规则处理 `read_link` 签名与历史思考过滤；
- 旧导出导入后不能因为新枚举/新块类型而校验失败；新代码对未知块类型要忽略/降级而不是崩溃。

### 5.5 回滚与备份

- Phase 0 保存旧版 ZIP 样本与用户数据备份；Phase 3 改 DB 前再备份一次。
- 每阶段独立分支/提交；facade 保留旧实现开关；数据迁移只做增量；必要时可回退代码并继续读旧数据。
- 若升级后出现严重问题：不自动降级版本；提供“导出当前数据 + 回退旧版本 + 重新导入旧备份”的操作说明。

---

## 6. 测试与验收

### 6.1 每阶段质量门

| 门 | 要求 |
| --- | --- |
| G0 静态 | `tsc`、`oxlint`、`rspack build` 全过（命令见 `HANDOVER.md`） |
| G1 单测/契约 | 纯函数/适配器请求体/事件翻译有 fixture 或断言；无测试框架时至少脚本化对比 |
| G2 CDP mock | 每个阶段的全量基线场景通过；新增能力有 mock 场景 |
| G3 真实 key 抽测 | 每家关键 provider 至少一个真实请求；Go 用临时/个人 key，不写进仓库 |
| G4 数据回归 | 旧会话/旧归档/DB 升级/导出导入通过 |
| G5 打包 | 干净构建 + exe 启动不白屏；必要时干净机器验证 |

> `tsc`/`oxlint` 过不代表能跑（历史白屏是 TDZ 运行时错误）；界面/运行时改动必须实测。

### 6.2 测试矩阵

| 维度 | 取值 |
| --- | --- |
| Provider | DeepSeek、MiniMax、Kimi、Qwen、GLM；OpenCode Go（实验）；OpenCode Console（按量，如做） |
| 模型能力 | 可开关思考、强制思考、无思考参数；有搜索/无搜索；纯文本/多模态；有服务端工具/无 |
| 功能 | 普通聊天、思考显示、搜索与来源、引用、附件（Files/内联）、分支/编辑/重生成/续写、文件补传、停止、错误提示、自动标题、蜂群、会话切换、导出/导入 |
| 通道 | Rust 侧（tauri-plugin-http）与浏览器直连；系统代理开/关 |
| 数据 | 新建会话、长会话、旧会话、旧归档 v3、升级后的 DB、空会话、失败/停止回复 |

### 6.3 建议的自动化基线

- 优先覆盖纯函数与 adapter：
  - `toRequestMessages` / `toAssistantParam` / `applyEvent` / `settleReply`；
  - adapter 的 `buildHeaders`（session 只给 Go）、`toWireBody` / `toOpenAIBody`、事件翻译；
  - `modelThinkingMode` / `modelSupportsSearch` / 模型过滤。
- 建议在 Phase 0 引入最小单测（Vitest 或 `node --test` + TS 运行方案），只覆盖上述纯函数；UI 仍用 CDP。若团队不引入测试框架，则把 fixture 对比脚本放入仓库或独立 harness，至少可重复执行。
- 不在本次重构中追求完整 E2E 自动化；CDP 场景清单 + 关键路径脚本化即可。

### 6.4 CDP mock 场景（含现有 + 新增）

现有已验证场景（`HANDOVER.md` 第六节）：蜂群切会话隔离、DashScope 错误体、蜂群面板几何、Qwen 关思考、Markdown 下载。

新增建议：

1. Go 请求：mock 校验 `x-opencode-session`、UA 仅在 Go 请求出现；缺 session 的 400 `MissingSessionID`；免费模型 403；额度 429；错误体本地化；
2. 思考/搜索：MiniMax web_search 结果渲染；Qwen `enable_search` 请求体；DeepSeek 搜索/读链；强制思考模型不下发 `disabled`；
3. 标题：非 DeepSeek 会话自动生成标题；手动重命名取消标题；失败时不阻塞回复；
4. 分支/续写/重生成：沿用基线，检查 `providerId` 归属；
5. 附件：Qwen 不支持 PDF 的提示；文件补传/重试；
6. 导出/导入：v3 旧归档 + v4 新归档；旧会话渲染；
7. 记忆/会话搜索/成本（Phase 4）：按新 UI 场景补。

### 6.5 真实 key / 打包

- 真实 key 仅放本机环境变量/临时 harness；不写入仓库、不写入日志、不截图。
- Go 验证清单：`/v1/models`（无 key 也能拉）、`/v1/usage`、Chat/Anthropic 流式、`x-opencode-session` 缺失对比、UA 修改、429/403、停止、会话稳定性；同时确认 `tauri-plugin-http` 能否自定义 UA。
- 打包：先关运行中的 Light_Seek、清 `dist/`、`rspack build` → `tauri build`；检查 bundle 输出；启动 exe 验证非白屏；若加 Rust command/白名单，另测系统代理开/关。
- 安全：检查源码/构建产物/日志无 Key、无 session ID 泄露；`.workbuddy/` 不提交。

---

## 7. 风险登记与回滚

| 风险 | 影响 | 缓解 | 回滚/触发 |
| --- | --- | --- | --- |
| 用户数据/归档不兼容 | 高：历史丢失/无法导入 | Phase 0 备份 + 旧样本；DB 只增量；导出双读；读时归一化；迁移测试 | 发现读写异常立即停止迁移；回退代码 + 用备份 |
| 运行时回归（TDZ、闭包、选择器） | 高：白屏/会话丢状态 | facade 保持；CDP 全量基线；小步提交；真实 WebView2 验证 | 回退到阶段提交；不发布 |
| 范围膨胀、边重构边加功能 | 高：无限延期 | 冻结新功能；Phase 4 单列；每阶段评审退出条件 | 超出范围的需求进 backlog，不阻塞 |
| Go 条款/定位风险 | 中高：限流/停权/争议 | BYOK 实验性、默认关闭、风险提示；优先 Console 按量；不共享/不转售/不逆向；必要时询问官方书面确认 | 可一键禁用 Go provider，不影响其他厂商 |
| Go 技术不稳定（session、参数、模型差异） | 中：可用性差 | 按模型元数据；错误映射；重试/降级；不把 Go 作为唯一数据源 | 隐藏/禁用实验性入口 |
| CORS/UA 不可控 | 中：Go 无法请求 | 强制 Rust 通道；先实测 UA；必要时最小 Rust command | 回退 Go 入口，其他厂商不受影响 |
| DB 迁移失败 | 高：数据损坏 | 备份；事务；只增不删；旧数据读取兼容；回滚说明 | 恢复备份 + 旧版本 |
| 无自动化测试导致回归 | 中高 | Phase 0 基线 + 纯函数单测 + CDP 场景 | 缩小阶段、增加手工回归 |
| 并发编辑冲突（当前工作区已有未提交改动） | 中：diff 交叉 | 开工前提交/暂存；文件级 ownership；小 PR；频繁 rebase | 冲突时停止并协商 |
| 上游协议类型/解析器被改坏 | 中 | 保留 `api/types.ts`、`sse.ts` 为稳定基础；`parseEvent` 仅作 Anthropic 解析器 | 回退对应提交 |
| 性能/渲染退化 | 中：流式卡顿、内存升高 | 保持按帧刷新；拆分后测选择器订阅；长会话/多会话压测 | 回退优化提交 |
| Rust/Tauri 白名单/构建失败 | 低中 | 只加域名；UA/凭据改动最小化；干净构建 | 回退配置/command |

---

## 8. 工作量与排期（估算）

> 估算假设：1 名熟悉本仓库的开发者，AI 辅助开发；不包含 Phase 4 全部功能。实际受验证深度、并发改动、Go 实测结果影响。

| 阶段 | 内容 | 估算 | 依赖 | 退出条件 |
| --- | --- | --- | --- | --- |
| Phase 0 | 基线/提交/备份/场景清单 | 0.5–1 人日 | 当前未提交功能先提交 | 基线可复现、备份完成 |
| Phase 1 | 适配层 + Go BYOK 最小接入 + Rust 白名单 | 4–6 人日 | Phase 0 | 五家回归 + Go 实测通过 |
| Phase 2 | 中性事件/块 + reply/view 迁移 + 能力修正 | 8–12 人日 | Phase 1 | 回放/搜索/思考/旧会话/导出通过 |
| Phase 3 | store 拆 runtime + facade + 标题/元数据 | 8–12 人日 | Phase 2（接口先冻结） | 全量 CDP + 真实 key 抽测 |
| Phase 4 | 记忆/搜索/成本/可靠性/对比/隐私/语音等 | 2–4 周+（按项拆分） | Phase 2/3 | 各功能独立验收 |
| Phase 5 | 清理/文档/发布 | 3–5 人日 | 各阶段 | 干净构建与发布验证 |

**核心三阶段合计约 4–6 周**（含验证与缓冲；无测试框架会增加手工回归成本）。全量重写约 8–12 周以上，且需要数据重置/迁移专项，不建议。

建议排期：**先只做 Phase 1 并评审**，确认 adapter/模型元数据方向与 Go 实测结果后再投入 Phase 2；Phase 2 与 Phase 3 的接口在 Phase 1 末冻结，避免返工。

---

## 9. OpenCode Go 在重构路径中的位置

**定位**：Go 是 Phase 1 的一个**实验性 BYOK adapter**（产品允许时）；不是重构的前置条件，也不应成为默认 provider。OpenCode Console 按量是更合规的正式路线；OpenRouter/本地模型可复用同一 adapter 框架。

**Go adapter 硬要求**

- 端点：base `https://opencode.ai/inference/go`；Chat Completions `/openai/v1/chat/completions`；Anthropic Messages `/anthropic/v1/messages`；模型 `/v1/models`；用量 `/v1/usage`（注意模型/用量在 `/inference/go/v1/...`，不是 `/openai/v1/models`）。
- 请求头：`Authorization: Bearer oc_sk_...`、自己的 `User-Agent`（如 `LightSeek/0.1.4`）、每会话稳定的 `x-opencode-session`；缺失 session 社区记录为 400 `MissingSessionID`。
- 路由：必须走 Rust 通道；`OPTIONS` 预检无 CORS；浏览器不能改 UA；需在 `src-tauri/capabilities/default.json` 加白名单。
- 模型：按 `type === 'chat'` 过滤；排除 `decision`/`embedding`；免费/贡献者模型对其他客户端 403；不同模型的 `recommended_api`、thinking/effort、模态、limit、额度不同；不要把免费模型和 Go 订阅模型混在 UI。
- 账户/覆盖：个人 API key 或 service account key；Go/Go Plus 覆盖订阅者与工作区 API key；Go Teams 覆盖成员个人 key，service account 不覆盖；这些差异只影响提示，不改变 adapter 协议。
- 错误：401、403 `EntitlementError`、403 免费模型、400 `MissingSessionID`、429/额度用尽、上游 5xx；提供本地化提示与可操作建议（换模型/等额度/检查 key）。
- 合规：仅个人 BYOK；不内置额度、不共享、不转售、不代理、不逆向、不伪造 coding 流量/UA；实验性标签；考虑向 `help@anoma.ly` 询问书面许可后再称“官方支持”。

**验收标准（Go）**

- 用真实 Go key 完成 2 轮以上对话（流式），同一会话 session 稳定，跨会话不同；
- 在 mock/CORS 层面验证 session 头只发给 Go；
- 处理免费模型 403、无 session 400、无 key 401、额度 429 与错误文案；
- 停止生成及时、无遗留请求；流式思考/正文/usage 解析正常；
- 模型列表不出现 decision/embedding/免费模型；UI 明示实验性与限制；
- 与现有五家 provider 共存，Go 失效不影响其他 provider；
- 若产品决定只做 Console 按量：同样通过上述检查，且不依赖 Go 的 session/UA 要求。

---

## 10. 开放问题（需负责人拍板）

1. **Go 产品定位**：BYOK 实验性，还是只做 OpenCode Console 按量？是否愿意承担条款灰色风险？是否先询问官方？
2. **是否引入测试框架**：Vitest / `node --test` / 仅脚本 fixture？建议至少覆盖 adapter 与 reply 纯函数。
3. **数据兼容底线**：是否允许破坏性迁移/重置？建议保持旧数据可读 + 导出双版本；如允许破坏，可显著缩短 Phase 2/3。
4. **导出格式**：v4 是否包含记忆/成本/中性块？旧 v3 是否无限期可读？建议双读至少一个大版本。
5. **store 拆分形式**：单 facade + 内部 runtime，还是拆多个 zustand slice？建议 facade + 普通模块，UI 不动。
6. **`parseEvent.ts` 归属**：保留为 Anthropic 解析器，还是最终被 adapter 替代？`api/types.ts` 是否继续作为上游类型保留？（建议保留）
7. **非 DeepSeek 标题/系统提示**：是否在 Phase 2 一并修？是否允许用户自定义 system prompt/项目指令？（建议修，且做可配置）
8. **Key 安全**：Phase 4 还是立即把 Key 迁到 Windows 凭据管理器？是否影响 Go BYOK 体验？
9. **Rust 扩展**：是否允许为自定义 UA/安全存储增加 command？若不允许，Go 只能等 `tauri-plugin-http` 支持或放弃。
10. **当前未提交改动的归属与提交**：由谁提交、是否先合并；是否需要把“模型级思考/搜索”纳入 Phase 1 验收。

---

## 11. 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-12-15 | v1 | 初稿：三接缝目标架构、Phase 0–5、数据迁移、测试/风险/排期、Go 定位 |

---

## 12. 参考资料

**OpenCode（Go / Console）**

- [OpenCode Go 文档](https://opencode.ai/docs/console/go/)：计划、额度、模型、端点、客户端要求、隐私。
- [Inference API](https://opencode.ai/docs/console/api/inference/)：OpenAI / Anthropic / Gemini 兼容端点与 usage/成本字段。
- [Harnesses 与 Base URLs / Sessions](https://opencode.ai/docs/console/harnesses/)：Go 与按量 base、`x-opencode-session`、validated clients。
- [Console API keys 与权限](https://opencode.ai/docs/console/api/)；[模型列表 API](https://opencode.ai/docs/console/api/models/)。
- [Terms of Use](https://opencode.ai/legal/terms-of-service)：服务定位、内部使用、转售/共享/逆向限制。
- [Go 模型列表实抓](https://opencode.ai/inference/go/v1/models)（模型、`recommended_api`、`go.monthly_usage`、模态等；价格/额度以实际抓取日为准）。

> 说明：本文关于 Go 的 CORS/UA/端点差异来自 2026-12-15 的本地探测与官方文档；Go 的价格、额度、模型清单与客户端策略可能变化，实施前需重新核对并以实测为准。
