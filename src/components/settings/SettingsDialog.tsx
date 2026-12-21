import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLoadingOutline16,
  IconSettingsOutline16,
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { ApiError, fetchModels, syncDynamicModels } from '../../services/api/client.js'
import { PROVIDERS, getProvider } from '../../config/providers.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  defaultModelFor,
  isChineseBrowser,
  modelOptions,
  setAccent,
  setFetchedModels,
  setLocale,
  setLocation,
  setProviderId,
  setQuickAskPreference,
  setQuickAskShortcut,
  setQwenRustChannel,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type Accent,
  type ThemePreference,
} from '../../services/settings.js'
import { invokeTauri, isTauriDesktop } from '../../services/tauriBridge.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「通用设置」（主题、语言、朗读音色、位置）与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  return open ? <SettingsContent historyImport={historyImport} /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key
  const apiKeyEditor = useApiKeyEditor()
  const providerId = useSettings((state) => state.providerId)
  // 切换提供方后，Key 输入框回到该厂商自己的已保存状态
  useEffect(() => {
    apiKeyEditor.setEditing(false)
    apiKeyEditor.form.setValue('')
    apiKeyEditor.form.clearError()
    // apiKeyEditor 每次渲染都是新对象，只需在 providerId 变化时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId])
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            historyImport.dismiss()
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'general' ? (
            <>
              <ThemeSetting />
              <AccentSetting />
              <LocaleSetting />
              <TtsVoiceSetting />
              <ProviderSetting />
              <ApiKeyField editor={apiKeyEditor} />
              <FetchModelsSetting />
              <div className={styles.cell}>
                <div className={styles.description}>
                  {t(isTauriDesktop() ? 'apiKeyStorageKeyring' : 'apiKeyStorageLocal')}
                </div>
              </div>
              <QwenChannelSetting />
              <QuickAskSettings />
              <LocationSetting />
              {isMobile ? <ApiKeyConfirm editor={apiKeyEditor} /> : null}
            </>
          ) : (
            <>
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
            </>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const formatRecordedShortcut = (event: KeyboardEvent): string | null => {
  const mods: string[] = []
  if (event.ctrlKey) {
    mods.push('Ctrl')
  }
  if (event.altKey) {
    mods.push('Alt')
  }
  if (event.shiftKey) {
    mods.push('Shift')
  }
  if (event.metaKey) {
    mods.push('Super')
  }
  if (mods.length === 0) {
    return null
  }
  const key = event.key
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
    return null
  }
  const normalized =
    key === ' '
      ? 'Space'
      : key.length === 1
        ? key.toUpperCase()
        : key
  return [...mods, normalized].join('+')
}

const QwenChannelSetting = () => {
  const t = useTranslate()
  const qwenRustChannel = useSettings((state) => state.qwenRustChannel)
  return (
    <SettingCell
      label={t('settingsQwenRustChannel')}
      description={t('settingsQwenRustChannelHint')}
      status={null}
      action={
        <input
          type="checkbox"
          aria-label={t('settingsQwenRustChannel')}
          checked={qwenRustChannel}
          onChange={(event) => setQwenRustChannel(event.target.checked)}
        />
      }
    />
  )
}

const QuickAskSettings = () => {
  const t = useTranslate()
  const shortcut = useSettings((state) => state.quickAskShortcut)
  const quickAskProviderId = useSettings((state) => state.quickAskProviderId)
  const quickAskModel = useSettings((state) => state.quickAskModel)
  const currentProviderId = useSettings((state) => state.providerId)
  const fetchedModels = useSettings((state) => state.fetchedModels)
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const activeProvider = quickAskProviderId || currentProviderId
  const options = modelOptions(activeProvider, fetchedModels)
  const activeModel = quickAskModel || defaultModelFor(activeProvider, fetchedModels)

  useEffect(() => {
    if (!recording) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (event.key === 'Escape') {
        setRecording(false)
        return
      }
      const next = formatRecordedShortcut(event)
      if (!next) {
        return
      }
      setRecording(false)
      if (isTauriDesktop()) {
        void invokeTauri<string>('set_quick_ask_shortcut', { shortcut: next })
          .then((applied) => {
            setQuickAskShortcut(applied)
            setStatus({ key: 'settingsQuickAskShortcutSaved', params: { shortcut: applied } })
          })
          .catch((error: unknown) => {
            setStatus({
              key: 'settingsQuickAskShortcutConflict',
              params: { message: error instanceof Error ? error.message : String(error) },
              error: true,
            })
          })
      } else {
        setQuickAskShortcut(next)
        setStatus({ key: 'settingsQuickAskShortcutSaved', params: { shortcut: next } })
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [recording])

  return (
    <>
      <SettingCell
        label={t('settingsQuickAskShortcut')}
        description={t('settingsQuickAskShortcutHint')}
        status={status}
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <code style={{ fontSize: '12px' }}>{shortcut}</code>
            <Button
              variant="outlined"
              size="s"
              onClick={() => {
                setStatus(null)
                setRecording((value) => !value)
              }}
            >
              {recording ? t('settingsQuickAskRecording') : t('settingsQuickAskRecord')}
            </Button>
          </div>
        }
      />
      <SettingCell
        label={t('settingsQuickAskProvider')}
        status={null}
        action={
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Select
              ariaLabel={t('settingsQuickAskProvider')}
              value={activeProvider}
              options={PROVIDERS.filter((item) => item.enabled).map((item) => ({
                value: item.id,
                label: item.label,
              }))}
              onChange={(pid) =>
                setQuickAskPreference(pid, defaultModelFor(pid, fetchedModels) || null)
              }
            />
            <Select
              ariaLabel={t('settingsQuickAskModel')}
              value={activeModel}
              disabled={options.length === 0}
              options={options}
              onChange={(mid) => setQuickAskPreference(activeProvider, mid)}
            />
          </div>
        }
      />
    </>
  )
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 模型来源：切换提供方；模型与思考强度在聊天框内选择 */
const ProviderSetting = () => {
  const t = useTranslate()
  const providerId = useSettings((state) => state.providerId)
  const provider = getProvider(providerId)
  return (
    <SettingCell
      label={t('settingsProvider')}
      description={
        provider.experimental
          ? `${provider.openai?.base ?? provider.apiOrigin} · ${t('providerExperimentalHint')}`
          : (provider.openai?.base ?? provider.apiOrigin)
      }
      status={null}
      action={
        <Select
          ariaLabel={t('settingsProvider')}
          value={provider.id}
          options={PROVIDERS.filter((item) => item.enabled).map((item) => ({
            value: item.id,
            label: item.label,
          }))}
          onChange={setProviderId}
        />
      }
    />
  )
}

/**
 * 一键获取模型：拉取当前厂商的官方模型列表并写入配置，聊天框的模型下拉随之更新。
 * 拉取不产生对话费用；厂商不提供模型列表接口时给出提示并保留预置模型。
 */
const FetchModelsSetting = () => {
  const t = useTranslate()
  const providerId = useSettings((state) => state.providerId)
  const apiKey = useSettings((state) => state.apiKey)
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  // 切换厂商后上一家的结果不再适用；动态模型厂商无缓存时自动拉取一次
  useEffect(() => {
    setStatus(null)
    void syncDynamicModels(providerId)
  }, [providerId])

  const run = async () => {
    if (loading) {
      return
    }
    const targetProviderId = providerId
    if (!apiKey && !getProvider(targetProviderId).publicModels) {
      setStatus({ key: 'settingsFetchModelsNeedKey', error: true })
      return
    }
    setLoading(true)
    setStatus(null)
    try {
      const ids = await fetchModels(apiKey ?? '', undefined, targetProviderId)
      setFetchedModels(targetProviderId, ids)
      if (useSettings.getState().providerId === targetProviderId) {
        setStatus({ key: 'settingsFetchModelsSuccess', params: { count: String(ids.length) } })
      }
    } catch (error) {
      if (useSettings.getState().providerId !== targetProviderId) {
        return
      }
      // 端点不存在、响应为空这类本地化错误直接展示原文，其余带上服务端信息
      setStatus(
        error instanceof ApiError && error.localMessage
          ? { key: error.localMessage.key, params: error.localMessage.params, error: true }
          : {
              key: 'settingsFetchModelsFailed',
              params: { message: error instanceof Error ? error.message : String(error) },
              error: true,
            }
      )
    } finally {
      setLoading(false)
    }
  }

  return (
    <SettingCell
      label={t('settingsFetchModels')}
      description={t('settingsFetchModelsHint')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={loading}
          onClick={() => void run()}
        >
          {loading ? t('settingsFetchingModels') : t('settingsFetchModels')}
        </Button>
      }
    />
  )
}

/** 主题色预设：色块 + 名称，选中后写入 body[data-accent] */const accentOptions: { value: Accent; label: TranslationKey; color: string }[] = [
  { value: 'blue', label: 'settingsAccentBlue', color: 'rgb(57, 100, 254)' },
  { value: 'teal', label: 'settingsAccentTeal', color: 'rgb(13, 148, 136)' },
  { value: 'emerald', label: 'settingsAccentEmerald', color: 'rgb(5, 150, 105)' },
  { value: 'amber', label: 'settingsAccentAmber', color: 'rgb(217, 119, 6)' },
  { value: 'violet', label: 'settingsAccentViolet', color: 'rgb(124, 58, 237)' },
  { value: 'rose', label: 'settingsAccentRose', color: 'rgb(225, 29, 72)' },
  { value: 'graphite', label: 'settingsAccentGraphite', color: 'rgb(82, 82, 91)' },
]

const AccentSetting = () => {
  const t = useTranslate()
  const accent = useSettings((state) => state.accent)
  const label = t('settingsAccent')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {accentOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={accent === option.value}
            className={clsx(
              styles.themeOption,
              accent === option.value && styles.themeOptionSelected
            )}
            onClick={() => setAccent(option.value)}
          >
            <span
              aria-hidden
              style={{
                width: '14px',
                height: '14px',
                borderRadius: '4px',
                backgroundColor: option.color,
              }}
            />
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<{ processed: number; total?: number } | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setProgress({ processed: 0 })
    setStatus(null)
    try {
      const count = await importHistory(file, (processed, total) =>
        setProgress({ processed, total })
      )
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setProgress(null)
    }
  }

  return {
    file,
    busy: progress !== null,
    progress,
    status,
    select: setFile,
    cancel: () => setFile(null),
    dismiss: () => {
      setFile(null)
      setStatus(null)
    },
    confirm,
  }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const { progress } = historyImport

  return (
    <SettingCell
      className={progress ? styles.importing : undefined}
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            aria-busy={historyImport.busy}
            aria-label={historyImport.busy ? t('historyImport') : undefined}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {progress ? (
              <IconLoadingOutline16 />
            ) : (
              <>
                <IconUploadOutline14 />
                {t('upload')}
              </>
            )}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
          {progress?.total !== undefined && (
            <div className={styles.importProgress}>
              <div
                className={styles.importTrack}
                role="progressbar"
                aria-label={t('historyImport')}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.processed}
              >
                <span
                  style={{
                    width: `${progress.total ? (progress.processed / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <span>
                {progress.processed} / {progress.total}
              </span>
            </div>
          )}
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}
