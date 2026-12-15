# Light_Seek 重构开发交接文档

> 项目一句话：Light_Seek 是基于 `deepseek-ai/chat-demo`（MIT）二开的 Windows 桌面多模型 AI 聊天应用；产品主张是“专注把聊天做深，不做 Agent 工作台”。本次重构只改内部接缝，不改这个定位。
> 交接对象：接手“三接缝重构”的开发者。
> 配套路径文档：[`REFACTOR_PATH.md`](./REFACTOR_PATH.md)（目标、阶段、契约、验收、风险）；日常开发交接：[`HANDOVER.md`](./HANDOVER.md)；文档索引：[`DOCS.md`](./DOCS.md)。
> 文档状态：2026-12-15，基于当前工作树（`HEAD ef010e3` + 未提交改动；以 `git status` 为准）。
> 本文只交接**重构相关的状态、边界、SOP 与风险**；环境/构建/历史功能细节以 `HANDOVER.md` 为准，不重复整篇搬运。

---

## 1. 交接范围与当前状态

### 1.1 这次重构要做什么

按 [`REFACTOR_PATH.md`](./REFACTOR_PATH.md) 的顺序拆三个接缝：

1. **协议适配**：把 `providers.ts` / `client.ts` 中的厂商差异收进 `ProviderAdapter` + `ModelSpec`；`client.ts` 保留薄 facade。
2. **内部事件**：把 DeepSeek 形状的 `server_tool_use` / `web_search_tool_result` / `deepseek_web_search` 等收进 DeepSeek/Anthropic 适配器；上层消费中性 `ChatEvent` / `ReplyBlock`。
3. **会话编排**：把 1500 行的 `store.ts` 拆为 `sessionRuntime` / `streamRunner` / `sessionPersistence` / `swarmRunner` / `titleService`；`store.ts` 变兼容 facade，UI 调用不变。

**明确不做**：全量 UI 重写、云端账号/同步、Agent 工作台、插件市场、图像/视频工作室、Rust 全面重写；也不做 OpenCode CLI/SDK 桥接、登录态复用或逆向。

### 1.2 仓库与工作区快照

| 项 | 值 |
| --- | --- |
| 仓库 | `F:\Automation\Light_Seek` |
| 分支 | `light_seek-dev`（唯一活跃分支，已合并收敛 `refactor/01-adapter` 并推送 `origin/light_seek-dev`） |
| 基线提交 | `9be0800`（feat: 模型级思考/搜索能力与菜单定位修复）→ `4d3eded`（docs: 重构文档）→ `c96fb1d`（Phase 0/1 适配层）→ 收敛修复 |
| 版本 | `0.1.4`（`package.json` / `tauri.conf.json` / `Cargo.toml`） |
| 工作区 | 干净（仅剩未跟踪 `.workbuddy/`，按约定不提交） |

**截至本文生成时，存在 15 个文件的未提交改动（非本交接文档引入；另有本重构新增的 `REFACTOR_PATH.md`、`REFACTOR_HANDOVER.md` 与 `DOCS.md` 索引更新）**：

| 类别 | 文件 | 内容 |
| --- | --- | --- |
| 功能 | `src/config/providers.ts`、`src/services/api/types.ts`、`src/services/api/client.ts`、`src/services/api/parseEvent.ts`、`src/services/chat/store.ts`、`src/components/chatInput/ChatInput.tsx`、`src/components/chatInput/ChatInput.module.css`、`src/i18n/zh.ts`、`src/i18n/en.ts` | 模型级思考（toggle/forced/none）、MiniMax Anthropic `web_search_20250305`、Qwen `enable_search`、`pause_turn`、按模型显示思考/搜索按钮 |
| UI 修复 | `src/components/base/Menu.tsx`、`src/components/base/anchored.ts`、`src/components/sider/SessionItem.tsx`、`src/components/sider/SessionItem.module.css` | 锚点不可见时浮层跑位；菜单打开时保持触发按钮 |
| 文档 | `CHANGES.md`、`HANDOVER.md` | 已记录上述改动 |

**注意**

- 这些不是重构文档作者做的；不要回滚。开工前应先由负责人提交/暂存（建议独立提交，例如 `feat: 模型级思考/搜索能力与菜单定位修复`），否则后续 diff 会混在一起。
- 提交时排除 `.workbuddy/`：

```powershell
git add -A -- ':!.workbuddy'
git commit -m "feat: 模型级思考/搜索能力与菜单定位修复"
```

- 本文档本身（`REFACTOR_PATH.md`、`REFACTOR_HANDOVER.md`、`DOCS.md` 的索引更新）是新增文档；如尚未提交，按负责人安排一起提交。

### 1.3 开工前 10 分钟检查

1. `git status --short`、`git log --oneline -5`，确认工作区/HEAD 与上表差异；有变化时先更新本文档的“当前状态”。
2. 向负责人确认：未提交功能改动由谁提交；重构分支从哪一提交切出。
3. 备份数据：`设置 → 导出历史`（ZIP）；准备一个旧版归档样本用于回归。
4. 确认本机环境：Node 22.12+、Rust 1.92+、MSVC build tools；`pnpm` 未安装；命令走 `node_modules\.bin\`（见 `HANDOVER.md` 第三节）。
5. 跑一遍静态检查（见第 7 节）；若已有运行中的 Light_Seek，先确认不要在它上面做破坏性验证。
6. 阅读顺序：`REFACTOR_PATH.md` → 本文 → `HANDOVER.md` 第四/六节 → `CHANGES.md` 第六/七/九/十节 → 目标文件。

---

## 2. 当前架构速查

### 2.1 请求与数据流

```
ChatInput / Welcome / SwarmRosterModal
   └─ store: sendMessage / regenerateReply / continueReply / retryUpload
        └─ streamReply / runSwarm
             ├─ prepareRequest（drafts / attachments / Files API 或内联 / latestReminder）
             ├─ reply.toRequestMessages（历史 + 分支 + 上下文）
             ├─ client.streamMessage(apiKey, body, signal, providerId?)
             │    ├─ Anthropic 通道：POST {apiOrigin}/anthropic/v1/messages → SSE → parseEvent
             │    └─ OpenAI 通道：POST {openai.base}/chat/completions → streamOpenAI 翻译
             ├─ reply.applyEvent（ReplyBlock / thinking / usage / stop）
             └─ updateReply / persist / settleReply
```

- 通道：`client.ts` 的 `fetchFor()`：有 `provider.openai` → 浏览器 `webFetch`，否则 Rust 侧 `rustFetch`（`tauri-plugin-http`）。
- 当前 adapter 入口：`client.ts` 的 `streamMessage`、`completeOnce`、`fetchModels`、`verifyApiKey`、`uploadFile`、`deleteFile`、`request`、`API_ORIGIN`、`ApiError`。
- 当前 provider 配置：`providers.ts` 的 `ModelConfig`、`ProviderConfig`、`PROVIDERS`、`getProvider`、`isChatModel`、`modelSupportsServerTools`、`modelThinkingMode`、`modelSupportsSearch` 等。
- 模型能力来源：预置 `models` + `一键获取模型`（`FetchedModel`，当前只存 id）。
- 持久化：`db.ts`（IndexedDB `chat-demo`，`DB_VERSION = 11`）——`sessions`、`sessionSummaries`、`files` + `sessionsStaging`、`filesStaging`。
- 历史归档：`services/chat/history/*`；`EXPORT_FORMAT_VERSION = 3`；导入为暂存后整体替换。
- 蜂群：`runSwarm`（`store.ts`）+ `swarm.ts` + `swarmState.ts` + `SwarmRosterModal` + `SwarmCards`。
- 附件：`attachments.ts`、`drafts.ts`、`reply.ts`、`uploadExts.ts`；DeepSeek Files API，其余内联。

### 2.2 关键文件与当前规模

| 文件 | 当前规模（约） | 职责 | 重构动作 |
| --- | --- | --- | --- |
| `src/config/providers.ts` | 308 行 | 厂商/模型配置、能力判断、`SUPPORTS_QWEN_*` 启发式 | Phase 1 变薄；可拆 `config/providers/*` + `models.ts` |
| `src/services/api/client.ts` | 863 行 | 通道、请求体、流式、错误体、附件上传、验证、模型列表 | Phase 1 变 facade + adapters |
| `src/services/api/parseEvent.ts` | ~300 行 | Anthropic SSE 事件严格校验；当前含 web_search 规范化 | Phase 2 归入 Anthropic adapter 语义 |
| `src/services/api/types.ts` | 274 行 | 上游 Anthropic 协议类型 | 尽量保留；不扩通用层 DeepSeek 语义 |
| `src/services/api/sse.ts` | 136 行 | 协议无关 SSE 解码 | 保留 |
| `src/services/chat/reply.ts` | 377 行 | 事件合并、上下文构造、续写规则 | Phase 2 消费中性事件/块 |
| `src/services/chat/types.ts` | 135 行 | Session/Message/ReplyBlock/Usage | 增量扩展；旧数据兼容 |
| `src/services/chat/store.ts` | 1505 行 | 会话状态/缓存/流式/重试/标题/蜂群/持久化 | Phase 3 拆 runtime，保留 facade |
| `src/services/chat/db.ts` | 272 行 | IndexedDB 低层存储 | 只做版本化增量 |
| `src/services/chat/branches.ts` | 116 行 | 消息树/分支算法 | 不重构，作为不变量基准 |
| `src/services/settings.ts` | 415 行 | localStorage 设置/Key/模型/蜂群阵容 | 增量扩展 `FetchedModel`/新键 |
| `src/components/chatInput/ChatInput.tsx` | ~470 行 | 输入框、模型/厂商/思考/搜索/蜂群 | 只做增量，不在重构中重写 |
| `src-tauri/capabilities/default.json` | 23 行 | Rust 侧 HTTP 域名白名单 | Phase 1 加 `https://opencode.ai/*` |

### 2.3 当前已知问题清单（与重构相关）

| # | 问题 | 证据/位置 | 处理阶段 |
| --- | --- | --- | --- |
| 1 | 厂商/模型能力靠 `providers.ts` 的 flag + ID 正则；Go 30+ 异构模型无法支撑 | `providers.ts` 的 `modelThinkingMode`/`modelSupportsSearch`/`supportsQwen*`；`client.ts` 的 `provider.search` 分支 | Phase 1 → `ModelSpec` |
| 2 | 内部搜索块仍是 DeepSeek 形状；当前把 Anthropic web_search 映射成 `deepseek_web_search` | `parseEvent.ts`；`types.ts` 的 `ServerToolUseBlock`/`WebSearchToolResultBlock` | Phase 2 中性化 |
| 3 | 所有厂商都收到 DeepSeek 身份系统提示 | `store.ts:62` 的 `SYSTEM_PROMPT` | Phase 2/3 |
| 4 | 自动标题仅 DeepSeek 服务端 `title`；非 DeepSeek 会话“未命名” | `store.ts` 的 `titleRequests`/`message_delta.title`；`client.ts` 的 `toWireBody` | Phase 2/3 |
| 5 | 语音输入读当前厂商 key；朗读仅 DeepSeek | `useVoiceInput.ts`、`AssistantMessage.tsx`、`speech.ts` | Phase 2/4（先修 key 归属） |
| 6 | Qwen OpenAI 通道丢 PDF/file_id；`vision` 未逐模型标注 | `client.ts` 的 `toOpenAIParts`；`providers.ts` 的 `vision` | Phase 1/2 |
| 7 | 上下文无预算/摘要；超长只能等服务端报错；usage 不展示 | `reply.ts` 的 `toRequestMessages`；`types.ts` 的 `usage` | Phase 4（`contextBudget`/`usageRecorder`） |
| 8 | 无记忆、无会话全文搜索/标签/置顶/同步；导入整体替换 | `Sider.tsx`、`settings.ts`、`store.ts` 的 `replaceHistory`、`history/*` | Phase 4 |
| 9 | 蜂群成员无上下文、结果不落库/不导出；卡片运行态仅在内存 | `store.ts` 的 `runSwarm`、`swarmState.ts` | Phase 4（多模型对比持久化） |
| 10 | Key 明文 localStorage、掩码泄露长度、CSP=null | `settings.ts`、`ApiKeyField.tsx`、`tauri.conf.json` | Phase 4 / 安全专项 |
| 11 | 无自动化测试；静态检查抓不到运行时错误 | `HANDOVER.md` 第六节 | Phase 0 起逐步补 |
| 12 | 菜单浮层跑位；模型级思考/搜索修复尚未提交 | 当前工作区未提交改动 | 先提交，作为 Phase 1 回归项 |

**不要顺手扩大范围**：上表是背景/落点；Phase 1–3 只做“接缝”，除明确列出（system prompt、标题、元数据、Go 必需项）外，不要顺手做记忆/UI 重设计/语音体系。

---

## 3. 三接缝约定（接手必须遵守）

### 3.1 依赖方向

```
components/*  →  services/chat/store.ts（facade）  →  services/chat/runtime/*  →  services/chat/{reply,types}  →  services/api/{events,adapters}  →  厂商 HTTP
```

- **禁止反向依赖**：`adapters` / `runtime` 不得 import 任何 `components/*`；`reply` 不得 import `client.ts`；`ui` 不得直接调具体 adapter。
- **禁止厂商特判上浮**：`if (providerId === 'qwen')`、`provider.search === ...` 等只能出现在 adapter/config 内；`store.ts`/`reply.ts`/UI 只读 `ModelSpec` 能力。
- **禁止把 session/UA 泄漏到其他 provider**：只有声明需要 session 的 adapter 才发送 `x-opencode-session` 与自定义 UA；切换 provider 时重新生成/停止使用旧会话上下文。

### 3.2 兼容 facade（Phase 1/3 必须先保后改）

以下现有导出在重构期间保持名称/签名，内部可委托新实现：

- `client.ts`：`API_ORIGIN`、`ApiError`、`ApiErrorKind`、`request`、`verifyApiKey`、`fetchModels`、`uploadFile`、`deleteFile`、`completeOnce`、`streamMessage`；
- `providers.ts`：`PROVIDERS`、`DEFAULT_PROVIDER`、`DEFAULT_PROVIDER_ID`、`getProvider`、`isChatModel`、`modelSupportsServerTools`、`modelThinkingMode`、`modelSupportsSearch`、`supportsQwenThinkingControl`、`supportsQwenSearch`（可标 deprecated，不直接删）；
- `store.ts`：`useChatStore` 及全部现有 action（`sendMessage`、`regenerateReply`、`editMessage`、`selectMessageVersion`、`continueReply`、`retryUpload`、`stopReply`、`newChat`、`selectSession`、`renameSession`、`removeSession`、`replaceHistory`、`retrySaveSessions`、`bindChatPersistence`、`initChat`）；
- `db.ts`：现有存储名、keyPath、函数签名；`history/*` 的版本读取能力。

> 允许新增可选参数/新导出；重命名/删除必须排到 Phase 5，并先清理所有调用方。

### 3.3 必须记住的行为不变量

1. **会话并发**：每个会话同一时间只有一个流；`streaming` 按会话隔离；停止/失败后必须释放，不能影响其他会话。
2. **流式写入**：按动画帧刷新内存；完成/失败/停止后落盘；不要在 Phase 1/2 改这个节奏（留到 Phase 4 回复保险，单独设计）。
3. **错误/断流**：`message_delta` 后没有 `message_stop` 时按 done 收尾（在已有 stopReason 前提下）；服务端错误帧转为 `ApiError('stream')`；用户中止按 stopped，不展示错误。
4. **回复归属**：`AssistantMessage.providerId` 决定续写/重生成/重传用哪个 provider 的 Key、端点和附件路径；不能回退到当前选中厂商。
5. **标题**：手动重命名取消自动标题；标题失败不阻塞回复；非 DeepSeek 标题生成不可携带会话历史（隔离上下文）。
6. **附件**：DeepSeek 走 Files API；其他内联；`file_id` 失效自动重传最多 2 次 + 退避；`file_id` 只在该 provider 生效；Qwen OpenAI 通道无 PDF 表示，不能静默丢。
7. **蜂群**：成员仅当前 prompt、无 system/上下文；成员结果不写会话/不导出；卡片按会话隔离；失败/停止保留卡片；成功汇总才关闭面板；成员/主导使用各自 provider 的 Key/端点。
8. **导入/删除**：导入用暂存 + 事务替换；失败保留原数据；删除会话清理未被引用的文件；不要在重构中改成非事务写入。
9. **数据契约**：`chat-demo:*` 键名、IndexedDB `chat-demo` / store 名、旧 ZIP v3 可读；新字段可选并兼容缺省。
10. **隐私**：Key、session ID、UA 不写入日志/导出/错误消息；真实 key 不进仓库；`.workbuddy/` 不提交。

### 3.4 新契约（Phase 1/2 落地时以此为准）

- `ModelSpec`：见 `REFACTOR_PATH.md` 2.2.1；能力从 provider 级迁移到模型级；`FetchedModel` 兼容旧 id 形状。
- `ProviderAdapter` / `RequestContext`：见 2.2.2；`channel` 必须能表达“OpenAI 协议 + Rust 通道”（Go）；`buildHeaders` 注入自定义头；`sessionId` 由调用方按会话/用途提供。
- `ChatEvent` / 中性 `ReplyBlock`：见 2.2.3；旧 `MessageStreamEvent`/旧块通过 legacy translator 过渡；不要把 DeepSeek 专有字段写进通用类型。
- 会话运行时：见 2.2.4；`sessionPersistence` 不依赖 UI；`streamRunner` 不直接操作 zustand 全局状态之外的东西；`swarmRunner` 只通过统一 payload 调 provider。

---

## 4. 数据与兼容清单

### 4.1 不可改

- localStorage：`chat-demo:*` 全部已有键（`api-keys`、`provider`、`model`、`effort`、`fetched-models`、`swarm*`、`locale`、`theme-preference`、`accent`、`location`、`tts-voice`、`thinking`、`search`、`sider-collapsed` 等）。新键沿用前缀。
- IndexedDB：DB 名 `chat-demo`；`sessions`、`sessionSummaries`、`files`、`sessionsStaging`、`filesStaging` 的名字/keyPath；`sessionSummaries` 的 `fileIds` 多值索引。
- 消息树字段：`rootMessageId`、`parentId`、`selectedChildId`；`Session.messages` 保留所有分支。
- 旧归档可读；`schema.ts` 严格校验需要覆盖新旧字段，但旧包不能因此打不开。

### 4.2 允许/推荐

- 在 `Session`/`SessionSummary` 加可选字段（如 `pinned?`、`tags?`、`projectId?`）；旧数据缺省按未置顶/空标签处理；更新 `sessionSummaries` 时不要让旧字段丢失。
- 新增 IndexedDB store（记忆等）时递增 `DB_VERSION`；在 `upgrade` 中只增/只建索引；**不要**在 upgrade 里静默重写全部旧会话。
- `FetchedModel` 扩展可选元数据；读取端兼容字符串/`{id}` 旧值。
- 导出格式升版时：`format.ts`、`toArchive.ts`、`schema.ts`、`importArchive.ts`/`toLocal.ts` 同步改，并保留旧版本读取与测试样本；导入的“替换/合并”语义改变需显式 UI 选项。

### 4.3 迁移前必做

1. 导出备份；保存旧版 ZIP 样本。
2. 写/跑迁移测试：旧 DB（手工造或保留旧数据）→ 启动新代码 → 列表/打开/续写/导出 → 重新导入。
3. 记录回滚步骤（回退代码 + 使用备份；不依赖自动降级）。
4. 如改动影响数据结构，更新 `REFACTOR_PATH.md` 对应节与本文档。

---

## 5. 常见任务 SOP

### 5.1 加一个 provider / 模型 / 能力

**旧方式（仅存量维护，不再扩展）**：改 `providers.ts` 的 `PROVIDERS` + `client.ts` 特判。

**新方式（Phase 1 起）**：

1. 在 `ModelSpec` 声明模型（`context`、`output`、`inputModalities`、`thinking`、`effortSupport`、`search`、`price/quota`）；预置放配置，动态模型由 `listModels` 返回并合并。
2. 选择/新增 adapter：
   - 标准 Anthropic Messages：复用 `anthropic` adapter，只加 provider 配置与扩展字段；
   - OpenAI 兼容：复用 `openai-compatible` adapter；注意 channel（Rust/browser）、thinking/search 参数差异；
   - 新协议：新增 adapter 实现 `ProviderAdapter`；事件翻译到 `ChatEvent` 或 Phase 1 的 legacy 事件；
   - 特殊能力（如 Go session/UA）：放在该 adapter 的 `buildHeaders`/`RequestContext` 逻辑中，不能泄漏到公共层。
3. 在 registry 注册；`PROVIDERS`/`getProvider` 兼容导出自动反映。
4. 若走 Rust 侧：在 `src-tauri/capabilities/default.json` 加域名；必要时更新 Cargo/npm 版本并验证。
5. 关键路径：`streamMessage`、`completeOnce`、`verifyApiKey`、`fetchModels`（若支持）、`readUsage`（若支持）；**别漏掉标题/增强/蜂群/附件**。
6. 错误映射：补充 `errors.ts`/`client.ts` 的 `ERROR_TEXT_PATTERNS` 或 adapter 映射；新增 i18n 键必须中英成对。
7. 验证：mock 请求体/事件 + 真实 key 最小请求 + CDP；更新 `HANDOVER.md` / `CHANGES.md`。

### 5.2 加一个中性事件/块

1. 在 `events.ts` 定义事件、在 `chat/types.ts` 定义块；明确旧块→新块、新块→旧视图的映射。
2. 各 adapter 的流式翻译映射到该事件；不要只在某个 adapter 内改 UI 行为。
3. `reply.applyEvent` / `toRequestMessages` / `toAssistantParam` 处理事件与历史回传规则（尤其思考/签名/`read_link`）。
4. 视图（`view.ts`、`ReplyArea`、`SearchPanel`/`SourceCard`）消费中性块；旧会话读取走归一化。
5. 导出/导入兼容：若新块能落库/导出，升格式版本并补旧版读取；否则保持读时归一化。
6. 测试：mock SSE（含旧/新协议）、旧会话、续写、导出/导入。

### 5.3 拆 `store.ts`（Phase 3）

- **先冻结 facade**：列出所有导出与 `useChatStore` state 字段/选择器；写一份“迁移对照表”。
- **每次只搬一类职责**：持久化 → 流式执行 → 蜂群 → 标题；每个 PR 都能通过全量 CDP。
- **保留原有时序**：`prepareRequest → streamMessage → applyEvent → settleReply`、`pendingFiles`、`streamFlushes`、`titleRequests`、`sessionLoads` 的生命周期不要改变；拆出后加注释/断言。
- **不把 UI 状态塞进 runtime**：选择器订阅/面板开关等留在 store/组件；runtime 只处理对话运行。
- **不顺手改 DB**：拆 store 与 DB 迁移分 PR；先保证行为保持不变。

### 5.4 接入 OpenCode Go（Phase 1，BYOK 实验性）

1. 产品确认：实验性 BYOK；不内置额度、不共享 key、不代充/代理；默认不设为默认 provider；是否先向 `help@anoma.ly` 取得书面确认。
2. Adapter：`opencode-go`；base `https://opencode.ai/inference/go`；models `https://opencode.ai/inference/go/v1/models`；chat `/anthropic/v1/messages`（或按模型 `recommended_api` 分派）；usage `/v1/usage`；auth Bearer；`channel: 'rust'`。
3. 请求头：`User-Agent: LightSeek/<version>`、`x-opencode-session`；session 规则见 `REFACTOR_PATH.md` 2.2.4；验证 `tauri-plugin-http` 能否自定义 UA；不能则加最小 Rust command。
4. CORS/白名单：`OPTIONS` 预检不通、浏览器不能设 UA → Rust 侧；`default.json` 加 `https://opencode.ai/*`。
5. 模型：按 `type === 'chat'` 过滤；排除 `decision`/`embedding`、免费/贡献者模型；保留 `go.monthly_usage`、`training/zdr`、模态、limit 用于 UI/成本提示。
6. 错误：`401`、`403 EntitlementError`、免费模型 `403`、`400 MissingSessionID`、`429`/额度、上游 5xx；本地化提示+可操作建议。
7. 合规：UI 明示“实验性/BYOK/非官方支持/可能限流停权”；不做 CLI/SDK 桥接、登录态复用、逆向、伪造 coding 流量。
8. 验证：mock 检查 session 只发 Go；真实 Go key 跑 2 轮+流式、停止、错误、模型列表、usage；其他 provider 零影响；更新文档。
9. 若产品只做 OpenCode Console 按量：复用 adapter，base `https://opencode.ai/inference`，不需要 Go 的 session 强制；免费模型仍 403；优先作为正式入口。

### 5.5 Rust/Tauri

- 只加 `src-tauri/capabilities/default.json` 白名单；现有 `apply_system_proxy` 不动。
- 需要自定义 UA/安全凭据时才加 command；保持最小面；证明系统代理开/关都能工作。
- 构建前关闭运行中的 exe、清 `dist/`；`cargo` 代理在 `src-tauri/.cargo/config.toml`（已 gitignore）；`tauri-plugin-http` Cargo/npm 版本要一致。
- 打包后验证：干净构建、exe 启动不白屏、若新增白名单/命令做真实请求测试。

### 5.6 文档与提交

- 改动影响架构/数据/构建/验证时更新：`REFACTOR_PATH.md`（如路径变化）、`HANDOVER.md`、`CHANGES.md`、`DOCS.md`、`README*`（用户可见功能）。
- i18n 键成对：`src/i18n/zh.ts` + `en.ts`。
- 提交排除 `.workbuddy/`；不提交 `src-tauri/target/`、`dist/`、Key/会话/截图中的个人信息；遵循仓库提交信息风格（`feat:` / `fix:` / `docs:`）。
- 重构期间小步提交、每提交可构建；不要“大爆炸”合并。

---

## 6. 当前任务与下一步（建议执行顺序）

### 6.1 立即（已完成拍板）

- [x] 既有未提交改动已拆分为 `9be0800`（功能改动）与 `4d3eded`（重构文档），并切出 `refactor/01-adapter`。
- [x] 开放问题已拍板：优先接入 OpenCode Go BYOK 实验性聊天（不向官方确认）、使用零依赖 `node --test`、仅在 Tauri 现有能力内加白名单不增 Rust command、严格向后兼容旧数据/ZIP v3、Phase 1 验收后可直接进入 Phase 2。

### 6.2 Phase 0（基线）

- [ ] 备份用户数据 + 旧版归档样本（需用户在真实应用内执行「设置 → 导出历史」留存样本）。
- [x] 跑通 CDP mock 基线（零异常、DeepSeek、Qwen 关思考、OpenCode Go 流式与 403 本地化报错）。
- [x] 落地零依赖 `node --test` 纯函数测试（`tests/ts-loader.mjs`、`tests/baseline.test.ts`、`tests/adapters.test.ts`，18/18 通过）。

### 6.3 Phase 1（协议适配，已完成代码与 mock 验收）

- [x] 新建 `src/services/api/adapters/types.ts`，落 `ModelSpec` / `RequestContext` / `ProviderAdapter`。
- [x] Anthropic adapter（`adapters/anthropic.ts`）：迁移 `buildAnthropicWireBody`、stream/completeOnce/verify/listModels；DeepSeek 扩展收进配置。
- [x] OpenAI 兼容 adapter（`adapters/openai-compatible.ts`）：迁移 `toOpenAI*`、`buildOpenAIBody`、`streamOpenAIEndpoint`；支持 `rust` / `browser` 双通道与 Qwen 思考/搜索。
- [x] `providers.ts` / `client.ts` 改为薄 facade；保留全部既有导出；`store.ts` 仅做 3 处 `sessionId` 透传，未拆内部实现。
- [x] 请求上下文/自定义头注入；`x-opencode-session` 与 `User-Agent` 仅在 OpenCode Go 发送，不泄漏给其他厂商。
- [x] OpenCode Go BYOK 实验性 adapter（`adapters/opencode-go.ts`）+ `src-tauri/capabilities/default.json` 白名单 + 本地化错误映射 + 设置页实验性提示。
- [x] 静态检查（`tsc`、`oxlint`）、单测（18/18）、生产构建（`rspack build`）与 CDP mock 验证通过。
- [ ] 待真实环境抽测：使用真实 OpenCode Go API Key 在 Tauri 桌面端实测 `tauri-plugin-http` 自定义 `User-Agent`、`x-opencode-session`、`/v1/models` 与 `/v1/usage`。

### 6.4 后续（Phase 2/3，评审通过后）

- Phase 2：中性事件/块；`reply`/view 迁移；system prompt/标题/语音 key/PDF 修正；旧会话/导出回归。
- Phase 3：拆 `store.ts`；runtime/facade；全量 CDP 回归；Go session 稳定性测试。
- Phase 4：按产品优先级选择（记忆、会话搜索、成本、回复保险、引用核验、多模型对比、隐私、语音、自定义端点/本地模型）。

> 任务状态以本清单 + 责任人维护；完成后把本节的“当前状态”更新到新 HEAD，并同步 `DOCS.md`。

---

## 7. 验证与验收

### 7.1 本机环境与命令

本机 `pnpm` 未安装；PATH 参考：

```powershell
$env:PATH = "D:\Rust\cargo\bin;C:\Program Files\nodejs;F:\Tools\Git\cmd;F:\Tools\gh\bin;" + $env:PATH
```

常用检查（在仓库根目录）：

```powershell
.\.node_modules\.bin\tsc.cmd -p tsconfig.json
.\.node_modules\.bin\oxlint.cmd src rspack.config.ts
$env:NODE_ENV = "production"
.\.node_modules\.bin\rspack.cmd build -c rspack.config.ts
.\.node_modules\.bin\tauri.cmd build
```

构建前：关闭运行中的 Light_Seek；手动 `Remove-Item -Recurse -Force dist`；不要在静态服务器占用 `dist/` 时构建。详见 `HANDOVER.md` 第三节。

### 7.2 静态 + 运行时

- 静态三项全过 ≠ 能跑（历史 TDZ 白屏是运行时错误）；任何 UI/store/适配器改动必须走 CDP/真实窗口验证。
- CDP mock 方法：起本地静态服务器 → 独立 `--user-data-dir` 的无头 Chrome → 连接 `http://127.0.0.1:9444/json/list` → `Fetch.enable` 拦截厂商域名并返回 mock SSE/JSON → `Runtime.evaluate` 写假 Key/设置 → `Page.captureScreenshot`。具体注意点见 `HANDOVER.md` 第六节 2。
- 真实 WebView2 调试：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333"` 启动 release exe，连 `/json/list`；不要干扰用户正在运行的应用；改设置前记录原值，验证后写回。
- 真实 key 仅放本机临时 harness/环境变量；不写仓库/日志/截图；测试结束清理进程。

### 7.3 重构验收基线（每阶段必过）

1. **构建**：`tsc`、`oxlint`、`rspack build` 全过；必要时 `tauri build` 成功。
2. **用户主路径**：新会话发送 → 流式正文/思考 → 停止/重新生成/续写 → 编辑/分支切换。
3. **附件**：Files API（DeepSeek）/内联（其他）路径；上传失败/重试；Qwen PDF 提示。
4. **搜索/引用/思考**：DeepSeek、MiniMax、Qwen；强制思考模型；错误/空结果。
5. **标题**：自动标题（DeepSeek 与非 DeepSeek）、手动重命名取消。
6. **蜂群**：成员/主导、跨厂商、会话切换隔离、失败/停止保留卡片、成功关闭面板。
7. **会话管理**：多会话切换/缓存、删除、导入/导出、旧会话打开。
8. **错误**：401/403/429/400/网络/断流/DashScope 错误体；本地化提示。
9. **Go（如做）**：session 只发 Go、UA、模型过滤、额度/错误、真实 key 两轮+流式。
10. **数据**：旧 DB/旧归档可读；升级后不丢；导出/重新导入通过。

### 7.4 交接完成定义（Definition of Done）

- 代码/文档已提交（排除 `.workbuddy/`）；工作区干净（或明确说明遗留项）；
- 当前 HEAD、分支、下一步、阻塞项写进本文档；
- 基线验证结果（静态/CDP/真实 key/打包）有记录；
- 未决问题已列明负责人/截止时间；
- 没有把 Key、session、个人会话/截图写入仓库。

---

## 8. 已知坑与注意事项

| 坑 | 说明/规避 |
| --- | --- |
| `pnpm` 不存在 | 用 `node_modules\.bin\*.cmd`；命令见 7.1 |
| 构建前 exe 占用 / `dist` 被占用 | 关闭 Light_Seek；先删 `dist/`；不要在静态服务器占用时构建 |
| 静态检查漏运行时错误 | 选择器/闭包/TDZ 必须 CDP/真实窗口验证 |
| `tauri-plugin-http` 版本对齐 | Cargo 与 npm 版本一致（当前 2.10.0）；改版本需同步 |
| 代理/网络 | Rust reqwest 不读 Windows 系统代理，`apply_system_proxy` 必须在插件初始化前；Go 走 Rust 时会继承；验证代理开/关 |
| Go CORS/UA | 浏览器直连不行；必须 Rust；先实测自定义 UA，否则加最小 command |
| Go session | 每会话稳定；不同会话不同；只发 Go；缺 session 可能 400；切厂商不能复用 |
| Go 模型列表 | 模型在 `/inference/go/v1/models`，聊天在 `/inference/go/openai/v1/...` 或 `/anthropic/v1/...`；不要把 `/v1/models` 当成聊天 base 的子路径；排除 decision/embedding/免费模型 |
| 模型能力 | 不要用 provider 级 flag 代表所有模型；Go 尤其异构；UI 开关按当前模型；强制思考不要下发 `disabled` |
| 内部事件 | 不要继续把别家搜索塞进 `deepseek_web_search`；Phase 2 过渡期保留 legacy translator，Phase 5 清理 |
| 标题 | 手动重命名取消自动标题；非 DeepSeek 标题不阻塞回复；标题请求不要混入主回答 block |
| 回复归属 | 续写/重生成/重传用消息自己的 provider，不用当前选中厂商 |
| 分支/导入 | 不破坏 `parentId/selectedChildId`；导入是暂存+替换；先备份 |
| 导入/导出格式 | 升版本必须双读；旧归档样本必须回归；严格 schema 不能拒绝旧数据 |
| 存储迁移 | DB upgrade 目前只建 store；任何迁移必须显式、可测试、可回滚；不要全库重写 |
| 语音 | `useVoiceInput` 当前用当前 provider key，仅因按钮仅 DeepSeek 显示才正确；放开前必须改为 DeepSeek key / 独立 speech 配置 |
| 额外 API 请求 | 标题、提示词增强、蜂群汇总、verify 都会发请求；Go 要统一带 session/UA，注意标题/增强不要带主会话上下文 |
| 真实 key | 不写仓库/日志/导出；截图不要含 Key/个人会话；`.workbuddy/` 不提交 |
| 并发改动 | 当前工作区已有未提交功能；开工前提交/暂存；重构期间冻结新功能；小 PR |
| 上游代码原则 | `api/types.ts`、`sse.ts`、`branches.ts`、`db.ts` 是稳定基座；不要为了重构而重写它们 |

---

## 9. 协作规范

- **分支**：`refactor/01-adapter`、`refactor/02-events`、`refactor/03-runtime`；每个阶段可独立评审/合并；不把三个阶段混成一个巨型 PR。
- **提交**：小步、可构建；提交信息说明“改了什么/为什么”；重构提交与功能提交分开；不提交 `.workbuddy/`、`dist/`、`target/`、Key、临时 harness。
- **接口冻结**：Phase 1 结束评审并冻结 `ProviderAdapter`/`ModelSpec`；Phase 2 结束冻结 `ChatEvent`/中性块；变更需同步 `REFACTOR_PATH.md` 与相关调用方。
- **范围控制**：重构期间只修 bug/迁移现有可能；新需求进入 Phase 4 backlog。当前未提交的模型级思考/搜索属于已在进行的功能，作为 Phase 1 回归项保留。
- **文档同步**：架构/契约/数据/验证变化必须更新 `REFACTOR_PATH.md`、`HANDOVER.md`、`CHANGES.md`、`DOCS.md`（按影响范围）；README 仅在用户可见功能变化时更新。
- **沟通**：遇到数据契约/Go 合规/产品定位/测试框架等未决问题，先停下来记录到“开放问题”，不要自行扩大范围或做破坏性假设。

---

## 10. 交接清单（签收用）

- [ ] 已阅读 `REFACTOR_PATH.md`、本文、`HANDOVER.md` 第四/六节、`CHANGES.md` 关键节。
- [ ] 已确认当前 HEAD/分支/工作区未提交改动及提交人。
- [ ] 已拿到数据备份与旧版归档样本（或知道如何生成）。
- [ ] 已确认 Go 定位（BYOK 实验/Console 按量/暂缓）与合规口径。
- [ ] 已确认测试方案（是否引入单测；CDP harness 位置）。
- [ ] 已确认 Rust 扩展许可（自定义 UA/凭据存储）。
- [ ] 已确认 Phase 1 负责人/评审人/时间盒与分支。
- [ ] 已验证本机命令可用（tsc/oxlint/rspack；必要时 tauri）。
- [ ] 已记录当前已知问题与不变量（第 2.3/3.3 节）。
- [ ] 已约定文档/提交/并发协作规则。

**交接签名/日期**：____________________

---

## 附录 A：关键导出与调用方速查

| 模块 | 关键导出 | 主要调用方 |
| --- | --- | --- |
| `services/chat/store.ts` | `useChatStore`、`sendMessage`、`regenerateReply`、`editMessage`、`continueReply`、`retryUpload`、`stopReply`、`selectSession`、`renameSession`、`removeSession`、`replaceHistory` 等 | `App.tsx`、`ChatInput`、`SwarmRosterModal`、`AssistantMessage`、`UserMessage`、`MessageList`、`Sider`、`SessionItem`、`MobileHeader`、`CollapsedSider`、`SettingsDialog`、`backup.ts`、`exportMarkdown.ts` |
| `services/api/client.ts` | `streamMessage`、`completeOnce`、`fetchModels`、`verifyApiKey`、`uploadFile`、`deleteFile`、`request`、`ApiError`、`API_ORIGIN` | `store.ts`、`settings`、`speech`、`errors`、`readAloud`、`useApiKeyForm`、`SettingsDialog` |
| `config/providers.ts` | `PROVIDERS`、`getProvider`、`ModelConfig`、`ProviderConfig`、`modelThinkingMode`、`modelSupportsSearch` | `client.ts`、`store.ts`、`ChatInput`、`settings.ts`、`SwarmRosterModal` 等 |
| `services/chat/db.ts` | `loadSession*`、`saveSession`、`renameSession`、`deleteSession`、`loadFile`、暂存/提交 | `store.ts`、`attachments.ts`、`useFileView`、`backup.ts`、`exportMarkdown.ts` |
| `services/chat/history/*` | 导出/导入/格式/校验 | `SettingsDialog`、`backup.ts` |

> 精确行号随改动变化；以函数名搜索为准。原有 `HANDOVER.md` 的代码地图仍可作为目录级参考。

## 附录 B：当前关键文件参考

- 重构路径与契约：`REFACTOR_PATH.md`
- 日常开发交接（环境/构建/功能/验证）：`HANDOVER.md`
- 变更说明：`CHANGES.md`
- 文档索引/代码地图/键名：`DOCS.md`
- 核心实现：`src/config/providers.ts`、`src/services/api/client.ts`、`src/services/api/parseEvent.ts`、`src/services/api/types.ts`、`src/services/chat/store.ts`、`src/services/chat/reply.ts`、`src/services/chat/types.ts`、`src/services/chat/db.ts`、`src/services/chat/branches.ts`、`src/services/chat/history/*`、`src/services/settings.ts`
- Rust/桌面：`src-tauri/capabilities/default.json`、`src-tauri/src/lib.rs`、`src-tauri/tauri.conf.json`

---

## 变更记录

| 日期 | 版本 | 变更 |
| --- | --- | --- |
| 2026-12-15 | v1 | 初稿：交接范围、当前状态、三接缝约定、数据清单、SOP、任务、验证、风险、签收清单 |
