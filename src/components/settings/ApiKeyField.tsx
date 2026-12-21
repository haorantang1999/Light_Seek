import { useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { getProvider } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { FIXED_API_KEY_MASK, removeProviderApiKey } from '../../services/keyring.js'
import { useSettings } from '../../services/settings.js'
import { IconEditOutline16, IconTrashOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'
import { useApiKeyForm } from './useApiKeyForm.js'
import styles from './Settings.module.css'

/** API Key 的编辑状态：输入框与移动端底部的「确定」按钮共用 */
export const useApiKeyEditor = () => {
  const apiKey = useSettings((state) => state.apiKey)
  const providerId = useSettings((state) => state.providerId)
  const configured = useSettings(
    (state) => Boolean(state.apiKey) || state.keyringConfigured[providerId] === true
  )
  const [editing, setEditing] = useState(false)
  const form = useApiKeyForm(() => setEditing(false))
  return { apiKey, configured, editing, setEditing, form, showInput: !configured || editing }
}

type ApiKeyEditor = ReturnType<typeof useApiKeyEditor>

/** API Key：保存后统一展示固定长度掩码（不暴露真实密钥长度），支持编辑与清除 */
export const ApiKeyField = ({ editor }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const providerId = useSettings((state) => state.providerId)
  const provider = getProvider(providerId)
  const { configured, editing, setEditing, form, showInput } = editor

  const onDeleteKey = async () => {
    await removeProviderApiKey(providerId)
    setEditing(false)
    showToast({ key: 'apiKeyDeleted' })
  }

  return (
    <div className={styles.cell}>
      <div className={styles.apiKey}>
        <div className={styles.label}>{t('apiKeyForProvider', { provider: provider.label })}</div>
        {configured && !editing ? (
          <div className={styles.apiKeySaved}>
            <span className={styles.apiKeyMask}>{FIXED_API_KEY_MASK}</span>
            <IconButton
              tone="primary"
              icon={<IconEditOutline16 />}
              tooltip={t('apiKeyEdit')}
              onClick={() => setEditing(true)}
            />
            <IconButton
              tone="primary"
              icon={<IconTrashOutline16 />}
              tooltip={t('apiKeyDelete')}
              onClick={() => void onDeleteKey()}
            />
          </div>
        ) : (
          <div className={styles.apiKeyInput}>
            <input
              type="password"
              placeholder={t('apiKeyPlaceholder')}
              autoComplete="off"
              spellCheck={false}
              autoFocus={!isMobile || editing}
              value={form.value}
              onChange={(event) => form.setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  void form.submit()
                }
              }}
              onBlur={() => {
                if (configured && !form.value.trim()) {
                  setEditing(false)
                }
              }}
            />
            {!isMobile && form.value.trim() ? (
              <>
                <span className={styles.divider} />
                <button
                  type="button"
                  className={styles.confirm}
                  disabled={form.verifying}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void form.submit()}
                >
                  {form.verifying ? t('apiKeyVerifying') : t('confirm')}
                </button>
              </>
            ) : null}
          </div>
        )}
        {showInput && form.error ? <div className={styles.error}>{form.error}</div> : null}
      </div>
    </div>
  )
}

/** 移动端：输入 API Key 时在选项下方显示整行「确定」 */
export const ApiKeyConfirm = ({ editor: { showInput, form } }: { editor: ApiKeyEditor }) => {
  const t = useTranslate()
  return showInput && form.value.trim() ? (
    <button
      type="button"
      className={styles.mobileConfirm}
      disabled={form.verifying}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => void form.submit()}
    >
      {form.verifying ? t('apiKeyVerifying') : t('confirm')}
    </button>
  ) : null
}
