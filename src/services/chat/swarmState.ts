import { create } from 'zustand'
import type { AssistantMessage } from './types.js'

/** 输入框的键：null（欢迎页 / 新建会话）单独用一个键，避免与真实会话 id 混淆 */
export const swarmKeyOf = (sessionId: string | null): string => sessionId ?? 'new'

/* ---------- 阵容弹窗 ---------- */

/**
 * 阵容弹窗属于「某一个输入框」，记录它在哪个会话里打开：
 * 切换会话后弹窗不会再出现在别的会话里（旧实现是全局布尔值，会串到所有会话）。
 */
type LineupState = { sessionKey: string | null }

export const useSwarmLineup = create<LineupState>(() => ({ sessionKey: null }))

export const openSwarmLineup = (sessionKey: string) => useSwarmLineup.setState({ sessionKey })
export const closeSwarmLineup = () => useSwarmLineup.setState({ sessionKey: null })

/** 该输入框的阵容弹窗是否打开 */
export const useSwarmLineupOpen = (sessionKey: string): boolean =>
  useSwarmLineup((state) => state.sessionKey === sessionKey)

/* ---------- 成员卡片 ---------- */

/** stopped：用户中途停止，卡片保留已收到的部分内容 */
export type SwarmCardStatus = 'pending' | 'streaming' | 'done' | 'error' | 'stopped'

/** 成员卡片：卡内流式累积正文；结果不写入会话 */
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
  /** 失败原因与主对话回复使用同一结构，展示时走同一套本地化文案 */
  error?: AssistantMessage['error']
}

export type SwarmRunStatus =
  | 'idle'
  | 'running'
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
  cards: SwarmCard[]
}

const EMPTY_RUN: SwarmRun = { status: 'idle', task: '', cards: [] }

/**
 * 运行状态按会话隔离：每个会话各自持有自己的蜂群进度。
 * 旧实现是一个全局单例，导致「不同的对话穿透」——在 A 会话发起的蜂群，
 * 切到 B 会话后卡片仍显示在 B 里，且 B 的收尾会关掉 A 的卡片。
 */
type SwarmRunsState = { runs: Record<string, SwarmRun> }

export const useSwarmRuns = create<SwarmRunsState>(() => ({ runs: {} }))

/** 读取某个会话的蜂群运行状态；没有时返回同一个空对象，保持引用稳定 */
export const useSwarmRun = (sessionKey: string): SwarmRun =>
  useSwarmRuns((state) => state.runs[sessionKey] ?? EMPTY_RUN)

export const getSwarmRun = (sessionKey: string): SwarmRun =>
  useSwarmRuns.getState().runs[sessionKey] ?? EMPTY_RUN

export const setSwarmRun = (sessionKey: string, run: SwarmRun) =>
  useSwarmRuns.setState((state) => ({ runs: { ...state.runs, [sessionKey]: run } }))

/** 只更新卡片的便捷入口 */
export const setSwarmCards = (sessionKey: string, status: SwarmRunStatus, cards: SwarmCard[]) => {
  const current = getSwarmRun(sessionKey)
  setSwarmRun(sessionKey, { status, task: current.task, cards })
}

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
