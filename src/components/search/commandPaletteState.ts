import { create } from 'zustand'

type CommandPaletteState = {
  open: boolean
}

export const useCommandPalette = create<CommandPaletteState>(() => ({ open: false }))

export const openCommandPalette = () => useCommandPalette.setState({ open: true })
export const closeCommandPalette = () => useCommandPalette.setState({ open: false })
export const toggleCommandPalette = () =>
  useCommandPalette.setState((state) => ({ open: !state.open }))
