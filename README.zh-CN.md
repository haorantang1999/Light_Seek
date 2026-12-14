# Light_Seek

[English](README.md) | 简体中文

打开即聊的 Windows 桌面 AI 聊天应用，支持 DeepSeek、MiniMax、Kimi、Qwen、GLM 五家厂商，在聊天框里直接切换。

> 本项目基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发。
> 原项目的聊天 UI、流式逻辑、Markdown 渲染与会话存储全部保留，二开增加了 Tauri 桌面外壳、多厂商适配层与一批功能。

## 安装与使用

双击 `Light_Seek.exe`（或安装包）即可运行，无需安装、无需后端服务。

1. 首次启动后打开「设置 → 通用设置」，为当前厂商填写 API Key（每家厂商各存一份）。
2. 在聊天框的「模型厂商」下拉切换厂商，「模型」下拉选模型，「思考强度」下拉选档位。
3. 保存后即可开始聊天。API Key 与设置存在本机，会话存在本机 IndexedDB。

## 功能

- **五家厂商**：DeepSeek / MiniMax / Kimi / Qwen / GLM，聊天框内一键切换；API Key 按厂商独立存储。
- **模型**：设置页「一键获取模型」可从官方接口拉取模型列表，自动过滤语音、图像、向量等非对话模型。
- **思考强度**：低 / 中 / 高 / 最高四档。
- **附件**：粘贴、拖拽或上传图片、PDF 与文本文件。DeepSeek 走 Files API，其余厂商内联发送（图片 5 MB、PDF 10 MB、文本 1 MB 以内）。
- **蜂群模式**：同一个 prompt 发给 2–6 个自选模型（可跨厂商）各自完整回答，卡片实时显示，主导模型最后汇总整理。
- 多会话、自动标题、重命名与删除；编辑提问、重新生成和切换消息分支。
- 流式回答、深度思考、智能搜索、链接阅读与来源引用；支持停止和符合条件的继续生成。
- 一键下载 Markdown（单条回答 / 当前分支 / 整个会话）。
- 提示词增强；语音输入与回复朗读（语音仅 DeepSeek）。
- Markdown、代码高亮、KaTeX 公式和 Mermaid 图表；简体中文与英文、浅色与深色主题、7 套主题色。

## 开发与构建

需要 Node.js 22.12+、pnpm、Rust 1.92+ 以及 Windows 上的 MSVC 生成工具。

```sh
pnpm install
pnpm tauri:dev     # 启动桌面窗口（自动拉起 rspack 开发服务器，端口 8090）
pnpm tauri:build   # 先构建前端到 dist/，再产出 exe 与安装包
```

| 命令              | 用途                              |
| ----------------- | --------------------------------- |
| `pnpm dev`        | 仅启动前端开发服务器              |
| `pnpm build`      | 构建前端到 `dist/`                |
| `pnpm tauri:dev`  | 启动桌面窗口（开发模式）          |
| `pnpm tauri:build`| 构建 exe 与安装包                 |
| `pnpm type`       | TypeScript 类型检查               |
| `pnpm lint`       | oxlint 检查                       |
| `pnpm format`     | oxfmt 格式化                      |

产物位置：

- 可执行文件：`src-tauri/target/release/Light_Seek.exe`
- 安装包：`src-tauri/target/release/bundle/`

构建细节、踩坑点与验证方法见 [`HANDOVER.md`](./HANDOVER.md)。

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

- **API Key 明文存储**：保存在 WebView 的 localStorage 中，未加密。设置页已提示「仅保存在本机」。后续计划改用系统凭据管理器。
- **模型多模态能力未逐个标注**：预设模型的 `vision` 标记都缺省（按支持处理），非多模态模型会在服务端报错而不是本地拦截。
- **内联附件未逐家实测**：各厂商是否接受 base64 图片 / PDF 仍需真实 Key 验证；Qwen 走 OpenAI 通道时内联 PDF 会被丢弃。
- **部分模型不支持部分参数**：例如 `deepseek-v4-pro` 不支持服务端工具与标题生成，Qwen 通道下第三方模型的 `thinking_budget` 不被接受——已按模型裁剪，遇到新报错需在 `providers.ts` 补标记。
- **蜂群成员只看这条 prompt**：不带会话上下文；成员回答不写入会话，卡片关闭后不可回看。
- **语音仅 DeepSeek**：依赖其专有 ASR / TTS 接口。
- **需要 WebView2 Runtime**：Windows 10/11 自带。

## 数据

API Key 和设置保存在本机 localStorage，会话及附件原件保存在本机 IndexedDB。发送对话、上传附件和使用语音功能时，相应内容会提交给配置的 API 服务。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。

蜂群成员的回答只存在于运行期间的卡片里，不写入会话，也不会出现在导出中。

## 许可证

[MIT](LICENSE)。本项目保留原项目的版权声明 `Copyright (c) 2026 DeepSeek`；构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
