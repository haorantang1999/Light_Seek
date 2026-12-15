# 文档地图

本项目所有文档的索引，以及代码目录的职责划分。接手时先读 `HANDOVER.md`；接手“三接缝重构”先读 `REFACTOR_PATH.md` 与 `REFACTOR_HANDOVER.md`。

## 一、文档清单

| 文档 | 读者 | 用途 | 何时更新 |
| --- | --- | --- | --- |
| [`HANDOVER.md`](./HANDOVER.md) | 接手开发者 | **开发交接文档**：环境、构建、架构、常见任务、验证方法、已知限制、待办、git 状态 | 架构变化、新增踩坑点、待办项状态变化 |
| [`REFACTOR_PATH.md`](./REFACTOR_PATH.md) | 维护者、接手开发者、审核者 | **三接缝重构路径**：协议适配 → 内部事件 → 会话编排的目标架构、阶段、契约、数据迁移、验收、风险与排期 | 重构范围、阶段、接口契约、数据/验证方案变化 |
| [`REFACTOR_HANDOVER.md`](./REFACTOR_HANDOVER.md) | 接手重构的开发者 | **重构专用交接**：当前状态、三接缝边界、数据兼容、常见任务 SOP、待办、验证、已知坑、签收清单 | 重构状态、任务、约定、当前 HEAD/工作区变化 |
| [`DOCS.md`](./DOCS.md) | 所有人 | 本文件：文档索引与代码地图 | 新增/删除文档、目录结构调整 |
| [`CHANGES.md`](./CHANGES.md) | 维护者、审计者 | **变更说明**：相对上游改了什么、为什么改。含两批改动的完整决策依据与跨域实测结论 | 每次相对上游的改动 |
| [`README.zh-CN.md`](./README.zh-CN.md) | 使用者 | 产品说明、安装使用、功能列表、已知限制、许可证 | 功能面向用户的变化 |
| [`README.md`](./README.md) | 使用者 | 同上（英文） | 与中文版同步 |
| [`LICENSE`](./LICENSE) | 所有人 | MIT 许可，保留上游 `Copyright (c) 2026 DeepSeek` | **不要改** |

### 阅读顺序建议

- **接手开发**：`HANDOVER.md` → `CHANGES.md`（理解为什么这样改）→ `src/config/providers.ts`
- **接手重构**：`REFACTOR_PATH.md` → `REFACTOR_HANDOVER.md` → `HANDOVER.md` → `CHANGES.md` → 目标文件
- **只想构建**：`HANDOVER.md` 的「环境与构建」一节
- **要加厂商**：`HANDOVER.md` 的「加一家新厂商」→ `CHANGES.md` 第七节（跨域实测结论）
- **要改蜂群**：`HANDOVER.md` 的「改蜂群」→ `src/services/chat/swarm.ts`
- **排查线上问题**：`HANDOVER.md` 的「已知限制与风险」与第六节「验证方法」（CDP 远程调试）

### 项目外的记忆文件

`F:/Automation/Light_Seek/.workbuddy/memory/` 下记录了开发过程中的决策依据与踩坑细节：

| 文件 | 内容 |
| --- | --- |
| `MEMORY.md` | 长期项目约定：构建命令、本机环境硬规则、两条通道的跨域结论、验证协议层的可复用方法 |
| `2026-12-13.md` | 首日工作日志：环境搭建、桌面化、四项功能、跨域修复、厂商分组、OpenCode Go 调研 |
| `2026-12-14.md` | 次日工作日志：附件全厂商化、蜂群（两次重做）、厂商切换器、分组口径返工、模型过滤、能力裁剪、卡片面板布局修复、交接文档 |

这些是 AI 编码工具的项目记忆，**不随仓库提交**（提交时用 `git add -A -- ':!.workbuddy'` 排除），但内容与 `CHANGES.md` / `HANDOVER.md` 互为补充——
`CHANGES.md` 记「改了什么」，记忆文件记「当时为什么这么判断」。

## 二、同步状态

文档已于 **2026-12-15** 按当前代码与发布状态同步：

| 文档 | 状态 |
| --- | --- |
| `HANDOVER.md` | 已按当前架构重写（含 CDP 调试法、模型级能力裁剪、蜂群链路、错误处理、Markdown 下载、GitHub Release 流程） |
| `REFACTOR_PATH.md` / `REFACTOR_HANDOVER.md` | 2026-12-15 新增：三接缝重构路径与重构专用交接（基于当前工作树 + 未提交的模型级搜索/思考改动） |
| `CHANGES.md` | 已补第二批改动（第九节），并更正了「终端启动会白屏」的误判 |
| `README.zh-CN.md` / `README.md` | 已按当前功能重写（产品主张、界面截图、五家厂商、附件、蜂群、已知限制） |
| `DOCS.md` | 本文件，代码地图与键名已更新 |

## 三、代码地图

```
Light_Seek/
├── src/
│   ├── config/providers.ts        ★ 多厂商配置与模型能力的唯一来源（加厂商、标能力只改这里）
│   ├── services/
│   │   ├── api/
│   │   │   ├── client.ts          ★ 协议适配层：通道选择、请求体转换、按模型裁剪参数、OpenAI↔Anthropic 翻译
│   │   │   ├── types.ts           Anthropic 协议类型（上游定义，勿动）
│   │   │   ├── parseEvent.ts      Anthropic 事件校验（上游，勿动）
│   │   │   ├── sse.ts             SSE 解码器，协议无关可复用
│   │   │   └── errors.ts          错误分类
│   │   ├── chat/
│   │   │   ├── store.ts           会话与流式消费 + 蜂群编排 runSwarm
│   │   │   ├── reply.ts           事件合并与历史消息构造
│   │   │   ├── drafts.ts          草稿与发送前准备（Files API / 内联两条路径）
│   │   │   ├── swarm.ts           ★ 蜂群：成员/阵容类型、汇总提示词与输入
│   │   │   ├── swarmState.ts      ★ 蜂群：阵容弹窗开关 + 成员卡片运行状态
│   │   │   ├── exportMarkdown.ts  一键下载 Markdown
│   │   │   └── db.ts              IndexedDB 存储（上游，勿动）
│   │   ├── attachments.ts         附件上传与内联数据
│   │   ├── uploadExts.ts          附件类型与内联体积上限
│   │   ├── settings.ts            本机设置：Key（按厂商）、provider、model、effort、主题、蜂群阵容
│   │   └── promptEnhance.ts       提示词增强（隔离上下文的单次请求）
│   ├── components/
│   │   ├── chatInput/             聊天框（模型/厂商/思考强度/开关/增强）+ 附件列表 + 蜂群阵容弹窗
│   │   ├── messages/              消息渲染 + 蜂群卡片面板 SwarmCards
│   │   ├── settings/              设置页：厂商选择、API Key、一键获取模型、主题色
│   │   └── base/                  基础组件（Select、Button、icons 等）
│   ├── app/theme.css              主题变量，末尾是 7 套主题色预设
│   └── i18n/                      中英文文案（zh.ts / en.ts，键名必须成对）
├── src-tauri/
│   ├── src/lib.rs                 插件注册 + 系统代理继承（apply_system_proxy）
│   ├── capabilities/default.json  ★ Rust 侧 HTTP 域名白名单（走 Rust 侧的新厂商必须加）
│   ├── tauri.conf.json            窗口与打包配置
│   └── .cargo/config.toml         本机 cargo 代理（已 gitignore，勿提交）
├── HANDOVER.md                    开发交接文档
├── REFACTOR_PATH.md               ★ 三接缝重构路径（协议适配 → 内部事件 → 会话编排）
├── REFACTOR_HANDOVER.md           ★ 重构开发交接（状态/边界/SOP/验收）
├── DOCS.md                        本文件
├── CHANGES.md                     变更说明
├── docs/screenshots/              README 使用的界面截图
└── README.md / README.zh-CN.md    产品说明
```

★ 标记的是二开的主要改动点。

### 改动边界约定

| 想改什么 | 改哪里 | 不要碰 |
| --- | --- | --- |
| 加厂商 / 改模型 / 标模型能力 | `src/config/providers.ts` | 聊天组件 |
| 改协议行为 / 按模型裁剪参数 | `src/services/api/client.ts` | `store.ts`、`reply.ts` 的事件消费 |
| 走 Rust 侧的新域名 | `src-tauri/capabilities/default.json` | — |
| 附件路径（Files API / 内联） | `attachments.ts`、`uploadExts.ts`、`drafts.ts` | — |
| 蜂群（成员、汇总、卡片） | `swarm.ts`、`swarmState.ts`、`store.ts` 的 `runSwarm`、两个蜂群组件 | — |
| 界面文案 | `src/i18n/zh.ts` + `en.ts`（键名成对） | — |
| 主题色 | `src/app/theme.css` + `settings.ts` + `SettingsDialog.tsx` | 中性色变量 |

**上游代码尽量不动**：`src/services/api/{types,parseEvent,sse}.ts` 与 `src/services/chat/db.ts`
是上游的协议与存储实现，二开只在其外围加适配层。这条原则让上游升级时的冲突面最小。

> 注：2026-12-15 起进入“三接缝重构”评审/执行期，`providers.ts` / `client.ts` / `parseEvent.ts` / `store.ts`
> 的边界调整以 [`REFACTOR_PATH.md`](./REFACTOR_PATH.md) 为准；重构实现前，上表仍适用于日常小改。

### 不可改的键名

localStorage / IndexedDB 的 `chat-demo` 前缀键名**不可改**，否则既有用户数据失效。
二开新增的键沿用该前缀，并对旧格式做了读取兼容（如单 Key → 按厂商存储、旧的带 `group` 字段的模型数组 → 只取 id）。

| 键 | 内容 |
| --- | --- |
| `chat-demo:api-keys` | 各厂商 API Key |
| `chat-demo:provider` / `chat-demo:model` / `chat-demo:effort` | 当前厂商、模型、思考强度 |
| `chat-demo:fetched-models` | 各厂商拉取到的模型（只存 id） |
| `chat-demo:swarm` / `chat-demo:swarm-members` / `chat-demo:swarm-manager-model` / `chat-demo:swarm-manager-provider` | 蜂群开关、成员阵容、主导模型及其厂商 |
| `chat-demo:model-group` | **已废弃**：分组概念已删除，读取时忽略，不再写入 |
