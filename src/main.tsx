import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { QuickAskApp } from './components/quickAsk/QuickAskApp.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

ensureKatex()
setupTheme()

const isQuickAsk =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'quick-ask'

createRoot(document.getElementById('root') as HTMLElement).render(
  isQuickAsk ? <QuickAskApp /> : <App />
)
