import { useEffect, useState } from 'react'
import { PROVIDERS, getProvider, type Effort } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { syncDynamicModels } from '../../services/api/client.js'
import {
  ARENA_CANDIDATE_LABELS,
  arenaKeyOf,
  closeArenaConfig,
  MAX_ARENA_SLOTS,
  MIN_ARENA_SLOTS,
  saveArenaConfig,
  useArenaStore,
  type ArenaSlot,
} from '../../services/chat/arenaState.js'
import { BUILTIN_LENSES, useLensesStore } from '../../services/chat/lenses.js'
import { defaultModelFor, modelOptions, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import styles from './ArenaConfigModal.module.css'

const PROVIDER_OPTIONS = PROVIDERS.filter((item) => item.enabled).map((item) => ({
  value: item.id,
  label: item.label,
}))

/** 双栏 / 三栏并排对比（Arena）配置弹窗：支持跨厂商、同模型不同思考档位、不同对话透镜及盲测模式 */
export const ArenaConfigModal = ({
  sessionId,
  onStart,
}: {
  sessionId: string | null
  onStart: (config: { slots: ArenaSlot[]; blind: boolean }) => void
}) => {
  const t = useTranslate()
  const key = arenaKeyOf(sessionId)
  const open = useArenaStore((state) => state.configModalKey === key)
  const savedConfig = useArenaStore((state) => state.savedConfig)
  const providerId = useSettings((state) => state.providerId)
  const model = useSettings((state) => state.model)
  const effort = useSettings((state) => state.effort)
  const fetchedModels = useSettings((state) => state.fetchedModels)
  const apiKeys = useSettings((state) => state.apiKeys)
  const customLenses = useLensesStore((state) => state.customLenses)

  const currentModel = model ?? defaultModelFor(providerId, fetchedModels)
  const [slots, setSlots] = useState<ArenaSlot[]>([])
  const [blind, setBlind] = useState(false)

  useEffect(() => {
    if (!open) {
      return
    }
    if (savedConfig && savedConfig.slots.length >= MIN_ARENA_SLOTS) {
      setSlots(
        savedConfig.slots.map((slot) => {
          const provider = getProvider(slot.providerId)
          const opts = modelOptions(provider.id, fetchedModels)
          return {
            ...slot,
            providerId: provider.id,
            model: opts.some((item) => item.value === slot.model)
              ? slot.model
              : defaultModelFor(provider.id, fetchedModels),
          }
        })
      )
      setBlind(savedConfig.blind)
    } else {
      setSlots([
        { providerId, model: currentModel, effort: 'low' },
        { providerId, model: currentModel, effort: 'high' },
      ])
      setBlind(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) {
    return null
  }

  const allLenses = [...BUILTIN_LENSES, ...customLenses]
  const lensOptions = [
    { value: '', label: t('arenaNoLens') },
    ...allLenses.map((lens) => ({ value: lens.id, label: `${lens.name} (${lens.slashCommand})` })),
  ]
  const effortOptions: { value: Effort; label: string }[] = [
    { value: 'low', label: t('effortLow') },
    { value: 'medium', label: t('effortMedium') },
    { value: 'high', label: t('effortHigh') },
    { value: 'max', label: t('effortMax') },
  ]

  const updateSlot = (index: number, patch: Partial<ArenaSlot>) => {
    setSlots((prev) => prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item)))
  }

  const changeProvider = (index: number, next: string) => {
    const nextModel = defaultModelFor(next, fetchedModels)
    updateSlot(index, { providerId: next, model: nextModel })
    if (!nextModel) {
      void syncDynamicModels(next)
    }
  }

  const start = () => {
    const missing = slots.find((slot) => !apiKeys[slot.providerId])
    if (missing) {
      showToast({
        key: 'swarmProviderNoKey',
        params: { provider: getProvider(missing.providerId).label },
        type: 'error',
      })
      return
    }
    if (slots.some((slot) => !slot.model)) {
      showToast({ key: 'chatModelRequired', type: 'error' })
      return
    }
    const config = { slots, blind }
    saveArenaConfig(config)
    closeArenaConfig()
    onStart(config)
  }

  return (
    <Modal
      title={t('arenaConfigTitle')}
      closable
      onClose={closeArenaConfig}
      footer={
        <>
          <Button variant="outlined" size="m" onClick={closeArenaConfig}>
            {t('cancel')}
          </Button>
          <Button size="m" onClick={start}>
            {t('arenaStart')}
          </Button>
        </>
      }
    >
      <p className={styles.hint}>{t('arenaConfigHint')}</p>
      <div className={styles.rows}>
        {slots.map((slot, index) => {
          const label = t('arenaSlotLabel', {
            label: ARENA_CANDIDATE_LABELS[index] ?? String(index + 1),
          })
          const options = modelOptions(slot.providerId, fetchedModels)
          return (
            <div key={index} className={styles.slotCard}>
              <div className={styles.slotHeader}>
                <span>{label}</span>
                {slots.length > MIN_ARENA_SLOTS ? (
                  <Button
                    variant="outlined"
                    size="s"
                    onClick={() => setSlots((prev) => prev.filter((_, i) => i !== index))}
                  >
                    {t('arenaRemoveSlot')}
                  </Button>
                ) : null}
              </div>
              <div className={styles.slotRow}>
                <Select
                  ariaLabel={`${label} ${t('chatModelGroup')}`}
                  value={slot.providerId}
                  options={PROVIDER_OPTIONS}
                  onChange={(value) => changeProvider(index, value)}
                />
                <Select
                  ariaLabel={`${label} ${t('chatModel')}`}
                  value={slot.model}
                  placeholder={t('chatModelSelectPlaceholder')}
                  disabled={options.length === 0}
                  options={options}
                  onChange={(value) => updateSlot(index, { model: value })}
                />
                <Select
                  ariaLabel={`${label} ${t('chatEffort')}`}
                  value={slot.effort ?? effort}
                  options={effortOptions}
                  onChange={(value) => updateSlot(index, { effort: value })}
                />
                <Select
                  ariaLabel={`${label} ${t('arenaLensLabel')}`}
                  value={slot.lensId ?? ''}
                  options={lensOptions}
                  onChange={(value) => updateSlot(index, { lensId: value || undefined })}
                />
              </div>
            </div>
          )
        })}
      </div>
      {slots.length < MAX_ARENA_SLOTS ? (
        <Button
          variant="outlined"
          size="s"
          className={styles.add}
          onClick={() =>
            setSlots((prev) => [...prev, { providerId, model: currentModel, effort }])
          }
        >
          {t('arenaAddSlot')}
        </Button>
      ) : null}
      <div className={styles.optionBox}>
        <label className={styles.optionLabel}>
          <input
            type="checkbox"
            checked={blind}
            onChange={(event) => setBlind(event.target.checked)}
          />
          <span>{t('arenaBlindToggle')}</span>
        </label>
        <p className={styles.optionHint}>{t('arenaBlindHint')}</p>
      </div>
    </Modal>
  )
}
