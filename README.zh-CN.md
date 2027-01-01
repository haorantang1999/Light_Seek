<div align="center">

<a href="https://github.com/haorantang1999/Light_Seek/releases/latest">
  <img src="docs/banner.svg" alt="Light_Seek — 轻量开源 Windows 桌面 AI 聊天客户端，支持 DeepSeek、Qwen、MiniMax、Kimi、GLM 与 OpenCode Go" width="100%" />
</a>

<h1>Light_Seek</h1>

<p><strong>开源、轻量（~6 MB）、本地优先的 Windows 桌面 AI 聊天客户端（Tauri 2 + Rust）。</strong><br/>
在一扇原生窗口里自由切换 <strong>DeepSeek</strong>、<strong>Qwen（通义千问）</strong>、<strong>MiniMax</strong>、<strong>Kimi</strong>、<strong>GLM（智谱）</strong> 与 <strong>OpenCode Go (Beta)</strong>，内置<strong>蜂群模式 v2（多模型交叉质询与汇总）</strong>、<strong>并排盲测竞技场</strong>、<strong>划词页边旁注</strong>、<strong>Office/PDF 全厂商阅读</strong>与 <strong>Windows 凭据管理器加密存储</strong>。</p>

<p>
  <a href="https://github.com/haorantang1999/Light_Seek/releases/latest"><img src="https://img.shields.io/github/v/release/haorantang1999/Light_Seek?style=flat-square&color=22d3ee&label=Release" alt="最新版本" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases"><img src="https://img.shields.io/github/downloads/haorantang1999/Light_Seek/total?style=flat-square&color=10b981&label=Downloads" alt="累计下载量" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/stargazers"><img src="https://img.shields.io/github/stars/haorantang1999/Light_Seek?style=flat-square&color=f59e0b" alt="GitHub Stars" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases/latest"><img src="https://img.shields.io/badge/安装包-~6%20MB-0ea5e9?style=flat-square" alt="Windows 安装包约 6 MB" /></a>
  <a href="https://github.com/haorantang1999/Light_Seek/releases"><img src="https://img.shields.io/badge/平台-Windows%2010%2F11-0078D6?style=flat-square&logo=windows&logoColor=white" alt="Windows 10/11" /></a>
  <a href="https://tauri.app/"><img src="https://img.shields.io/badge/Tauri-2.x-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/协议-MIT-green?style=flat-square" alt="MIT 许可证" /></a>
</p>

<p>
  <a href="README.md">English</a> | <strong>简体中文</strong>
</p>

<p>
  <a href="#界面预览与功能展示">界面截图</a> ·
  <a href="#为什么选择-light_seek">核心优势</a> ·
  <a href="#支持的厂商与协议">支持模型</a> ·
  <a href="#功能矩阵">功能一览</a> ·
  <a href="#快速开始与下载">下载安装</a> ·
  <a href="#安全与隐私">安全隐私</a> ·
  <a href="#常见问题faq">FAQ</a>
</p>

</div>

---

**无需部署后端，无需 Docker，无需来回切换浏览器标签页。** 填入自己的 API Key（BYOK），打开即聊；可在同一场对话中随时换模型、并排盲测对比、或发起跨厂商多模型蜂群讨论与联网搜索汇总。

> 基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发。保留成熟的聊天界面与流式链路，扩展了经过安全加固的 Tauri 2 桌面外壳、多厂商多协议适配层、蜂群模式 v2、并排盲测竞技场、划词旁注追问、客户端 Office/PDF 文档解析与系统级加密密钥存储。

## 界面预览与功能展示

### 主界面：6 家大模型同窗切换、Markdown 表格与代码行号引用

![Light_Seek v0.2.0 主界面截图：支持 DeepSeek、Qwen、MiniMax、Kimi、GLM、OpenCode Go 对比表格、代码高亮与行号引用、以及输入框内多模型切换](docs/screenshots/chat.png)

*厂商、模型、深度思考、思考强度、联网搜索、蜂群模式、盲测竞技场与 `/slash` 对话透镜，全部在输入框内一键直达。*

### 特色功能：蜂群模式 v2（跨厂商并行 + 联网搜索 + 匿名交叉质询）

把同一个问题同时发给 **2–6 个跨厂商模型**独立作答，支持各成员按各自厂商能力启用**内置联网搜索**（DeepSeek `deepseek_web_search`、MiniMax `web_search_20250305`、Qwen `enable_search`）并自动注入当前日期。可选开启**第二轮匿名交叉质询**（`方案 A/B/C`），最后由主导模型批判性汇总共识与分歧；任意成员卡片均支持一键**扶正为独立分支**继续深聊。

![Light_Seek 蜂群模式 v2 快照展开截图：展示 3 位跨厂商成员回答、匿名交叉质询、转为独立分支按钮与主导模型综合结论](docs/screenshots/swarm-v2.png)

| 灵活配置蜂群阵容 | 成员并行流式作答卡片 |
| :---: | :---: |
| ![蜂群阵容配置弹窗：自由选择 2 至 6 个跨厂商模型与主导汇总模型](docs/screenshots/swarm-roster.png) | ![蜂群成员实时流式回答卡片面板](docs/screenshots/swarm-cards.png) |

### 深度阅读、分支 Diff、全分支秒搜与微渲染沙盒

| 双栏分支 Diff 对比（`deepseek-flash` vs `qwen4-max`） | `Ctrl+K` 全分支本地秒搜（含隐藏历史分支） |
| :---: | :---: |
| ![Light_Seek 分支版本 Diff 对比弹窗：双栏行级与词级高亮差异](docs/screenshots/branch-diff.png) | ![Light_Seek Ctrl+K 全分支本地全文搜索弹窗，支持按厂商、含代码、时间筛选并命中历史分支](docs/screenshots/search-palette.png) |
| **KaTeX 数学公式与内联 SVG / 只读沙盒预览** | **原生深色主题（支持 7 套主题色）** |
| ![Light_Seek 渲染 KaTeX 公式与内联 SVG 图表并支持导出 SVG 和 PNG](docs/screenshots/katex-sandbox.png) | ![Light_Seek 深色模式界面截图，展示 Markdown 表格与代码高亮](docs/screenshots/chat-dark.png) |

## 为什么选择 Light_Seek

如今很多 AI 客户端正在快速「重型工作台化」：动辄 150–250 MB 的 Electron 安装包，叠加任务编排、插件市场与后台常驻进程，反而削弱了每天最高频的「纯粹聊天」体验。**Light_Seek 选择把聊天本身做深、做轻、做安全。**

| 对比维度 | Light_Seek (Tauri 2) | 浏览器多标签页 | 重型 Electron / Agent 客户端 |
| --- | --- | --- | --- |
| **Windows 安装包体积** | **约 6 MB**（复用原生 WebView2） | 无 | 100–250 MB+ |
| **多厂商模型切换** | 8 家厂商、4 套协议输入框直切 | 各网站来回切标签 | 多隐藏在设置或工作区 |
| **多模型综合与对比** | **蜂群模式 v2** + **盲测竞技场** | 手动复制粘贴 | 很少内置或过于繁重 |
| **API Key 安全存储** | **Windows 凭据管理器（`keyring`）** | 依赖云端账号与 Cookie | 常见明文 JSON / SQLite |
| **Office / PDF 文档阅读** | Files API + 零依赖 `.docx`/`.pptx`/`.xlsx` 与 PDF 抽正文 | 各家支持不一 | 常需额外配置本地 RAG |
| **分支树与差异对比** | 完整分支树、**分支 Diff**、**页边旁注**、`Ctrl+K` 隐藏分支搜索 | 通常仅线性对话 | 部分支持 |
| **后端 / 云端依赖** | **零后端（100% 本地优先，BYOK）** | 云端托管 | 常带可选服务端或遥测 |

## 支持的厂商与协议

在「设置 → 通用设置」填写各厂商 API Key 即可使用。所有厂商地址与模型能力均由 [`src/config/providers.ts`](src/config/providers.ts) 统一定义：

| 厂商 | 预置 / 动态模型 | 接口协议 / 通道 | 内置联网搜索 | 附件与特色能力 |
| --- | --- | --- | --- | --- |
| **DeepSeek** | `deepseek-flash`、`deepseek-v4-pro` | Anthropic 兼容（Rust HTTP） | `deepseek_web_search`（Flash） | Files API、读链接、语音 ASR/TTS、深度思考开关 |
| **Qwen（通义千问）** | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash` | OpenAI 兼容（浏览器直连 / 可选 Rust HTTP） | `enable_search: true` | 视觉理解、`thinking_budget` 调节、客户端 PDF/Office 抽正文 |
| **MiniMax** | `MiniMax-M4`、`MiniMax-M3.1-Flash`、`MiniMax-M3` | Anthropic 兼容（Rust HTTP） | `web_search_20250305` | 视觉理解、强制思考（M4/M3.1）与可开关思考（M3） |
| **Kimi（月之暗面）** | `kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、`kimi-k3` | Anthropic 兼容（Rust HTTP） | — | 视觉理解、超长上下文深度思考 |
| **GLM（智谱）** | `glm-5.4`、`glm-5.3`、`glm-5.2` | Anthropic 兼容（Rust HTTP） | — | 原生 PDF（`glm-5.4`）、`reasoning_effort`、思考控制 |
| **OpenCode Go (Beta)** | **32 个动态对话模型**（自动同步 `/v1/models`） | 4 协议经 Rust HTTP：Anthropic / OpenAI Chat / **OpenAI Responses** / **Google Gemini** | — | 实验性 BYOK、自适应/预算思考、`/v1/usage` Key 校验 |
| **Cheaper Inference** | `claude-haiku-4.5`、`gpt-5.4-mini` | OpenAI Chat（Rust HTTP） | — | 纯文本，文档在本地提取正文 |
| **FreeAI** | `auto/chat:free`、`auto/coding:free`、`auto/reasoning:free` | OpenAI Chat（Rust HTTP） | — | 纯文本，文档在本地提取正文 |

在设置中选择厂商，填写该厂商自己的 API Key。验证密钥会发送一次输出上限为 1 个 token 的请求，[Cheaper Inference 可能收费](https://www.cheaperinference.com/docs)。FreeAI Auto 每次可能选择不同模型，[部分服务商可能使用提交的内容进行训练](https://www.freeai.com/privacy)，包括从文档提取的正文。

> **全厂商 Office 与文档支持**：直接拖拽 `.docx`、`.pptx`、`.xlsx`、`.pdf`、图片（5 MB）或文本（1 MB）进输入框即可。DeepSeek 优先走 Files API（遇到纯文本模型 `deepseek-v4-pro` 读取含图 `rich_layout_recognition` 文档时自动回退客户端 OOXML 纯文本提取）；其余厂商自动内联 base64 图片/PDF 或零依赖 `fflate` / `pdfjs-dist` 提取正文。

## 功能矩阵

| 模块 | 核心能力 |
| --- | --- |
| **蜂群模式 v2（MoA）** | 同一问题并发分发给 2–6 个跨厂商模型；各成员按自身厂商启用内置联网搜索并注入当前日期；可选第二轮匿名交叉质询（`方案 A/B/C`）；快照持久化落库；一键**扶正为独立分支** |
| **并排盲测竞技场** | 携完整多轮历史并发对比 2–3 个模型，支持盲测掩码（`候选 A/B/C`）与一键选定胜出主线，其余回答自动保留为同父兄弟分支 |
| **深度阅读与局部追问** | 划词开启隔离的**页边旁注追问**（主线零污染，支持一键并入主线）、**跨消息引用托盘**（最多 8 条）、**兄弟分支 Diff 对比**（行级 + 词级）、长回复**浮动大纲（TOC）** |
| **桌面原生与效率工具** | 全局快捷键悬浮快问小窗（`Alt+Space`，一键转入主窗口）、**`Ctrl+K` 全分支本地秒搜**（自动激活隐藏分支）、`/slash` **对话透镜**（`/concise` / `/devil` / `/review` / `/bilingual` 及自定义） |
| **只读微渲染沙盒与增强 Markdown** | 代码高亮、**KaTeX 数学公式**、**Mermaid 图表**、小 SVG 气泡内联与 SVG/PNG 导出、无 `allow-same-origin` 的 `<iframe>` HTML/SVG 预览、GFM 表格 **TSV / 带 UTF-8 BOM CSV / Markdown** 复制、代码块行号引用与 `diff` 纯净复制 |
| **备份与外观定制** | **ZIP v4** 导入导出（完全向下兼容 v1–v3 与 DeepSeek 历史文件）、Markdown 导出可选附带蜂群与旁注 `<details>`、中英双语、浅色/深色主题、**7 套主题色** |

## 快速开始与下载

1. 前往 **[Releases](https://github.com/haorantang1999/Light_Seek/releases/latest)** 下载最新版本：
   - 安装版（推荐）：`Light_Seek_0.2.0_x64-setup.exe`（约 6 MB）
   - MSI 安装包：`Light_Seek_0.2.0_x64_en-US.msi`（约 7.4 MB）
   - 免安装便携版：`Light_Seek.exe`（约 16.7 MB，解压即用）
2. 打开「设置 → 通用设置」，填写你要使用的厂商 API Key（桌面端加密存入 **Windows 凭据管理器**）。
3. 在输入框下方直接选择厂商与模型，开始对话。
4. 体验**蜂群模式**：点亮输入框的蜂群开关（或输入 `/swarm`），选好 2–6 个成员和主导模型，按需勾选联网搜索或交叉质询，点击「开始」。
5. 体验**悬浮快问**：在 Windows 任意界面按 `Alt+Space` 呼出置顶快问小窗（可在设置页自定义快捷键）。

> **运行环境**：Windows 10/11 与 Microsoft Edge WebView2 Runtime（现代 Windows 系统已自带）。

## 安全与隐私

Light_Seek 坚持 **100% 本地优先**，无遥测、无中转服务器，所有请求从你的电脑直连所选官方模型 API：

- **API Key 系统级加密**：桌面端使用 Rust `keyring` 接入 **Windows 凭据管理器**（服务名 `com.lightseek.desktop`），自动迁移旧版 `localStorage` 明文 Key 并回读校验，界面统一显示固定长度掩码（`••••••••••••`）。
- **Tauri 2 纵深加固**：启用严格非空 `CSP`、`capabilities/default.json` HTTP 放行收紧为 8 家官方厂商域名白名单，并关闭 `dragDropEnabled` 以恢复 WebView2 原生文件拖拽上传。
- **公网读链接 SSRF 防护**：桌面端由 Rust 命令 `fetch_public_url` 执行抓取，内置静态私网拦截、DNS 二次校验与防重绑定（`resolve_to_addrs`）、手动重定向逐跳复验，以及 8s / 512 KB 限制。
- **隔离预览沙盒**：HTML/SVG 实时预览运行在 `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer">` 中（**严禁** `allow-same-origin`），默认零外网访问。
- **本地存储与安全备份**：会话、旁注、检索索引与附件原件均保存在本机 IndexedDB（`DB_VERSION = 12`）。ZIP v4 导出**严格不含**任何 API Key 或账号配置。

## 常见问题（FAQ）

<details>
<summary><strong>Light_Seek 免费开源吗？需要自己部署后端或 Docker 吗？</strong></summary>
<p>完全免费开源（MIT 协议）。不需要任何后端、数据库或 Docker 容器——下载约 6 MB 的 Windows 安装包，填入自己的 API Key（BYOK）即可直连官方接口使用。</p>
</details>

<details>
<summary><strong>可以同时对比 DeepSeek、Qwen、MiniMax、Kimi、GLM 的回答吗？</strong></summary>
<p>可以。提供两种多模型对比方式：<strong>并排盲测竞技场</strong>（携完整多轮历史并发对比 2–3 个模型，可选盲测标签）与<strong>蜂群模式 v2</strong>（同时发给 2–6 个模型，可选第二轮匿名交叉质询，最后由主导模型汇总共识与分歧）。</p>
</details>

<details>
<summary><strong>蜂群模式下每个模型能各自联网搜索吗？</strong></summary>
<p>支持。在蜂群阵容弹窗开启联网搜索（与输入框开关双向同步）后，每个成员会自动按各自厂商能力启用原生联网搜索（DeepSeek Flash <code>deepseek_web_search</code>、MiniMax <code>web_search_20250305</code>、Qwen <code>enable_search</code>）并注入当前日期；不支持内置搜索的模型自动跳过。</p>
</details>

<details>
<summary><strong>支持让所有模型读取 Word（.docx）、PPT（.pptx）、Excel（.xlsx）和 PDF 吗？</strong></summary>
<p>支持。内置零依赖客户端 OOXML 提取器支持 <code>.docx</code> / <code>.pptx</code> / <code>.xlsx</code>，配合 <code>pdfjs-dist</code> 支持 PDF 正文抽取。DeepSeek 优先走 Files API，遇到纯文本模型（如 <code>deepseek-v4-pro</code>）读取含图文档时自动回退客户端纯文本提取。</p>
</details>

<details>
<summary><strong>在 Windows 上我的 API Key 安全吗？</strong></summary>
<p>桌面端通过 Rust <code>keyring</code> 将 API Key 加密存入系统级 Windows 凭据管理器，绝不写入日志，也不进入任何 ZIP / Markdown 导出文件，设置页仅显示固定长度掩码。</p>
</details>

<details>
<summary><strong>和重型 Agent 框架或工作台类 AI 客户端有什么区别？</strong></summary>
<p>Light_Seek 刻意保持克制，专注<strong>把纯粹的聊天体验做深</strong>——没有复杂的任务编排、自动改文件循环或臃肿插件体系。划词旁注、引用托盘、分支 Diff、蜂群 v2、盲测竞技场、悬浮快问与 <code>Ctrl+K</code> 全分支秒搜，全部服务于更清晰高效的阅读与思考。</p>
</details>

## 从源码开发与构建

需要 **Node.js 22.12+**、**pnpm**、**Rust 1.92+** 与 Windows **MSVC 生成工具**。

```sh
pnpm install
pnpm tauri:dev     # 启动桌面窗口（自动拉起 rspack 开发服务器，端口 8090）
pnpm tauri:build   # 先构建前端 dist/，再产出 exe / NSIS / MSI 安装包
```

| 命令 | 用途 |
| --- | --- |
| `pnpm dev` | 仅启动前端开发服务器 |
| `pnpm build` | 构建生产前端到 `dist/` |
| `pnpm type` | TypeScript 类型检查（`tsc`） |
| `pnpm lint` | `oxlint` 静态检查 |
| `pnpm test` | 运行前端单元测试（90 项，36 个测试套件） |
| `pnpm format` | `oxfmt` 代码格式化 |
| `pnpm tauri:dev` | 启动桌面窗口（开发模式） |
| `pnpm tauri:build` | 构建 Windows `.exe`、NSIS 与 `.msi` 安装包 |

其他验证：`src-tauri/` 下执行 `cargo test`（2 项 Rust SSRF 单测）与 `verify/attachment-policy.check.mjs`（510 状态、11,985 转移穷尽检查）。

构建细节与三接缝架构见 [`HANDOVER.md`](HANDOVER.md)；完整文档地图见 [`DOCS.md`](DOCS.md)；变更记录见 [`CHANGES.md`](CHANGES.md)。

## 接入新厂商

API 地址、默认模型与能力标记的唯一来源是 [`src/config/providers.ts`](src/config/providers.ts)：

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash', vision: true },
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
  // 追加一项即可，无需改动任何聊天组件
]
```

## 已知限制

- **语音输入与朗读仅 DeepSeek**：依赖 DeepSeek 专有 ASR / TTS 接口。
- **强制思考模型无法关闭思考**：例如 `MiniMax-M4`、`MiniMax-M3.1-Flash`、`kimi-k3*`、`glm-5.4`、`glm-5.3`。
- **OpenCode Go 属实验性 BYOK**：部分零额度/贡献者模型需在 OpenCode 控制台按需开启工作区隐私策略。
- **纯浏览器开发模式 Key 存储**：仅纯 Web 开发模式回退 `localStorage`，桌面端始终使用 Windows 凭据管理器。
- **当前主要面向 Windows**：暂未打包 macOS / Linux 版本（欢迎 PR 贡献）。

## 支持与贡献

如果 Light_Seek 提升了你的多模型日常对话体验，欢迎点亮右上角 **Star** ⭐，让更多开发者发现这款轻量、安全、无后端的桌面 AI 聊天客户端。

欢迎通过 [GitHub Issues](https://github.com/haorantang1999/Light_Seek/issues) 提交建议、缺陷反馈或 PR。

## 关键词 / Topics

`windows-ai-chat` · `deepseek-desktop-client` · `tauri-2` · `rust` · `react-18` · `typescript` · `multi-model-ai-chat` · `byok` · `local-first` · `mixture-of-agents` · `swarm-mode` · `llm-arena` · `deepseek` · `qwen` · `minimax` · `kimi` · `glm` · `opencode-go` · `openai-compatible` · `anthropic-compatible` · `docx-pdf-ai` · `markdown-katex-mermaid`

## 许可证

[MIT](LICENSE)。保留上游版权声明 `Copyright (c) 2026 DeepSeek`；构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
