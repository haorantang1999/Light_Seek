import { createContext, useContext } from 'react'

export type MarkdownMessageContext = {
  sessionId: string
  messageId: string
  role: 'user' | 'assistant'
  label?: string
}

export const MarkdownContext = createContext<MarkdownMessageContext | null>(null)

export const useMarkdownMessageContext = (): MarkdownMessageContext | null =>
  useContext(MarkdownContext)
