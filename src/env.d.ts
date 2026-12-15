declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

/** 公开 API 的地址，见 rspack.config.ts 的 createConfig */
declare const __API_ORIGIN__: string

/** Prism 语言包通过副作用注册到全局 Prism */
declare module 'prismjs/components/*' {}

/** KaTeX 化学公式扩展通过副作用注册到 KaTeX */
declare module 'katex/contrib/mhchem' {}

/** pdfjs-dist legacy worker 模块用于浏览器/WebView2 无外部 worker 路径解析 PDF */
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  const worker: Record<string, unknown>
  export default worker
}
