import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getReplyText } from '../../services/chat/reply.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { diffLines, type DiffToken } from '../../utils/diff.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import styles from './BranchDiffModal.module.css'

const renderTokens = (tokens: DiffToken[] | undefined, fallback: string) => {
  if (!tokens) {
    return fallback
  }
  return tokens.map((token, idx) => (
    <span
      key={idx}
      className={clsx(
        token.op === 'add' && styles.wordAdd,
        token.op === 'remove' && styles.wordRemove
      )}
    >
      {token.value}
    </span>
  ))
}

/** 同父兄弟助手分支版本 Diff 对比弹窗（支持双栏与行内词级高亮） */
export const BranchDiffModal = ({
  siblings,
  currentId,
  onClose,
}: {
  siblings: AssistantMessage[]
  currentId: string
  onClose: () => void
}) => {
  const t = useTranslate()
  const currentIdx = Math.max(
    0,
    siblings.findIndex((item) => item.id === currentId)
  )
  const defaultLeftIdx = currentIdx > 0 ? currentIdx - 1 : 0
  const defaultRightIdx = currentIdx > 0 ? currentIdx : Math.min(1, siblings.length - 1)

  const [leftId, setLeftId] = useState(siblings[defaultLeftIdx]?.id ?? siblings[0]?.id ?? '')
  const [rightId, setRightId] = useState(siblings[defaultRightIdx]?.id ?? siblings[0]?.id ?? '')
  const [mode, setMode] = useState<'split' | 'inline'>('split')

  const options = useMemo(
    () =>
      siblings.map((msg, idx) => ({
        value: msg.id,
        label: `${t('branchDiffVersionLabel', { index: String(idx + 1) })}${msg.model ? ` · ${msg.model}` : ''}`,
      })),
    [siblings, t]
  )

  const leftMsg = siblings.find((item) => item.id === leftId)
  const rightMsg = siblings.find((item) => item.id === rightId)
  const leftText = leftMsg ? getReplyText(leftMsg) : ''
  const rightText = rightMsg ? getReplyText(rightMsg) : ''

  const diff = useMemo(() => diffLines(leftText, rightText), [leftText, rightText])
  const identical = leftText === rightText

  return (
    <Modal title={t('branchDiffTitle')} closable className={styles.modal} onClose={onClose}>
      <div className={styles.controls}>
        <div className={styles.pickerGroup}>
          <span>{t('branchDiffLeft')}</span>
          <Select
            ariaLabel={t('branchDiffLeft')}
            value={leftId}
            options={options}
            onChange={setLeftId}
          />
        </div>
        <div className={styles.pickerGroup}>
          <span>{t('branchDiffRight')}</span>
          <Select
            ariaLabel={t('branchDiffRight')}
            value={rightId}
            options={options}
            onChange={setRightId}
          />
        </div>
        <div className={styles.modeGroup}>
          <button
            type="button"
            className={clsx(styles.modeBtn, mode === 'split' && styles.modeActive)}
            onClick={() => setMode('split')}
          >
            {t('branchDiffSplit')}
          </button>
          <button
            type="button"
            className={clsx(styles.modeBtn, mode === 'inline' && styles.modeActive)}
            onClick={() => setMode('inline')}
          >
            {t('branchDiffInline')}
          </button>
        </div>
      </div>
      <div className={styles.body}>
        {identical ? (
          <div className={styles.empty}>{t('branchDiffEmpty')}</div>
        ) : mode === 'inline' ? (
          <div className={styles.inlineTable}>
            {diff.map((item, idx) => (
              <div
                key={idx}
                className={clsx(
                  styles.lineRow,
                  item.op === 'add' && styles.rowAdd,
                  item.op === 'remove' && styles.rowRemove
                )}
              >
                <span className={styles.lineNo}>{item.oldLine ?? ''}</span>
                <span className={styles.lineNo}>{item.newLine ?? ''}</span>
                <span className={styles.lineMark}>
                  {item.op === 'add' ? '+' : item.op === 'remove' ? '-' : ' '}
                </span>
                <span className={styles.lineText}>
                  {renderTokens(item.wordTokens, item.text || ' ')}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className={styles.splitGrid}>
            <div className={styles.splitPane}>
              {diff
                .filter((item) => item.op !== 'add')
                .map((item, idx) => (
                  <div
                    key={idx}
                    className={clsx(styles.lineRow, item.op === 'remove' && styles.rowRemove)}
                  >
                    <span className={styles.lineNo}>{item.oldLine ?? ''}</span>
                    <span className={styles.lineMark}>{item.op === 'remove' ? '-' : ' '}</span>
                    <span className={styles.lineText}>
                      {renderTokens(item.wordTokens, item.text || ' ')}
                    </span>
                  </div>
                ))}
            </div>
            <div className={styles.splitPane}>
              {diff
                .filter((item) => item.op !== 'remove')
                .map((item, idx) => (
                  <div
                    key={idx}
                    className={clsx(styles.lineRow, item.op === 'add' && styles.rowAdd)}
                  >
                    <span className={styles.lineNo}>{item.newLine ?? ''}</span>
                    <span className={styles.lineMark}>{item.op === 'add' ? '+' : ' '}</span>
                    <span className={styles.lineText}>
                      {renderTokens(item.wordTokens, item.text || ' ')}
                    </span>
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
