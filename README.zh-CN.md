# Light_Seek

[English](README.md) | 简体中文

打开即聊的 Windows 桌面 AI 聊天应用。首个模型提供方为 DeepSeek，后续可通过适配层接入其它厂商。

> 本项目基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发。
> 原项目的聊天 UI、流式逻辑、Markdown 渲染与会话存储全部保留，仅增加 Tauri 桌面外壳、品牌替换与提供方配置抽离。

## 安装与使用

双击 `Light_Seek.exe`（或安装包）即可运行，无需安装、无需后端服务。

1. 首次启动后打开「设置 → 数据管理」，填写 DeepSeek API Key。
2. 保存后即可开始聊天。API Key 与设置存在本机，会话存在本机 IndexedDB。

## 功能

- 多会话、自动标题、重命名与删除；编辑提问、重新生成和切换消息分支。
- 流式回答、深度思考、智能搜索、链接阅读与来源引用；支持停止和符合条件的继续生成。
- 附件上传、粘贴与拖拽，语音输入和回复朗读。
- Markdown、代码高亮、KaTeX 公式和 Mermaid 图表。
- 简体中文与英文、浅色与深色主题。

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

## 接入新厂商

API 地址与默认模型的唯一来源是 [`src/config/providers.ts`](./src/config/providers.ts)：

```ts
export const PROVIDERS: ProviderConfig[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    apiOrigin: 'https://api.deepseek.com',
    defaultModel: 'deepseek-flash',
    enabled: true,
  },
  // 追加一项即可，例如：
  // { id: 'openai', label: 'OpenAI 兼容', apiOrigin: 'https://...', defaultModel: '...', enabled: false },
]

export const DEFAULT_PROVIDER_ID = 'deepseek'
```

修改后重新执行 `pnpm tauri:build`，请求地址与默认模型随之变化，无需改动任何聊天组件。
「设置 → 通用设置 → 模型来源」会只读显示当前生效的提供方。

## 已知限制

- **API Key 明文存储**：API Key 目前保存在 WebView 的 localStorage 中，未加密。
  设置页已提示「API Key 仅保存在本机，不会上传到任何服务器」。后续计划改用系统凭据管理器加密存储。
- **需要 WebView2 Runtime**：Windows 10/11 自带。若从 AI 编码工具的终端启动 exe，窗口会白屏
  （工具沙箱注入的 DLL 会被 WebView2 的签名校验拦截），请直接双击 exe 运行。

## 数据

API Key 和设置保存在本机 localStorage，会话及附件原件保存在本机 IndexedDB。发送对话、上传附件和使用语音功能时，相应内容会提交给配置的 API 服务。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。

## 许可证

[MIT](LICENSE)。本项目保留原项目的版权声明 `Copyright (c) 2026 DeepSeek`；构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
