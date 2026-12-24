import { create } from 'zustand'
import type { AssistantMessage, SwarmSearchSource } from './types.js'

/** 输入框的键：null（欢迎页 / 新建会话）单独用一个键，避免与真实会话 id 混淆 */
export const swarmKeyOf = (sessionId: string | null): string => sessionId ?? 'new'

/* ---------- 阵容弹窗 ---------- */

type LineupState = { sessionKey: string | null }

const useSwarmLineup = create<LineupState>(() => ({ sessionKey: null }))

export const openSwarmLineup = (sessionKey: string) => useSwarmLineup.setState({ sessionKey })
export const closeSwarmLineup = () => useSwarmLineup.setState({ sessionKey: null })

/** 该输入框的阵容弹窗是否打开 */
export const useSwarmLineupOpen = (sessionKey: string): boolean =>
  useSwarmLineup((state) => state.sessionKey === sessionKey)

/* ---------- 成员卡片 ---------- */

/** stopped：用户中途停止，卡片保留已收到的部分内容 */
export type SwarmCardStatus = 'pending' | 'streaming' | 'done' | 'error' | 'stopped'

/** 成员卡片：卡内流式累积正文；汇总完成后随 swarmSnapshot 写入汇总消息落盘 */
export type SwarmCard = {
  id: string
  providerId: string
  model: string
  /** 卡片标题：厂商 + 模型 */
  label: string
  status: SwarmCardStatus
  text: string
  /** 正在输出或已经输出的思考内容（强制思考模型会先思考再回答） */
  thinking?: string
  /** 当前成员是否正在执行联网搜索 / 读链接工具 */
  searching?: boolean
  /** 本轮已检索到的网页来源数（用于卡片展示联网状态） */
  searchCount?: number
  /** 本成员独立规划并执行的联网检索关键词（成员间完全隔离） */
  searchQueries?: string[]
  /** 本成员独立检索到的来源摘要列表 */
  searchSources?: SwarmSearchSource[]
  /** 独立联网检索请求失败标记 */
  searchFailed?: boolean
  /** 失败原因与主对话回复使用同一结构，展示时走同一套本地化文案 */
  error?: AssistantMessage['error']
  /** 若开启第二轮交叉质询，记录其匿名编号（如「方案 A」）与质询意见 */
  anonymousLabel?: string
  critique?: string
}

export type SwarmRunStatus =
  | 'idle'
  | 'running'
  /** 第二轮匿名交叉质询进行中 */
  | 'critiquing'
  | 'aggregating'
  /** 汇总已写入主对话 */
  | 'done'
  /** 汇总失败（成员回答保留，可继续查看） */
  | 'failed'
  /** 用户中途停止 */
  | 'stopped'

export type SwarmRun = {
  status: SwarmRunStatus
  task: string
  hostMessageId?: string
  crossCritique?: boolean
  critiqueSkippedReason?: string
  cards: SwarmCard[]
}

const EMPTY_RUN: SwarmRun = { status: 'idle', task: '', cards: [] }

type SwarmRunsState = { runs: Record<string, SwarmRun> }

const useSwarmRuns = create<SwarmRunsState>(() => ({ runs: {} }))

/** 读取某个会话的蜂群运行状态；没有时返回同一个空对象，保持引用稳定 */
export const useSwarmRun = (sessionKey: string): SwarmRun =>
  useSwarmRuns((state) => state.runs[sessionKey] ?? EMPTY_RUN)

export const setSwarmRun = (sessionKey: string, run: SwarmRun) =>
  useSwarmRuns.setState((state) => ({ runs: { ...state.runs, [sessionKey]: run } }))

/** 关闭某个会话的卡片面板（只影响这个会话） */
export const closeSwarmRun = (sessionKey: string) =>
  useSwarmRuns.setState((state) => {
    if (!Object.hasOwn(state.runs, sessionKey)) {
      return state
    }
    return {
      runs: Object.fromEntries(
        Object.entries(state.runs).filter(([key]) => key !== sessionKey)
      ),
    }
  })
