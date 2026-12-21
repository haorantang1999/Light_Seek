import { useEffect } from 'react'
import { useTranslate } from '../i18n/index.js'
import { onUploadNotice } from '../services/attachments.js'
import { useSessionMarginThreads } from '../services/chat/marginThreads.js'
import {
  bindChatPersistence,
  handoffQuickAskToSession,
  initChat,
  retrySaveSessions,
  selectSession,
  useChatStore,
} from '../services/chat/store.js'
import { useSettings } from '../services/settings.js'
import { initDesktopKeyring } from '../services/keyring.js'
import { listenTauriEvent } from '../services/tauriBridge.js'
import { stopReadAloud } from '../services/speech/readAloud.js'
import { Button } from '../components/base/Button.js'
import { Toast } from '../components/base/Toast.js'
import { showToast } from '../components/base/toastState.js'
import { resetRightDrawerForSession } from '../components/drawer/drawerState.js'
import { MarginThreadPanel } from '../components/drawer/MarginThreadPanel.js'
import { RightUtilityDrawer } from '../components/drawer/RightUtilityDrawer.js'
import { CommandPaletteModal } from '../components/search/CommandPaletteModal.js'
import {
  closeCommandPalette,
  toggleCommandPalette,
  useCommandPalette,
} from '../components/search/commandPaletteState.js'
import { closeSearchPanel } from '../components/search/searchPanelState.js'
import { MobileHeader } from '../components/session/MobileHeader.js'
import { SessionView } from '../components/session/SessionView.js'
import { Welcome } from '../components/session/Welcome.js'
import { SettingsDialog } from '../components/settings/SettingsDialog.js'
import { ensureApiKey } from '../components/settings/settingsDialogState.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { closeMobileSider } from '../components/sider/mobileSiderState.js'
import { MobileSider, Sider } from '../components/sider/Sider.js'
import { useIsMobile, useMobileViewport, usePreventPageScroll } from './viewport.js'
import styles from './App.module.css'

export const App = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const locale = useSettings((state) => state.locale)
  const siderCollapsed = useSettings((state) => state.siderCollapsed) && !isMobile
  const ready = useChatStore((state) => state.ready)
  const initError = useChatStore((state) => state.initError)
  const saveError = useChatStore((state) => Object.values(state.sessionSaveErrors).some(Boolean))
  const importingHistory = useChatStore((state) => state.importingHistory)
  const session = useChatStore((state) =>
    state.activeId !== null && Object.hasOwn(state.sessionCache, state.activeId)
      ? state.sessionCache[state.activeId]
      : undefined
  )
  const sessionLoadError = useChatStore((state) =>
    state.activeId === null ? false : state.sessionLoadErrors[state.activeId] === true
  )
  const frameRef = useMobileViewport(isMobile)
  const streaming = useChatStore((state) =>
    state.activeId === null ? false : Object.hasOwn(state.streaming, state.activeId)
  )
  const activeId = useChatStore((state) => state.activeId)
  const marginThreads = useSessionMarginThreads(activeId)
  const paletteOpen = useCommandPalette((state) => state.open)

  usePreventPageScroll(isMobile)

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => onUploadNotice(showToast), [])
  useEffect(bindChatPersistence, [])

  // 右侧抽屉内容（来源、旁注、沙盒预览）按会话隔离
  useEffect(() => {
    closeSearchPanel()
    resetRightDrawerForSession()
  }, [activeId])
  useEffect(stopReadAloud, [activeId])
  useEffect(closeMobileSider, [activeId, isMobile])

  // 全局 Ctrl+K / Cmd+K 打开全分支本地全文检索
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        toggleCommandPalette()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // 接收悬浮快问小窗交接事件（Tauri emitTo('main', 'quick-ask:handoff') + Web 自定义事件）
  useEffect(() => {
    const applyPayload = (detail?: {
      question?: string
      answer?: string
      reasoning?: string
      providerId?: string
      model?: string
    }) => {
      if (detail?.question) {
        handoffQuickAskToSession({
          question: detail.question,
          answer: detail.answer ?? '',
          reasoning: detail.reasoning,
          providerId: detail.providerId ?? useSettings.getState().providerId,
          model: detail.model ?? '',
        })
      }
    }
    const onHandoff = (event: Event) => {
      applyPayload((event as CustomEvent).detail as Parameters<typeof applyPayload>[0])
    }
    window.addEventListener('lightseek:quick-ask-handoff', onHandoff)
    let unlisten: (() => void) | null = null
    void listenTauriEvent<Parameters<typeof applyPayload>[0]>('quick-ask:handoff', applyPayload).then(
      (fn) => {
        unlisten = fn
      }
    )
    return () => {
      window.removeEventListener('lightseek:quick-ask-handoff', onHandoff)
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    void initDesktopKeyring().then((migration) => {
      if (migration.failedProviders.length > 0) {
        showToast({
          key: 'apiKeyMigrationFailed',
          params: { message: migration.error ?? migration.failedProviders.join(', ') },
          type: 'error',
        })
      } else if (migration.clearedLegacy && migration.migratedCount > 0) {
        showToast({ key: 'apiKeyMigrationSuccess' })
      }
      void initChat()
      ensureApiKey()
    })
  }, [])

  return (
    <>
      <div ref={frameRef} className={styles.frame}>
        {isMobile ? <MobileSider /> : siderCollapsed ? null : <Sider />}
        <main className={styles.main}>
          {saveError ? (
            <div className={styles.saveError} role="alert">
              <span>{t('sessionSaveFailed')}</span>
              <Button
                variant="outlined"
                size="s"
                disabled={importingHistory}
                onClick={retrySaveSessions}
              >
                {t('retry')}
              </Button>
            </div>
          ) : null}
          <div className={styles.content}>
            {siderCollapsed ? <CollapsedSider /> : null}
            {!ready || (activeId !== null && !session) ? (
              <div className={styles.loadingView}>
                {isMobile ? <MobileHeader /> : null}
                <div className={styles.loadingState} role="status" aria-live="polite">
                  <span>
                    {(!ready ? initError : sessionLoadError)
                      ? t(!ready ? 'sessionListLoadFailed' : 'sessionLoadFailed')
                      : t('sessionLoading')}
                  </span>
                  {(!ready ? initError : sessionLoadError) ? (
                    <Button
                      variant="outlined"
                      size="m"
                      onClick={() => {
                        if (!ready) {
                          void initChat()
                        } else if (activeId !== null) {
                          selectSession(activeId)
                        }
                      }}
                    >
                      {t('retry')}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : session ? (
              <SessionView
                session={session}
                streaming={streaming}
                siderCollapsed={siderCollapsed}
              />
            ) : (
              <Welcome />
            )}
          </div>
        </main>
        <RightUtilityDrawer
          marginPanel={<MarginThreadPanel sessionId={activeId} />}
          hasMarginContent={marginThreads.length > 0}
        />
      </div>
      <CommandPaletteModal open={paletteOpen} onClose={closeCommandPalette} />
      <SettingsDialog />
      <Toast />
    </>
  )
}
