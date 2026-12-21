import clsx from 'clsx'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import {
  IconArenaOutline16,
  IconGlobeLanguageOutline14,
  IconLensOutline16,
  IconLoadingOutline16,
  IconPaperclipOutline16,
  IconSendOutline16,
  IconSparkleOutline16,
  IconStopFill16,
  IconSwarmOutline16,
  IconThinkOutline14,
} from '../base/icons.js'
import {
  defaultModelFor,
  modelOptions,
  setEffort,
  setModel,
  setProviderId,
  setSearch,
  setSwarm,
  setThinking,
  useSettings,
} from '../../services/settings.js'
import { syncDynamicModels } from '../../services/api/client.js'
import { arenaKeyOf, openArenaConfig } from '../../services/chat/arenaState.js'
import {
  matchSlashLensCommand,
  resolveChatLens,
  useLensesStore,
} from '../../services/chat/lenses.js'
import { fileAllowedForModel } from '../../services/chat/runtime/requestPrep.js'
import {
  PROVIDERS,
  getProvider,
  modelSupportsSearch,
  modelThinkingMode,
} from '../../config/providers.js'
import { useIsMobile } from '../../app/viewport.js'
import {
  sendArenaMessage,
  sendMessage,
  setSessionLens,
  stopReply,
  useChatStore,
} from '../../services/chat/store.js'
import type { ChatLens } from '../../services/chat/types.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { enhancePrompt } from '../../services/promptEnhance.js'
import { openSwarmLineup, swarmKeyOf } from '../../services/chat/swarmState.js'
import { IconButton } from '../base/IconButton.js'
import { Select } from '../base/Select.js'
import { Tooltip } from '../base/Tooltip.js'
import { ensureApiKey, openSettings } from '../settings/settingsDialogState.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads, validateFiles } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { SwarmRosterModal } from './SwarmRosterModal.js'
import { ArenaConfigModal } from './ArenaConfigModal.js'
import { QuoteTrayBar } from './QuoteTrayBar.js'
import { ActiveLensBar, CustomLensModal, SlashLensPopup } from './LensMenu.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 厂商下拉的选项：所有启用的提供方，选中即切换厂商（模型下拉随之换成该厂商接口的模型） */
const PROVIDER_OPTIONS = PROVIDERS.filter((item) => item.enabled).map((item) => ({
  value: item.id,
  label: item.label,
}))

/** 输入框：自适应高度的文本框 + 文件 + 深度思考与智能搜索开关 + 语音输入 + 发送 / 停止 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const thinking = useSettings((state) => state.thinking)
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  const search = useSettings((state) => state.search)
  const swarm = useSettings((state) => state.swarm)
  const providerId = useSettings((state) => state.providerId)
  const model = useSettings((state) => state.model)
  const effort = useSettings((state) => state.effort)
  // 订阅拉取结果，「一键获取模型」后下拉立即刷新
  const fetchedModels = useSettings((state) => state.fetchedModels)
  const provider = getProvider(providerId)
  const activeModelOptions = modelOptions(providerId, fetchedModels)
  const activeModel = model ?? defaultModelFor(providerId, fetchedModels)
  const fetchedMeta = fetchedModels[providerId]?.find((item) => item.id === activeModel)
  const thinkingMode = modelThinkingMode(providerId, activeModel, fetchedMeta)
  const searchAvailable = modelSupportsSearch(providerId, activeModel)

  // 无预置模型的动态厂商（如 OpenCode Go）在尚无缓存模型时自动拉取一次
  useEffect(() => {
    if (provider.models.length === 0 && activeModelOptions.length === 0) {
      void syncDynamicModels(providerId)
    }
  }, [providerId, provider.models.length, activeModelOptions.length])
  /** 厂商没有 Files API 时附件走内联（图片 / PDF base64、文本抽正文），加入草稿时不预上传 */
  const inline = !provider.files
  // 发送按钮的可用态：必须在 inline 声明之后订阅，选择器会在渲染时同步执行
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks, inline) !== null)
  // 语音走 DeepSeek 专有的 ASR / TTS 接口，其他提供方不提供
  const voiceAvailable = provider.id === 'deepseek'
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)

  const draftLensId = useLensesStore((state) => state.draftLensId)
  const customLenses = useLensesStore((state) => state.customLenses)
  const sessionLensId = useChatStore((state) =>
    sessionId !== null ? (state.sessionCache[sessionId]?.activeLensId ?? null) : null
  )
  const activeLensId = sessionId === null ? draftLensId : sessionLensId
  const activeLens = resolveChatLens(activeLensId)
  // 订阅 customLenses 以保证自定义透镜改动后即时刷新
  void customLenses

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.add(styles.measuringToggles)
      const overflow = toggles.scrollWidth > toggles.clientWidth
      toggles.classList.remove(styles.measuringToggles)
      toggles.classList.toggle(styles.collapsedToggles, overflow)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    for (const child of toggles.children) {
      observer.observe(child)
    }
    return () => observer.disconnect()
  }, [t, providerId, activeModel, thinkingMode, searchAvailable, effort, activeLens?.id])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory) {
      return
    }
    // 图片与原生 PDF 需要模型支持视觉；走客户端文本提取的 PDF 不受视觉能力限制
    const { providerId: currentProviderId, model: selectedModel } = useSettings.getState()
    const currentModelId = selectedModel ?? defaultModelFor(currentProviderId)
    if (files.some((file) => !fileAllowedForModel(currentProviderId, currentModelId, file.name))) {
      showToast({ key: 'uploadModelNoVision', type: 'error' })
      return
    }
    if (!ensureApiKey()) {
      return
    }
    const error = addDraftFiles(sessionId, files, useSettings.getState().apiKey ?? '', inline)
    if (error) {
      showToast(error)
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  // 移动端录音时用频谱替代输入框内容
  const recording = voice.status === 'recording'

  const [enhancing, setEnhancing] = useState(false)
  const [lensManagerOpen, setLensManagerOpen] = useState(false)
  const applyLens = (lens: ChatLens) => {
    setSessionLens(sessionId, lens.id)
    if (lens.preferredProviderId) {
      setProviderId(lens.preferredProviderId)
    }
    if (lens.preferredModelId) {
      setModel(lens.preferredModelId)
    }
    if (lens.thinkingEffort) {
      setEffort(lens.thinkingEffort)
    }
    if (lens.searchEnabled !== undefined) {
      setSearch(lens.searchEnabled)
    }
  }

  const slashQuery = /^\/[a-zA-Z0-9_-]*$/.test(text.trimStart()) ? text.trimStart() : null

  /** 提示词增强：独立请求，成功后回填输入框，由用户决定是否发送 */
  const enhance = async () => {
    const current = getDraft(sessionId).text.trim()
    if (!current || enhancing || !ensureApiKey()) {
      return
    }
    if (!activeModel) {
      showToast({ key: 'chatModelRequired', type: 'error' })
      openSettings('general')
      return
    }
    setEnhancing(true)
    try {
      const result = await enhancePrompt(current, new AbortController().signal)
      if (result) {
        setText(result)
      }
    } catch {
      showToast({ key: 'enhancePromptFailed', type: 'error' })
    } finally {
      setEnhancing(false)
    }
  }

  // 排队、上传中或上传失败的附件都留在输入框，全部上传成功后才能发送
  const canSend = !importingHistory && !streaming && voice.status === 'idle' && draftReady

  const send = () => {
    const draft = getDraft(sessionId)
    if (
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(draft, useUploads.getState().tasks, inline)
    ) {
      return
    }
    // 切换厂商或模型后，草稿里的附件可能已不可用（类型 / 体积 / 视觉能力），发送前再校验一次
    const invalid = validateFiles(
      draft.attachments.map((item) => item.file),
      0,
      inline
    )
    if (invalid) {
      showToast({ ...invalid, type: 'error' })
      return
    }
    // /slash 对话透镜快捷指令（支持单独激活或附带问题立即发送）
    const slashMatch = matchSlashLensCommand(draft.text)
    if (slashMatch) {
      applyLens(slashMatch.lens)
      setText(slashMatch.remainder)
      if (!slashMatch.remainder && draft.attachments.length === 0) {
        textareaRef.current?.focus()
        return
      }
    }
    // /arena 前缀快捷打开并排对比配置
    const arenaCmd = /^\/arena(?=\s|$)/i.test(getDraft(sessionId).text.trim())
    if (arenaCmd) {
      setText(getDraft(sessionId).text.trim().replace(/^\/arena\s*/i, ''))
      if (!ensureApiKey()) {
        return
      }
      openArenaConfig(arenaKeyOf(sessionId))
      return
    }
    // /swarm 前缀或开关开启时先打开阵容弹窗，确认后才真正发送
    const latestText = getDraft(sessionId).text
    const command = /^\/swarm(?=\s|$)/i.test(latestText.trim())
    if (command || swarm) {
      if (command) {
        setText(latestText.trim().replace(/^\/swarm\s*/i, ''))
      }
      if (!ensureApiKey()) {
        return
      }
      // 阵容弹窗属于这个输入框：记住它在哪个会话里打开，切走后不会再弹到别的会话
      openSwarmLineup(swarmKeyOf(sessionId))
      return
    }
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
    if (!ensureApiKey()) {
      return
    }
    if (!activeModel) {
      showToast({ key: 'chatModelRequired', type: 'error' })
      openSettings('general')
      return
    }
    if (!sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  return (
    <div className={styles.outer}>
      {slashQuery ? (
        <SlashLensPopup
          query={slashQuery}
          onSelect={(lens) => {
            applyLens(lens)
            setText('')
            textareaRef.current?.focus()
          }}
        />
      ) : null}
      <div
        className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
        onClick={(event) => {
          if (event.target === event.currentTarget) {
            textareaRef.current?.focus({ preventScroll: true })
          }
        }}
      >
        <QuoteTrayBar sessionId={sessionId} />
        <ActiveLensBar
          lens={activeLens}
          onClear={() => setSessionLens(sessionId, null)}
          onManage={() => setLensManagerOpen(true)}
        />
        <DraftAttachments
          items={attachments}
          inline={inline}
          onRetry={retryFile}
          onRemove={removeFile}
        />
        <SwarmRosterModal sessionId={sessionId} />
        <ArenaConfigModal
          sessionId={sessionId}
          onStart={(config) => {
            if (sendArenaMessage(sessionId, config)) {
              stopReadAloud()
            }
          }}
        />
        {lensManagerOpen ? (
          <CustomLensModal onClose={() => setLensManagerOpen(false)} />
        ) : null}
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          className={clsx(styles.textarea, recording && isMobile && styles.textareaHidden)}
          placeholder={t('chatInputPlaceholderChat')}
          rows={2}
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        <div className={styles.mirror} aria-hidden>
          {`${text}\n`}
        </div>
      </div>
      <div className={styles.functionRow}>
        {/* 模型 / 厂商 / 思考强度 / 深度思考与智能搜索开关，tooltip 在按钮上方 */}
        <div ref={togglesRef} className={styles.toggles}>
          <Select
            ariaLabel={t('chatModel')}
            className={styles.compactSelect}
            value={activeModel}
            placeholder={t('chatModelSelectPlaceholder')}
            disabled={activeModelOptions.length === 0}
            options={activeModelOptions}
            onChange={setModel}
          />
          <Select
            ariaLabel={t('chatModelGroup')}
            className={styles.compactSelect}
            value={providerId}
            options={PROVIDER_OPTIONS}
            onChange={setProviderId}
          />
          <Select
            ariaLabel={t('chatEffort')}
            className={styles.compactEffort}
            value={effort}
            options={[
              { value: 'low', label: t('effortLow') },
              { value: 'medium', label: t('effortMedium') },
              { value: 'high', label: t('effortHigh') },
              { value: 'max', label: t('effortMax') },
            ]}
            onChange={setEffort}
          />
          {/* 可开关思考的模型显示切换；强制思考的模型显示为已开启且不可关闭 */}
          {thinkingMode === 'toggle' ? (
            <Tooltip content={t('deactivatedThinkTooltip')}>
              <button
                type="button"
                className={clsx(styles.toggle, thinking && styles.selected)}
                aria-label={t('thinkingSwitch')}
                aria-pressed={thinking}
                onClick={() => setThinking(!thinking)}
              >
                <IconThinkOutline14 />
                <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
              </button>
            </Tooltip>
          ) : thinkingMode === 'forced' ? (
            <Tooltip content={t('forcedThinkingTooltip')}>
              <button
                type="button"
                className={clsx(styles.toggle, styles.selected, styles.forced)}
                aria-label={t('thinkingSwitch')}
                aria-pressed={true}
                disabled
              >
                <IconThinkOutline14 />
                <span className={styles.toggleLabel}>{t('thinkingSwitch')}</span>
              </button>
            </Tooltip>
          ) : null}
          {/* 内置智能搜索：DeepSeek 服务端工具 / Qwen enable_search / MiniMax web_search */}
          {searchAvailable ? (
            <Tooltip content={t('deactivatedSearchTooltip')}>
              <button
                type="button"
                className={clsx(styles.toggle, search && styles.selected)}
                aria-label={t('search')}
                aria-pressed={search}
                onClick={() => setSearch(!search)}
              >
                <IconGlobeLanguageOutline14 />
                <span className={styles.toggleLabel}>{t('search')}</span>
              </button>
            </Tooltip>
          ) : null}
          <Tooltip content={t('swarmModeTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, swarm && styles.selected)}
              aria-label={t('swarmMode')}
              aria-pressed={swarm}
              onClick={() => setSwarm(!swarm)}
            >
              <IconSwarmOutline16 />
              <span className={styles.toggleLabel}>{t('swarmMode')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('arenaModeTooltip')}>
            <button
              type="button"
              className={styles.toggle}
              aria-label={t('arenaMode')}
              disabled={importingHistory || streaming || !draftReady}
              onClick={() => {
                if (ensureApiKey()) {
                  openArenaConfig(arenaKeyOf(sessionId))
                }
              }}
            >
              <IconArenaOutline16 />
              <span className={styles.toggleLabel}>{t('arenaMode')}</span>
            </button>
          </Tooltip>
          <Tooltip content={t('lensTooltip')}>
            <button
              type="button"
              className={clsx(styles.toggle, activeLens && styles.selected)}
              aria-label={t('lensButton')}
              onClick={() => {
                if (activeLens) {
                  setLensManagerOpen(true)
                } else {
                  setText('/')
                  textareaRef.current?.focus()
                }
              }}
            >
              <IconLensOutline16 />
              <span className={styles.toggleLabel}>
                {activeLens ? activeLens.slashCommand : t('lensButton')}
              </span>
            </button>
          </Tooltip>
        </div>
        <div className={styles.right}>
          <IconButton
            size="m"
            tone="primary"
            icon={
              enhancing ? (
                <span className={styles.enhancingIcon}>
                  <IconLoadingOutline16 />
                </span>
              ) : (
                <IconSparkleOutline16 />
              )
            }
            tooltip={enhancing ? t('enhancingPrompt') : t('enhancePrompt')}
            // 增强中不禁用，避免图标变淡看不出进度；重复点击由 enhancing 拦截
            disabled={importingHistory || (!enhancing && !text.trim())}
            onClick={() => {
              if (!enhancing) {
                void enhance()
              }
            }}
          />
          {voiceAvailable ? (
            <VoiceButton
              status={voice.status}
              disabled={!voice.available}
              seconds={voice.seconds}
              onClick={() => {
                if (
                  voice.status !== 'idle' ||
                  (!useChatStore.getState().importingHistory && ensureApiKey())
                ) {
                  void voice.toggle()
                }
              }}
            />
          ) : null}
          {/* 所有厂商都能加附件：有 Files API 的走上传，其余走内联 */}
          <IconButton
            size="m"
            tone="primary"
            icon={<IconPaperclipOutline16 />}
            tooltip={t('uploadFile')}
            disabled={importingHistory}
            onClick={() => ensureApiKey() && fileInputRef.current?.click()}
          />
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={ACCEPT}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {streaming && sessionId ? (
            <button
              type="button"
              className={styles.sendButton}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <IconSendOutline16 />
            </button>
          )}
        </div>
      </div>
      {dragging ? <DragMask /> : null}
    </div>
    </div>
  )
}
