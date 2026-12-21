import { useCallback, useEffect, useRef, useState } from 'react'
import { getProvider } from '../../config/providers.js'
import { useTranslate } from '../../i18n/index.js'
import { streamChatEvents } from '../../services/api/client.js'
import { applyChatEvent, getReplyText, getReplyThinking } from '../../services/chat/reply.js'
import { composeSystemPrompt } from '../../services/chat/runtime/requestPrep.js'
import { createReply } from '../../services/chat/runtime/state.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import { initDesktopKeyring } from '../../services/keyring.js'
import { defaultModelFor, useSettings } from '../../services/settings.js'
import { invokeTauri, isTauriDesktop, listenTauriEvent } from '../../services/tauriBridge.js'
import { copyText } from '../../utils/clipboard.js'
import { Button } from '../base/Button.js'
import { Toast } from '../base/Toast.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
import styles from './QuickAskApp.module.css'

type ClipboardCandidate =
  | { kind: 'text'; text: string }
  | { kind: 'image'; mimeType: string; dataBase64: string }

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })

/** 挑选快问偏好模型：优先用户设定，否则优先快速模型（deepseek-flash 等） */
const resolveQuickAskTarget = () => {
  const state = useSettings.getState()
  const providerId = state.quickAskProviderId || state.providerId
  const model =
    state.quickAskModel ||
    (providerId === state.providerId
      ? (state.model ?? defaultModelFor(providerId, state.fetchedModels))
      : defaultModelFor(providerId, state.fetchedModels))
  return { providerId, model, apiKey: state.apiKeys[providerId] ?? '' }
}

/**
 * 桌面悬浮快问窗（Spotlight Quick-Ask Companion）：
 * - 全局热键呼出即聚焦输入框；
 * - 检测剪贴板文本/截图但仅以非侵入式胶囊提示，用户按 Tab 或点击才附带（防止隐私误发）；
 * - 实时流式输出，支持一键复制与「转入主窗口继续深聊」。
 */
export const QuickAskApp = () => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const [prompt, setPrompt] = useState('')
  const [lastQuestion, setLastQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [clipboardHint, setClipboardHint] = useState<ClipboardCandidate | null>(null)
  const [attachedClipboard, setAttachedClipboard] = useState<ClipboardCandidate | null>(null)
  const [activeTarget, setActiveTarget] = useState(() => resolveQuickAskTarget())

  const probeClipboard = useCallback(async () => {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read()
        for (const item of items) {
          const imgType = item.types.find((type) => type.startsWith('image/'))
          if (imgType) {
            const blob = await item.getType(imgType)
            if (blob.size > 0 && blob.size <= 5 * 1024 * 1024) {
              const dataBase64 = await blobToBase64(blob)
              setClipboardHint({ kind: 'image', mimeType: imgType, dataBase64 })
              return
            }
          }
        }
      }
      if (navigator.clipboard?.readText) {
        const text = (await navigator.clipboard.readText()).trim()
        if (text && text.length <= 20_000) {
          setClipboardHint({ kind: 'text', text })
          return
        }
      }
    } catch {
      // 剪贴板不可读或无焦点时静默跳过
    }
    setClipboardHint(null)
  }, [])

  const resizeHeight = useCallback((hasOutput: boolean) => {
    if (isTauriDesktop()) {
      void invokeTauri('resize_quick_ask_window', { height: hasOutput ? 460 : 140 }).catch(() => {})
    }
  }, [])

  const hideWindow = useCallback(() => {
    controllerRef.current?.abort()
    if (isTauriDesktop()) {
      void invokeTauri('hide_quick_ask_window').catch(() => {})
    }
  }, [])

  useEffect(() => {
    void initDesktopKeyring().then(() => setActiveTarget(resolveQuickAskTarget()))
    let unlisten: (() => void) | null = null
    void listenTauriEvent('quick-ask:opened', () => {
      setActiveTarget(resolveQuickAskTarget())
      setAttachedClipboard(null)
      void probeClipboard()
      window.setTimeout(() => inputRef.current?.focus(), 20)
    }).then((fn) => {
      unlisten = fn
    })
    return () => {
      unlisten?.()
    }
  }, [probeClipboard])

  useEffect(() => {
    resizeHeight(Boolean(answer || errorText || streaming))
  }, [answer, errorText, streaming, resizeHeight])

  const attachClipboard = () => {
    if (!clipboardHint) {
      return
    }
    setAttachedClipboard(clipboardHint)
    setClipboardHint(null)
  }

  const send = async () => {
    const trimmed = prompt.trim()
    if (!trimmed && !attachedClipboard) {
      return
    }
    const target = resolveQuickAskTarget()
    setActiveTarget(target)
    if (!target.apiKey) {
      setErrorText(t('quickAskNoKey'))
      return
    }
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller

    const composedText =
      attachedClipboard?.kind === 'text'
        ? `${trimmed ? `${trimmed}\n\n` : ''}【剪贴板内容】\n${attachedClipboard.text}`
        : trimmed || '请解读这张剪贴板截图。'

    setLastQuestion(composedText)
    setAnswer('')
    setReasoning('')
    setErrorText(null)
    setStreaming(true)
    setPrompt('')
    const imageAttachment = attachedClipboard?.kind === 'image' ? attachedClipboard : null
    setAttachedClipboard(null)

    let draft: AssistantMessage = {
      ...createReply(),
      providerId: target.providerId,
      model: target.model,
      thinking: false,
      search: false,
      prefix: false,
    }
    const blockIndexes = new Map<number, number>()
    try {
      const userContent = imageAttachment
        ? [
            {
              type: 'image' as const,
              source: {
                type: 'base64' as const,
                media_type: imageAttachment.mimeType,
                data: imageAttachment.dataBase64,
              },
            },
            { type: 'text' as const, text: composedText },
          ]
        : composedText

      const events = streamChatEvents(
        target.apiKey,
        {
          model: target.model,
          system: composeSystemPrompt(target.providerId, null),
          messages: [{ role: 'user', content: userContent }],
          thinking: { type: 'disabled' },
          search: false,
          effort: 'low',
        },
        controller.signal,
        target.providerId,
        { sessionId: `quick-ask:${Date.now()}`, purpose: 'chat' }
      )
      for await (const event of events) {
        draft = applyChatEvent(draft, event, Date.now(), blockIndexes)
        setAnswer(getReplyText(draft))
        setReasoning(getReplyThinking(draft))
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setErrorText(error instanceof Error ? error.message : String(error))
      }
    } finally {
      setStreaming(false)
      if (controllerRef.current === controller) {
        controllerRef.current = null
      }
    }
  }

  const handoffToMain = async () => {
    if (!lastQuestion) {
      return
    }
    const payload = {
      question: lastQuestion,
      answer,
      reasoning,
      providerId: activeTarget.providerId,
      model: activeTarget.model,
    }
    if (isTauriDesktop()) {
      await invokeTauri('handoff_quick_ask', { payload })
    } else {
      window.dispatchEvent(new CustomEvent('lightseek:quick-ask-handoff', { detail: payload }))
    }
    setAnswer('')
    setReasoning('')
    setLastQuestion('')
  }

  const providerLabel = getProvider(activeTarget.providerId).label

  return (
    <div
      className={styles.shell}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          hideWindow()
        }
      }}
    >
      <div className={styles.topBar}>
        <input
          ref={inputRef}
          type="text"
          autoFocus
          className={styles.input}
          placeholder={t('quickAskPlaceholder')}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Tab' && clipboardHint && !attachedClipboard) {
              event.preventDefault()
              attachClipboard()
            } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <span className={styles.modelPill}>
          {providerLabel} · {activeTarget.model}
        </span>
      </div>

      {clipboardHint && !attachedClipboard ? (
        <div className={styles.clipRow}>
          <button type="button" className={styles.clipCapsule} onClick={attachClipboard}>
            {clipboardHint.kind === 'text'
              ? t('quickAskClipboardText', { count: String(clipboardHint.text.length) })
              : t('quickAskClipboardImage')}
          </button>
          <span className={styles.clipHint}>{t('quickAskAttachClipboard')}</span>
        </div>
      ) : attachedClipboard ? (
        <div className={styles.clipRow}>
          <span className={styles.clipCapsule}>
            {attachedClipboard.kind === 'text'
              ? t('quickAskClipboardText', { count: String(attachedClipboard.text.length) })
              : t('quickAskClipboardImage')}
          </span>
          <button
            type="button"
            className={styles.clipCapsule}
            onClick={() => setAttachedClipboard(null)}
          >
            {t('close')}
          </button>
        </div>
      ) : null}

      {answer || errorText || streaming ? (
        <div className={styles.body}>
          {answer ? (
            <Markdown
              className="ds-swarm-card-markdown"
              content={answer}
              loading={streaming}
              cacheKey="quick-ask-answer"
              disableLink={false}
            />
          ) : errorText ? (
            <div className={styles.error}>{errorText}</div>
          ) : (
            <div>{t('swarmCardGenerating')}</div>
          )}
        </div>
      ) : null}

      <div className={styles.footer}>
        <span>{t('quickAskHideHint')}</span>
        <div className={styles.footerActions}>
          {answer ? (
            <Button
              size="s"
              variant="outlined"
              onClick={async () => {
                const ok = await copyText(answer)
                showToast({ key: ok ? 'copied' : 'copyFailed', type: ok ? undefined : 'error' })
              }}
            >
              {t('copy')}
            </Button>
          ) : null}
          {lastQuestion && !streaming ? (
            <Button size="s" onClick={() => void handoffToMain()}>
              {t('quickAskHandoff')}
            </Button>
          ) : null}
        </div>
      </div>
      <Toast />
    </div>
  )
}
