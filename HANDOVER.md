# Light_Seek 开发交接文档

面向接手本项目的开发者。读完这一篇应当能独立完成构建、定位代码、做常见改动并验证。

> 最后更新：2026-12-14（含当日完成的附件全厂商化、蜂群重做、厂商切换器、模型过滤、模型级能力裁剪）。
> 当日改动**全部未提交**，见第九节。

## 一、项目定位

Light_Seek 是基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）二次开发的 Windows 桌面 AI 聊天应用。
上游提供完整的聊天 UI、流式逻辑、Markdown 渲染与会话存储；二开做的是：**Tauri v2 加壳**、**品牌替换**、**多厂商适配层**，以及在其之上的一批功能（附件全厂商化、蜂群、厂商切换器、模型过滤等）。

设计原则仍是「能不改就不改」——上游的 SSE 解析、会话存储、消息分支逻辑基本未动，改动集中在协议适配与配置层。

| 项 | 值 |
| --- | --- |
| 仓库位置 | `F:/Automation/Light_Seek` |
| 技术栈 | React 18 + TypeScript + zustand + rspack；Tauri v2 + Rust |
| 许可证 | MIT（保留上游 `Copyright (c) 2026 DeepSeek`） |
| 版本 | 0.1.4 |

## 二、当前功能

| 功能 | 状态 |
| --- | --- |
| Tauri 桌面外壳 | 完成 |
| 品牌替换（Light_Seek） | 完成 |
| 五家厂商接入（DeepSeek / MiniMax / Kimi / Qwen / GLM） | 完成；**输入框内「模型厂商」下拉可直接切换**，设置页也有 |
| 模型选择 + 思考强度（低/中/高/最高） | 完成，聊天框内 |
| 一键获取模型 | 完成；拉取时**过滤非对话模型**（语音 / 图像 / 向量 / 重排 / OCR / 机器翻译） |
| 附件（全厂商） | 完成：DeepSeek 走 Files API，其余厂商走内联（图片 / PDF 转 base64、文本抽正文）；上限 图片 5 MB / PDF 10 MB / 文本 1 MB |
| 蜂群模式 | 完成：**同一个 prompt 分发给自选模型 → 卡片流式显示 → 主导模型汇总 → 卡片关闭**；成员结果不写入会话 |
| 一键下载 Markdown | 完成（单条 / 当前分支 / 整个会话）；优先另存为对话框，回退到默认下载目录，带结果提示，文件名取标题或时间戳 |
| 主题色 7 套预设 | 完成 |
| 提示词增强（隔离上下文的改写请求） | 完成，固定中等思考强度 |
| API Key 按厂商独立存储 | 完成（明文 localStorage） |
| 语音输入 / 朗读 | 仅 DeepSeek（专有 ASR/TTS 接口） |

## 三、环境与构建

### 前置依赖

Node.js 22.12+、pnpm、Rust 1.92+、Windows 上的 MSVC 生成工具（VS BuildTools 2019 + Windows SDK 10.0.19041 即可）。

### 本机 PATH 注意事项（这台机器的硬规则）

pnpm、cargo、git **都不在默认 PATH**，每条命令前先 export（本机 cargo 实际在 `D:\Rust\cargo\bin`）：

```bash
export PATH="/d/Rust/cargo/bin:/c/Program Files/Git/cmd:/usr/bin:/bin:/c/Windows/System32:/c/Windows:$PATH"
```

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `pnpm install` | 安装依赖 |
| `pnpm type` | TypeScript 类型检查 |
| `pnpm lint` | oxlint 检查 |
| `pnpm build` | 构建前端到 `dist/` |
| `pnpm tauri:dev` | 启动桌面窗口（自动拉起 rspack dev server，端口 8090） |
| `pnpm tauri:build` | 先构建前端，再产出 exe 与安装包 |

### 产物路径

- `src-tauri/target/release/Light_Seek.exe`（约 16 MB）
- `src-tauri/target/release/bundle/nsis/Light_Seek_0.1.4_x64-setup.exe`（约 5.2 MiB）
- `src-tauri/target/release/bundle/msi/Light_Seek_0.1.4_x64_en-US.msi`（约 6.7 MiB）

### 构建时容易踩的坑

1. **`tauri-plugin-http` 版本必须严格对齐**：Cargo 写 `2.10.0`、npm 装 `2.10.0`。不一致时 `tauri build` 直接报 mismatch 退出。
   改 Cargo 版本后必须 `cargo update -p tauri-plugin-http --precise <版本>`，只改 `Cargo.toml` 不会更新 lock。
2. **cargo 代理配置在 `src-tauri/.cargo/config.toml`**（含本机地址，已被 gitignore）。换机器需重新配置。
3. **从 AI 编码工具的终端构建时，`dist/` 必须先手动删掉**：工具注入的 safe-delete 守卫会拦截 rspack 的 `output.clean`
   （单轮删除 ≥100 个文件需要确认，报 `SAFE_DELETE_BULK_CONFIRM_REQUIRED` / `GenericFailure`）。做法是先 `rm -rf dist` 再 `pnpm tauri:build`。
4. **不要在静态服务器占用 `dist/` 时执行构建**，`output.clean` 删不掉被占用的文件。
5. **`tauri.conf.json` 没有 `beforeBuildCommand`**：`pnpm tauri:build` 本身是 `pnpm build && tauri build`，不要重复添加。
6. **用户的应用正在运行时不要重新构建**：`target/release/Light_Seek.exe` 被占用，链接会失败。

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

- **Rust 侧通道**：请求不受浏览器 CORS 约束。`src-tauri/capabilities/default.json` 里配了域名白名单，
  **新增厂商走这条通道时必须同时加域名**，否则插件拒绝请求。
- **浏览器直连通道**：仅 Qwen。OpenAI 协议在 `client.ts` 内部翻译成 Anthropic 事件，**上层 `store.ts` / `reply.ts` 零改动**。

### 协议适配层

`src/services/api/client.ts` 按 provider 转换请求体：

| 差异 | 处理 |
| --- | --- |
| DeepSeek 专有字段（`safety_check` / `title` / `latest_reminder` / `deepseek_*` 工具） | 非 DeepSeek 厂商剔除，`latest_reminder` 并入 system |
| `max_tokens`（Qwen、Kimi 必填） | 按 provider 下发 |
| effort 字段名 | `output_config.effort`（多数）或 `reasoning_effort`（GLM） |
| 强制思考模型（MiniMax M4、GLM 5.4/5.3、Kimi K3） | 隐藏思考开关，不下发 `disabled` |
| 空 `system` | 不下发（蜂群成员不带 system prompt） |
| API Key 校验 | 用最小 messages 请求（Qwen 无 `/v1/models`） |

### 模型级能力裁剪（2026-12-14 新增）

有些参数**不是所有模型都支持**，无差别下发会被服务端直接拒绝。现有三处裁剪：

| 能力 | 判定 | 位置 |
| --- | --- | --- |
| DeepSeek 服务端工具 + 标题生成 | `ModelConfig.serverTools`；`deepseek-v4-pro` 标为 `false`（接口明确返回不支持，需改用 `deepseek-flash`） | `providers.ts` → `modelSupportsServerTools()` → `client.ts` `toWireBody` |
| Qwen 通道的 `thinking_budget` | 只有 id 以 `qwen` 开头的模型才下发；托管在 DashScope 上的第三方模型（kimi / glm / deepseek 等）会报 `Parameter thinking_budget is not supported` | `client.ts` `supportsThinkingBudget()` |
| 图片 / PDF 输入 | `ModelConfig.vision`；**预设模型的能力值目前都没填**，缺省按支持处理 | `settings.ts` `modelSupportsVision()` |

「一键获取模型」的过滤在 `providers.ts` 的 `isChatModel()`：按 id 关键词剔除 `asr/tts/s2s/speech/audio/voice/realtime/livetranslate/embedding/embed/rerank/image/img/video/ocr` 与机器翻译（边界正则），保留 `vl` / `omni` 等视觉对话模型。

### 附件的两条路径

| 厂商 | 路径 |
| --- | --- |
| DeepSeek（`files: true`） | Files API：先上传拿 `file_id`，请求里引用 |
| 其余四家 | 内联：图片与 PDF 转 base64 内容块（图片复用 4096px 长边压缩），文本文件抽正文作为文本块 |

切换厂商或模型后，发送前会再校验一次类型 / 体积 / 视觉能力。Qwen 走 OpenAI 通道，内联图片转成 `image_url` data URL，**PDF 在该通道会被丢弃**。

### 蜂群（2026-12-14 重做）

定义：**同一个 prompt 发给 N 个自选模型，各自完整回答，再由主导模型汇总整理**。成员是「模型」不是「角色」。

```
点发送（蜂群开关或 /swarm 前缀）
   └─ 阵容弹窗：成员行（厂商 + 模型，2–6 个）+ 主导模型（厂商 + 模型）→ 记住选择
        └─ runSwarm()：成员并行流式 → 只写卡片（useSwarmRun），不写入会话
             └─ 主导模型 completeOnce 汇总 → 写入唯一那条助手回复 → 卡片面板关闭
```

要点：

- 成员**只看这条 prompt**，不带会话上下文、不带 system prompt、关闭思考
- 每个成员用**自己厂商的 API Key 与端点**（`streamMessage(..., providerId)`）
- 附件按厂商准备并缓存：Files API 只对当前厂商可用，其它厂商一律内联
- 成员失败只把该卡片标为失败；全部失败则回复报错
- 成员结果**不写入会话、不导出**；卡片关闭后不可回看
- 卡片面板是**浮在输入框上方的浮层**（绝对定位），不参与文档流，不会挤压消息区
- 运行状态**按会话隔离**（`swarmState.ts` 的 `useSwarmRuns`，key 为会话 id），
  卡片面板只显示当前会话的 run；阵容弹窗记录所属输入框，切换会话自动关闭
- 汇总成功后才关闭卡片；汇总失败或用户停止时**保留卡片**，可回看与逐卡复制成员回答
- `AssistantMessage` 记录 `providerId`，续写 / 重传按回复自己的厂商请求（不要改回按当前厂商）
- 成员按设计关闭思考；Qwen 的 OpenAI 通道对 qwen3+ 显式下发 `enable_thinking`，强制思考模型无法关闭，
  卡片会展示「思考中」及推理内容，成员自身使用最低思考档位

相关文件：`services/chat/swarm.ts`（成员/阵容类型、汇总提示词）、`services/chat/swarmState.ts`（弹窗开关 + 卡片状态）、`components/chatInput/SwarmRosterModal.tsx`（阵容弹窗）、`components/messages/SwarmCards.tsx`（卡片面板）、`store.ts` 的 `runSwarm`。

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
5. `pnpm tauri:build`。

### 加模型 / 改默认模型

改 `src/config/providers.ts` 里对应 provider 的 `models` 数组与 `defaultModel`。
用户也可以在设置页用「一键获取模型」拉取，结果存 `localStorage['chat-demo:fetched-models']`（只存 id，分组概念已删除）。

### 给模型标能力

在 `providers.ts` 对应 `ModelConfig` 上加 `vision: false`（不支持图片/PDF）或 `serverTools: false`（不支持 DeepSeek 服务端工具与标题）。
**拉取到的模型不在预设表里，按支持处理**，所以遇到新报错时要在这里补标记。

### 改蜂群

- 成员数量上下限、汇总提示词：`services/chat/swarm.ts`
- 卡片字段与阶段：`services/chat/swarmState.ts`
- 弹窗与卡片 UI：两个组件文件
- 编排（并发、附件、汇总、收尾）：`store.ts` 的 `runSwarm`

### 改主题色

`src/app/theme.css` 末尾的 `[data-accent='xxx']` 规则块，每套覆盖 9 个品牌 alias 变量，中性色体系不动。
新增预设需同时改 `src/services/settings.ts` 的 `ACCENTS` 与 `src/components/settings/SettingsDialog.tsx` 的 `accentOptions`。

### 改协议层

只改 `src/services/api/client.ts`。**不要动 `src/services/chat/store.ts` 与 `reply.ts` 的事件消费逻辑**——
它们只认 Anthropic 事件格式，OpenAI 通道的翻译已经在 client 内完成。

## 六、验证方法

项目**没有测试框架**，验证靠三条。

### 1. 静态检查（每次改动必跑）

```bash
pnpm type && pnpm lint && pnpm build
```

**注意：这三项全过不代表能跑。** 2026-12-14 的白屏就是 `ChatInput.tsx` 里选择器访问了尚未初始化的 `const`
（TDZ），`tsc` 与 `oxlint` 都抓不到（闭包内的前向引用在类型层面合法），只有运行时才炸。**界面改动必须实测。**

### 2. CDP 远程调试（推荐，可复用）

release 版 exe 没有控制台输出，用 WebView2 的远程调试端口抓真实报错：

```bash
WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9333" \
  "F:/Automation/Light_Seek/src-tauri/target/release/Light_Seek.exe"
```

然后用 Node 22 内置 `WebSocket` 连 `http://127.0.0.1:9333/json/list` 里 page target 的 `webSocketDebuggerUrl`：

- `Runtime.enable` + `Log.enable` 后 `Page.reload`（让启动异常发生在订阅之后）→ 收集 `Runtime.exceptionThrown` / `Runtime.consoleAPICalled`
- `Page.captureScreenshot` 截图看布局
- `Runtime.evaluate` 读 `localStorage`、量元素位置（如 `scrollWidth > clientWidth` 判断横向溢出）

**注意事项（都是踩过的坑）：**

- **用户的应用正在运行时不要再起实例**：WebView2 配置目录被占用，新实例启动即 panic（`HRESULT 0x8007139F`）
- **改用户设置前先记录原值，验证完写回**（localStorage 是共享的）
- 点下拉要用 `[role="listbox"][aria-label="…"]` 精确定位，否则会点错菜单
- **不要点会触发 API 的按钮**（发送、生成阵容等），会消耗用户额度
- 脚本放系统 Temp，用完删除

### 3. 无头截图 / 协议层 probe

需要同源页面 + mock SSE 服务器时仍可用（旧方案）：`src/__probe.ts` 把 `streamMessage` / `completeOnce` / `fetchModels` 挂到 window，
临时 rspack 配置复用 `createConfig()` 单独打包，Python mock 服务器同时提供页面与 SSE 响应并记录请求体，`chrome --headless=new --dump-dom` 读结果。验证完删除全部临时文件。

两个坑：跨端口请求会 `Failed to fetch`（必须同源）；偶发卡在「正在加载对话…」（IndexedDB 初始化慢），重试即可。

### 关于「终端启动会白屏」

旧版本文档写过「从 AI 编码工具终端启动 exe 必定白屏」——**这个结论是错的**。那次白屏是上面提到的 TDZ bug，与启动方式无关；
从终端启动同样能正常渲染（CDP 调试就是证据）。

## 七、已知限制与风险

| 项 | 说明 |
| --- | --- |
| API Key 明文存储 | 存在 WebView 的 localStorage，未加密。设置页已提示「仅保存在本机」。计划改用系统凭据管理器 |
| 模型视觉能力标记未填 | `ModelConfig.vision` 全部缺省（按支持处理），非多模态模型会在服务端报错而非本地拦截 |
| 内联附件未逐家实测 | 各厂商 Anthropic 兼容端点是否接受 base64 图片 / PDF、Qwen 哪些模型多模态、各家请求体上限——需真实 Key 探测 |
| Qwen 通道丢弃 PDF | OpenAI 兼容通道没有 document 表示，内联 PDF 会被丢掉 |
| `thinking_budget` 是启发式 | 按 id 前缀 `qwen*` 判断，依据是一次真实报错；发现反例要改成模型级标记 |
| 蜂群成员不看上下文 | 成员只收到这条 prompt；成员结果不写入会话，卡片关闭后不可回看 |
| 蜂群规模 2–6 | 超过 6 个成本与汇总质量都失控（`MAX_MEMBERS`） |
| GLM 模型列表端点未记载 | 官方 OpenAPI 规范不含 `/models` 路径，当前端点为实测存在；「一键获取模型」可能失败并提示使用预置模型 |
| DeepSeek 模型名 | 代码用 `deepseek-flash` / `deepseek-v4-pro`；官方文档另有 `deepseek-v4-flash`，若报模型不存在需改 |
| 语音仅 DeepSeek | 依赖其专有 ASR/TTS 接口 |
| exe 体积 16 MB | 引入 reqwest + rustls 是彻底解决跨域的代价（未引入 Electron） |

## 八、待办

- [ ] **提交当日改动**（25 项未提交，见下）
- [ ] 用真实 API Key 实测各厂商内联附件（图片 / PDF）与蜂群完整链路
- [ ] 补齐预设模型的 `vision` 标记
- [ ] API Key 改用系统凭据管理器加密存储
- [ ] 同步 `CHANGES.md` / `README.zh-CN.md` / `README.md`（仍停留在二开早期，见 `DOCS.md` 的「过时内容」）

## 九、git 状态

| 项 | 当前值 |
| --- | --- |
| 工作区根 | `F:/Automation/Light_Seek` |
| remote `origin` | `https://github.com/haorantang1999/Light_Seek.git` |
| 当前分支 | `light_seek-dev`，跟踪 `origin/light_seek-dev` |
| 提交历史 | `cdf9617` 上游 v0.1.4 → `ccfaf00` 二开（多厂商 + Tauri 外壳）→ `709fc10` 改名 + 一键下载 Markdown |
| 未提交改动 | **25 项**：18 个文件修改（含本文件）+ 7 个未跟踪（含 `.workbuddy/`，**不要提交**） |

未提交内容即 2026-12-14 当日的全部工作：附件全厂商化、蜂群重做、输入框厂商切换器、模型分组删除、一键获取模型的非对话过滤、
模型级能力裁剪、蜂群卡片面板。

**风险**：这些改动全部只在工作区，一旦 `git checkout .` 或 `git reset --hard` 会全部丢失。

建议接手后第一步：

```bash
export PATH="/c/Program Files/Git/cmd:/usr/bin:/bin:/c/Windows/System32:/c/Windows:$PATH"

git status --short          # 确认改动范围
git add -A -- ':!.workbuddy' # 不要把 AI 记忆目录提交进去
git commit -m "feat: 附件全厂商化、蜂群重做、厂商切换器、模型过滤与能力裁剪"
git push origin light_seek-dev
```

注意 `src-tauri/.gitignore` 已忽略 `/target/`、`/gen/schemas` 与 `/.cargo/`（本机代理配置），提交前确认 `git status` 里没有大文件。
