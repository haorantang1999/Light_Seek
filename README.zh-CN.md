# Light_Seek

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows&logoColor=white)](https://github.com/haorantang1999/Light_Seek/releases)
[![Tauri](https://img.shields.io/badge/Tauri-2.x-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=111)](https://react.dev/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![AI Chat](https://img.shields.io/badge/AI%20Chat-Multi--Provider-5B5BD6)](https://github.com/haorantang1999/Light_Seek)
[![Swarm Mode](https://img.shields.io/badge/Swarm-Mixture--of--Agents-FF7A45)](https://github.com/haorantang1999/Light_Seek)

[English](README.md) | 简体中文

**打开即聊，模型随选。** Light_Seek 是一款为 Windows 打造的轻量桌面 AI 聊天应用：把 DeepSeek、MiniMax、Kimi、Qwen、GLM 与 OpenCode Go (Beta) 装进同一扇窗口，用完即走，不用部署后端，也不用来回切换网页。

> 基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发，保留成熟的聊天界面与流式链路，扩展了 Tauri 桌面外壳、多厂商适配层、蜂群模式和全厂商附件等能力。

## 界面截图

![Light_Seek 主界面：多模型对话、Markdown 表格与聊天框厂商切换](docs/screenshots/chat.png)

*对话才是主角：多厂商模型选择、深度思考、思考强度、智能搜索都在输入框里随手切换。*

### 特色功能：蜂群模式（Swarm Mode）

同一个问题，同时交给多个模型（可以跨厂商）独立作答，卡片实时展示每家的回答，最后再由主导模型综合成一份带共识与分歧的最终答复。

| 配置蜂群阵容 | 成员并行回答 + 主导模型汇总 |
| --- | --- |
| ![蜂群阵容配置](docs/screenshots/swarm-roster.png) | ![蜂群成员卡片](docs/screenshots/swarm-cards.png) |

![蜂群汇总结果](docs/screenshots/swarm-summary.png)

*不是简单拼接：主导模型会批判性对比各成员的回答，保留分歧并给出可执行结论。*

## 为什么是 Light_Seek：把聊天做深

AI 应用正在快速「工作台化」：工具调用、任务规划、多 Agent 编排、自动化流程不断叠加进同一个界面，聊天框变成了执行任务的入口，纯粹的对话体验反而被挤到一边。但每天真正高频使用的，仍然是一个安静、顺手、足够懂聊天本身的窗口。

Light_Seek 选择从反方向做产品：**不做 Agent 平台，也不替你接管任务，只专注于把「聊天」这个动作打磨到位。**

- **对话是核心**：没有复杂的工作流、任务看板或权限体系；打开窗口、选好模型、发出消息，剩下的时间留给交流。
- **多模型是为了更好地聊**：DeepSeek / MiniMax / Kimi / Qwen / GLM 五家厂商，模型与思考强度都在输入框里切换；同一个话题可以随时换一位「聊天对象」，而不是被某个模型锁死。
- **蜂群模式是聊天增强，不是 Agent 编排**：同一句话让多个模型各自完整回答，再由主导模型汇总共识与分歧；成员之间没有工具链和任务分工，全部服务于这一轮对话的质量。
- **聊天细节做满**：深度思考、思考强度、智能搜索、链接阅读、来源引用、多轮分支、编辑重答、继续生成、草稿保留、提示词增强、语音输入与朗读。
- **全厂商附件**：图片、PDF、文本文件拖进对话框即可发送。DeepSeek 使用 Files API，其余厂商自动内联（图片、PDF 转 base64，文本抽正文）。
- **顺手的管理与输出**：多会话、自动标题、重命名与删除；Markdown、代码高亮、KaTeX 公式、Mermaid 图表；支持复制、朗读和下载 Markdown（单条回答 / 当前分支 / 整个会话）。
- **本地优先且经过安全加固的桌面应用**：Tauri 2 原生窗口，支持全局快捷键悬浮快问（`Alt+Space`）、全分支秒搜（`Ctrl+K`）、Windows 凭据管理器加密存储 API Key、严格 CSP 与厂商域名白名单；支持历史对话 ZIP v4 导入导出（向下兼容 v1–v3 与 DeepSeek 历史文件）。
- **好看也好用**：简体中文 / English，浅色 / 深色主题，7 套主题色，适配窄窗口与移动端布局。

## 快速开始

1. 前往 [Releases](https://github.com/haorantang1999/Light_Seek/releases/latest) 下载最新安装包（`Light_Seek_0.2.0_x64-setup.exe`）或免安装的 `Light_Seek.exe`。
2. 首次启动后在「设置 → 通用设置」为要使用的厂商填写 API Key（桌面端加密存入 Windows 凭据管理器，绝不离开本机）。
3. 在输入框下方选择厂商与模型，直接开始对话。
4. 体验蜂群模式：点亮输入框里的「蜂群模式」开关（或输入 `/swarm` 前缀），发送问题后在阵容弹窗里选择成员与主导模型，点击「开始」。

> 需要 Windows 10/11 与 Microsoft Edge WebView2 Runtime（系统通常已自带）。

## 功能一览

| 功能 | 说明 |
| --- | --- |
| 多厂商对话 | DeepSeek、MiniMax、Kimi、Qwen、GLM 与 OpenCode Go（Beta，4 协议 32 模型），在聊天框内直接切换 |
| 蜂群模式 v2 | 同一 prompt 分发给 2–6 个跨厂商模型，可选第二轮匿名交叉质询（`方案 A/B/C`）、快照落库与成员一键「扶正为分支」 |
| 并排盲测竞技场 | 携完整多轮历史并发对比 2–3 个模型，支持盲测掩码与一键选定胜出分支，其余栏保留为同父兄弟分支 |
| 深度阅读与局部追问 | 划词页边旁注追问（主线零污染，支持一键并入主线）、跨消息引用托盘（最多 8 条）、兄弟分支 Diff 对比、长回复浮动大纲（TOC） |
| 桌面原生与全文秒搜 | 全局热键悬浮快问小窗（`Alt+Space`，一键转入主窗口）、`Ctrl+K` 全分支本地秒搜（自动激活隐藏分支）、`/slash` 对话透镜 |
| 只读微渲染沙盒 | 无同源权限 `<iframe>` 实时预览 HTML/SVG（默认零外网）、小 SVG 气泡内联与导出、GFM 表格 TSV/带 BOM CSV/Markdown、代码块行号引用与 `diff` 复制纯净变更后代码 |
| 附件与公网读链接 | 图片 5 MB、PDF 10 MB（不支持原生 PDF 时由 `pdfjs-dist` 客户端抽正文）、文本 1 MB；桌面端 Rust 安全抓取公网 URL（SSRF + DNS 二次校验） |
| 安全存储与导出 | Windows 凭据管理器加密存储 API Key（自动迁移旧明文 + 固定掩码）、收紧 CSP 与白名单、ZIP v4 备份（兼容 v1–v3）及带 `<details>` 选项的 Markdown 导出 |

## 开发与构建

需要 Node.js 22.12+、pnpm、Rust 1.92+ 以及 Windows 上的 MSVC 生成工具。

```sh
pnpm install
pnpm tauri:dev     # 启动桌面窗口（自动拉起 rspack 开发服务器，端口 8090）
pnpm tauri:build   # 先构建前端到 dist/，再产出 exe 与安装包
```

| 命令               | 用途                              |
| ------------------ | --------------------------------- |
| `pnpm dev`         | 仅启动前端开发服务器              |
| `pnpm build`       | 构建前端到 `dist/`                |
| `pnpm tauri:dev`   | 启动桌面窗口（开发模式）          |
| `pnpm tauri:build` | 构建 exe 与安装包                 |
| `pnpm type`        | TypeScript 类型检查               |
| `pnpm lint`        | oxlint 检查                       |
| `pnpm format`      | oxfmt 格式化                      |

产物位置：

- 可执行文件：`src-tauri/target/release/Light_Seek.exe`
- 安装包：`src-tauri/target/release/bundle/`

构建细节、踩坑点与验证方法见 [`HANDOVER.md`](./HANDOVER.md)，文档索引见 [`DOCS.md`](./DOCS.md)。

## 接入新厂商

API 地址、默认模型与厂商能力的唯一来源是 [`src/config/providers.ts`](./src/config/providers.ts)：

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek Flash' },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', serverTools: false },
    ],
    auth: 'both',
    effortField: 'output_config',
    effortMap: { low: 'low', medium: 'high', high: 'high', max: 'max' },
    maxTokens: 32768,
    files: true,              // 是否有 Files API；没有则附件走内联
    thinkingToggle: true,     // 是否支持 thinking 开关
    deepseekExtensions: true, // 是否支持 DeepSeek 扩展字段
    modelsUrl: 'https://api.deepseek.com/models',
  },
  // 追加一项即可
]
```

修改后重新执行 `pnpm tauri:build`，请求地址与默认模型随之变化，无需改动任何聊天组件。
模型级能力用 `ModelConfig` 上的标记表达：`vision: false` 表示不支持图片 / PDF，`serverTools: false` 表示不支持 DeepSeek 服务端工具与标题生成。

## 已知限制

- **纯浏览器开发模式 Key 存储**：桌面端已通过 Windows 凭据管理器（`keyring`）加密存储 API Key；仅纯 Web 浏览器开发模式下回退 `localStorage`。
- **语音仅 DeepSeek**：依赖其专有 ASR / TTS 接口。
- **强制思考模型无法关闭思考**：MiniMax M4、Kimi K3 等模型会先输出推理过程。
- **OpenCode Go 属实验性 BYOK**：部分贡献者免费模型可能受工作区隐私策略限制，需在 OpenCode 控制台按需开启对应选项。
- **需要 WebView2 Runtime**：Windows 10/11 自带。

## 数据与隐私

桌面端 API Key 加密保存在 Windows 凭据管理器中（绝不进入日志与导出文件；旧版 `localStorage` 明文 Key 在首次启动自动迁移并回读校验成功后清除）。界面偏好保存在本机 `localStorage`，会话、旁注线程、全文索引及附件原件均保存在本机 IndexedDB（`DB_VERSION = 12`）。

设置中的历史导入导出使用 ZIP v4 格式（完全向下兼容 v1–v3）。导入采用暂存区校验 + 单事务原子替换；导出包含会话树、蜂群快照、旁注线程与本地可用的图片原件，严格不包含 API Key 或任何账号设置。

## 关键词 / Topics

`windows` · `desktop-app` · `tauri` · `rust` · `react` · `typescript` · `ai-chat` · `llm` · `chatbot` · `multi-provider` · `deepseek` · `qwen` · `minimax` · `kimi` · `glm` · `swarm` · `mixture-of-agents` · `markdown` · `katex` · `mermaid` · `local-first` · `openai-compatible`

## 许可证

[MIT](LICENSE)。本项目保留原项目的版权声明 `Copyright (c) 2026 DeepSeek`；构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
