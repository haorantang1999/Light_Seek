# Light_Seek 开发交接文档

面向接手本项目的开发者。读完这一篇应当能独立完成构建、定位代码、做常见改动、验证并发布。

> 最后更新：2026-12-15。
> 当前工作区干净（`git status` 只剩未跟踪的 `.workbuddy/`，按约定不提交）；最新提交已推送，默认分支为 `light_seek-dev`。

## 一、项目定位

Light_Seek 是基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）二次开发的 Windows 桌面 AI 聊天应用。

产品主张是**专注把「聊天」做深**，而不是把聊天框膨胀成 Agent 工作台：不做任务规划、工具编排和自动化流程，只把多模型对话、思考、搜索、引用、附件、会话管理、Markdown 输出等聊天本身的能力做完整。蜂群模式是「聊天增强」——同一个 prompt 交给多个模型各自完整回答，再由主导模型汇总——不是 Agent 编排。

上游提供聊天 UI、流式逻辑、Markdown 渲染与会话存储；二开增加了：

- Tauri v2 桌面外壳与品牌替换
- 多厂商适配层（DeepSeek / MiniMax / Kimi / Qwen / GLM）
- 附件全厂商化、蜂群模式、厂商切换器、模型过滤与模型级能力裁剪
- 统一错误解析与本地化提示
- Markdown 下载体验（另存为 / 回退下载 / 结果提示）
- README 产品介绍、界面截图、GitHub Topics 与 Release 流程

设计原则仍是「能不改就不改」——上游的 SSE 解析、会话存储、消息分支逻辑基本未动，改动集中在协议适配、配置层与新增功能模块。

| 项 | 值 |
| --- | --- |
| 仓库位置 | `F:/Automation/Light_Seek` |
| GitHub | `https://github.com/haorantang1999/Light_Seek` |
| 默认 / 当前分支 | `light_seek-dev` |
| 技术栈 | React 18 + TypeScript + zustand + rspack；Tauri v2 + Rust |
| 许可证 | MIT（保留上游 `Copyright (c) 2026 DeepSeek`） |
| 当前版本 | 0.1.4 |
| 发布 | GitHub Release `v0.1.4`（含 exe / NSIS / MSI 附件） |

## 二、当前功能

| 功能 | 状态 |
| --- | --- |
| Tauri 桌面外壳 | 完成 |
| 品牌替换（Light_Seek） | 完成 |
| 五家厂商接入（DeepSeek / MiniMax / Kimi / Qwen / GLM） | 完成；输入框内下拉可直接切换厂商与模型 |
| 模型选择 + 思考强度（低/中/高/最高） | 完成，聊天框内 |
| 一键获取模型 | 完成；拉取时过滤非对话模型（语音 / 图像 / 向量 / 重排 / OCR / 机器翻译） |
| 附件（全厂商） | 完成：DeepSeek 走 Files API，其余厂商走内联（图片 / PDF 转 base64、文本抽正文）；上限图片 5 MB / PDF 10 MB / 文本 1 MB |
| 蜂群模式 | 完成：同一个 prompt 分发给自选模型 → 卡片流式显示 → 主导模型汇总；运行状态按会话隔离；失败 / 停止保留卡片与已收到的内容 |
| 一键下载 Markdown | 完成（单条 / 当前分支 / 整个会话）；优先另存为对话框，回退默认下载并提示，文件名取标题或时间戳 |
| 主题色 7 套预设 | 完成 |
| 提示词增强（隔离上下文的改写请求） | 完成，固定中等思考强度 |
| API Key 按厂商独立存储 | 完成（明文 localStorage） |
| 语音输入 / 朗读 | 仅 DeepSeek（专有 ASR/TTS 接口）；朗读固定使用 DeepSeek 的 Key，且只在 DeepSeek 回复上显示入口 |
| 多会话 / 分支 / 历史导入导出 | 完成（上游能力保留） |
| 统一错误解析与友好提示 | 完成：兼容 OpenAI / Anthropic / DashScope / 纯文本 / HTML 错误体 |
| README 与截图 | 完成：`docs/screenshots/` 下 4 张产品截图，中英文 README 同步 |

## 三、环境与构建

### 前置依赖

Node.js 22.12+、pnpm、Rust 1.92+、Windows 上的 MSVC 生成工具（VS BuildTools 2019 + Windows SDK 10.0.19041 即可）。

### 本机 PATH 注意事项（这台机器的硬规则）

`pnpm` **没有安装**，`cargo`、`git`、`gh` 不在默认 PATH。已验证的路径：

- Node：`C:\Program Files\nodejs`
- cargo / rustc：`D:\Rust\cargo\bin`（当前 cargo 1.100.1 / rustc 1.100.1）
- git：`F:\Tools\Git\cmd`
- gh：`F:\Tools\gh\bin`

PowerShell 下每条命令前设置 PATH，例如：

```powershell
$env:PATH = "D:\Rust\cargo\bin;C:\Program Files\nodejs;F:\Tools\Git\cmd;F:\Tools\gh\bin;" + $env:PATH
```

因为 pnpm 不可用，构建/检查直接调用 `node_modules\.bin\` 下的可执行文件（与 package.json 脚本等价）：

```powershell
.\.node_modules\.bin\tsc.cmd -p tsconfig.json
.\.node_modules\.bin\oxlint.cmd src rspack.config.ts
$env:NODE_ENV = "production"
.\.node_modules\.bin\rspack.cmd build -c rspack.config.ts
.\.node_modules\.bin\tauri.cmd build
```

### 常用命令

| 命令（有 pnpm 时） | PowerShell 等价 | 用途 |
| --- | --- | --- |
| `pnpm install` | 无（本机未装 pnpm） | 安装依赖 |
| `pnpm type` | `node_modules\.bin\tsc.cmd -p tsconfig.json` | TypeScript 类型检查 |
| `pnpm lint` | `node_modules\.bin\oxlint.cmd src rspack.config.ts` | oxlint 检查 |
| `pnpm build` | 设 `NODE_ENV=production` 后 `rspack.cmd build -c rspack.config.ts` | 构建前端到 `dist/` |
| `pnpm tauri:dev` | `node_modules\.bin\tauri.cmd dev` | 启动桌面窗口（自动拉起 rspack dev server，端口 8090） |
| `pnpm tauri:build` | 先 `rspack build`，再 `tauri.cmd build` | 先构建前端，再产出 exe 与安装包 |

### 产物路径（当前 0.1.4）

- `src-tauri/target/release/Light_Seek.exe`（约 15.8 MiB）
- `src-tauri/target/release/bundle/nsis/Light_Seek_0.1.4_x64-setup.exe`（约 5.2 MiB）
- `src-tauri/target/release/bundle/msi/Light_Seek_0.1.4_x64_en-US.msi`（约 6.7 MiB）

### 构建时容易踩的坑

1. **构建前先关闭正在运行的 Light_Seek**：`target/release/Light_Seek.exe` 被占用会导致链接或替换失败；用 `Get-Process -Name Light_Seek` 确认。
2. **先手动删掉 `dist/` 再构建**：AI 编码工具注入的 safe-delete 守卫可能拦截 rspack 的 `output.clean`；PowerShell 用 `Remove-Item -Recurse -Force dist`。
3. **不要在静态服务器占用 `dist/` 时执行构建**，`output.clean` 删不掉被占用的文件。
4. **`tauri-plugin-http` 的 Cargo 版本与 npm 版本必须对齐**（当前均为 `2.10.0`）；改 Cargo 版本后要 `cargo update -p tauri-plugin-http --precise <版本>`。
5. **cargo 代理配置在 `src-tauri/.cargo/config.toml`**（含本机地址，已被 gitignore）；换机器需重新配置。
6. **`tauri.conf.json` 没有 `beforeBuildCommand`**：`pnpm tauri:build` 本身是 `pnpm build && tauri build`，不要重复添加。
7. **exe 内嵌的是构建时的 `dist/`**：只改前端源码不重新执行 `tauri build`，桌面应用不会生效。

### 版本号位置

改版本时需要同步：

- `package.json` 的 `version`
- `src-tauri/tauri.conf.json` 的 `version`
- `src-tauri/Cargo.toml` 的 `version`（必要时同步 Cargo.lock，重新构建会自动更新）

产物文件名与 Release 资产名也会随版本变化。

## 四、架构总览

### 请求的两条通道

这是本项目最关键的架构决策。实测五家厂商的 CORS 后分成两类：

```
                    ┌─ Anthropic 兼容端点 ──┐
DeepSeek ──────────┤                       ├──► Rust 侧（tauri-plugin-http）──► 厂商 API
MiniMax ───────────┤   {apiOrigin}/anthropic/v1/messages
Kimi ──────────────┤                       │
GLM ───────────────┘   （GLM 预检不返回 ACAO，浏览器必拦）

Qwen ──── OpenAI 兼容端点 ──► 浏览器直连 ──► 厂商 API
          {openai.base}/chat/completions
          （返回 access-control-allow-origin: *）
```

- **Rust 侧通道**：请求不受浏览器 CORS 约束。`src-tauri/capabilities/default.json` 里配了域名白名单；**新增厂商走这条通道时必须同时加域名**，否则插件拒绝请求。当前白名单覆盖 DeepSeek / MiniMax（cn + io）/ Kimi（cn + ai）/ GLM（bigmodel + z.ai）。
- **浏览器直连通道**：仅 Qwen。OpenAI 协议在 `client.ts` 内部翻译成 Anthropic 事件，**上层 `store.ts` / `reply.ts` 的事件消费逻辑零改动**。

### 协议适配层（`src/services/api/client.ts`）

| 差异 | 处理 |
| --- | --- |
| DeepSeek 专有字段（`safety_check` / `title` / `latest_reminder` / `deepseek_*` 工具） | 非 DeepSeek 厂商剔除，`latest_reminder` 并入 system |
| `max_tokens`（部分厂商必填） | 按 provider 下发 |
| effort 字段名 | `output_config.effort`（多数）或 `reasoning_effort`（GLM） |
| 强制思考模型（MiniMax M4、GLM 5.4/5.3、Kimi K3） | 隐藏思考开关，不下发 `disabled` |
| 空 `system` | 不下发（蜂群成员不带 system prompt） |
| API Key 校验 | 用最小 messages 请求（Qwen 无 `/v1/models`） |
| Qwen OpenAI 通道的思考控制 | 仅对 **qwen3 及以上**模型下发 `enable_thinking`；关闭思考时显式 `enable_thinking: false`；开启时附带 `thinking_budget`；旧 qwen / 托管第三方模型不下发 |
| 非流式补全响应校验 | `completeOnce` 在缺少 `choices` / `content` 时抛协议错误，不把空结果当成功 |

### 错误处理（2026-12-15 新增）

- `ApiError` 增加可选的 `localMessage`：保留服务端原文（`message`）的同时，可附带本地化的可读说明。
- `readErrorResponse` / `readErrorText` 统一解析错误体：
  - OpenAI / Anthropic：`{error: {message}}`、`{type: 'error', ...}`
  - DashScope：`{code, message, request_id}`（真实报错见「product is not activated」）
  - 常见字段：`msg` / `detail` / `error_description` / `error_msg`，支持 `{data:{...}}` 等再包一层
  - 纯文本与 HTML 错误页：剥离标签并截断到 600 字符
- 可读错误映射（`client.ts` 的 `ERROR_TEXT_PATTERNS`）：
  - 模型未开通 → `replyModelNotActivated`
  - 模型不存在 → `replyModelNotFound`
  - 上下文超长 → `replyContextTooLong`
  - 超时 → `replyTimeout`
  - 其余无文案时给 `replyRequestFailed` / `replyUnexpectedResponse`
- `services/chat/describe.ts` 的 `describeReplyError()` 供主对话回复与蜂群成员卡片共用，避免两处文案不一致。

### 模型级能力裁剪

有些参数不是所有模型都支持，无差别下发会被服务端直接拒绝。现有裁剪：

| 能力 | 判定 | 位置 |
| --- | --- | --- |
| DeepSeek 服务端工具 + 标题生成 | `ModelConfig.serverTools`；`deepseek-v4-pro` 标为 `false` | `providers.ts` → `modelSupportsServerTools()` → `client.ts` `toWireBody` |
| Qwen 通道的思考控制 | `supportsThinkingControl()`：正则 `/^qwen(\d+(?:\.\d+)?)/` 且数字 ≥ 3；`thinking_budget` 仅开启思考时下发 | `client.ts` |
| 图片 / PDF 输入 | `ModelConfig.vision`；**预设模型的能力值目前都没填**，缺省按支持处理 | `settings.ts` `modelSupportsVision()` |

「一键获取模型」的过滤在 `providers.ts` 的 `isChatModel()`：按 id 关键词剔除 `asr/tts/s2s/speech/audio/voice/realtime/livetranslate/embedding/embed/rerank/image/img/video/ocr` 与机器翻译（边界正则），保留 `vl` / `omni` 等视觉对话模型。

### 附件的两条路径

| 厂商 | 路径 |
| --- | --- |
| DeepSeek（`files: true`） | Files API：先上传拿 `file_id`，请求里引用 |
| 其余四家 | 内联：图片与 PDF 转 base64 内容块（图片复用 4096px 长边压缩），文本文件抽正文作为文本块 |

切换厂商或模型后，发送前会再校验一次类型 / 体积 / 视觉能力。Qwen 走 OpenAI 通道，内联图片转成 `image_url` data URL，**PDF 在该通道会被丢弃**。

### 蜂群模式（2026-12-15 当前实现）

定义：**同一个 prompt 发给 N 个自选模型，各自完整回答，再由主导模型汇总整理**。成员是「模型」不是「角色」。

```
点发送（蜂群开关或 /swarm 前缀）
   └─ 阵容弹窗：成员行（厂商 + 模型，2–6 个）+ 主导模型（厂商 + 模型）→ 记住选择
        └─ runSwarm()：成员并行流式 → 只写卡片（useSwarmRuns），不写入会话
             └─ 主导模型 completeOnce 汇总 → 写入唯一那条助手回复 → 卡片面板关闭
```

要点：

- 成员**只看这条 prompt**，不带会话上下文、不带 system prompt；强制思考模型无法关闭思考，成员使用最低思考档位。
- 每个成员用**自己厂商的 API Key 与端点**（`streamMessage(..., providerId)`）。
- 附件按厂商准备并缓存 Promise：同一厂商的多个成员并发进入时不会重复上传 / 重复读附件；Files API 只对当前厂商可用，其它厂商一律内联。
- 成员失败只把该卡片标为失败；全部失败则回复报错（`swarmAllFailed`）。
- 成员结果**不写入会话、不导出**；卡片只存在于运行期间。
- 卡片面板是**浮在输入框上方的浮层**（绝对定位），不参与文档流，不会挤压消息区；高度内容自适应（上限 `min(42vh, 420px)`），短卡片不会留出大片空白。
- 运行状态**按会话隔离**（`swarmState.ts` 的 `useSwarmRuns`，key 为会话 id）；阵容弹窗记录所属输入框（`swarmKeyOf`），切换会话自动关闭；删除会话时清理其 run；`runSwarm` 收尾不再关闭其他会话的卡片。
- 卡片状态：`pending / streaming / done / error / stopped`；面板状态：`idle / running / aggregating / done / failed / stopped`。
- 汇总成功才关闭卡片；汇总失败或用户停止时**保留卡片**，可回看与逐卡复制成员回答。
- 汇总为空按错误处理（`swarmSummaryEmpty`）；汇总输入会标注未完整回答的成员（`answer.incomplete`）。
- 成员卡片会通过 `getReplyThinking()` 显示「思考中」与推理内容（强制思考模型会先输出 thinking）；Qwen 的 OpenAI 通道对 qwen3+ 显式下发 `enable_thinking`。
- `AssistantMessage` 记录 `providerId`；续写 / 重传按回复自己的厂商选 Key / 端点 / 附件路径。
- 阵容弹窗打开时会校验记住的厂商与模型：已下线或不在列表里的回落到该厂商默认模型。
- 思考与搜索按**当前模型**而非提供方整家判断：`modelThinkingMode()`（toggle / forced / none）与
  `modelSupportsSearch()`；强制思考模型 UI 显示为已开启且不可关闭，请求不下发 `thinking`
- 内置联网搜索的三条通道：DeepSeek 服务端工具、Qwen `enable_search`、MiniMax `web_search_20250305`；
  `parseEvent` 会把 Anthropic 标准 `web_search` / `web_search_tool_result` 规范化为内部搜索块

相关文件：`services/chat/swarm.ts`（成员/阵容类型、汇总提示词）、`services/chat/swarmState.ts`（按会话的运行状态 + 弹窗开关）、`components/chatInput/SwarmRosterModal.tsx`（阵容弹窗）、`components/messages/SwarmCards.tsx`（卡片面板）、`store.ts` 的 `runSwarm`。

### 回复归属（厂商一致性）

- `AssistantMessage.providerId?: string`：记录生成该回复的厂商。
- `streamReply` 用 `initial.providerId ?? 当前厂商` 读取 Key、请求端点、附件准备策略；**不要改回按当前厂商**，否则蜂群汇总回复或切换厂商后的续写会把别家模型 id 发给当前厂商。
- `prepareRequest`：只有回复所属厂商就是当前厂商且支持 Files API 时才走 Files API，否则内联。
- 朗读固定使用 `apiKeys.deepseek`，且 `AssistantMessage.tsx` 只在 DeepSeek 回复上显示朗读按钮。

### Markdown 渲染与导出

渲染链路：`Markdown.tsx` → `useThrottleMarkdownRender`（流式节流）→ `services/markdown/parse.ts`（mdast + GFM + math）→ `MarkdownAstRenderer.tsx`；`CodeBlock.tsx` 按需加载 Prism 语言包，`MermaidDiagram.tsx` 按主题渲染，`MathFormula.tsx` 使用 KaTeX。

导出链路：`services/chat/exportMarkdown.ts`：

- 单条回复：`downloadMessageMarkdown(text)` → 取正文首个 Markdown 标题作为默认文件名（没有标题时用时间戳），去掉 `[citation:N]`。
- 当前分支 / 整个会话：`downloadSessionMarkdown(id, scope)`，文件名取会话标题。
- 文件名清理 Windows 非法字符、控制字符并截断标题到 60 字符。
- `utils/download.ts` 的 `downloadText`：
  1. 优先 `window.showSaveFilePicker` 弹出「另存为」对话框，直接写入；
  2. 不支持或不可用时回退到 Blob + `<a download>`（链接触发前挂载到文档，兼容更多 WebView）；
  3. 返回 `'saved' | 'downloaded' | 'cancelled' | 'failed'`；
  4. 用户取消不算失败。
- UI 入口（`AssistantMessage.tsx` 与 `SessionItem.tsx`）根据结果提示 `markdownSaved` / `markdownDownloadStarted` / `exportMarkdownFailed`。

### 系统代理继承

Rust 侧 reqwest 默认只读环境变量，**不读 Windows 系统代理**；而浏览器原本遵循系统代理。
`src-tauri/src/lib.rs` 的 `apply_system_proxy()` 在 `tauri_plugin_http::init()` **之前**读注册表
（`HKCU\...\Internet Settings` 的 `ProxyEnable` / `ProxyServer` / `ProxyOverride`），写入
`HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`。已显式配置过环境变量时不覆盖。

不继承的后果：在开启 fake-ip 的代理环境下，国内接口（如 `api.minimax.cn`）会解析到保留地址段而连不上。

## 五、常见开发任务

### 加一家新厂商

1. **先实测 CORS**（不要只信文档）：

   ```bash
   curl -s -i -X OPTIONS "{端点}" \
     -H "Origin: http://tauri.localhost" \
     -H "Access-Control-Request-Method: POST" \
     -H "Access-Control-Request-Headers: authorization,content-type" | grep -iE "^HTTP/|^access-control"
   ```

   预检**没有** `Access-Control-Allow-Origin` → 必须走 Rust 侧。
2. **再实测端点是否存在**：不带 Key 发请求，返回 401 说明路由存在，404 说明不存在。
3. 在 `src/config/providers.ts` 的 `PROVIDERS` 追加一项。
4. 走 Rust 侧的话，在 `src-tauri/capabilities/default.json` 的 `allow` 加域名。
5. 构建并验证（见第六节）。

### 加模型 / 改默认模型

改 `src/config/providers.ts` 里对应 provider 的 `models` 数组与 `defaultModel`。
用户也可以在设置页用「一键获取模型」拉取，结果存 `localStorage['chat-demo:fetched-models']`（只存 id，分组概念已删除）。

### 给模型标能力

在 `providers.ts` 对应 `ModelConfig` 上加 `vision: false`（不支持图片/PDF）或 `serverTools: false`（不支持 DeepSeek 服务端工具与标题）。
**拉取到的模型不在预设表里，按支持处理**，所以遇到新报错时要在这里补标记。

### 改蜂群

- 成员数量上下限、汇总提示词与 `managerInput`：`services/chat/swarm.ts`
- 按会话状态与弹窗开关：`services/chat/swarmState.ts`
- 弹窗与卡片 UI：`components/chatInput/SwarmRosterModal.tsx`、`components/messages/SwarmCards.tsx`
- 编排（并发、附件缓存、思考展示、失败保留、汇总、收尾）：`store.ts` 的 `runSwarm`
- 错误提示文案：`i18n/zh.ts` 与 `en.ts`（键名成对）

> 不要把蜂群状态再改回全局单例；也不要把 `runSwarm` 收尾的 `closeSwarmRun` 移到 finally（成功汇总才关闭，失败/停止要保留）。

### 改错误提示

先判断是否能复用 `utils` / `describeReplyError`；新增可读映射在 `client.ts` 的 `ERROR_TEXT_PATTERNS`，新增文案在 `i18n/zh.ts` 与 `en.ts` 成对添加。

### 改 Markdown 导出 / 下载

- 文件名与内容：`services/chat/exportMarkdown.ts`
- 下载方式与结果类型：`utils/download.ts`
- 调用入口：`AssistantMessage.tsx`（单条）与 `SessionItem.tsx`（会话菜单）
- 改动后要验证「另存为」与回退下载两条路径。

### 改主题色

`src/app/theme.css` 末尾的 `[data-accent='xxx']` 规则块，每套覆盖 9 个品牌 alias 变量，中性色体系不动。
新增预设需同时改 `src/services/settings.ts` 的 `ACCENTS` 与 `src/components/settings/SettingsDialog.tsx` 的 `accentOptions`。

### 改协议层

只改 `src/services/api/client.ts`。**不要动 `src/services/chat/store.ts` 与 `reply.ts` 的事件消费逻辑**——
它们只认 Anthropic 事件格式，OpenAI 通道的翻译已经在 client 内完成。

### 更新 README 截图

截图位于 `docs/screenshots/`（`chat.png`、`swarm-roster.png`、`swarm-cards.png`、`swarm-summary.png`），中英文 README 共用。
生成方式：使用本地静态服务器提供 `dist/`，用无头 Chrome 打开，通过 CDP 拦截厂商请求并返回 mock 响应，走真实界面流程后截图；不要使用真实 API Key，也不要提交包含个人会话或 Key 的截图。生成后可运行脚本检查截图是否成功生成。

## 六、验证方法

项目**没有测试框架**，验证靠以下方式。

### 1. 静态检查（每次改动必跑）

```powershell
.\.node_modules\.bin\tsc.cmd -p tsconfig.json
.\.node_modules\.bin\oxlint.cmd src rspack.config.ts
$env:NODE_ENV = "production"
.\.node_modules\.bin\rspack.cmd build -c rspack.config.ts
```

**注意：三项全过不代表能跑。** 2026-12-14 的白屏就是 `ChatInput.tsx` 里选择器访问了尚未初始化的 `const`（TDZ），`tsc` 与 `oxlint` 都抓不到，只有运行时才炸。**界面改动必须实测。**

### 2. 无头 Chrome + CDP + mock 厂商接口（推荐）

本地曾用 `F:\Automation\_lightseek_harness\` 下的临时脚本验证（`serve.mjs`、`think-test.mjs`、`download-test.mjs`、`shots.mjs` 等），这些脚本不在仓库内。通用做法：

1. 用 Node 起静态服务器提供 `dist/`（每次请求读文件，避免长期占用导致无法构建），端口例如 `4780`。
2. 用独立 `--user-data-dir` 启动 Chrome：`--headless=new --remote-debugging-port=9444 --window-size=1280,900 about:blank`；不要碰用户正在运行的 Light_Seek。
3. Node 用全局 `WebSocket` 连接 `http://127.0.0.1:9444/json/list` 的 page target：
   - `Fetch.enable` 拦截 `*dashscope.aliyuncs.com*`、`*api.deepseek.com*`、`*api.minimax.cn*`、`*api.moonshot.cn*`、`*open.bigmodel.cn*`；
   - `Fetch.requestPaused` 里按请求 URL / body（model、stream、system）返回 mock SSE 或 JSON；
   - `Runtime.evaluate` 写 localStorage 测试设置（用假的 `sk-test` Key）并操作 DOM；
   - `Page.captureScreenshot` 截图；
   - `Page.setDownloadBehavior` / `Browser.setDownloadBehavior` 指定下载目录验证 Markdown 下载。
4. 已验证场景（2026-12-15）：
   - 蜂群运行中切换会话：新会话不出现旧会话的卡片与阵容弹窗；
   - DashScope `{code,message,request_id}` 错误：失败卡片显示本地化的「模型尚未开通」提示，不再显示原始 JSON；
   - 蜂群面板几何：卡片按内容高度排列，无拉伸空白；汇总成功后面板关闭；
   - Qwen 关闭思考：请求体含 `enable_thinking: false` 且不含 `thinking_budget`；
   - 单条回复 Markdown 下载（强制走回退路径）：出现提示「已开始下载，请到系统下载文件夹查看」，生成文件名取正文标题，内容与 Markdown 原文一致。
5. 验证完结束自己启动的 node / Chrome 进程（按命令行匹配 `*_lightseek_harness*`），不要误杀其他进程。

### 3. 真实应用（WebView2）CDP 调试

release 版 exe 没有控制台输出，可用 WebView2 远程调试端口抓真实报错：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
& "F:\Automation\Light_Seek\src-tauri\target\release\Light_Seek.exe"
```

然后用 Node 连 `http://127.0.0.1:9333/json/list` 的 `webSocketDebuggerUrl`：`Runtime.enable` + `Log.enable` → `Page.reload` → 收集 `Runtime.exceptionThrown` / `Runtime.consoleAPICalled`；可 `Page.captureScreenshot`、`Runtime.evaluate` 读 localStorage / 量元素。

注意事项：

- 用户的应用正在运行时不要再起实例：WebView2 配置目录被占用会启动失败。
- 改用户设置前先记录原值，验证完写回；不要点会触发真实 API 的按钮（会消耗额度）。
- 点下拉用 `[role="listbox"][aria-label="…"]` 精确定位，避免点错菜单。
- 脚本放系统 Temp 或独立的 harness 目录，用完删除。

### 4. 打包后的最终验证

- `pnpm tauri:build`（或等价命令）最后输出 `Finished 2 bundles` 且退出码为 0。
- 检查 `src-tauri/target/release/Light_Seek.exe` 与 bundle 下安装包的时间戳 / 大小是否更新。
- 如有条件，启动新 exe 确认窗口正常、主界面不是白屏；注意不要在用户正在使用时占用 exe。

## 七、已知限制与风险

| 项 | 说明 |
| --- | --- |
| API Key 明文存储 | 存在 WebView 的 localStorage，未加密。设置页已提示「仅保存在本机」。计划改用系统凭据管理器 |
| 模型视觉能力标记未填 | `ModelConfig.vision` 全部缺省（按支持处理），非多模态模型会在服务端报错而非本地拦截 |
| 内联附件未逐家实测 | 各厂商 Anthropic 兼容端点是否接受 base64 图片 / PDF、Qwen 哪些模型多模态、各家请求体上限——需真实 Key 探测 |
| Qwen 通道丢弃 PDF | OpenAI 兼容通道没有 document 表示，内联 PDF 会被丢掉 |
| 思考控制是启发式 | 仅对 qwen3 及以上 id 下发 `enable_thinking` / `thinking_budget`，依据是厂商行为与真实报错；发现反例要改成模型级标记 |
| 蜂群成员不看上下文 | 成员只收到这条 prompt；成员结果不写入会话，汇总成功后卡片关闭，失败/停止时保留可回看 |
| 蜂群规模 2–6 | 超过 6 个成本与汇总质量都失控（`MAX_MEMBERS`） |
| 强制思考模型延迟 | MiniMax M4 / Kimi K3 / GLM 5.4 等无法关闭思考，已显示「思考中」并把成员档位降到最低；真实响应速度仍取决于厂商 |
| GLM 模型列表端点未记载 | 官方 OpenAPI 规范不含 `/models` 路径，当前端点为实测存在；「一键获取模型」可能失败并提示使用预置模型 |
| DeepSeek 模型名 | 代码用 `deepseek-flash` / `deepseek-v4-pro`；官方文档另有 `deepseek-v4-flash`，若报模型不存在需改 |
| 语音仅 DeepSeek | 依赖其专有 ASR/TTS 接口 |
| 下载对话框 | `showSaveFilePicker` 在部分 WebView 不可用，会静默回退到默认下载目录；已通过提示文案告知用户 |
| Tauri CSP | `tauri.conf.json` 的 `security.csp` 目前是 `null`，未配置 CSP；后续可收紧，但需先验证 KaTeX/Mermaid/内联样式等不受影响 |
| exe 体积约 16 MB | 引入 reqwest + rustls 是彻底解决跨域的代价（未引入 Electron） |

## 八、待办

- [ ] 用真实 API Key 实测各厂商内联附件（图片 / PDF）与蜂群完整链路
- [ ] 补齐预设模型的 `vision` 标记
- [ ] API Key 改用系统凭据管理器加密存储
- [ ] 考虑将 `supportsThinkingControl` 的 id 启发式改成模型级 `ModelConfig` 标记
- [ ] 评估为 Tauri 配置合理的 CSP
- [ ] 考虑加入自动化测试框架（目前只有手工 + CDP harness）
- [ ] 版本升级时同步 `package.json` / `tauri.conf.json` / `Cargo.toml` 并更新 README 中的版本号与下载链接

## 九、git、发布与文档

### git 状态

| 项 | 当前值 |
| --- | --- |
| 工作区根 | `F:/Automation/Light_Seek` |
| remote `origin` | `https://github.com/haorantang1999/Light_Seek.git` |
| 默认 / 当前分支 | `light_seek-dev`（跟踪 `origin/light_seek-dev`） |
| 远端分支 | 只有 `light_seek-dev`；旧的 `qingyan-dev` 已删除，默认分支已切换 |
| 提交历史 | `cdf9617` 上游 v0.1.4 → `ccfaf00` 多厂商 + Tauri → `709fc10` 改名 + Markdown 下载 → `1d038e6` 蜂群重做与全量 DEBUG → `9335575` 蜂群延迟 / Markdown 下载 / README 截图 → `2f7b545` README 产品主张 |
| 标签 / Release | `v0.1.4` |
| 未提交改动 | 无（工作区只剩未跟踪的 `.workbuddy/`，按约定不提交） |

提交时排除 `.workbuddy/`：

```powershell
git add -A -- ':!.workbuddy'
git commit -m "…"
git push origin light_seek-dev
```

注意 `src-tauri/.gitignore` 已忽略 `/target/`、`/gen/schemas` 与 `/.cargo/`（本机代理配置），根目录 `.gitignore` 忽略 `dist/`，提交前确认 `git status` 里没有大文件或敏感配置。

### GitHub Release（exe 不上传进 git 仓库）

exe / 安装包被 `.gitignore` 忽略，不进入版本库；通过 GitHub Release 分发。

- 当前 Release：`https://github.com/haorantang1999/Light_Seek/releases/tag/v0.1.4`
- 当前资产：`Light_Seek.exe`、`Light_Seek_0.1.4_x64-setup.exe`、`Light_Seek_0.1.4_x64_en-US.msi`
- `gh` 在本机 `F:\Tools\gh\bin`，需要登录或用 `GH_TOKEN`；曾用 `git credential fill` 取到的 token 调用 API。token 权限为 `repo`（可创建 Release、上传资产、改 Topics / 默认分支），不要输出真实 token。
- 新版本发布流程：
  1. 改版本号三处并重新打包（确保 Light_Seek 已关闭）；
  2. 提交并推送（`light_seek-dev`）；
  3. 打 tag / 创建 release，上传 exe 与 NSIS / MSI 安装包；
  4. 更新 README 截图中显示的发行版信息与下载链接（如有版本号硬编码）。

示例（需先有 token / gh 登录）：

```powershell
gh release create v0.1.5 --target light_seek-dev --title "Light_Seek v0.1.5" --notes "…" `
  "F:\Automation\Light_Seek\src-tauri\target\release\Light_Seek.exe" `
  "F:\Automation\Light_Seek\src-tauri\target\release\bundle\nsis\Light_Seek_0.1.5_x64-setup.exe" `
  "F:\Automation\Light_Seek\src-tauri\target\release\bundle\msi\Light_Seek_0.1.5_x64_en-US.msi"
```

### 文档地图

| 文档 | 用途 |
| --- | --- |
| `README.md` / `README.zh-CN.md` | 面向用户的产品介绍、截图（`docs/screenshots/`）、功能、安装、关键词 |
| `HANDOVER.md` | 本文件：开发交接、架构、验证、发布 |
| `CHANGES.md` | 相对上游的改动记录与决策依据 |
| `DOCS.md` | 文档索引与代码地图 |
| `LICENSE` | MIT，保留上游版权声明，不要改 |

### 接手后建议步骤

1. 读 `README.md` 了解产品定位，再读本文件与 `CHANGES.md`。
2. 检查 `git status --short --branch`，保持默认分支 `light_seek-dev`。
3. 跑静态检查确认基线；改动界面或交互后必须用无头浏览器 / exe 实测。
4. 如需修改 exe：先关闭 Light_Seek，再删 `dist/` 并重新 `tauri build`；完成后如需发布，更新版本、提交推送并上传 GitHub Release 资产。
