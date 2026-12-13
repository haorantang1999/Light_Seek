# 文档地图

本项目所有文档的索引，以及代码目录的职责划分。接手时先读 `HANDOVER.md`。

## 一、文档清单

| 文档 | 读者 | 用途 | 何时更新 |
| --- | --- | --- | --- |
| [`HANDOVER.md`](./HANDOVER.md) | 接手开发者 | **开发交接文档**：环境、构建、架构、常见任务、验证方法、已知限制、待办、git 状态 | 架构变化、新增踩坑点、待办项状态变化 |
| [`DOCS.md`](./DOCS.md) | 所有人 | 本文件：文档索引与代码地图 | 新增/删除文档、目录结构调整 |
| [`CHANGES.md`](./CHANGES.md) | 维护者、审计者 | **变更说明**：相对上游改了什么、为什么改。含跨域两条通道与一键获取模型的完整决策依据 | 每次相对上游的改动 |
| [`README.zh-CN.md`](./README.zh-CN.md) | 使用者 | 产品说明、安装使用、功能列表、许可证 | 功能面向用户的变化 |
| [`README.md`](./README.md) | 使用者 | 同上（英文） | 与中文版同步 |
| [`LICENSE`](./LICENSE) | 所有人 | MIT 许可，保留上游 `Copyright (c) 2026 DeepSeek` | **不要改** |

### 阅读顺序建议

- **接手开发**：`HANDOVER.md` → `CHANGES.md`（理解为什么这样改）→ `src/config/providers.ts`
- **只想构建**：`HANDOVER.md` 的「环境与构建」一节
- **要加厂商**：`HANDOVER.md` 的「加一家新厂商」→ `CHANGES.md` 第七节（跨域实测结论）
- **排查线上问题**：`HANDOVER.md` 的「已知限制与风险」与「验证限制」

### 项目外的记忆文件

`F:/Automation/Qing_Yan_Chat/.workbuddy/memory/` 下有两个文件，记录了开发过程中的决策依据与踩坑细节：

| 文件 | 内容 |
| --- | --- |
| `MEMORY.md` | 长期项目约定：构建命令、本机环境硬规则、两条通道的跨域结论、验证协议层的可复用方法 |
| `2026-12-13.md` | 当日工作日志：六轮工作的完整决策依据（环境搭建、桌面化、四项功能、跨域修复、厂商分组、OpenCode Go 调研） |

这些是 AI 编码工具的项目记忆，不随仓库提交，但内容与 `CHANGES.md` / `HANDOVER.md` 互为补充——
`CHANGES.md` 记「改了什么」，记忆文件记「当时为什么这么判断」。

## 二、过时内容

### `README.zh-CN.md` / `README.md` 已过时

这两个文件写于二开早期，之后功能大幅扩展但未同步。需要更新的点：

| 位置 | 过时内容 | 实际现状 |
| --- | --- | --- |
| 「安装与使用」 | 「首次启动后打开『设置 → 数据管理』，填写 DeepSeek API Key」 | API Key 已移到「设置 → 通用设置」，标题随当前厂商变化 |
| 「功能」列表 | 未提及多厂商、思考强度、厂商分组、一键获取模型、主题色、提示词增强 | 均已完成 |
| 「接入新厂商」 | 示例只给了 `id` / `label` / `apiOrigin` / `defaultModel` / `enabled` 五个字段 | `ProviderConfig` 现在有 12 个字段（含 `models`、`auth`、`effortField`、`effortMap`、`maxTokens`、`files`、`thinkingToggle`、`deepseekExtensions`、`modelsUrl`、`openai`） |
| 「接入新厂商」 | 「『模型来源』会只读显示当前生效的提供方」 | 已改为可切换下拉 |
| 「已知限制」 | 未提及 GLM 模型端点未记载、DeepSeek 模型名待确认、exe 体积 16.6 MB | 见 `HANDOVER.md` 第七节 |

**`CHANGES.md` 与 `HANDOVER.md` 是准确的**，以这两份为准。

## 三、代码地图

```
qingyan-chat/
├── src/
│   ├── config/providers.ts        ★ 多厂商配置的唯一来源（加厂商只改这里）
│   ├── services/
│   │   ├── api/
│   │   │   ├── client.ts          ★ 协议适配层：通道选择、请求体转换、OpenAI↔Anthropic 事件翻译
│   │   │   ├── types.ts           Anthropic 协议类型（上游定义，勿动）
│   │   │   ├── parseEvent.ts      Anthropic 事件校验（上游，勿动）
│   │   │   ├── sse.ts             SSE 解码器，协议无关可复用
│   │   │   └── errors.ts          错误分类
│   │   ├── chat/
│   │   │   ├── store.ts           会话与流式消费（只认 Anthropic 事件，勿动）
│   │   │   ├── reply.ts           事件合并与历史消息构造（勿动）
│   │   │   └── db.ts              IndexedDB 存储（勿动）
│   │   ├── settings.ts            本机设置：Key（按厂商）、provider、model、modelGroup、effort、主题
│   │   └── promptEnhance.ts       提示词增强（隔离上下文的单次请求）
│   ├── components/
│   │   ├── chatInput/             聊天框：模型/厂商分组/思考强度/开关/增强按钮
│   │   ├── settings/              设置页：Provider 选择、API Key、一键获取模型、主题色
│   │   └── base/                  基础组件（Select、Button、icons 等）
│   ├── app/theme.css              主题变量，末尾是 7 套主题色预设
│   └── i18n/                      中英文文案（zh.ts / en.ts，键名必须成对）
├── src-tauri/
│   ├── src/lib.rs                 插件注册 + 系统代理继承（apply_system_proxy）
│   ├── capabilities/default.json  ★ Rust 侧 HTTP 域名白名单（走 Rust 侧的新厂商必须加）
│   ├── tauri.conf.json            窗口与打包配置
│   └── .cargo/config.toml         本机 cargo 代理（已 gitignore，勿提交）
├── HANDOVER.md                    开发交接文档
├── DOCS.md                        本文件
├── CHANGES.md                     变更说明
└── README.md / README.zh-CN.md    产品说明（已过时，见上）
```

★ 标记的是二开的主要改动点。

### 改动边界约定

| 想改什么 | 改哪里 | 不要碰 |
| --- | --- | --- |
| 加厂商 / 改模型 | `src/config/providers.ts` | 聊天组件 |
| 改协议行为 | `src/services/api/client.ts` | `store.ts`、`reply.ts` |
| 走 Rust 侧的新域名 | `src-tauri/capabilities/default.json` | — |
| 界面文案 | `src/i18n/zh.ts` + `en.ts`（键名成对） | — |
| 主题色 | `src/app/theme.css` + `settings.ts` + `SettingsDialog.tsx` | 中性色变量 |

**上游代码尽量不动**：`src/services/api/{types,parseEvent,sse}.ts` 与 `src/services/chat/**`
是上游的协议与存储实现，二开只在其外围加适配层。这条原则让上游升级时的冲突面最小。

### 不可改的键名

localStorage / IndexedDB 的 `chat-demo` 前缀键名**不可改**，否则既有用户数据失效。
二开新增的键沿用该前缀（`chat-demo:api-keys`、`chat-demo:provider`、`chat-demo:model-group` 等），
并对旧格式做了读取兼容（如单 Key → 按厂商存储、字符串数组 → 带分组的模型数组）。
