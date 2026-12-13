# 轻言（QingYan）开发交接文档

面向接手本项目的开发者。读完这一篇应当能独立完成构建、定位代码、做常见改动并验证。

## 一、项目定位

轻言是基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT）二次开发的 Windows 桌面 AI 聊天应用。
上游提供完整的聊天 UI、流式逻辑、Markdown 渲染与会话存储；二开只做三件事：**Tauri v2 加壳**、**品牌替换**、**多厂商适配层**。

设计原则是「能不改就不改」——上游的 SSE 解析、会话存储、消息分支逻辑一行未动，改动集中在协议适配与配置层。

| 项 | 值 |
| --- | --- |
| 仓库位置 | `F:/Automation/Qing_Yan_Chat/qingyan-chat` |
| 技术栈 | React 18 + TypeScript + zustand + rspack；Tauri v2 + Rust |
| 许可证 | MIT（保留上游 `Copyright (c) 2026 DeepSeek`） |
| 版本 | 0.1.4 |

## 二、当前功能

| 功能 | 状态 |
| --- | --- |
| Tauri 桌面外壳 | 完成 |
| 品牌替换（轻言 / QingYan） | 完成 |
| 五家厂商接入（DeepSeek / MiniMax / Kimi / Qwen / GLM） | 完成，设置页可切换 |
| 模型选择 + 思考强度（低/中/高/最高） | 完成，聊天框内 |
| 厂商分组筛选（应对单端点返回上百个模型） | 完成 |
| 一键获取模型 | 完成 |
| 主题色 7 套预设 | 完成 |
| 提示词增强（隔离上下文的改写请求） | 完成，固定中等思考强度 |
| API Key 按厂商独立存储 | 完成（明文 localStorage） |
| 附件上传 | 仅 DeepSeek（其他厂商无 Files API） |
| 语音输入 / 朗读 | 仅 DeepSeek（专有 ASR/TTS 接口） |

## 三、环境与构建

### 前置依赖

Node.js 22.12+、pnpm、Rust 1.92+、Windows 上的 MSVC 生成工具（VS BuildTools 2019 + Windows SDK 10.0.19041 即可）。

### 本机 PATH 注意事项（这台机器的硬规则）

pnpm、cargo、git **都不在默认 PATH**，每条命令前先 export：

```bash
export PATH="/c/Users/Administrator/.cargo/bin:/c/Program Files/Git/cmd:/usr/bin:/bin:/c/Windows/System32:/c/Windows:$PATH"
```

pnpm 通过 corepack 激活，Rust 在 `~/.cargo/bin`，git 唯一可用的是 `C:\Program Files\Git\cmd\git.exe`。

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

- `src-tauri/target/release/qingyan.exe`（约 16.6 MB）
- `src-tauri/target/release/bundle/nsis/QingYan_0.1.4_x64-setup.exe`（约 5.15 MiB）
- `src-tauri/target/release/bundle/msi/QingYan_0.1.4_x64_en-US.msi`（约 6.80 MiB）

### 构建时容易踩的坑

1. **`tauri-plugin-http` 版本必须严格对齐**：Cargo 写 `2.10.0`、npm 装 `2.10.0`。不一致时 `tauri build` 直接报 mismatch 退出。
   改 Cargo 版本后必须 `cargo update -p tauri-plugin-http --precise <版本>`，只改 `Cargo.toml` 不会更新 lock。
2. **cargo 代理配置在 `src-tauri/.cargo/config.toml`**（含本机地址，已被 gitignore）。换机器需重新配置，否则拉不到 crates.io。
3. **不要在静态服务器占用 `dist/` 时执行构建**，rspack 的 `output.clean` 删不掉被占用的文件，会报 `GenericFailure`。
4. **`tauri.conf.json` 没有 `beforeBuildCommand`**：`pnpm tauri:build` 脚本本身是 `pnpm build && tauri build`，已经保证顺序，不要重复添加。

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
- **浏览器直连通道**：仅 Qwen。OpenAI 协议在 `client.ts` 内部翻译成 Anthropic 事件，
  **上层 `store.ts` / `reply.ts` 零改动**。

### 协议适配层

`src/services/api/client.ts` 按当前 provider 转换请求体，处理这些差异：

| 差异 | 处理 |
| --- | --- |
| DeepSeek 专有字段（`safety_check` / `title` / `latest_reminder` / `deepseek_*` 工具） | 非 DeepSeek 厂商剔除，`latest_reminder` 并入 system |
| `max_tokens`（Qwen、Kimi 必填） | 按 provider 下发 |
| effort 字段名 | `output_config.effort`（多数）或 `reasoning_effort`（GLM） |
| 强制思考模型（MiniMax M4、GLM 5.4/5.3、Kimi K3） | 隐藏思考开关，不下发 `disabled` |
| 附件 | 仅 DeepSeek 有 `/anthropic/v1/files`，其余隐藏附件按钮 |
| API Key 校验 | 用最小 messages 请求（Qwen 无 `/v1/models`） |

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
用户也可以在设置页用「一键获取模型」从官方端点拉取，结果存 `localStorage['chat-demo:fetched-models']`。

### 改主题色

`src/app/theme.css` 末尾的 `[data-accent='xxx']` 规则块，每套覆盖 9 个品牌 alias 变量，中性色体系不动。
新增预设需同时改 `src/services/settings.ts` 的 `ACCENTS` 与 `src/components/settings/SettingsDialog.tsx` 的 `accentOptions`。

### 改协议层

只改 `src/services/api/client.ts`。**不要动 `src/services/chat/store.ts` 与 `reply.ts` 的事件消费逻辑**——
它们只认 Anthropic 事件格式，OpenAI 通道的翻译已经在 client 内完成。

## 六、验证方法

项目**没有测试框架**，验证靠三条：

### 1. 静态检查（每次改动必跑）

```bash
pnpm type && pnpm lint && pnpm build
```

### 2. 无头截图验证界面

```bash
cd dist && python -m http.server 8091 --bind 127.0.0.1   # 后台运行
```

写一个 `__ui.html`，用 iframe 包装页面并注入 localStorage（模拟 API Key、provider、已拉取的模型），
再用 `chrome --headless=new --virtual-time-budget=12000 --screenshot=...` 截图查看。

两个坑：
- **跨端口请求会 Failed to fetch**，页面与接口必须同源。
- **偶发卡在「正在加载对话…」**（IndexedDB 初始化慢），重试一次即可；可按截图文件大小判断是否渲染成功（>20KB 为正常）。

### 3. 协议层端到端验证

改 `client.ts` 的协议转换后，用临时 probe 验证：

1. `src/__probe.ts` 把 `streamMessage` / `completeOnce` / `fetchModels` 挂到 window；
2. 临时 rspack 配置复用 `createConfig()`，改 `entry` 与 `output.path`，单独打包到独立目录；
3. Python mock 服务器**同时提供页面与 SSE 响应**（同源），并记录收到的请求体；
4. `chrome --headless=new --dump-dom` 读结果，核对事件序列、块索引、请求体转换；
5. **验证完删除全部临时文件**。

### 验证限制（重要）

从 AI 编码工具（如 WorkBuddy）的终端启动 exe 时**窗口必定白屏**。根因是工具向子进程注入沙箱 DLL，
`msedgewebview2.exe` 加载时未通过 Microsoft 签名校验，被 Code Integrity 阻止，渲染进程无法创建。

判定方法：

```powershell
Get-WinEvent -LogName 'Microsoft-Windows-CodeIntegrity/Operational' -MaxEvents 5
```

**要验证界面渲染，必须让用户直接双击 exe。**

## 七、已知限制与风险

| 项 | 说明 |
| --- | --- |
| API Key 明文存储 | 存在 WebView 的 localStorage，未加密。设置页已提示「仅保存在本机」。计划改用系统凭据管理器 |
| exe 体积 16.6 MB | 超过原定 15 MB 目标。引入 reqwest + rustls 是彻底解决跨域的代价（未引入 Electron） |
| GLM 模型列表端点未记载 | 官方 OpenAPI 规范不含任何 `/models` 路径，当前端点为实测存在。点击「一键获取模型」可能失败，会提示使用预置模型 |
| DeepSeek 模型名待确认 | 官方文档现在列 `deepseek-v4-flash` / `deepseek-v4-pro`，代码仍用 `deepseek-flash`。若报模型不存在需改 |
| Qwen 模型列表端点 | 用放行跨域的 `/compatible-mode/v1/models`；官方记载的 DashScope 原生 `/api/v1/models` 预检 403 |
| 附件仅 DeepSeek | 其余厂商无 Files API，改 base64 内联的收益远低于成本 |
| 语音仅 DeepSeek | 依赖其专有 ASR/TTS 接口 |

## 八、待办

- [ ] API Key 改用系统凭据管理器加密存储
- [ ] 确认 `deepseek-flash` 是否仍可用，否则改为 `deepseek-v4-flash`
- [ ] 用真实 API Key 实测五家厂商的完整链路（流式、思考、停止生成、会话持久化）——**至今未验证**
- [ ] README 已过时，见 `DOCS.md` 的「过时内容」一节

## 九、git 状态

**仓库已初始化**，但状态需要立即处理：

| 项 | 当前值 |
| --- | --- |
| 工作区根 | `F:/Automation/Qing_Yan_Chat/qingyan-chat` |
| remote `origin` | `https://github.com/deepseek-ai/chat-demo.git` ← **指向 DeepSeek 上游** |
| 当前分支 | `main`，跟踪 `origin/main` |
| 提交历史 | 只有 1 个：`cdf9617 chore: release v0.1.4`（clone 时的上游提交） |
| 未提交改动 | **22 项**（本次二开的全部工作） |

**风险**：`origin` 指向的是 DeepSeek 的公开仓库，**绝不能 push**。同时 22 项改动全部未提交，
一旦执行 `git checkout .` 或 `git reset --hard` 会丢失全部二开成果。

建议接手后第一步（在工作区根目录执行）：

```bash
export PATH="/c/Program Files/Git/cmd:/usr/bin:/bin:/c/Windows/System32:/c/Windows:$PATH"

# 1. 先把当前工作提交到本地分支，保住成果
git checkout -b qingyan-dev
git add -A
git commit -m "feat: 轻言二开（多厂商适配、Tauri 外壳、主题色、提示词增强）"

# 2. 改 remote 到自己的仓库（没有就先移除，避免误推上游）
git remote remove origin
# 或：git remote add origin <自己的仓库地址>
```

注意 `src-tauri/.gitignore` 已忽略 `/target/`、`/gen/schemas` 与 `/.cargo/`（本机代理配置），
提交前确认 `git status` 里没有大文件。
