# Light_Seek 变更说明

基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT License）二次开发，遵循「能不改就不改」。

## 一、业务代码改动（5 个文件）

| 文件 | 改动 | 为什么 |
| --- | --- | --- |
| `src/services/api/client.ts` | `API_ORIGIN` 从构建期注入的 `__API_ORIGIN__` 改为运行时读取 `DEFAULT_PROVIDER.apiOrigin` | 让 API 地址有唯一来源，改配置文件即可切换厂商，不再依赖构建参数 |
| `src/services/chat/store.ts` | `MODEL` 常量改为读取 `DEFAULT_PROVIDER.defaultModel` | 同上，默认模型也不该散落在代码里 |
| `src/components/settings/SettingsDialog.tsx` | 通用设置新增只读「模型来源」；数据管理新增 API Key 隐私提示 | MVP 只需让用户看到当前模型来源；桌面端需明示 Key 只存本机 |
| `src/i18n/zh.ts` | `appName` 改为「Light_Seek」；新增 2 条文案 | 品牌替换；新增设置项需要文案 |
| `src/i18n/en.ts` | `appName` 改为「Light_Seek」；新增 2 条文案 | 同上 |

新增文件 `src/config/providers.ts`（Provider 配置，不计入改动预算）。

**未改动**：`src/services/api/` 的 SSE 解析、流式与协议类型，`src/services/chat/` 的会话存储、分支与导入导出逻辑，以及全部聊天组件。
localStorage / IndexedDB 的 `chat-demo` 键名保持原样，避免既有用户数据失效。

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
| `README.md` / `README.zh-CN.md` | 改为 Light_Seek 的产品描述，注明二开来源与 MIT 许可，新增已知限制 |
| `LICENSE` | **未改动**，保留原 `Copyright (c) 2026 DeepSeek` |

## 四、未来加新厂商只需要动哪个文件

**只需要动 `src/config/providers.ts`**：

```ts
export const PROVIDERS: ProviderConfig[] = [
  { id: 'deepseek', label: 'DeepSeek', apiOrigin: 'https://api.deepseek.com', defaultModel: 'deepseek-flash', enabled: true },
  // 追加一项即可
]

export const DEFAULT_PROVIDER_ID = 'deepseek'
```

改完执行 `pnpm tauri:build`，请求地址与默认模型随之变化，无需改动任何聊天组件。

## 五、未做的项

- **API Key 加密存储（P1）**：MVP 沿用明文 localStorage，已在设置页加隐私提示并在 README 标注为已知限制。
- **隐藏语音/附件按钮（P2）**：跳过。隐藏需改动 `ChatInput.tsx`，会使业务改动文件数超出 5 个的预算；原项目功能全部保留更符合「能不改就不改」。

## 六、运行依赖

Light_Seek 依赖 **WebView2 Runtime**（Windows 10/11 系统自带；Tauri 打包的安装包会在缺失时引导安装）。

注意：在本机用 AI 编码工具（如 WorkBuddy）的终端启动 exe 时，窗口会**白屏**——这类工具会向子进程注入沙箱 DLL，
`msedgewebview2.exe` 加载后未通过 Microsoft 签名级别校验，被 Code Integrity 阻止，渲染进程无法创建。
这是工具沙箱与 WebView2 的冲突，与本项目无关。**直接双击 exe 运行即可正常渲染。**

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

配置层用 `ProviderConfig.openai` 声明后者的 base 与思考预算；`request()` 按当前提供方选 fetcher。

### OpenAI 通道的翻译

上层（`store.ts` / `reply.ts`）只认 Anthropic 事件，因此翻译全部收在 `client.ts` 内，**上层零改动**：

- 请求：`latest_reminder` 并入 system；assistant 只保留正文（OpenAI 协议不要求回传思考内容）；
  思考用 `enable_thinking` + `thinking_budget`（档位映射到预算）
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
拉取结果存 `localStorage['chat-demo:fetched-models']`，按厂商隔离。

**注意**：GLM 官方 OpenAPI 规范中不含任何 `/models` 路径，该端点为实测存在（返回鉴权错误而非 404）但文档未记载，
点击后若失败会提示「该厂商未提供模型列表接口，已使用预置模型」。Qwen 用的是放行跨域的 compatible-mode 端点
（官方文档记载的 DashScope 原生 `/api/v1/models` 预检 403，浏览器直连不通）。

