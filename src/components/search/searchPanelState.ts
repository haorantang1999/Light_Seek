import { create } from 'zustand'
import type { Source } from '../../services/chat/view.js'
import { closeRightDrawer, openDrawerTab, useRightDrawer } from '../drawer/drawerState.js'

/** 右侧「搜索结果」面板状态：挂载在统一 RightUtilityDrawer 的 sources 槽位 */
type SearchPanelState = {
  /** 打开面板的入口，用于判断再次点击是否收起 */
  entry: string | null
  sources: Source[]
}

export const useSearchPanel = create<SearchPanelState>(() => ({ entry: null, sources: [] }))

export const toggleSearchPanel = (entry: string, sources: Source[]) => {
  const current = useSearchPanel.getState()
  const activeTab = useRightDrawer.getState().activeTab
  if (current.entry === entry && activeTab === 'sources') {
    useSearchPanel.setState({ entry: null, sources: [] })
    closeRightDrawer()
    return
  }
  useSearchPanel.setState({ entry, sources })
  openDrawerTab('sources')
}

export const closeSearchPanel = () => {
  useSearchPanel.setState({ entry: null, sources: [] })
  if (useRightDrawer.getState().activeTab === 'sources') {
    closeRightDrawer()
  }
}
