import clsx from 'clsx'
import { memo, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import { useTheme } from '../../app/theme.js'
import { useTranslate } from '../../i18n/index.js'
import { addQuoteItem, MAX_QUOTE_ITEMS } from '../../services/chat/quoteTray.js'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { copyText } from '../../utils/clipboard.js'
import { extractCleanAddedDiffCode } from '../../utils/diff.js'
import { downloadBlob, downloadText } from '../../utils/download.js'
import {
  buildSandboxSrcdoc,
  detectPreviewKind,
  isInlineSvgPreviewable,
  SANDBOX_IFRAME_ATTRS,
} from '../../utils/sandboxHtml.js'
import { IconCheckOutline16, IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { openSandboxPreview } from '../drawer/drawerState.js'
import { useMarkdownMessageContext } from './markdownContext.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import styles from './CodeBlock.module.css'

const LINE_NUMBER_THRESHOLD = 5

const exportSvgAsPng = async (svgCode: string): Promise<boolean> => {
  try {
    const svgBlob = new Blob([svgCode], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(svgBlob)
    try {
      const img = new Image()
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve()
        img.onerror = () => reject(new Error('svg image load failed'))
        img.src = url
      })
      const width = Math.max(img.naturalWidth || 640, 1)
      const height = Math.max(img.naturalHeight || 400, 1)
      const scale = 2
      const canvas = document.createElement('canvas')
      canvas.width = width * scale
      canvas.height = height * scale
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        return false
      }
      ctx.scale(scale, scale)
      ctx.drawImage(img, 0, 0, width, height)
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/png')
      )
      if (!pngBlob) {
        return false
      }
      const res = await downloadBlob(`diagram_${Date.now()}.png`, pngBlob, {
        description: 'PNG Image',
        mimeType: 'image/png',
        extensions: ['.png'],
      })
      return res === 'saved' || res === 'downloaded'
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return false
  }
}

/** 按换行切分 Prism 产生的 HTML，妥善关闭并重开跨行的 <span class="..."> 标签 */
const splitHighlightedHtmlLines = (html: string): string[] => {
  const rawLines = html.split('\n')
  const result: string[] = []
  const openTags: string[] = []
  for (const line of rawLines) {
    const prefix = openTags.join('')
    const tokenRegex = /<span\b[^>]*>|<\/span>/g
    let match: RegExpExecArray | null
    while ((match = tokenRegex.exec(line)) !== null) {
      if (match[0] === '</span>') {
        openTags.pop()
      } else {
        openTags.push(match[0])
      }
    }
    const suffix = '</span>'.repeat(openTags.length)
    result.push(`${prefix}${line}${suffix}`)
  }
  return result
}

/** 代码块标题栏：左侧语言名/视图切换，右侧预览/Diff纯净复制/复制 */
const CodeInfoRow = ({
  code,
  infostring,
  isDiff,
  isMermaid,
  isInlineSvg,
  previewKind,
  loading,
  showDiagram,
  onToggleDiagram,
  onOpenPreview,
}: {
  code: string
  infostring: string
  isDiff: boolean
  isMermaid: boolean
  isInlineSvg: boolean
  previewKind: 'html' | 'svg' | null
  loading: boolean
  showDiagram: boolean
  onToggleDiagram?: () => void
  onOpenPreview?: () => void
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const [copiedClean, setCopiedClean] = useState(false)

  return (
    <div className={styles.container}>
      <div className={styles.left}>
        {onToggleDiagram ? (
          <div
            className="md-code-block-switch"
            aria-label={isMermaid ? t('mermaidSwitchLabel') : t('codePreview')}
          >
            <button
              type="button"
              className={styles.button}
              aria-pressed={showDiagram}
              onClick={() => !showDiagram && onToggleDiagram()}
            >
              {isInlineSvg ? t('codeSvgView') : t('mermaidDiagram')}
            </button>
            <button
              type="button"
              className={styles.button}
              aria-pressed={!showDiagram}
              onClick={() => showDiagram && onToggleDiagram()}
            >
              {isInlineSvg ? t('codeSourceView') : t('mermaidCode')}
            </button>
          </div>
        ) : (
          <span className={styles.name}>{infostring}</span>
        )}
      </div>
      <div className={styles.actions}>
        {previewKind && onOpenPreview && !loading ? (
          <button type="button" className={styles.button} onClick={onOpenPreview}>
            {t('codePreview')}
          </button>
        ) : null}
        {isDiff ? (
          <button
            type="button"
            className={styles.button}
            onClick={async () => {
              const clean = extractCleanAddedDiffCode(code)
              if (!(await copyText(clean))) {
                showToast({ key: 'copyFailed' })
                return
              }
              setCopiedClean(true)
              setTimeout(() => setCopiedClean(false), 1500)
            }}
          >
            {copiedClean ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
            <span>{copiedClean ? t('copied') : t('codeDiffCopyAdded')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={styles.button}
          onClick={async () => {
            if (!(await copyText(code))) {
              showToast({ key: 'copyFailed' })
              return
            }
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
        >
          {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
          <span>{t(copied ? 'copied' : 'copy')}</span>
        </button>
      </div>
    </div>
  )
}

/** 代码块：行号、行号划选推入引用托盘、diff 行级着色与纯净复制、SVG 原地渲染、HTML/SVG 沙盒预览 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const t = useTranslate()
  const dark = useTheme() === 'dark'
  const msgCtx = useMarkdownMessageContext()
  const normalizedLang = infostring.trim().toLowerCase().split(/\s+/)[0] ?? 'text'
  const isMermaid = normalizedLang === 'mermaid'
  const isDiff = normalizedLang === 'diff'
  const previewKind = useMemo(() => detectPreviewKind(infostring, code), [infostring, code])
  const isInlineSvg = useMemo(() => isInlineSvgPreviewable(infostring, code), [infostring, code])
  const [showDiagram, setShowDiagram] = useState(true)
  const [svgZoom, setSvgZoom] = useState(100)
  const [selectionRange, setSelectionRange] = useState<[number, number] | null>(null)
  const [anchorLine, setAnchorLine] = useState<number | null>(null)

  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)

  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])

  const rawLines = useMemo(() => code.replace(/\r\n/g, '\n').split('\n'), [code])
  const showLineNumbers = rawLines.length > LINE_NUMBER_THRESHOLD

  const renderedHtml = useMemo(() => {
    const name = lang !== null && loaded ? lang : 'plaintext'
    return Prism.highlight(code, Prism.languages[name], name)
  }, [code, lang, loaded])

  const highlightedLines = useMemo(
    () => (showLineNumbers || isDiff ? splitHighlightedHtmlLines(renderedHtml) : null),
    [renderedHtml, showLineNumbers, isDiff]
  )

  const inlineSvgSrcDoc = useMemo(
    () => (isInlineSvg ? buildSandboxSrcdoc(code, 'svg', { allowCdn: false, dark }) : ''),
    [isInlineSvg, code, dark]
  )

  const onLineClick = (lineNo: number, shiftKey: boolean) => {
    if (shiftKey && anchorLine !== null) {
      const start = Math.min(anchorLine, lineNo)
      const end = Math.max(anchorLine, lineNo)
      setSelectionRange([start, end])
      return
    }
    if (selectionRange && selectionRange[0] === lineNo && selectionRange[1] === lineNo) {
      setSelectionRange(null)
      setAnchorLine(null)
      return
    }
    setAnchorLine(lineNo)
    setSelectionRange([lineNo, lineNo])
  }

  const quoteSelectedLines = () => {
    if (!selectionRange) {
      return
    }
    const [start, end] = selectionRange
    const snippet = rawLines.slice(start - 1, end).join('\n')
    const added = addQuoteItem({
      sessionId: msgCtx?.sessionId ?? null,
      sourceMessageId: msgCtx?.messageId ?? 'code',
      sourceRole: msgCtx?.role ?? 'assistant',
      sourceLabel: msgCtx?.label,
      text: snippet,
      language: normalizedLang !== 'text' ? normalizedLang : undefined,
      lineRange: [start, end],
    })
    if (!added) {
      showToast({ key: 'quoteTrayFull', params: { max: String(MAX_QUOTE_ITEMS) }, type: 'error' })
      return
    }
    setSelectionRange(null)
    setAnchorLine(null)
  }

  const lineDiffClass = (line: string): string | undefined => {
    if (!isDiff) {
      return undefined
    }
    if (line.startsWith('@@')) {
      return styles.diffHunk
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      return styles.diffAdd
    }
    if (line.startsWith('-') && !line.startsWith('---')) {
      return styles.diffDel
    }
    return undefined
  }

  return (
    <div className="md-code-block">
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          isDiff={isDiff}
          isMermaid={isMermaid}
          isInlineSvg={isInlineSvg}
          previewKind={previewKind}
          loading={loading}
          showDiagram={showDiagram}
          onToggleDiagram={
            isMermaid || isInlineSvg ? () => setShowDiagram((show) => !show) : undefined
          }
          onOpenPreview={
            previewKind
              ? () =>
                  openSandboxPreview({
                    code,
                    kind: previewKind,
                    title: `${previewKind.toUpperCase()} · ${t('sandboxTitle')}`,
                    sourceKey: `${msgCtx?.messageId ?? 'code'}-${code.length}`,
                  })
              : undefined
          }
        />
      </div>
      {isMermaid && showDiagram ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : isInlineSvg && showDiagram && !loading ? (
        <div className={styles.svgPreviewWrap}>
          <div className={styles.svgControls}>
            <button
              type="button"
              className={styles.button}
              onClick={() => setSvgZoom((z) => Math.max(50, z - 25))}
            >
              -
            </button>
            <span>{svgZoom}%</span>
            <button
              type="button"
              className={styles.button}
              onClick={() => setSvgZoom((z) => Math.min(200, z + 25))}
            >
              +
            </button>
            <button
              type="button"
              className={styles.button}
              onClick={() => {
                void downloadText(`diagram_${Date.now()}.svg`, code, 'SVG', {
                  mimeType: 'image/svg+xml;charset=utf-8',
                  extensions: ['.svg'],
                })
              }}
            >
              {t('codeExportSvg')}
            </button>
            <button
              type="button"
              className={styles.button}
              onClick={() => {
                void exportSvgAsPng(code)
              }}
            >
              {t('codeExportPng')}
            </button>
          </div>
          <div className={styles.svgStage}>
            <iframe
              title={t('codeSvgView')}
              className={styles.svgFrame}
              style={{ transform: `scale(${svgZoom / 100})` }}
              sandbox={SANDBOX_IFRAME_ATTRS.sandbox}
              referrerPolicy={SANDBOX_IFRAME_ATTRS.referrerPolicy}
              srcDoc={inlineSvgSrcDoc}
            />
          </div>
        </div>
      ) : highlightedLines ? (
        <>
          <div className={styles.codeBody}>
            {showLineNumbers ? (
              <div className={styles.gutter} aria-hidden="true">
                {rawLines.map((_, idx) => {
                  const lineNo = idx + 1
                  const selected =
                    selectionRange !== null &&
                    lineNo >= selectionRange[0] &&
                    lineNo <= selectionRange[1]
                  return (
                    <button
                      key={lineNo}
                      type="button"
                      tabIndex={-1}
                      className={clsx(styles.lineNum, selected && styles.lineNumSelected)}
                      onClick={(event) => onLineClick(lineNo, event.shiftKey)}
                    >
                      {lineNo}
                    </button>
                  )
                })}
              </div>
            ) : null}
            <pre className={styles.codeLines}>
              {highlightedLines.map((lineHtml, idx) => {
                const lineNo = idx + 1
                const selected =
                  selectionRange !== null &&
                  lineNo >= selectionRange[0] &&
                  lineNo <= selectionRange[1]
                return (
                  <span
                    key={lineNo}
                    className={clsx(
                      styles.codeLine,
                      lineDiffClass(rawLines[idx] ?? ''),
                      selected && styles.lineSelected
                    )}
                    dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
                  />
                )
              })}
            </pre>
          </div>
          {selectionRange ? (
            <div className={styles.quoteFloating}>
              <button
                type="button"
                className={styles.quoteFloatingBtn}
                onClick={quoteSelectedLines}
              >
                {selectionRange[0] === selectionRange[1]
                  ? t('codeQuoteLineSingle', { start: String(selectionRange[0]) })
                  : t('codeQuoteLines', {
                      start: String(selectionRange[0]),
                      end: String(selectionRange[1]),
                    })}
              </button>
            </div>
          ) : null}
        </>
      ) : (
        <pre dangerouslySetInnerHTML={{ __html: renderedHtml }}></pre>
      )}
    </div>
  )
})
