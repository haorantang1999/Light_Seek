import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  addCustomLens,
  BUILTIN_LENSES,
  deleteCustomLens,
  useLensesStore,
} from '../../services/chat/lenses.js'
import type { ChatLens } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import styles from './LensMenu.module.css'

/** 斜杠透镜自动补全菜单：输入框以 `/` 开头时浮现 */
export const SlashLensPopup = ({
  query,
  onSelect,
}: {
  query: string
  onSelect: (lens: ChatLens) => void
}) => {
  const custom = useLensesStore((state) => state.customLenses)
  const all = [...BUILTIN_LENSES, ...custom]
  const lowered = query.toLowerCase()
  const matches = all.filter(
    (lens) =>
      lens.slashCommand.toLowerCase().startsWith(lowered) ||
      lens.name.toLowerCase().includes(lowered.slice(1))
  )
  if (matches.length === 0) {
    return null
  }
  return (
    <div className={styles.menu} role="listbox">
      {matches.map((lens) => (
        <button
          key={lens.id}
          type="button"
          className={styles.item}
          onMouseDown={(event) => {
            event.preventDefault()
            onSelect(lens)
          }}
        >
          <span className={styles.icon}>{lens.icon ?? '🎯'}</span>
          <span className={styles.cmd}>{lens.slashCommand}</span>
          <span className={styles.name}>{lens.name}</span>
          <span className={styles.desc}>{lens.instructionPatch}</span>
        </button>
      ))}
    </div>
  )
}

/** 当前会话已激活的透镜胶囊条（支持中途随时摘除） */
export const ActiveLensBar = ({
  lens,
  onClear,
  onManage,
}: {
  lens: ChatLens | null
  onClear: () => void
  onManage: () => void
}) => {
  const t = useTranslate()
  if (!lens) {
    return null
  }
  return (
    <div className={styles.activeBar}>
      <span className={styles.activeBadge} title={lens.instructionPatch}>
        <span>{lens.icon ?? '🎯'}</span>
        <span>
          {t('lensActiveBadge', { name: `${lens.name} (${lens.slashCommand})` })}
        </span>
      </span>
      <button type="button" className={styles.clearBtn} onClick={onClear}>
        {t('lensClear')}
      </button>
      <button type="button" className={styles.clearBtn} onClick={onManage}>
        {t('lensManage')}
      </button>
    </div>
  )
}

/** 自定义对话透镜管理弹窗 */
export const CustomLensModal = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslate()
  const custom = useLensesStore((state) => state.customLenses)
  const [slash, setSlash] = useState('')
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')

  const canAdd = Boolean(slash.trim() && name.trim() && prompt.trim())

  const submit = () => {
    if (!canAdd) {
      return
    }
    addCustomLens({ slashCommand: slash, name, instructionPatch: prompt })
    setSlash('')
    setName('')
    setPrompt('')
  }

  return (
    <Modal title={t('lensCustomTitle')} closable onClose={onClose}>
      {custom.length > 0 ? (
        <div className={styles.customList}>
          {custom.map((lens) => (
            <div key={lens.id} className={styles.customItem}>
              <div>
                <span className={clsx(styles.cmd)}>{lens.slashCommand}</span>{' '}
                <strong>{lens.name}</strong>
              </div>
              <Button size="s" variant="outlined" onClick={() => deleteCustomLens(lens.id)}>
                {t('lensDelete')}
              </Button>
            </div>
          ))}
        </div>
      ) : null}
      <div className={styles.customForm}>
        <input
          className={styles.input}
          placeholder={t('lensSlashPlaceholder')}
          value={slash}
          onChange={(event) => setSlash(event.target.value)}
        />
        <input
          className={styles.input}
          placeholder={t('lensNamePlaceholder')}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <textarea
          className={styles.textarea}
          placeholder={t('lensPromptPlaceholder')}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <div>
          <Button size="s" disabled={!canAdd} onClick={submit}>
            {t('lensAdd')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
