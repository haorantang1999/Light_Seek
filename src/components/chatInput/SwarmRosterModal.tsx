import { useEffect, useState } from 'react'
import { PROVIDERS, getProvider, modelSupportsSearch } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { sendMessage } from '../../services/chat/store.js'
import { MAX_MEMBERS, MIN_MEMBERS, type SwarmMember } from '../../services/chat/swarm.js'
import {
  closeSwarmLineup,
  swarmKeyOf,
  useSwarmLineupOpen,
} from '../../services/chat/swarmState.js'
import {
  defaultModelFor,
  modelOptions,
  setSearch,
  setSwarmCrossCritique,
  setSwarmManagerModel,
  setSwarmMembers,
  useSettings,
} from '../../services/settings.js'
import { syncDynamicModels } from '../../services/api/client.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import styles from './SwarmRosterModal.module.css'

const PROVIDER_OPTIONS = PROVIDERS.filter((item) => item.enabled).map((item) => ({
  value: item.id,
  label: item.label,
}))

/**
 * 蜂群阵容：同一个 prompt 发给每个成员各自完整回答，最后由主导模型汇总。
 * 成员与主导模型都可跨厂商选择；确认后才真正发请求，取消则不发送任何消息。
 */
export const SwarmRosterModal = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  // 弹窗绑定在发起它的那个输入框上：切换会话后不会再出现在别的会话里
  const open = useSwarmLineupOpen(swarmKeyOf(sessionId))
  const providerId = useSettings((state) => state.providerId)
  const model = useSettings((state) => state.model)
  const fetchedModels = useSettings((state) => state.fetchedModels)
  const apiKeys = useSettings((state) => state.apiKeys)
  const savedMembers = useSettings((state) => state.swarmMembers)
  const savedManager = useSettings((state) => state.swarmManagerModel)
  const savedManagerProvider = useSettings((state) => state.swarmManagerProvider)
  const savedCrossCritique = useSettings((state) => state.swarmCrossCritique)
  const globalSearch = useSettings((state) => state.search)

  const currentModel = model ?? defaultModelFor(providerId, fetchedModels)
  const [members, setMembers] = useState<SwarmMember[]>([])
  const [managerProvider, setManagerProvider] = useState(providerId)
  const [managerModel, setManagerModel] = useState(currentModel)
  const [crossCritique, setCrossCritique] = useState(savedCrossCritique)
  const [enableSearch, setEnableSearch] = useState(globalSearch)

  /**
   * 记住的阵容可能来自旧版本：厂商已下线、模型已从列表移除时必须回落，
   * 否则会把一个不存在的厂商 + 模型原样发出去（表现为「未开通」「模型不存在」）。
   */
  const sanitizeMember = (member: SwarmMember): SwarmMember => {
    const provider = getProvider(member.providerId)
    const options = modelOptions(provider.id, fetchedModels)
    return {
      providerId: provider.id,
      model: options.some((item) => item.value === member.model)
        ? member.model
        : defaultModelFor(provider.id, fetchedModels),
    }
  }

  // 每次打开都从记住的阵容开始；没记住就默认两个当前模型
  useEffect(() => {
    if (!open) {
      return
    }
    setMembers(
      savedMembers.length > 0
        ? savedMembers.map(sanitizeMember)
        : [
            { providerId, model: currentModel },
            { providerId, model: currentModel },
          ]
    )
    const nextProvider = getProvider(savedManagerProvider ?? providerId).id
    setManagerProvider(nextProvider)
    const usable =
      savedManager !== null &&
      modelOptions(nextProvider, fetchedModels).some((item) => item.value === savedManager)
    setManagerModel(usable ? savedManager : defaultModelFor(nextProvider, fetchedModels))
    setCrossCritique(savedCrossCritique)
    setEnableSearch(globalSearch)
    // 只在打开时初始化一次，避免覆盖用户刚改的值
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 动态厂商模型拉取完成后，自动补齐弹窗里尚未落定模型的行
  useEffect(() => {
    if (!open) {
      return
    }
    setMembers((current) =>
      current.map((item) =>
        item.model ? item : { ...item, model: defaultModelFor(item.providerId, fetchedModels) }
      )
    )
    setManagerModel((current) => current || defaultModelFor(managerProvider, fetchedModels))
  }, [open, fetchedModels, managerProvider])

  if (!open) {
    return null
  }

  const changeMember = (index: number, patch: Partial<SwarmMember>) => {
    setMembers((current) => current.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }
  /** 换厂商后旧模型属于别家，直接落到新厂商的默认模型；动态厂商无缓存时顺带拉取 */
  const changeMemberProvider = (index: number, next: string) => {
    const nextModel = defaultModelFor(next, fetchedModels)
    changeMember(index, { providerId: next, model: nextModel })
    if (!nextModel) {
      void syncDynamicModels(next)
    }
  }
  const changeManagerProvider = (next: string) => {
    const nextModel = defaultModelFor(next, fetchedModels)
    setManagerProvider(next)
    setManagerModel(nextModel)
    if (!nextModel) {
      void syncDynamicModels(next)
    }
  }

  /** 用到的厂商都要有 Key 且已具备可用模型；主导模型不能与任一成员相同（按厂商 + 模型判断） */
  const check = () => {
    if (members.length < MIN_MEMBERS) {
      showToast({ key: 'swarmTooFewMembers', type: 'error' })
      return false
    }
    const used = [...members.map((member) => member.providerId), managerProvider]
    const missing = used.find((id) => !apiKeys[id])
    if (missing) {
      showToast({
        key: 'swarmProviderNoKey',
        params: { provider: getProvider(missing).label },
        type: 'error',
      })
      return false
    }
    if (!managerModel || members.some((member) => !member.model)) {
      showToast({ key: 'chatModelRequired', type: 'error' })
      return false
    }
    if (
      members.some(
        (member) => member.providerId === managerProvider && member.model === managerModel
      )
    ) {
      showToast({ key: 'swarmManagerModelConflict', type: 'error' })
      return false
    }
    return true
  }

  const start = () => {
    if (!check()) {
      return
    }
    setSwarmMembers(members)
    setSwarmManagerModel(managerModel, managerProvider)
    setSwarmCrossCritique(crossCritique)
    setSearch(enableSearch)
    closeSwarmLineup()
    sendMessage(sessionId, {
      members,
      managerProvider,
      managerModel,
      crossCritique,
      search: enableSearch,
    })
  }

  const picker = (
    provider: string,
    modelValue: string,
    onProvider: (value: string) => void,
    onModel: (value: string) => void,
    label: string
  ) => {
    const options = modelOptions(provider, fetchedModels)
    return (
      <>
        <Select
          ariaLabel={`${label} ${t('chatModelGroup')}`}
          value={provider}
          options={PROVIDER_OPTIONS}
          onChange={onProvider}
        />
        <Select
          ariaLabel={`${label} ${t('chatModel')}`}
          value={modelValue}
          placeholder={t('chatModelSelectPlaceholder')}
          disabled={options.length === 0}
          options={options}
          onChange={onModel}
        />
      </>
    )
  }

  return (
    <Modal
      title={t('swarmLineupTitle')}
      closable
      onClose={closeSwarmLineup}
      footer={
        <>
          <Button variant="outlined" size="m" onClick={closeSwarmLineup}>
            {t('cancel')}
          </Button>
          <Button size="m" onClick={start}>
            {t('swarmStart')}
          </Button>
        </>
      }
    >
      <p className={styles.hint}>{t('swarmLineupHint')}</p>
      <div className={styles.rows}>
        {members.map((member, index) => {
          const label = t('swarmMemberLabel', { index: String(index + 1) })
          const hasDeepSeekKey = Boolean(apiKeys.deepseek?.trim())
          const hasNativeSearch = modelSupportsSearch(member.providerId, member.model)
          const searchBadge = enableSearch
            ? hasDeepSeekKey
              ? { text: t('swarmSearchModeDeepSeek'), tone: 'active' as const }
              : hasNativeSearch
                ? { text: t('swarmSearchModeNative'), tone: 'active' as const }
                : { text: t('swarmSearchModeNone'), tone: 'muted' as const }
            : null
          return (
            <div key={index} className={styles.row}>
              <span className={styles.rowLabel}>{label}</span>
              {picker(
                member.providerId,
                member.model,
                (value) => changeMemberProvider(index, value),
                (value) => changeMember(index, { model: value }),
                label
              )}
              {searchBadge ? (
                <span
                  className={
                    searchBadge.tone === 'active'
                      ? styles.searchModeBadge
                      : styles.searchModeMuted
                  }
                >
                  {searchBadge.text}
                </span>
              ) : null}
              <Button
                variant="outlined"
                size="s"
                disabled={members.length <= MIN_MEMBERS}
                onClick={() => setMembers((current) => current.filter((_, i) => i !== index))}
              >
                {t('swarmRemoveMember')}
              </Button>
            </div>
          )
        })}
      </div>
      <Button
        variant="outlined"
        size="s"
        className={styles.add}
        disabled={members.length >= MAX_MEMBERS}
        onClick={() => setMembers((current) => [...current, { providerId, model: currentModel }])}
      >
        {t('swarmAddMember')}
      </Button>
      <div className={styles.row}>
        <span className={styles.rowLabel}>{t('swarmManagerModel')}</span>
        {picker(
          managerProvider,
          managerModel,
          changeManagerProvider,
          setManagerModel,
          t('swarmManagerModel')
        )}
      </div>
      <div className={styles.optionBox}>
        <label className={styles.optionLabel}>
          <input
            type="checkbox"
            checked={enableSearch}
            onChange={(event) => setEnableSearch(event.target.checked)}
          />
          <span>{t('swarmSearchToggle')}</span>
        </label>
        <p className={styles.optionHint}>
          {apiKeys.deepseek?.trim() ? t('swarmSearchHintDeepSeek') : t('swarmSearchHint')}
        </p>
      </div>
      <div className={styles.optionBox}>
        <label className={styles.optionLabel}>
          <input
            type="checkbox"
            checked={crossCritique}
            onChange={(event) => setCrossCritique(event.target.checked)}
          />
          <span>{t('swarmCrossCritiqueToggle')}</span>
        </label>
        <p className={styles.optionHint}>{t('swarmCrossCritiqueHint')}</p>
      </div>
    </Modal>
  )
}
