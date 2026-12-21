import { useTranslate } from '../../i18n/index.js'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { closeSearchPanel, useSearchPanel } from './searchPanelState.js'
import { SourceCard } from './SourceCard.js'
import styles from './SearchPanel.module.css'

/** 来源列表主体内容，供 RightUtilityDrawer 嵌入复用 */
export const SearchPanelContent = () => {
  const sources = useSearchPanel((state) => state.sources)
  return (
    <div className={styles.content}>
      {sources.map((source) => (
        <SourceCard key={source.url} source={source} className={styles.item} />
      ))}
    </div>
  )
}

/** 兼容导出：独立来源侧板 */
export const SearchPanel = () => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  if (!entry) {
    return null
  }
  return (
    <aside className={styles.panel}>
      <div className={styles.header}>
        <div role="heading" className={styles.title}>
          {t('searchResult')}
        </div>
        <IconButton
          icon={<IconCloseOutline16 />}
          aria-label={t('close')}
          onClick={closeSearchPanel}
        />
      </div>
      <SearchPanelContent />
    </aside>
  )
}
