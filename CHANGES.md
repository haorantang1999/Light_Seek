# Light_Seek 变更说明

基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发，遵循「能不改就不改」。

本文档记录两批改动：

- **第一批（2026-12-13）**：多厂商适配层、Tauri 外壳、主题色、提示词增强、一键获取模型
- **第二批（2026-12-14）**：附件全厂商化、蜂群模式、输入框厂商切换器、模型过滤与模型级能力裁剪

## 一、第一批：多厂商适配层（5 个文件）

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/services/api/client.ts` | `API_ORIGIN` 从构建期注入的 `__API_ORIGIN__` 改为运行时读取 `DEFAULT_PROVIDER.apiOrigin` | 让 API 地址有唯一来源，改配置文件即可切换厂商，不再依赖构建参数 |
| `src/services/chat/store.ts` | `MODEL` 常量改为读取 `DEFAULT_PROVIDER.defaultModel` | 同上，默认模型也不该散落在代码里 |
| `src/components/settings/SettingsDialog.tsx` | 通用设置新增只读「模型来源」；数据管理新增 API Key 隐私提示 | MVP 只需让用户看到当前模型来源；桌面端需明示 Key 只存本机 |
| `src/i18n/zh.ts` | `appName` 改为「Light_Seek」；新增 2 条文案 | 品牌替换；新增设置项需要文案 |
| `src/i18n/en.ts` | `appName` 改为「Light_Seek」；新增 2 条文案 | 同上 |

新增文件 `src/config/providers.ts`（Provider 配置，不计入改动预算）。

**第一批未改动**：`src/services/api/` 的 SSE 解析、流式与协议类型，`src/services/chat/` 的会话存储、分支与导入导出逻辑，以及全部聊天组件。
localStorage / IndexedDB 的 `chat-demo` 键名保持原样，避免既有用户数据失效。**第二批改动了其中一部分，见第九节。**

## 二、外壳与构建

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src-tauri/**` | 新增 Tauri v2 桌面外壳（`pnpm tauri init` 生成后按规格调整） | 把静态产物打成 Windows exe |
| `src-tauri/tauri.conf.json` | productName `Light_Seek`、identifier `com.lightseek.chat`、mainBinaryName `Light_Seek`、窗口 1000×720（最小 800×600）、标题「Light_Seek」、frontendDist `../dist`、devUrl `http://localhost:8090` | 按产品规格配置 |
| `src-tauri/.cargo/config.toml` | 配置本机 HTTP 代理 | 拉取 crates.io 依赖需要（仅本机生效，不应提交） |
| `package.json` | 新增 `tauri:dev` / `tauri:build` 脚本；`build` 脚本改为 `cross-env NODE_ENV=production rspack build`；name/description 换品牌 | 原 `rm -rf dist && NODE_ENV=production ...` 是 POSIX 语法，在 Windows 的 pnpm（cmd）下直接报错；`output.clean` 已负责清空 dist，故移除 `rm` |
| `package.json` | 新增 devDependency `cross-env` | 跨平台设置环境变量，不升级任何既有依赖 |
| `src/index.html` | `<title>` 与 `meta description` 改为「Light_Seek — 打开即聊，模型随选」 | 品牌替换 |

## 三、文档

| 文件 | 改动 |
| --- | --- |
| `README.md` / `README.zh-CN.md` | 改为 Light_Seek 的产品描述，注明二开来源与 MIT 许可；2026-12-14 按当前功能重写 |
| `HANDOVER.md` | 开发交接文档；2026-12-14 按当前架构重写，新增 CDP 调试法 |
| `DOCS.md` | 文档地图与代码地图；2026-12-14 同步 |
| `LICENSE` | **未改动**，保留原 `Copyright (c) 2026 DeepSeek` |

## 四、未来加新厂商只需要动哪个文件

**只需要动 `src/config/providers.ts`**：

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [{ id: 'deepseek-flash', label: 'DeepSeek Flash' }],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,
    thinkingToggle: true,
    deepseekExtensions: true,
    modelsUrl: 'https://api.deepseek.com/models',
  },
  // 追加一项即可
]
```

改完执行 `pnpm tauri:build`，请求地址与默认模型随之变化，无需改动任何聊天组件。
`ProviderConfig` 现有 15 个字段（`id` / `label` / `apiOrigin` / `defaultModel` / `enabled` / `models` / `auth` / `effortField` / `effortMap` / `maxTokens` / `files` / `thinkingToggle` / `deepseekExtensions` / `modelsUrl` / `openai`）。

## 五、当时未做、后来做了的项

| 项 | 第一批的判断 | 第二批的实际做法 |
| --- | --- | --- |
| 非 DeepSeek 厂商的附件 | 只给 DeepSeek（其余厂商隐藏附件按钮），理由是「改 base64 内联的收益远低于成本」 | **做了全厂商内联**：图片 / PDF 转 base64、文本抽正文；仅 DeepSeek 仍走 Files API |
| 隐藏语音 / 附件按钮 | 跳过，理由是「隐藏需改动 `ChatInput.tsx`，会使业务改动文件数超出 5 个的预算」 | 附件做全厂商后改为**按厂商能力判断**（`provider.files`、模型视觉能力），不再靠隐藏按钮 |
| API Key 加密存储（P1） | 沿用明文 localStorage，设置页加隐私提示 | **仍未做**，见 `HANDOVER.md` 待办 |

## 六、运行依赖

Light_Seek 依赖 **WebView2 Runtime**（Windows 10/11 系统自带；Tauri 打包的安装包会在缺失时引导安装）。

> **更正**：第一批文档写过「从 AI 编码工具的终端启动 exe 会白屏，原因是工具注入的沙箱 DLL 被 WebView2 签名校验拦截」。
> 2026-12-14 查明这是**误判**——那次白屏是 `ChatInput.tsx` 的运行时 TDZ 错误（选择器访问了尚未初始化的 `const`），
> 与启动方式无关；从终端启动同样能正常渲染（CDP 远程调试即证据）。

## 七、跨域：按厂商分两条通道

### 实测结论

五家厂商的 Anthropic 兼容接口与 OpenAI 兼容 chat completions 的 CORS 预检结果：

| 厂商 / 端点 | 预检 | 浏览器直连 |
| --- | --- | --- |
| DeepSeek / MiniMax / Kimi（Anthropic 兼容） | 有 `Access-Control-Allow-Origin` | 可用 |
| GLM（Anthropic 兼容 **与** chat completions） | **始终无 ACAO**，只有 `Vary: Origin` | 不可用 |
| **Qwen** Anthropic 兼容 `/apps/anthropic` | **403** | 不可用 |
| **Qwen** chat completions `/compatible-mode/v1` | `access-control-allow-origin: *` | **可用** |
| Qwen 模型列表 `/api/v1/models` | 403 | 不可用 |
| Qwen 模型列表 `/compatible-mode/v1/models` | `*` | 可用 |

GLM 的情况特殊：它的**实际响应**带 ACAO，但 OPTIONS 预检响应始终不带。带 `Authorization` 的 POST 必然触发预检，
预检失败浏览器就不会发实际请求，所以 GLM 两个端点都走不通，**必须经 Rust 侧**。

### 两条通道

| 通道 | 适用 | 实现 |
| --- | --- | --- |
| Rust 侧（`tauri-plugin-http`） | DeepSeek、MiniMax、Kimi、GLM | 请求不受 CORS 约束；capabilities 里配域名白名单 |
| 浏览器直连（OpenAI 兼容 `/chat/completions`） | Qwen | 协议在 `client.ts` 内部翻译成 Anthropic 事件 |

配置层用 `ProviderConfig.openai` 声明后者的 base 与思考预算；`request()` 按**指定**提供方选 fetcher（第二批起支持传 provider，用于蜂群跨厂商）。

### OpenAI 通道的翻译

上层（`store.ts` / `reply.ts`）只认 Anthropic 事件，因此翻译全部收在 `client.ts` 内，**上层零改动**：

- 请求：`latest_reminder` 并入 system；assistant 只保留正文（OpenAI 协议不要求回传思考内容）；
  思考用 `enable_thinking` + `thinking_budget`（档位映射到预算，**第二批起仅对 `qwen*` 模型下发**）
- 响应：`reasoning_content` → thinking 块、`content` → text 块，补齐 `message_start`、块边界与
  `message_delta` / `message_stop`；`finish_reason` 映射到 `stop_reason`

已用 mock 服务器端到端验证：事件序列、块索引、收尾、模型拉取、提示词增强与请求体转换全部正确。

### 系统代理继承

Rust 侧的 reqwest 默认只读环境变量，不读 Windows 系统代理设置；而浏览器原本遵循系统代理。
`apply_system_proxy()` 在插件初始化**之前**读取 `HKCU\...\Internet Settings` 的 `ProxyEnable` / `ProxyServer` /
`ProxyOverride`，写入 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，让 Rust 侧与浏览器行为一致。
已显式配置过环境变量时不覆盖。

实测依据：本机 `api.minimax.cn` 被代理的 fake-ip 劫持到 `198.18.0.179`，绕过代理直连 TLS 握手失败，
经 `127.0.0.1:7897` 则正常返回 401——若 Rust 侧不继承代理，MiniMax 国内站会连不上。

## 八、一键获取模型

通用设置新增「一键获取模型」按钮：拉取当前厂商的官方模型列表并写入配置，聊天框的模型下拉随之更新。
拉取不产生对话费用。预置模型（带中文标签）在前，拉取到的模型补在后，重合的 id 只保留一份。

| 厂商 | 模型列表端点 | 响应中 id 的位置 |
| --- | --- | --- |
| DeepSeek | `GET https://api.deepseek.com/models` | `data[].id` |
| MiniMax | `GET https://api.minimax.cn/v1/models` | `data[].id` |
| Kimi | `GET https://api.moonshot.cn/v1/models` | `data[].id` |
| Qwen | `GET https://dashscope.aliyuncs.com/compatible-mode/v1/models` | `data[].id` |
| GLM | `GET https://open.bigmodel.cn/api/paas/v4/models` | 官方文档未记载该端点，失败时保留预置模型 |

新增 `ProviderConfig.modelsUrl` 字段；解析器同时兼容 `data[].id`、`output.models[].model`、`models[]` 与纯数组。
拉取结果存 `localStorage['chat-demo:fetched-models']`，按厂商隔离；**第二批起只存 id**（分组概念已删除）。

**注意**：GLM 官方 OpenAPI 规范中不含任何 `/models` 路径，该端点为实测存在（返回鉴权错误而非 404）但文档未记载，
点击后若失败会提示「该厂商未提供模型列表接口，已使用预置模型」。Qwen 用的是放行跨域的 compatible-mode 端点
（官方文档记载的 DashScope 原生 `/api/v1/models` 预检 403，浏览器直连不通）。

## 九、第二批改动（2026-12-14）

### 附件全厂商化

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/services/attachments.ts`、`src/services/uploadExts.ts` | 新增内联路径：图片 / PDF 转 base64 内容块（图片复用 4096px 长边压缩）、文本文件抽正文；上限 图片 5 MB / PDF 10 MB / 文本 1 MB | 其余四家没有 Files API，内联是唯一可行路径 |
| `src/services/chat/drafts.ts` | `prepareDraftMessage(draft, tasks, inline)` 增加 `inline` 参数：内联模式下附件视为就绪，失败与重试入口都不出现 | 内联没有上传任务，发送前不预上传 |
| `src/components/chatInput/DraftAttachments.tsx` | 新增：输入框里的附件列表（图片缩略图 / 文件卡片），每张卡片独立订阅自己的上传状态 | 上游没有输入框附件预览 |
| `src/services/chat/store.ts`、`reply.ts` | 发送前按厂商选择 Files API 或内联；切换厂商 / 模型后发送前再校验一次类型、体积与视觉能力 | 避免带着上一家的 `file_id` 发给新厂商 |
| `src/components/chatInput/ChatInput.tsx` | 附件按钮按厂商能力显示；发送按钮可用态订阅上传任务 | — |

### 蜂群模式

定义：**同一个 prompt 发给 N 个自选模型，各自完整回答，再由主导模型汇总整理**。

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/services/chat/swarm.ts`（新增） | 成员 / 阵容类型、汇总提示词与汇总输入 | 成员是「模型」不是「角色」 |
| `src/services/chat/swarmState.ts`（新增） | 阵容弹窗开关 + 成员卡片运行状态 | 卡片只在运行期存在 |
| `src/services/chat/store.ts` | `runSwarm`：成员并行流式（只写卡片）→ 主导模型汇总 → 写入唯一那条助手回复 → 卡片关闭 | 成员结果不写入会话、不导出 |
| `src/components/chatInput/SwarmRosterModal.tsx`（新增） | 阵容弹窗：成员行（厂商 + 模型，2–6 个）+ 主导模型，记住选择 | 成员与主导都可跨厂商 |
| `src/components/messages/SwarmCards.tsx`（新增） | 卡片面板：浮在输入框上方，卡内流式渲染 | 不再用主对话的堆叠气泡显示成员进度 |
| `src/services/api/client.ts` | `streamMessage` / `completeOnce` / `request` 支持指定 provider | 成员用自己厂商的 Key 与端点 |

**过程中纠正过的错误设计**（记录以免重犯）：最初做成了「主导模型拆任务板 → 分配角色 → 成员私有历史 + 共享黑板 → 主对话堆叠署名气泡」。
用户指出这不是他要的：不要任务板，要同一 prompt 分发、成员各自完整出结果、卡片显示、汇总后关闭。相关代码已全部删除。

### 输入框厂商切换器（删除模型分组）

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/components/chatInput/ChatInput.tsx` | 第二个下拉由「模型分组筛选」改为**厂商切换器**；模型下拉列出该厂商全部模型 | 原下拉叫「模型厂商」却只显示当前厂商的分组，用户找不到 DeepSeek / Kimi |
| `src/config/providers.ts` | 删除 `ALL_MODEL_GROUPS`、`GROUP_PREFIXES`、`OWNER_LABELS`、`inferModelGroup`；`FetchedModel` 简化为 `{ id }` | 分组口径曾两次改错（一次臆造跨厂商分组），最终决定彻底不要分组概念 |
| `src/services/settings.ts` | 删除 `modelGroup` 状态 / `setModelGroup` / `modelGroups` 与所有分组兜底 | 同上 |

### 模型过滤与模型级能力裁剪

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/config/providers.ts` | 新增 `isChatModel()`（拉取时剔除语音 / 图像 / 向量 / 重排 / OCR / 机器翻译，保留 `vl` / `omni`）；`ModelConfig` 新增 `serverTools` | 一键获取模型会把 ASR / TTS / 图像生成等塞进聊天模型下拉；`deepseek-v4-pro` 不支持服务端工具与标题生成 |
| `src/services/api/client.ts` | `toWireBody` 按模型裁剪 `tools` / `title`；OpenAI 通道的 `thinking_budget` 仅对 `qwen*` 下发；空 `system` 不下发 | 无差别下发会被服务端直接拒绝（真实报错见 `HANDOVER.md` 第四节） |

### 界面修复

| 改动 | 为什么 |
| --- | --- |
| 卡片面板由普通块改为绝对定位浮层；卡片加 `min-width: 0`、正文与报错加 `overflow-wrap: anywhere` | 面板原先撑高滚动容器，关闭后输入框被顶到顶部；长报错文本把页面撑出横向滚动条 |
| 修复 `ChatInput.tsx` 选择器访问未初始化 `const` 的 TDZ 错误 | 启动即白屏（`tsc` 与 `oxlint` 都抓不到） |

## 十、第三批：蜂群与错误处理的 DEBUG（2026-12-14）

- **跨会话穿透**：`useSwarmRun` / `useSwarmLineup` 由全局单例改为按会话键隔离（`swarmState.ts`），
  `SwarmCards` 只读当前会话的 run，阵容弹窗记录所属输入框，切换会话即关闭；
  删除会话时清理其 run，`runSwarm` 收尾不再无条件关闭别人的卡片。
- **错误体解析**：`client.ts` 统一解析 OpenAI / Anthropic / DashScope（`{code,message,request_id}`）/ 纯文本 / HTML 错误页，
  并为「模型未开通 / 模型不存在 / 上下文超长 / 超时 / 无响应体」给出本地化说明（zh / en 成对）。
  `describeReplyError` 供主对话与蜂群卡片共用。
- **蜂群卡片面板**：面板改为纵向 flex + 内容自适应高度（上限 `min(42vh, 420px)`），
  `.cards` 改为 `align-items/align-content: start`，短卡片不再被同行最高卡片拉出空白；
  卡片内 Markdown 使用 `.ds-swarm-card-markdown` 收敛字号；新增状态点、完成计数、收起、逐卡复制、关闭。
- **蜂群健壮性**：同厂商附件准备改为缓存 Promise（并发成员不重复上传）；成员失败保存结构化错误；
  汇总输入标注未完整回答的成员；汇总为空按错误处理；汇总失败 / 用户停止时保留卡片（成员回答不再丢失）。
- **回复记录厂商**：`AssistantMessage.providerId`；`streamReply` 按回复自己的厂商选 Key / 端点 / 附件路径，
  修复蜂群汇总与切换厂商后的续写写错厂商的问题；朗读固定使用 DeepSeek 的 Key，且只在 DeepSeek 回复上提供入口。
- **阵容校验**：打开阵容弹窗时校验记住的厂商与模型，已下线或不在列表里的回落到该厂商默认模型。

### 蜂群非 DeepSeek 成员延迟高的修复

- 根因一：蜂群成员按设计关闭思考，但 Qwen（OpenAI 兼容通道）在关闭时没有下发 `enable_thinking: false`，
  qwen3 及以上模型会按默认开启思考，长时间不返回正文。现在对 qwen3+ 显式下发 `enable_thinking: false`，
  开启时再附带 `thinking_budget`；旧 qwen 模型与托管第三方模型不下发该参数。
- 根因二：MiniMax M4 / Kimi K3 / GLM 5.4 等强制思考模型无法关闭思考，而成员卡片只渲染正文，
  思考期间一直显示「正在生成…」。现在卡片会订阅 `getReplyThinking`，状态显示「思考中」并流式展示思考内容。
- 强制思考模型成员使用最低思考档位（成员按设计不深度思考），主导模型仍使用用户选择的档位。

### Markdown 导出与下载

- `utils/download.ts` 优先使用浏览器 File System Access API 弹出「另存为」对话框；
  不支持或不可用时回退到 Blob 下载（链接触发前挂载到文档，兼容更多 WebView），返回
  `saved / downloaded / cancelled / failed` 结果。
- 单条回复与整个会话导出都会给出成功 / 开始下载 / 失败提示，用户取消不提示。
- 导出文件名优先使用正文一级标题或会话标题（清理 Windows 非法字符并截断），后接时间戳，
  不再只有时间戳；重复点击同一会话不会再产生一堆无法区分的 `(1)`、`(2)` 文件。

### 菜单跑位、深度思考与内置联网搜索修复（2026-12-15）

- **菜单浮层跑位**：`useAnchoredPosition` 在锚点矩形为 0（悬停按钮被隐藏）时不再重算位置；
  `Menu` 增加 `onOpenChange`，会话项的「更多」按钮在菜单打开期间保持显示。
- **思考能力改为模型级**：`ModelConfig.thinking` 区分可开关（`toggle`）与强制思考（`forced`），
  新增 `modelThinkingMode()`。MiniMax 的 DeepSeek-Flash / M3 与 GLM 5.2 等恢复深度思考开关并下发
  `thinking`；M4 / M3.1-Flash / GLM 5.4/5.3 等强制思考模型显示为已开启且不可关闭，且不再下发
  `disabled`。`createReply` 记录模型真实思考模式。
- **内置联网搜索**：
  - MiniMax：Anthropic Messages 通道按需下发 `web_search_20250305` 服务端工具，
    `parseEvent` 把标准 `web_search` / `web_search_tool_result` 规范化为内部搜索块，搜索结果与来源可在主对话展示；
  - Qwen：OpenAI 兼容通道在开启智能搜索时下发 `enable_search: true`（按模型能力保守判断，避开 omni/realtime 等不支持模型）；
  - 输入框的「智能搜索」「深度思考」开关改为按当前模型能力显示（`modelSupportsSearch()` / `modelThinkingMode()`）。
- **pause_turn**：`StopReason` 与事件解析接受 Anthropic/MiniMax 的 `pause_turn`，避免收尾事件被丢弃。
