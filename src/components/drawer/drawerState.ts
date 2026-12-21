import { create } from 'zustand'
import type { PreviewKind } from '../../utils/sandboxHtml.js'

export type RightDrawerTab = 'sources' | 'margin-thread' | 'sandbox-preview'

export type SandboxPreviewPayload = {
  code: string
  kind: PreviewKind
  title?: string
  sourceKey?: string
}

type RightDrawerState = {
  activeTab: RightDrawerTab | null
  sandbox: SandboxPreviewPayload | null
  /** 当前右侧抽屉打开的旁注线程 ID（详情存储在 marginThreads store） */
  marginThreadId: string | null
}

export const useRightDrawer = create<RightDrawerState>(() => ({
  activeTab: null,
  sandbox: null,
  marginThreadId: null,
}))

export const openDrawerTab = (tab: RightDrawerTab) => {
  useRightDrawer.setState({ activeTab: tab })
}

export const openSandboxPreview = (payload: SandboxPreviewPayload) => {
  useRightDrawer.setState({
    activeTab: 'sandbox-preview',
    sandbox: payload,
  })
}

export const openMarginDrawer = (threadId: string | null) => {
  useRightDrawer.setState({
    activeTab: 'margin-thread',
    marginThreadId: threadId,
  })
}

export const closeRightDrawer = () => {
  useRightDrawer.setState({ activeTab: null })
}

export const resetRightDrawerForSession = () => {
  useRightDrawer.setState({ activeTab: null, marginThreadId: null, sandbox: null })
}
