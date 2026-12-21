import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconDownloadOutline16,
  IconEditOutline16,
  IconEllipsisOutline16,
  IconTrashOutline16,
} from '../base/icons.js'
import { renameSession, selectSession } from '../../services/chat/store.js'
import { downloadSessionMarkdown, type MarkdownScope } from '../../services/chat/exportMarkdown.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { Modal } from '../base/Modal.js'
import { showToast } from '../base/toastState.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

export const SessionItem = memo(function SessionItem({
  session,
  active,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [exportScope, setExportScope] = useState<MarkdownScope | null>(null)
  const [includeSwarm, setIncludeSwarm] = useState(true)
  const [includeMargin, setIncludeMargin] = useState(true)
  const displayTitle = session.title || t('untitledChat')

  const runExportMarkdown = (scope: MarkdownScope) => {
    setExportScope(null)
    void downloadSessionMarkdown(session.id, scope, {
      includeSwarmMembers: includeSwarm,
      includeMarginThreads: includeMargin,
    })
      .then((result) => {
        if (result === 'cancelled') {
          return
        }
        showToast(
          result === 'failed'
            ? { key: 'exportMarkdownFailed', type: 'error' }
            : {
                key: result === 'saved' ? 'markdownSaved' : 'markdownDownloadStarted',
              }
        )
      })
      .catch(() => {
        showToast({ key: 'exportMarkdownFailed', type: 'error' })
      })
  }

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(styles.item, active && styles.active)}
      onClick={() => {
        selectSession(session.id)
        closeMobileSider()
      }}
    >
      <div className={styles.title}>{displayTitle}</div>
      <div
        className={clsx(styles.action, menuOpen && styles.actionOpen)}
        onClick={(event) => event.stopPropagation()}
      >
        <Menu
          onOpenChange={setMenuOpen}
          options={[
            {
              key: 'rename',
              label: t('sessionItemMenuRenameOption'),
              icon: <IconEditOutline16 />,
              onSelect: () => setEditing(true),
            },
            {
              key: 'export-branch',
              label: t('sessionItemMenuExportBranch'),
              icon: <IconDownloadOutline16 />,
              onSelect: () => setExportScope('branch'),
            },
            {
              key: 'export-session',
              label: t('sessionItemMenuExportSession'),
              icon: <IconDownloadOutline16 />,
              onSelect: () => setExportScope('session'),
            },
            {
              key: 'delete',
              label: t('delete'),
              icon: <IconTrashOutline16 />,
              danger: true,
              onSelect: onDelete,
            },
          ]}
        >
          {({ toggle }) => (
            <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
          )}
        </Menu>
      </div>
      {exportScope ? (
        <Modal
          title={t('exportMarkdownModalTitle')}
          closable
          onClose={() => setExportScope(null)}
          footer={
            <>
              <Button variant="outlined" size="m" onClick={() => setExportScope(null)}>
                {t('cancel')}
              </Button>
              <Button size="m" onClick={() => runExportMarkdown(exportScope)}>
                {t('exportConfirm')}
              </Button>
            </>
          }
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '14px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeSwarm}
                onChange={(event) => setIncludeSwarm(event.target.checked)}
              />
              <span>{t('exportIncludeSwarm')}</span>
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={includeMargin}
                onChange={(event) => setIncludeMargin(event.target.checked)}
              />
              <span>{t('exportIncludeMargin')}</span>
            </label>
          </div>
        </Modal>
      ) : null}
    </div>
  )
})
