/**
 * 只读微渲染沙盒工具：严格不赋予 iframe `allow-same-origin`，
 * 使 WebView2 / 浏览器将其置于独立不透明源（Opaque Origin），
 * 无法访问主应用 localStorage / IndexedDB / window.__TAURI_INTERNALS__。
 */

export const SANDBOX_IFRAME_ATTRS = {
  sandbox: 'allow-scripts',
  referrerPolicy: 'no-referrer',
} as const

export type PreviewKind = 'html' | 'svg'

export const detectPreviewKind = (infostring: string, code: string): PreviewKind | null => {
  const lang = infostring.trim().toLowerCase().split(/\s+/)[0] ?? ''
  const trimmed = code.trim()
  if (!trimmed) {
    return null
  }
  if (lang === 'svg' || (/^<svg[\s>]/i.test(trimmed) && /<\/svg>\s*$/i.test(trimmed))) {
    return 'svg'
  }
  if (
    lang === 'html' ||
    lang === 'htm' ||
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed)
  ) {
    return 'html'
  }
  return null
}

/** 小尺寸纯 SVG 可在气泡内直接切换渲染图/源码（默认上限 64 KB） */
export const isInlineSvgPreviewable = (infostring: string, code: string): boolean =>
  detectPreviewKind(infostring, code) === 'svg' && code.length <= 65_536

/** 检测代码是否引用外部 CDN 静态资源（供 UI 展示显式授权开关提示） */
export const referencesExternalAssets = (code: string): boolean =>
  /(?:src|href)\s*=\s*["']https?:\/\//i.test(code) || /url\(\s*["']?https?:\/\//i.test(code)

export const buildSandboxCsp = (allowCdn: boolean): string =>
  allowCdn
    ? [
        "default-src 'none'",
        "script-src 'unsafe-inline' 'unsafe-eval' https:",
        "style-src 'unsafe-inline' https:",
        "img-src data: blob: https:",
        "font-src data: https:",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; ')
    : [
        "default-src 'none'",
        "script-src 'unsafe-inline' 'unsafe-eval'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; ')

const escapeHtmlAttr = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 组装注入内联 CSP meta 的受限 srcdoc */
export const buildSandboxSrcdoc = (
  code: string,
  kind: PreviewKind,
  options: { allowCdn?: boolean; dark?: boolean } = {}
): string => {
  const allowCdn = options.allowCdn === true
  const dark = options.dark === true
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(buildSandboxCsp(allowCdn))}">`

  if (kind === 'svg') {
    const bg = dark ? '#151517' : '#ffffff'
    const fg = dark ? '#f5f6f7' : '#0f1115'
    return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${cspMeta}
<style>
html, body { margin: 0; padding: 16px; min-height: 100%; box-sizing: border-box; background: ${bg}; color: ${fg}; display: flex; align-items: center; justify-content: center; }
svg { max-width: 100%; height: auto; display: block; }
</style>
</head>
<body>${code}</body>
</html>`
  }

  const trimmed = code.trim()
  if (/<head[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<head([^>]*)>/i, `<head$1>\n${cspMeta}`)
  }
  if (/<html[\s>]/i.test(trimmed)) {
    return trimmed.replace(/<html([^>]*)>/i, `<html$1><head>${cspMeta}</head>`)
  }
  const bg = dark ? '#151517' : '#ffffff'
  const fg = dark ? '#f5f6f7' : '#0f1115'
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${cspMeta}
<style>
body { margin: 16px; font-family: system-ui, -apple-system, sans-serif; background: ${bg}; color: ${fg}; }
</style>
</head>
<body>${code}</body>
</html>`
}
