import { create } from 'zustand'

/** Whether the panel of free times is open, and the language asked for by where it was opened from. */
export const useFreeTimes = create<{ open: boolean; lang: string | null }>(() => ({ open: false, lang: null }))
export const openFreeTimes = (lang: string | null = null): void => useFreeTimes.setState({ open: true, lang })
export const closeFreeTimes = (): void => useFreeTimes.setState({ open: false, lang: null })
