/**
 * The first choice of each global shortcut on Linux, by its id. Ctrl+Alt with F1 to F12 is taken there: it leaves the desktop for a
 * text console. AltGr is a key of its own, so a letter takes no character away as it would on Windows.
 */
export const LINUX_KEYS: Record<string, string> = { record: 'Ctrl+Alt+R', show: 'Ctrl+Alt+O', quickNote: 'Ctrl+Alt+N' }
/** never offered nor accepted there: the console answers, whatever has the keyboard */
export const toConsole = (keys: string): boolean => /^Ctrl\+Alt\+(Shift\+)?F([1-9]|1[0-2])$/.test(keys)
