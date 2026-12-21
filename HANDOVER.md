# Light_Seek 开发交接文档

面向接手本项目的开发者。读完这一篇即可独立完成环境配置、构建打包、架构定位、功能开发、自动化测试与发布。

> 最后更新：2026-12-21。
> 当前版本：`0.2.0`（`DB_VERSION = 12`，`EXPORT_FORMAT_VERSION = 4`）；默认与活跃分支：`light_seek-dev`。
> `技术增强规格书.md` 规划的四大模块（Phase A–C）已于 `v0.2.0` 全部落地，仍在生效的架构约束、行为不变量与数据契约统一汇总于本文。

## 一、项目定位与当前快照

Light_Seek 是基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）二次开发的 Windows 桌面 AI 聊天应用。

核心产品边界：**零后端、本地优先、专注把「聊天」做深，不做 Agent 任务编排工作台**。所有能力都围绕多模型对话、思考、联网/链接阅读、附件、蜂群对比、会话分支与 Markdown 输出展开。

| 项 | 当前值 |
| --- | --- |
| 仓库位置 | `F:/Automation/Light_Seek` |
| GitHub | `https://github.com/haorantang1999/Light_Seek` |
| 默认 / 当前分支 | `light_seek-dev`（跟踪 `origin/light_seek-dev`） |
| 技术栈 | React 18 + TypeScript 7 + Zustand 4 + Rspack 2；Tauri v2（2.13）+ Rust（edition 2024） |
| 许可证 | MIT（保留上游 `Copyright (c) 2026 DeepSeek`） |
| 当前版本 | `0.2.0`（`package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml`） |
| 数据基线 | IndexedDB `chat-demo`（`DB_VERSION = 12`，含 `marginThreads` / `searchEntries` / `marginThreadsStaging`），历史归档 ZIP `export_format_version = 4`（向下兼容 v1–v3） |
| 自动化验证 | 零依赖 `node --test` 84 项 + Rust `cargo test` 2 项 + 附件准入 510 状态穷尽模型检验（`verify/attachment-policy.check.mjs`） |

## 二、当前功能一览

| 模块 | 状态与说明 |
| --- | --- |
| Tauri v2 桌面外壳与安全加固 | 完成；内置 Windows 系统代理继承（`apply_system_proxy`）、`dragDropEnabled: false`、Windows 凭据管理器加密存储 API Key（`keyring` + 自动迁移 + 固定 12 位掩码）、Rust 侧 `fetch_public_url`（SSRF + DNS 二次校验 + 重定向逐跳校验）、收紧 `tauri.conf.json` CSP 与 `capabilities/default.json` 6 厂商域名白名单 |
| 全局快捷键悬浮快问 | 完成；`tauri-plugin-global-shortcut`（默认 `Alt+Space`，设置页支持录制与切换快问默认模型），无边框置顶 `quick-ask` 小窗（`?mode=quick-ask`）、手动确认剪贴板胶囊、流式快答与一键转入主窗口新建会话 |
| 六家厂商接入 | DeepSeek / MiniMax / Kimi / Qwen / GLM + **OpenCode Go (Beta)** 实验性 BYOK；聊天框内可直接切换厂商、模型、思考强度与 `/slash` 对话透镜（含 `/concise` `/devil` `/review` `/bilingual` 及自定义透镜）；支持 Qwen 桌面端可选走 Rust HTTP 通道 |
| OpenCode Go 多协议 | 无硬编码易过期预置；`/v1/usage` 校验 Key（403/404 回退实时 `/v1/models`）；保存 Key 或切换厂商时自动拉取目录；支持全部 **32 个对话模型**，按模型元数据自动路由 4 条协议（OpenAI Chat Completions / Anthropic Messages / OpenAI Responses / Google Gemini `generateContent`），剔除 5 个 decision + 3 个 embedding 非对话模型 |
| 阅读流、旁注追问与引用托盘 | 完成；助手文本划词浮动工具条、独立隔离的页边旁注线程（`MarginThread`，默认降一档思考，主线零污染）与「并入主线」、跨消息多片段引用托盘（上限 8 条，打通划词与代码块点击/Shift+点击行号引用）、长回复智能浮动大纲（TOC / 刻度轨） |
| 蜂群 v2、分支 Diff 与并排竞技场 | 完成；蜂群 `swarmSnapshot` 随汇总消息落库、成员一键「扶正为分支」（精准保留原 `providerId`/`model`）、可选第二轮匿名交叉质询（`方案 A/B/C` 去标识化，单成员成功自动降级跳过）、兄弟分支词级/行级 Diff 弹窗、2–3 栏带完整历史的并排盲测竞技场（Arena） |
| 全分支本地秒搜（`Ctrl+K`） | 完成；`searchEntries` 增量索引与启动空闲惰性回填（每批 10 会话），支持中文双字+英文词检索与过滤器（厂商/含代码/时间范围），命中隐藏分支时自动逐层回溯激活祖先路径并高亮定位 |
| 只读微渲染沙盒与增强 Markdown | 完成；统一右侧抽屉 `RightUtilityDrawer`（来源/旁注/沙盒预览三合一），`<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 无同源权限 HTML/SVG 预览（默认零外网，可选显式放行静态 HTTPS CDN）、小尺寸 SVG 气泡内联渲染与 SVG/PNG 导出、GFM 表格复制 TSV / 导出带 UTF-8 BOM 的 CSV / 复制 Markdown、代码块行号与 `diff` 复制纯净变更后代码 |
| 附件、PDF 与 URL 预抓取 | DeepSeek 走 Files API；其余厂商走内联（图片 4096px 压缩转 base64、文本抽正文）；不支持原生 PDF 的通道/模型由 `pdfjs-dist` 在客户端自动抽取文本；全厂商发送前本地统一拦截不支持视觉的图片/原生 PDF；桌面端公网 URL 预抓取走 Rust `fetch_public_url` 安全校验 |
| 自动标题、导出与语音 | DeepSeek 走服务端流式 `title`，非 DeepSeek / 蜂群 / Arena / 快问转入均支持回退标题；Markdown 导出支持勾选附带蜂群成员原始回答与旁注记录（`<details>`）；历史归档 ZIP v4（兼容 v1–v3，暂存+单事务原子替换）；语音仅 DeepSeek；中英文 + 明暗 + 7 套主题色 |

## 三、环境与构建

### 前置依赖

Node.js 22.12+、Rust 1.92+、Windows MSVC 生成工具（VS BuildTools + Windows SDK）。

### 本机 PATH 硬规则

本机**未安装 `pnpm`**，`cargo`、`git`、`gh` 不在默认 PATH。已验证路径：

- Node：`C:\Program Files\nodejs`
- cargo / rustc：`D:\Rust\cargo\bin`
- git：`F:\Tools\Git\cmd`
- gh：`F:\Tools\gh\bin`

PowerShell 会话中先补 PATH，再直接调用 `node_modules\.bin\` 下的可执行文件：

```powershell
$env:PATH = "D:\Rust\cargo\bin;C:\Program Files\nodejs;F:\Tools\Git\cmd;F:\Tools\gh\bin;" + $env:PATH
```

### 常用命令对照

| `package.json` 脚本 | 本机 PowerShell 等价命令 | 用途 |
| --- | --- | --- |
| `pnpm type` | `.\node_modules\.bin\tsc.cmd -p tsconfig.json` | TypeScript 类型检查 |
| `pnpm lint` | `.\node_modules\.bin\oxlint.cmd src rspack.config.ts` | oxlint 静态检查 |
| `pnpm test` | `node --import ./tests/ts-loader.mjs --test tests/*.test.ts` | 84 项零依赖单测与属性/流程测试 |
| — | `Push-Location src-tauri; cargo test; Pop-Location` | Rust 侧 SSRF/DNS 单元测试 |
| — | `node --import ./tests/ts-loader.mjs verify/attachment-policy.check.mjs` | 附件准入 510 状态穷尽模型检验 |
| `pnpm build` | `$env:NODE_ENV="production"; .\node_modules\.bin\rspack.cmd build -c rspack.config.ts` | 生产构建前端到 `dist/` |
| `pnpm tauri:dev` | `.\node_modules\.bin\tauri.cmd dev` | 启动桌面开发窗口（端口 8090） |
| `pnpm tauri:build` | 先清 `dist/` 并 `rspack build`，再 `.\node_modules\.bin\tauri.cmd build` | 构建 `Light_Seek.exe` 与 MSI/NSIS 安装包 |

### 产物路径（当前 `0.2.0`）

- 主程序：`src-tauri/target/release/Light_Seek.exe`（约 16.7 MiB；桌面快捷方式 `Light_Seek.lnk` 直接指向该文件）
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/Light_Seek_0.2.0_x64-setup.exe`（约 5.78 MiB）
- MSI 安装包：`src-tauri/target/release/bundle/msi/Light_Seek_0.2.0_x64_en-US.msi`（约 7.36 MiB）

### 构建踩坑点

1. **构建前先关闭正在运行的 `Light_Seek.exe`**：进程占用会导致链接或替换失败，先用 `Get-Process -Name Light_Seek` 确认。
2. **先手动删掉 `dist/` 再构建**：`Remove-Item -Recurse -Force dist`，避免 rspack `output.clean` 被外部守卫或静态服务占用拦截。
3. **`tauri-plugin-http` 版本对齐**：`package.json` 与 `src-tauri/Cargo.toml` 必须保持一致（当前均为 `2.10.0`）。
4. **`tauri.conf.json` 无 `beforeBuildCommand`**：必须先执行 `rspack build` 再执行 `tauri build`；只改前端不重打包，exe 不会生效。
5. **cargo 代理配置在 `src-tauri/.cargo/config.toml`**（已 gitignore，换机需自配）。
6. **不要把 `dragDropEnabled` 改回 `true`**：Tauri 原生文件拖拽会截断 DOM `drop` 事件导致输入框拖拽上传失效，现配置为 `false`（[tauri.conf.json](./src-tauri/tauri.conf.json)）。

### 版本号同步位置

升级版本时同步三处，产物名随版本变化：

- `package.json` → `version`
- `src-tauri/tauri.conf.json` → `version`
- `src-tauri/Cargo.toml` → `version`（`Cargo.lock` 在下次构建自动更新）

## 四、架构总览（三接缝架构）

项目已完成协议适配、内部事件、会话编排三道接缝重构。依赖方向严格单向：

```text
components/*
   └─► services/chat/store.ts (兼容 facade)
          └─► services/chat/runtime/* (state / requestPrep / streamRunner / swarmRunner / sessionPersistence / titleService)
                 └─► services/chat/{reply,types} (中性事件合并与上下文构造)
                        └─► services/api/{client,events} (薄 facade + ChatEvent 翻译)
                               └─► services/api/adapters/* (anthropic / openai-compatible / openai-responses / gemini / opencode-go / http)
                                      └─► 厂商 HTTP (Rust tauri-plugin-http 或 浏览器直连)
```

### 分层红线

- **禁止反向依赖**：`types/common.ts` 零内部依赖用于打破类型环；`adapters/*` 与 `runtime/*` 不得导入 `components/*`；`reply.ts` 不得导入 `client.ts`；UI 不得绕过 facade 直接调用具体 adapter。
- **禁止厂商特判上浮**：`providerId === ...` 与协议细节留在 `config/providers.ts` 与 `adapters/*`；UI 与 `runtime/*` 统一读取 `ModelSpec` 能力。
- **禁止泄漏厂商私有头**：`x-opencode-session` 与自定义 `User-Agent` 仅在声明 `requiresSession: true` 的 `opencode-go` adapter 中发送，绝不泄漏到其他厂商。

### 接缝 1：协议适配层（`src/services/api/adapters/*` + `src/config/providers.ts`）

#### HTTP 通道与代理

- **Rust 侧通道（`rustFetch` / `tauri-plugin-http`）**：DeepSeek、MiniMax、Kimi、GLM、OpenCode Go 均走 Rust 侧绕开 CORS 预检与浏览器 UA 限制；`src-tauri/src/lib.rs` 的 `apply_system_proxy()` 在插件初始化前读取 Windows 注册表系统代理写入 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`。
- **浏览器直连通道（`webFetch`）**：默认仅 Qwen（`/compatible-mode/v1` 返回 `Access-Control-Allow-Origin: *`）；桌面端在设置页提供「Qwen 走桌面端 Rust 通道」开关（`qwenRustChannel`），开启后统一改由 `tauri-plugin-http` 转发，免受浏览器 CORS/连接限制。
- **Tauri HTTP 权限与公网 URL 预抓取**：`src-tauri/capabilities/default.json` 已从通配符收紧为 6 家官方厂商域名白名单（`api.deepseek.com`、`api.minimax.cn`、`api.moonshot.cn`、`dashscope.aliyuncs.com`、`open.bigmodel.cn`、`opencode.ai`）；非 DeepSeek 的公网 URL 正文预抓取在桌面端统一下沉至 Rust 自定义命令 `fetch_public_url`（`src-tauri/src/url_fetch.rs`），执行静态 SSRF + DNS 解析 IP 二次校验 + `resolve_to_addrs` 防 DNS Rebinding + 手动重定向逐跳复验 + 8s 超时 + 512 KB 体积截断。

#### 适配器与路由矩阵

| 文件 | 职责 |
| --- | --- |
| `adapters/types.ts` | `ProviderAdapter`、`RequestContext`、`ModelSpec`、`UsageSnapshot` 统一契约 |
| `adapters/http.ts` | `rustFetch`/`webFetch`、`sendRequest`、`verifyEndpoint`、`ApiError`、多形态错误体解析与 `ERROR_TEXT_PATTERNS` 本地化 |
| `adapters/anthropic.ts` | DeepSeek / MiniMax / Kimi / GLM 公共 Anthropic Messages 适配；处理 DeepSeek 扩展字段、MiniMax `web_search_20250305` 分片 JSON 拼装、GLM `reasoning_effort` |
| `adapters/openai-compatible.ts` | OpenAI Chat Completions 适配（Qwen 思考/搜索方言 + 标准方言，支持 `reasoning_content` / `reasoning` / `reasoning_details` 解析） |
| `adapters/openai-responses.ts` | OpenAI Responses API 适配（`/openai/v1/responses` 流式与单次请求、图片/PDF `input_file`、`reasoning.effort` 档位映射与 GPT 思考摘要） |
| `adapters/gemini.ts` | Google Gemini API 适配（`/google/v1beta/models/{model}:streamGenerateContent?alt=sse` 与 `:generateContent`、图片/PDF `inlineData`、`thinkingConfig` 思考与正文分离） |
| `adapters/opencode-go.ts` | OpenCode Go 实验性 BYOK 多协议路由适配器（见下方专项说明） |
| `adapters/index.ts` | 适配器工厂单例缓存、`buildRequestContext`、持久化模型元数据回调注册 `setSavedModelResolver` |

#### OpenCode Go (Beta) 专项说明

- **无硬编码预置**：`providers.ts` 中 `opencode-go` 的 `models: []`、`defaultModel: ''`，彻底避免模型轮换导致预置失效。所有模型从公开端点 `GET https://opencode.ai/inference/go/v1/models` 动态拉取并持久化到 `chat-demo:fetched-models`（保留 `label` / `recommendedApi` / `thinking` / `thinkingApi` / `effortValues` / `inputModalities`）。
- **API Key 校验与自动同步**：`verify()` 优先调用 `GET /inference/go/v1/usage`（零推理消耗、不依赖具体模型名）；`401`/网络错误直接失败；仅在 `403/404`（如缺少 `Usage:Read` 权限的受限 Key）时实时拉取 `/v1/models` 并挑选付费标准模型做兜底校验。Key 保存成功或首次切到无缓存的动态厂商时，`syncDynamicModels()` 自动去重拉取模型列表。
- **4 协议路由与目录过滤**：从 40 个官方目录项中保留全部 **32 个 `type === 'chat'` 对话模型**（剔除 5 个 `decision` 与 3 个 `embedding`），按 `item.api` 与 `recommended_api` 自动路由至 `openai`（20 个）、`anthropic`（6 个）、`responses`（5 个）、`gemini`（1 个），并将 `featured` 模型置前。
- **Anthropic 思考协议分流（`buildOpenCodeAnthropicBody`）**：
  - `adaptive` 模型（如 `claude-haiku-5-5`）：开启思考发 `thinking: { type: "adaptive" }` + `output_config: { effort }`；关闭思考仅发 `thinking: { type: "disabled" }` 且不发 `output_config.effort`。
  - `budget` 模型（如 `qwen4-max`、`qwen3.8-*`、`qwen3.7-plus`、`minimax-m3`）：开启思考发 `thinking: { type: "enabled", budget_tokens }`（`1024 / 4096 / 8192 / 16384`，严格 `< max_tokens`），不附带可能冲突的 `output_config.effort`。
- **会话与隐私隔离**：仅 `opencode-go` 携带 `Authorization: Bearer`、`User-Agent: LightSeek/<version>` 与按会话稳定的 `x-opencode-session`；`/v1/models` 与 `/v1/usage` 不带 `x-opencode-session`。

### 接缝 2：中性事件流（`src/services/api/events.ts` + `src/services/chat/reply.ts`）

- `client.ts` 暴露 `streamChatEvents()`，经 `legacyEventToChatEvent()` 将所有适配器产出的流式事件统一转为协议无关的 `ChatEvent`（`start` / `text_start` / `text_delta` / `thinking_start` / `thinking_delta` / `signature_delta` / `citation` / `search_use` / `search_result` / `fetch_result` / `client_tool_use` / `stop`）。
- `reply.ts` 的 `applyChatEvent()` 消费 `ChatEvent` 更新 `AssistantMessage.blocks`。
- DeepSeek 官方身份 `SYSTEM_PROMPT` 仅在 `providerId === 'deepseek'` 时下发，避免非 DeepSeek 厂商收到错误身份声明。

### 接缝 3：会话运行时（`src/services/chat/store.ts` + `runtime/*`）

`store.ts` 保留全部对外导出作为兼容 facade（并新增 `promoteSwarmMemberToBranch`、`activateSessionBranchPath`、`setSessionLens`、`sendArenaMessage`、`handoffQuickAskToSession`），实际运行逻辑拆在 `src/services/chat/runtime/`：

| 模块 | 职责 |
| --- | --- |
| `runtime/state.ts` | `useChatStore`、`runtimeState`、`currentModel`（经 `defaultModelFor` 兼容动态厂商）、`createReply`、缓存 LRU 淘汰（上限 5）、中断回复收尾 |
| `runtime/requestPrep.ts` | 附件准入单一真源（`shouldExtractPdfText` / `fileNeedsVision` / `fileAllowedForModel`）、DeepSeek 身份严格隔离的系统提示拼装 `composeSystemPrompt`、引用托盘前缀 `applyQuotesToUserMessage`、主线零污染构造 `buildMainBranchRequestMessages`、旁注隔离构造 `buildMarginRequestMessages`、Files API 补传与内联 PDF 抽正文 |
| `runtime/streamRunner.ts` | 单会话流式消费（`requestAnimationFrame` 节流刷新）、非 DeepSeek URL 预抓取注入、错误收尾与回退标题触发 |
| `runtime/swarmRunner.ts` | 蜂群 v2 状态机：并发初稿 → 可选第二轮匿名交叉质询（`方案 A/B/C`，`<2` 成功自动跳过）→ 主导汇总并将完整 `swarmSnapshot` 写回汇总消息落盘 |
| `runtime/arenaRunner.ts` | 2–3 栏并排盲测竞技场并发运行器（完整下发多轮历史、共享附件/URL 预抓取缓存、单栏中止/报错互不影响、`pickArenaWinner` 揭晓并锁定胜出分支） |
| `runtime/marginRunner.ts` | 划词页边旁注追问独立流式运行器（默认降一档思考，仅写 `marginThreads` 表不碰主树）与一键「并入主线」`mergeMarginThreadToMain` |
| `runtime/sessionPersistence.ts` | 会话加载去重、防覆盖竞态持久化、会话落盘后触发 `indexSessionIncremental` 增量更新本地检索索引、`historyEpoch` 防导入/删除串写 |
| `runtime/titleService.ts` | 流式标题写入、`cleanGeneratedTitle`（幂等清理引号/标点/截断 40 字符）与非 DeepSeek 隔离上下文回退标题 |

### 必须守住的行为不变量

1. **会话并发与归属**：每会话同时最多一个流；`AssistantMessage.providerId` 决定续写/重生成/重传的厂商、Key 与附件策略，禁止回退到当前选中厂商。
2. **附件准入一致性**：UI 添加文件、发送前校验与蜂群每成员准备共用 `fileAllowedForModel()`，禁止绕过或按厂商错误共享不同视觉能力的准备缓存。
3. **蜂群与旁注隔离不变量**：蜂群成员不带会话历史与 DeepSeek `SYSTEM_PROMPT`，运行态与阵容弹窗按会话隔离，汇总完成后将成员原始结果与交叉质询清单以只读 `swarmSnapshot` 落库（支持一键扶正为真实 `providerId`/`model` 的兄弟分支）；页边旁注线程在未显式点击「并入主线」前，严格不得进入主分支下一轮请求体。
4. **标题与透镜身份隔离**：手动重命名取消自动标题；回退标题失败静默忽略；`composeSystemPrompt` 确保 `SYSTEM_PROMPT` 仅发给 `deepseek`，对话透镜 `instructionPatch` 作为独立段落拼装，绝不将 DeepSeek 身份注入其他厂商。
5. **数据契约向后兼容**：
   - localStorage `chat-demo:*` 全部既有键名不可改；桌面端启动由 `src/services/keyring.ts` 自动将旧版 `chat-demo:api-keys` / `chat-demo:api-key` 迁移至 Windows 凭据管理器并回读校验，仅全部成功才清除明文，失败时保留原配置并提示。
   - IndexedDB 库名 `chat-demo`（`DB_VERSION = 12`）在既有 5 个 store 基础上以非破坏升级新增 `marginThreads`（`by_session` / `by_host_msg`）、`searchEntries`（`by_session` / `by_updated`）与 `marginThreadsStaging`；删除会话级联清理关联旁注与索引；导入坚持「暂存 → 单事务原子替换（含 `marginThreads`）」。
   - 历史归档 ZIP `EXPORT_FORMAT_VERSION = 4`（支持 `margin_threads.json` 与 `swarm_snapshot`/`quotes`/`active_lens_id`/Arena 字段，并在导出时通过 `idMap` 自动重映射旁注 `hostMessageId`），导入端完全兼容 v1–v4。
6. **隐私与安全**：Key（桌面端存 Windows 凭据管理器，固定 12 位掩码永不回传长度）、sessionId、UA 不进日志与导出；只读 HTML/SVG 预览 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 严禁 `allow-same-origin`；真实 Key 与 `.workbuddy/` 不进仓库。

## 五、常见开发任务 SOP

### 加一家新厂商 / 新协议

1. 先实测 CORS 预检（`OPTIONS` 无 `Access-Control-Allow-Origin` 则走 Rust 通道）与鉴权端点。
2. 在 `src/config/providers.ts` 的 `PROVIDERS` 追加配置（固定模型填 `models`/`defaultModel`，动态目录可设 `models: []`、`defaultModel: ''`、`modelsUrl`、`publicModels`）。
3. 复用 `anthropic` / `openai-compatible` / `openai-responses` / `gemini` 之一，或新增 `ProviderAdapter` 并在 `adapters/index.ts` 注册。
4. 在 `adapters/http.ts` 补错误正则，在 `src/i18n/zh.ts` 与 `en.ts` 成对补文案。
5. 在 `tests/adapters.test.ts` 与 `tests/properties.test.ts` 补测试，跑全量静态检查、单测与穷尽模型检查。

### 改模型列表或模型能力

- 固定五家厂商改 `src/config/providers.ts` 中对应 `models`（可标 `vision`、`inputModalities`、`thinking`、`serverTools`、`recommendedApi`）。
- OpenCode Go 动态目录改 `src/services/api/adapters/opencode-go.ts` 的 `parseOpenCodeModels` 与协议路由。

### 改附件 / PDF 策略

- 统一入口在 `src/services/chat/runtime/requestPrep.ts`（`shouldExtractPdfText` / `fileNeedsVision` / `fileAllowedForModel`）与 `src/services/pdfText.ts`、`src/services/attachments.ts`。
- 改动后必须跑 `tests/pdfAttachments.test.ts` 与 `verify/attachment-policy.check.mjs`（510 状态全通）。

### 改蜂群

- 阵容与汇总提示词：`src/services/chat/swarm.ts`；会话隔离运行态：`src/services/chat/swarmState.ts`；执行编排：`src/services/chat/runtime/swarmRunner.ts`；UI：`SwarmRosterModal.tsx`、`SwarmCards.tsx`。

### 改主题色

- 同步修改 `src/app/theme.css`（`[data-accent='...']`）、`src/services/settings.ts`（`ACCENTS`）、`src/components/settings/SettingsDialog.tsx`（`accentOptions`）与中英文 i18n。

## 六、验证与测试方法

### 1. 必跑检查（每次代码改动）

```powershell
.\node_modules\.bin\tsc.cmd -p tsconfig.json
.\node_modules\.bin\oxlint.cmd src rspack.config.ts
node --import ./tests/ts-loader.mjs --test tests/*.test.ts
node --import ./tests/ts-loader.mjs verify/attachment-policy.check.mjs
$env:NODE_ENV = "production"
.\node_modules\.bin\rspack.cmd build -c rspack.config.ts
```

现有自动化测试套件（前端 84 项 + Rust 2 项 + 510 状态穷尽检验）：

| 测试文件 | 覆盖范围 |
| --- | --- |
| `tests/baseline.test.ts` | 5 家基础厂商配置、`isChatModel`、思考/搜索判定、事件与上下文基线 |
| `tests/adapters.test.ts` | Anthropic/OpenAI/Responses/Gemini/OpenCode Go 请求体、头隔离、`/v1/usage` 校验与 403 回退、32 模型解析、Anthropic adaptive/budget 分流、流式与 `completeOnce`、web_search 分片拼装 |
| `tests/events.test.ts` | `ChatEvent` 双向转换与 `applyChatEvent` 等价性 |
| `tests/pdfAttachments.test.ts` | `pdfjs-dist` 文本提取、扫描件拦截、跨厂商 Files API 上传与内联路径 |
| `tests/urlPrefetch.test.ts` | URL 提取、SSRF 防护（环回/私网/IPv6 映射/凭证）、GitHub/HTML 抓取与超时降级 |
| `tests/runtime.test.ts` | 标题清理、中断收尾、会话缓存 LRU、`shouldExtractPdfText` |
| `tests/runtime-flows.test.ts` | 非 DeepSeek/蜂群自动标题回退、蜂群跨模型视觉能力隔离 |
| `tests/properties.test.ts` | 厂商×模型×附件能力矩阵、分支树随机不变量、归档往返、消息角色交替、标题幂等性、SSE 任意分块无关性、SSRF 守卫 |
| `tests/swarm2-and-arena.test.ts` | 蜂群成员扶正分支与续写厂商路由、匿名交叉质询脱敏与单成员降级跳过、Arena 并发乱序/单栏中止/单栏报错属性测试与盲测胜出揭晓 |
| `tests/margin-and-quotes.test.ts` | 旁注追问主线零污染不变量与并入主线、多片段引用托盘上限与序列化、ZIP v4 往返一致性（含 ID 重映射与 Markdown `<details>`）、v3 向下兼容与异常回滚保护 |
| `tests/search-and-sandbox.test.ts` | 隐藏分支全文检索与多层祖先路径激活、只读沙盒 `iframe` 禁 `allow-same-origin` 与 CSP 校验、带 UTF-8 BOM 的 RFC 4180 CSV / TSV / Diff 纯净代码提取、对话透镜与 DeepSeek 身份隔离 |
| `tests/security-migration.test.ts` | 旧版 `localStorage` 明文 API Key 迁移至凭据库、失败/回读不匹配零误删保护、固定长度掩码、`tauri.conf.json` CSP 与 `capabilities/default.json` 白名单静态审计 |
| `src-tauri/src/url_fetch.rs` | Rust 侧 SSRF 静态+IP 校验单元测试（`cargo test`） |
| `verify/attachment-policy.check.mjs` | 附件准入 510 状态穷尽模型检查（可配合 `verify/mutate.mjs` 验证变异捕杀） |

### 2. 界面与打包实测

静态检查与单测通过不代替运行时界面验证（历史上出现过仅运行时暴露的 TDZ 白屏）：

- **无头 Chrome + CDP mock**：起本地静态服务提供 `dist/`，用独立 `--user-data-dir` 启动无头 Chrome，通过 `Fetch.enable` 拦截厂商域名返回 mock SSE/JSON 验证 UI 与下载。
- **真实 WebView2 调试**：设置 `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"` 后启动 release exe，连 `http://127.0.0.1:9333/json/list` 抓取真实异常与控制台日志（不要在用户正在运行应用时重复启动实例）。
- **打包验收**：`tauri build` 返回 0 并产出 `Light_Seek.exe`、MSI、NSIS 三件套，确认时间戳更新且启动不白屏。

## 七、已知限制与后续演进

### 当前仍存在的限制

| 项 | 说明 |
| --- | --- |
| 浏览器开发模式 Key 存储 | 桌面端已全部迁移至 Windows 凭据管理器（零明文落盘）；仅纯 Web 浏览器开发模式下回退 `localStorage` |
| 语音仅 DeepSeek | 依赖 DeepSeek 专有 ASR/TTS；`useVoiceInput` 复用当前厂商 Key（仅在 DeepSeek 展示入口） |
| OpenCode Go 实验性 | 属 BYOK 实验性接入；`Beam Contributor` / `Iceman Contributor Free` 若遇工作区隐私策略拒绝，需用户在 OpenCode 控制台 Privacy 中开启对应选项 |
| GLM 模型列表端点 | 官方 OpenAPI 未正式记载 `/api/paas/v4/models`，失败时保留预置模型 |
| 部分预置视觉/PDF 边界 | 通过「一键获取模型」拉取的普通厂商模型默认不含模态元数据，按支持视觉处理；OpenCode Go 已按实时目录 `modalities.input` 精确判定 |
| exe 体积约 16.7 MiB | 内嵌 `reqwest` + `rustls` + `keyring` + `global-shortcut`（解决跨厂商 CORS、代理继承、系统凭据库与全局快问） |

### v0.2 已完成清单

[`技术增强规格书.md`](./技术增强规格书.md) 四大模块已全部落地：

- [x] **阅读流与局部追问**：统一右侧抽屉 `RightUtilityDrawer`、划词页边旁注追问（`MarginThread`）与一键并入主线、跨消息多片段引用托盘（Quote Tray）、长回复悬浮大纲（TOC）
- [x] **消息树 × 蜂群深化**：蜂群 `swarmSnapshot` 落库、一键扶正为兄弟分支、第二轮匿名交叉质询、分支版本 Diff 对比弹窗、带完整历史的 2–3 栏并排盲测竞技场（Arena）
- [x] **桌面原生与安全加固**：Windows 凭据管理器（`keyring`）+ 自动迁移与固定掩码、全局热键悬浮快问窗（`Alt+Space`）、全分支本地全文检索（`Ctrl+K`）、`/slash` 对话透镜、Rust 侧 `fetch_public_url` SSRF+DNS 校验、收紧 Tauri CSP 与 HTTP 白名单
- [x] **只读微渲染沙盒与增强 Markdown**：无同源权限 HTML/SVG 沙盒预览面板、小 SVG 气泡内联与导出、GFM 表格 TSV/带 BOM CSV/Markdown、代码块行号引用与 `diff` 复制纯净变更后代码
- [x] **存储升级与测试体系**：`DB_VERSION = 12` 非破坏升级、`EXPORT_FORMAT_VERSION = 4`（向下兼容 v1–v3）、4 套新增自动化测试与 `v0.2.0` 发布包构建验收
- [ ] **发布收尾**：按需整理提交并发布 `v0.2.0` GitHub Release

## 八、Git、发布与文档约定

### 近期提交历史（`light_seek-dev`）

- `c96fb1d` → `5b93563` → `eb48dd8`：Phase 0/1 协议适配层、OpenCode Go 初版、`v0.1.5`
- `1f30075` → `a16f579` → `10b2ba6`：Anthropic `web_search` 修复、非 DeepSeek 自动标题、全厂商 URL 预抓取、跨厂商 Files API 与 Qwen PDF 提取、`v0.1.6`
- `41851cd` → `9fad5f8` → `9461d2a`：类型环解耦、`ModelSpec` 统一、Phase 2 中性事件 `ChatEvent`、Phase 3 `store.ts` 拆分为 `runtime/*`
- `ba82989` → `ef33eab` → `ae72ece` → `288ecca`：视觉/PDF 本地统一拦截、属性与流程测试、工具栏窄屏溢出修复、关闭 `dragDropEnabled` 恢复原生文件拖拽
- **当前未提交工作区**：OpenCode Go 4 协议 32 模型支持 + **`v0.2.0` 全量技术增强落地**（四大模块、`DB_VERSION = 12`、`EXPORT_FORMAT_VERSION = 4`、安全加固、84 项前端测试 + 2 项 Rust 测试 + 510 状态校验）及文档同步

### 提交与发布规范

提交时**始终排除 `.workbuddy/`**（不提交 AI 工具记忆、不提交 `dist/`、`src-tauri/target/` 或真实 Key）：

```powershell
git add -A -- ':!.workbuddy'
git commit -m "…"
git push origin light_seek-dev
```

发布 GitHub Release（exe / MSI / NSIS 不进 git，作为 Release 资产上传）：

```powershell
gh release create v0.1.7 --target light_seek-dev --title "Light_Seek v0.1.7" --notes "…" `
  "F:\Automation\Light_Seek\src-tauri\target\release\Light_Seek.exe" `
  "F:\Automation\Light_Seek\src-tauri\target\release\bundle\nsis\Light_Seek_0.1.7_x64-setup.exe" `
  "F:\Automation\Light_Seek\src-tauri\target\release\bundle\msi\Light_Seek_0.1.7_x64_en-US.msi"
```

文档索引与完整代码地图见 [`DOCS.md`](./DOCS.md)。
