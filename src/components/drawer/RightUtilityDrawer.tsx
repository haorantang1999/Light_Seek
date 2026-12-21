import clsx from 'clsx'
import type { ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { SearchPanelContent } from '../search/SearchPanel.js'
import { useSearchPanel } from '../search/searchPanelState.js'
import {
  closeRightDrawer,
  openDrawerTab,
  useRightDrawer,
  type RightDrawerTab,
} from './drawerState.js'
import { SandboxPreviewPanel } from './SandboxPreviewPanel.js'
import styles from './RightUtilityDrawer.module.css'

/**
 * 统一右侧多功能抽屉槽位：承载 `sources`（联网来源）、`margin-thread`（页边旁注）与 `sandbox-preview`（HTML/SVG 沙盒预览），
 * 互斥/标签切换，避免多面板同时展开挤压 1000×720 默认窗口的主阅读区。
 */
export const RightUtilityDrawer = ({
  marginPanel,
  hasMarginContent = false,
}: {
  marginPanel?: ReactNode
  hasMarginContent?: boolean
}) => {
  const t = useTranslate()
  const activeTab = useRightDrawer((state) => state.activeTab)
  const sandbox = useRightDrawer((state) => state.sandbox)
  const marginThreadId = useRightDrawer((state) => state.marginThreadId)
  const searchEntry = useSearchPanel((state) => state.entry)

  if (!activeTab) {
    return null
  }

  const tabs: { id: RightDrawerTab; label: string; visible: boolean }[] = [
    {
      id: 'sources',
      label: t('drawerTabSources'),
      visible: Boolean(searchEntry) || activeTab === 'sources',
    },
    {
      id: 'margin-thread',
      label: t('drawerTabMargin'),
      visible: Boolean(marginThreadId) || hasMarginContent || activeTab === 'margin-thread',
    },
    {
      id: 'sandbox-preview',
      label: t('drawerTabPreview'),
      visible: Boolean(sandbox) || activeTab === 'sandbox-preview',
    },
  ]

  return (
    <aside className={styles.panel} aria-label={t('drawerTabSources')}>
      <div className={styles.header}>
        <div role="tablist" className={styles.tabs}>
          {tabs
            .filter((tab) => tab.visible)
            .map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={clsx(styles.tab, activeTab === tab.id && styles.tabActive)}
                onClick={() => openDrawerTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
        </div>
        <IconButton
          icon={<IconCloseOutline16 />}
          aria-label={t('close')}
          onClick={closeRightDrawer}
        />
      </div>
      <div className={styles.body}>
        {activeTab === 'sources' ? <SearchPanelContent /> : null}
        {activeTab === 'sandbox-preview' ? <SandboxPreviewPanel /> : null}
        {activeTab === 'margin-thread' ? (marginPanel ?? null) : null}
      </div>
    </aside>
  )
}
