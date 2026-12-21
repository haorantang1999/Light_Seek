# 文档地图

本项目所有文档的索引，以及代码目录的职责划分。接手开发优先读 [`HANDOVER.md`](./HANDOVER.md)；查看 v0.2 规划读 [`技术增强规格书.md`](./技术增强规格书.md)。

## 一、文档清单

| 文档 | 读者 | 用途 | 何时更新 |
| --- | --- | --- | --- |
| [`HANDOVER.md`](./HANDOVER.md) | 接手开发者 | **开发交接文档（唯一真源）**：环境与构建、三接缝架构、行为不变量、OpenCode Go 多协议、SOP、测试与验收、已知限制、发布流程 | 架构变化、新增踩坑点、能力/待办变化 |
| [`DOCS.md`](./DOCS.md) | 所有人 | 本文件：文档索引、代码地图与不可改存储键名 | 新增/删除文档、目录结构调整 |
| [`技术增强规格书.md`](./技术增强规格书.md) | 维护者、开发者 | **v0.2 演进技术规格**：页边旁注、引用托盘、蜂群深化、Tauri 桌面特权与安全加固、只读微渲染沙盒、DB v12 迁移 | v0.2 需求或方案调整 |
| [`CHANGES.md`](./CHANGES.md) | 维护者、审计者 | **相对上游变更记录**：历次二开改了什么、为什么改（含跨域实测与返工备忘） | 重要里程碑变更 |
| [`README.zh-CN.md`](./README.zh-CN.md) / [`README.md`](./README.md) | 使用者 | 产品说明、截图、安装使用、功能列表、许可证 | 面向用户的功能或版本变化 |
| [`src/services/chat/history/README.md`](./src/services/chat/history/README.md) | 开发者 | 历史对话 ZIP v3 导入导出格式说明 | 归档格式升级 |
| [`verify/attachment-policy.md`](./verify/attachment-policy.md) | 开发者 | 附件准入策略的形式化属性与变异检验说明 | 附件准入规则变化 |
| [`LICENSE`](./LICENSE) | 所有人 | MIT 许可，保留上游 `Copyright (c) 2026 DeepSeek` | **不要改** |

> 已删除的过期文档：`REFACTOR_PATH.md` 与 `REFACTOR_HANDOVER.md`（2026-12-15 重构前规划与阶段交接；Phase 0–3 已全部落地，仍在生效的约束已并入 `HANDOVER.md`）。

### 阅读顺序建议

- **接手开发**：`HANDOVER.md` → `CHANGES.md` → `src/config/providers.ts` → `src/services/api/adapters/`
- **只想构建 / 打包**：`HANDOVER.md` 第三节「环境与构建」
- **要加厂商或协议**：`HANDOVER.md` 第四/五节 → `src/services/api/adapters/`
- **要改附件 / 蜂群 / 流式**：`HANDOVER.md` 第四节「接缝 3」→ `src/services/chat/runtime/`
- **规划与开发 v0.2**：`技术增强规格书.md` → `HANDOVER.md` 行为不变量与数据契约
- **排查线上问题**：`HANDOVER.md` 第六/七节（自动化测试、CDP 调试、已知限制）

### 项目外记忆文件

`.workbuddy/memory/` 下为 AI 编码工具的工作日志，**不随仓库提交**（提交时用 `git add -A -- ':!.workbuddy'` 排除）。

## 二、同步状态

文档已于 **2026-12-21** 按 `v0.2.0` 当前代码、三接缝架构与四大技术增强模块全面同步：

| 文档 | 状态 |
| --- | --- |
| `HANDOVER.md` | 已按 `0.2.0`、`DB_VERSION = 12`、`EXPORT_FORMAT_VERSION = 4`、四大技术增强模块、安全加固、84 项前端单测 + 2 项 Rust 单测 + 510 状态校验全面更新 |
| `DOCS.md` | 本文件，已更新 `v0.2.0` 代码地图（新增抽屉/沙盒/旁注/竞技场/透镜/搜索/凭据库/快问等模块） |
| `CHANGES.md` | 已补充第十二节（`v0.2.0` 纯 Chat 深度增强、桌面安全加固与微渲染沙盒） |
| `README.md` / `README.zh-CN.md` | 已更新至 `v0.2.0` 功能矩阵、安全隐私说明与下载产物名 |
| `技术增强规格书.md` | v0.2 纯 Chat 增强技术规格（已全量落地验收） |

## 三、代码地图

```text
Light_Seek/
├── src/
│   ├── types/
│   │   └── common.ts                  ★ 零内部依赖基础类型（Effort / ModelSpec / ThinkingMode / InputModality），打破类型环
│   ├── config/
│   │   └── providers.ts               ★ 多厂商配置与 ModelSpec 能力真源（含 DeepSeek/MiniMax/Kimi/Qwen/GLM/OpenCode Go）
│   ├── services/
│   │   ├── api/
│   │   │   ├── client.ts              ★ 薄 facade：verifyApiKey / fetchModels / syncDynamicModels / streamChatEvents / completeOnce / Files API
│   │   │   ├── events.ts              ★ 中性内部流式事件 ChatEvent 与 legacy 转换器
│   │   │   ├── adapters/
│   │   │   │   ├── types.ts           ★ ProviderAdapter / RequestContext / UsageSnapshot 契约
│   │   │   │   ├── index.ts           ★ 适配器工厂缓存与 buildRequestContext
│   │   │   │   ├── http.ts            ★ rustFetch/webFetch、错误体解析、本地化错误映射
│   │   │   │   ├── anthropic.ts       ★ Anthropic Messages 协议适配
│   │   │   │   ├── openai-compatible.ts ★ OpenAI Chat Completions 协议适配（Qwen + 标准方言）
│   │   │   │   ├── openai-responses.ts ★ OpenAI Responses API 协议适配（GPT-5/6、Grok、Muse、SubQ）
│   │   │   │   ├── gemini.ts          ★ Google Gemini generateContent 协议适配（Gemini 4 Argon）
│   │   │   │   └── opencode-go.ts     ★ OpenCode Go 多协议编排、/v1/usage 校验与目录解析
│   │   │   ├── types.ts               上游 Anthropic 协议类型
│   │   │   ├── parseEvent.ts          Anthropic SSE 事件解析与 web_search 规范化
│   │   │   ├── sse.ts                 协议无关 SSE 解码器
│   │   │   ├── errors.ts              错误分类与 Files API 错误识别
│   │   │   └── speech.ts              DeepSeek 语音 ASR/TTS
│   │   ├── chat/
│   │   │   ├── store.ts               ★ 会话动作兼容 facade（含扶正分支、激活分支路径、透镜、Arena、快问交接）
│   │   │   ├── runtime/
│   │   │   │   ├── state.ts           ★ useChatStore、运行时状态、currentModel、createReply、LRU 缓存
│   │   │   │   ├── requestPrep.ts     ★ 附件准入真源、身份隔离 composeSystemPrompt、主线/旁注隔离请求构造、PDF 抽正文
│   │   │   │   ├── streamRunner.ts    ★ 单会话流式消费、URL 预抓取、回退标题触发
│   │   │   │   ├── swarmRunner.ts     ★ 蜂群 v2 状态机（初稿 + 第二轮匿名交叉质询 + swarmSnapshot 落盘）
│   │   │   │   ├── arenaRunner.ts     ★ 2–3 栏并排盲测竞技场并发运行器与 pickArenaWinner
│   │   │   │   ├── marginRunner.ts    ★ 划词页边旁注追问独立运行器与一键并入主线
│   │   │   │   ├── sessionPersistence.ts ★ 会话加载去重、持久化与增量触发本地检索索引
│   │   │   │   └── titleService.ts    ★ 自动标题清理与非 DeepSeek 隔离回退标题
│   │   │   ├── arenaState.ts / lenses.ts / quoteTray.ts / marginThreads.ts ★ Arena 配置、对话透镜、引用托盘、旁注状态
│   │   │   ├── reply.ts               ChatEvent 归并与请求上下文构造
│   │   │   ├── drafts.ts              草稿与附件就绪判定
│   │   │   ├── swarm.ts / swarmState.ts ★ 蜂群阵容、匿名交叉质询提示词与按会话运行态
│   │   │   ├── describe.ts            统一回复错误文案描述
│   │   │   ├── exportMarkdown.ts      一键导出 Markdown（可选附带蜂群成员与旁注 `<details>`）
│   │   │   ├── branches.ts            消息树与分支算法（含祖先路径回溯激活、兄弟批量挂载）
│   │   │   ├── db.ts                  IndexedDB 存储（DB_VERSION = 12，含 marginThreads / searchEntries）
│   │   │   └── history/               历史对话 ZIP v4 导入导出（向下兼容 v1–v3，含 margin_threads.json）
│   │   ├── search/localSearchIndex.ts ★ 全分支增量全文检索、空闲惰性回填与 CJK/英文双模打分
│   │   ├── keyring.ts / tauriBridge.ts ★ Windows 凭据管理器桥接、旧明文 Key 自动迁移与固定掩码
│   │   ├── pdfText.ts                 ★ pdfjs-dist 客户端 PDF 文本提取
│   │   ├── urlPrefetch.ts             ★ 公网 URL 正文预抓取（桌面端走 Rust fetch_public_url）
│   │   ├── attachments.ts / uploadExts.ts 附件上传、内联读取与格式限制
│   │   ├── settings.ts                本机设置（模型、元数据缓存、蜂群/快问/Qwen Rust 通道、主题）
│   │   └── promptEnhance.ts           提示词增强（隔离上下文）
│   ├── utils/
│   │   ├── diff.ts / tableExport.ts / sandboxHtml.ts ★ 零依赖 LCS Diff、带 BOM CSV/TSV 表格导出、沙盒 HTML/CSP 构造
│   ├── components/
│   │   ├── drawer/                    ★ 统一右侧抽屉（RightUtilityDrawer）、旁注面板、只读沙盒预览面板
│   │   ├── search/                    ★ 来源面板与 Ctrl+K 全分支秒搜弹窗（CommandPaletteModal）
│   │   ├── quickAsk/                  ★ 全局快捷键无边框悬浮快问窗独立入口（QuickAskApp）
│   │   ├── markdown/                  ★ GFM 表格工具条、代码块行号引用/diff 净复制/内联 SVG 预览与导出
│   │   ├── chatInput/                 聊天框（厂商/模型/思考/搜索/透镜菜单/引用托盘/蜂群与 Arena 配置弹窗）
│   │   ├── messages/                  消息渲染、划词工具条、蜂群快照/卡片、Arena 分栏视图、分支 Diff 弹窗、长回复 TOC 大纲
│   │   ├── settings/                  设置页（凭据库固定掩码 Key 管理、快问快捷键录制、Qwen Rust 通道、模型获取、主题色）
│   │   └── base/                      基础组件（Select、Menu、Modal、Button、Toast 等）
│   ├── app/theme.css                  主题变量与 7 套主题色预设
│   └── i18n/                          中英文文案（zh.ts / en.ts，键名必须成对）
├── src-tauri/
│   ├── src/lib.rs                     插件注册、命令注册与 Windows 系统代理继承（apply_system_proxy）
│   ├── src/keyring_store.rs           ★ Windows 凭据管理器（com.lightseek.desktop）读写校验与会话缓存
│   ├── src/url_fetch.rs               ★ Rust 侧公网 URL 安全抓取（SSRF + DNS 二次校验 + 重定向复验 + 单元测试）
│   ├── src/quick_ask.rs               ★ 全局热键注册与 quick-ask 悬浮窗生命周期/主窗交接事件
│   ├── capabilities/default.json      ★ main + quick-ask 窗口权限与 6 家官方厂商域名白名单
│   ├── tauri.conf.json                ★ 窗口、dragDropEnabled=false、非空严格 CSP 与打包配置
│   └── Cargo.toml                     Rust 依赖（tauri 2.13 / http 2.10 / global-shortcut 2.4 / keyring 3.6 / reqwest 0.12）
├── tests/                             ★ 零依赖 node --test 测试套件（84 项，12 个文件 + ts-loader.mjs）
├── verify/                            ★ 附件准入 510 状态穷尽模型检验与变异脚本
├── docs/screenshots/                  README 使用的界面截图
├── HANDOVER.md                        开发交接文档（主文档）
├── 技术增强规格书.md                    v0.2 演进技术规格
├── DOCS.md                            本文件
├── CHANGES.md                         相对上游变更记录
└── README.md / README.zh-CN.md        产品说明
```

★ 标记为二开与重构的核心模块。

### 改动边界约定

| 想改什么 | 改哪里 | 不要碰 |
| --- | --- | --- |
| 加厂商 / 改预设模型 / 标能力 | `src/config/providers.ts` | 聊天组件 |
| 改协议请求体 / 流式翻译 / 校验 / 错误映射 | `src/services/api/adapters/*` | `store.ts`、`reply.ts` 的事件消费 |
| 改附件准入与 PDF 处理 | `runtime/requestPrep.ts`、`pdfText.ts`、`attachments.ts` | 在 UI 里复制一套独立判断 |
| 改蜂群 | `swarm.ts`、`swarmState.ts`、`runtime/swarmRunner.ts`、两个蜂群组件 | 不要改回全局单例 |
| 改界面文案 | `src/i18n/zh.ts` + `en.ts`（键名成对） | — |
| 改主题色 | `src/app/theme.css` + `settings.ts` + `SettingsDialog.tsx` | 中性色变量 |

### 不可改的键名

localStorage / IndexedDB 的 `chat-demo` 前缀键名**不可改**，否则既有用户数据失效。

| 键 | 内容 |
| --- | --- |
| `chat-demo:api-keys` | 各厂商独立 API Key |
| `chat-demo:provider` / `chat-demo:model` / `chat-demo:effort` | 当前厂商、模型、思考强度 |
| `chat-demo:fetched-models` | 各厂商拉取到的 `FetchedModel[]`（兼容旧版仅存 id，现可持久化 `label`、`recommendedApi`、`thinking`、`thinkingApi`、`effortValues`、`inputModalities`） |
| `chat-demo:swarm` / `chat-demo:swarm-members` / `chat-demo:swarm-manager-model` / `chat-demo:swarm-manager-provider` | 蜂群开关、成员阵容、主导模型及其厂商 |
| `chat-demo:model-group` | **已废弃**：分组概念已删除，读取时忽略，不再写入 |
