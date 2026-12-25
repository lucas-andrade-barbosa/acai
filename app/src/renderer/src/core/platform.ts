import { keyLabel as label } from '@shared/accelerator'

let mac = false
/** Told once, before anything is drawn. */
export const setPlatform = (platform: string): void => { mac = platform === 'darwin' }
export const isMac = (): boolean => mac

/** Whether the main key of a shortcut is held: Cmd on a Mac, Ctrl elsewhere. */
export const mainKey = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => (mac ? e.metaKey : e.ctrlKey)
/** A combination written as `Ctrl+Shift+N`, the way this system's keyboard names its keys. */
export const keyLabel = (keys: string): string => label(keys, mac)
/** Replace in a note: on a Mac Cmd+H hides the app. */
export const replaceKeys = (): string => (mac ? 'Ctrl+Alt+F' : 'Ctrl+H')
