import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { useTheme } from '../../app/theme.js'
import { useTranslate } from '../../i18n/index.js'
import {
  buildSandboxSrcdoc,
  referencesExternalAssets,
  SANDBOX_IFRAME_ATTRS,
} from '../../utils/sandboxHtml.js'
import { Modal } from '../base/Modal.js'
import { useRightDrawer } from './drawerState.js'
import styles from './SandboxPreviewPanel.module.css'

/**
 * HTML / SVG 单文件只读沙盒预览面板：
 * 严格不附加 allow-same-origin，隔离为不透明源（Opaque Origin），阻断本地存储与 Tauri IPC。
 */
export const SandboxPreviewPanel = () => {
  const t = useTranslate()
  const dark = useTheme() === 'dark'
  const sandbox = useRightDrawer((state) => state.sandbox)
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop')
  const [allowCdn, setAllowCdn] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [nonce, setNonce] = useState(0)

  const hasExternalAssets = useMemo(
    () => (sandbox ? referencesExternalAssets(sandbox.code) : false),
    [sandbox]
  )

  const srcDoc = useMemo(
    () => (sandbox ? buildSandboxSrcdoc(sandbox.code, sandbox.kind, { allowCdn, dark }) : ''),
    [sandbox, allowCdn, dark]
  )

  if (!sandbox) {
    return null
  }

  return (
    <div className={styles.panel}>
      <div className={styles.toolbar}>
        <div className={styles.segment}>
          <button
            type="button"
            className={clsx(styles.toolBtn, viewport === 'desktop' && styles.active)}
            onClick={() => setViewport('desktop')}
          >
            {t('sandboxDesktopView')}
          </button>
          <button
            type="button"
            className={clsx(styles.toolBtn, viewport === 'mobile' && styles.active)}
            onClick={() => setViewport('mobile')}
          >
            {t('sandboxMobileView')}
          </button>
        </div>
        <button type="button" className={styles.toolBtn} onClick={() => setNonce((n) => n + 1)}>
          {t('sandboxRefresh')}
        </button>
        <button type="button" className={styles.toolBtn} onClick={() => setFullscreen(true)}>
          {t('sandboxFullscreen')}
        </button>
        <label className={styles.cdnToggle}>
          <input
            type="checkbox"
            checked={allowCdn}
            onChange={(event) => setAllowCdn(event.target.checked)}
          />
          <span>{t('sandboxAllowCdn')}</span>
        </label>
      </div>
      {hasExternalAssets && !allowCdn ? (
        <div className={styles.cdnHint}>{t('sandboxCdnBlockedHint')}</div>
      ) : null}
      <div className={styles.stage}>
        <iframe
          key={`${sandbox.sourceKey ?? 'preview'}-${allowCdn ? 'cdn' : 'offline'}-${nonce}`}
          title={sandbox.title ?? t('sandboxTitle')}
          className={clsx(styles.frame, viewport === 'mobile' && styles.frameMobile)}
          sandbox={SANDBOX_IFRAME_ATTRS.sandbox}
          referrerPolicy={SANDBOX_IFRAME_ATTRS.referrerPolicy}
          srcDoc={srcDoc}
        />
      </div>
      <div className={styles.footer}>{t('sandboxOpaqueHint')}</div>
      {fullscreen ? (
        <Modal
          title={sandbox.title ?? t('sandboxTitle')}
          closable
          className={styles.fullscreenModal}
          onClose={() => setFullscreen(false)}
        >
          <iframe
            key={`full-${allowCdn ? 'cdn' : 'offline'}-${nonce}`}
            title={sandbox.title ?? t('sandboxTitle')}
            className={styles.fullscreenFrame}
            sandbox={SANDBOX_IFRAME_ATTRS.sandbox}
            referrerPolicy={SANDBOX_IFRAME_ATTRS.referrerPolicy}
            srcDoc={srcDoc}
          />
        </Modal>
      ) : null}
    </div>
  )
}
