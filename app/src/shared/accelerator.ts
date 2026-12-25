/**
 * Key combinations, written the same on every system: `Ctrl+Alt+R`. `Ctrl` is the main key of a shortcut, so on a Mac it is
 * Cmd, `Alt` is Option and `Super`, the system's other key, is Control. What a person chose on one system then works on the
 * other. Only what is registered (`toElectron`) and what is shown (`keyLabel`) differ.
 */
const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Super'] as const
const KEY = /^([A-Z0-9]|num(\d|add|sub|mult|div|dec)|F([1-9]|1\d|2[0-4])|Space|Up|Down|Left|Right|Home|End|PageUp|PageDown|Insert|Delete|Plus|-|=|,|\.|\/|;|'|\[|\]|\\|`)$/

/** The same combination always written the same way, or null when it cannot be a global shortcut. */
export function normalize(keys: string): string | null {
  const parts = keys.split('+').map((p) => p.trim()).filter(Boolean)
  const mods = new Set<string>()
  let key = ''
  for (const part of parts) {
    const mod = MODIFIERS.find((m) => m.toLowerCase() === part.toLowerCase()) ?? (/^(control|commandorcontrol|cmdorctrl)$/i.test(part) ? 'Ctrl' : /^(meta|win|command|cmd)$/i.test(part) ? 'Super' : null)
    if (mod) mods.add(mod)
    else if (key) return null
    else key = part.length === 1 ? part.toUpperCase() : /^num(\d|add|sub|mult|div|dec)$/i.test(part) ? part.toLowerCase() : part
  }
  if (!KEY.test(key)) return null
  // a letter alone, or with Shift, would swallow ordinary typing everywhere
  if (!/^F\d+$/.test(key) && !mods.has('Ctrl') && !mods.has('Alt') && !mods.has('Super')) return null
  return [...MODIFIERS.filter((m) => mods.has(m)), key].join('+')
}

/** What Electron registers for a combination. To it `Ctrl` on a Mac is Control, and `Super` is Cmd. */
export const toElectron = (keys: string, mac: boolean): string =>
  mac ? keys.replace('Ctrl+', 'Command+').replace('Super+', 'Control+') : keys

const MAC_NAMES: Record<string, string> = { Ctrl: 'Cmd', Alt: 'Option', Super: 'Control' }
/** How a combination is shown to the person. */
export const keyLabel = (keys: string, mac: boolean): string => (mac ? keys.split('+').map((part) => MAC_NAMES[part] ?? part).join('+') : keys)

/**
 * Windows types a symbol by its number with Alt and the number pad, and a Mac types one with Option and almost any key: a
 * shortcut on them would block it.
 */
export const blocksAltCodes = (keys: string, mac = false): boolean => (mac ? /^Alt\+(Shift\+)?(num\w+|[^\w\s]|\w)$/ : /^Alt\+(Shift\+)?num(\d|add)$/).test(keys)

/** Combinations every program relies on. */
const RESERVED = new Set(['Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+S', 'Ctrl+P', 'Ctrl+F', 'Ctrl+N', 'Ctrl+O', 'Ctrl+W', 'Ctrl+Q', 'Ctrl+T', 'Alt+F4', 'Ctrl+Alt+Delete', 'Super+L', 'Super+D'])
/** The same on a Mac, with what macOS itself does with Cmd (`Ctrl` here) and Control (`Super`). */
const MAC_RESERVED = new Set([
  'Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y', 'Ctrl+S', 'Ctrl+P', 'Ctrl+F', 'Ctrl+N', 'Ctrl+O', 'Ctrl+W', 'Ctrl+T',
  // quit, hide, minimise, the app's settings, its next window, log out, lock, full screen
  'Ctrl+Q', 'Ctrl+H', 'Ctrl+Alt+H', 'Ctrl+M', 'Ctrl+,', 'Ctrl+`', 'Ctrl+Shift+Q', 'Ctrl+Alt+Shift+Q', 'Ctrl+Super+Q', 'Ctrl+Super+F',
  // Spotlight, Finder's search, the emoji panel, the next keyboard
  'Ctrl+Space', 'Ctrl+Alt+Space', 'Ctrl+Super+Space', 'Super+Space', 'Alt+Super+Space',
  // pictures of the screen, the Dock, Mission Control and its desktops
  'Ctrl+Shift+3', 'Ctrl+Shift+4', 'Ctrl+Shift+5', 'Ctrl+Alt+D', 'Super+Up', 'Super+Down', 'Super+Left', 'Super+Right',
])
export const isReserved = (keys: string, mac = false): boolean => (mac ? MAC_RESERVED : RESERVED).has(keys)

type Press = {
  ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean; code: string; key: string
  /** on Windows, the virtual key, which is what a global shortcut is registered by */
  keyCode?: number
  getModifierState?(key: string): boolean
}
/** Chromium on Windows may report AltGr as itself, with neither Ctrl nor Alt; to a global shortcut it is both. */
const altGraph = (e: Press): boolean => e.getModifierState?.('AltGraph') === true
/** keys that type something, unlike the function, arrow and editing keys */
const PRINTING = /^(Key[A-Z]|Digit\d|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlRo|IntlBackslash)$/

type Layout = ReadonlyMap<string, string>
/** what AltGr types on the Brazilian ABNT2 keyboard, by the position of the key */
const ABNT2_ALTGR: Record<string, string> = { KeyQ: '/', KeyW: '?', KeyE: '°', KeyC: '₢', Digit1: '¹', Digit2: '²', Digit3: '³', Digit4: '£', Digit5: '¢', Digit6: '¬', Equal: '§' }
/** by what its keys type alone: Portugal's keyboard has the ç too, and another key where this one has `[` */
const isAbnt2 = (layout: Layout): boolean => layout.get('Semicolon') === 'ç' && layout.get('BracketRight') === '['

/**
 * Windows reads AltGr as Ctrl+Alt, so on many keyboards such a combination types a character, and a global
 * shortcut on it would stop that character working in every program. Answers that character (`Dead` for an
 * accent), else null. `own` is what the key types by itself on this keyboard and `layout` what every key does, when
 * known: a layout that is recognised is believed even where the press does not say what it would type.
 */
export function typedByAltGr(e: Press, own?: string, layout?: Layout): string | null {
  const graph = altGraph(e)
  if (!(graph || (e.ctrlKey && e.altKey)) || e.metaKey || !PRINTING.test(e.code)) return null
  const known = !e.shiftKey && layout && isAbnt2(layout) ? ABNT2_ALTGR[e.code] : undefined
  if (known) return known
  if (e.key === 'Dead') return e.key
  if (e.key.length !== 1) return null
  const alone = own ?? /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1]
  if (alone && e.key.toLowerCase() === alone.toLowerCase()) return null
  const ascii = e.key.charCodeAt(0) < 128
  // with Shift a digit or sign gives its other symbol without AltGr; only AltGr gives ones beyond ASCII
  if (!graph && ascii && ((e.shiftKey && !e.code.startsWith('Key')) || !alone)) return null
  return e.key
}

/** what a punctuation name stands for when a shortcut is registered: by virtual key, and on a Mac by position */
const PUNCTUATION: Record<number, string> = { 186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'" }
const MAC_PUNCTUATION: Record<string, string> = { Semicolon: ';', Equal: '=', Comma: ',', Minus: '-', Period: '.', Slash: '/', Backquote: '`', BracketLeft: '[', Backslash: '\\', BracketRight: ']', Quote: "'" }
const PUNCTUATION_CODE = /^(Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlRo|IntlBackslash)$/

/**
 * True for a punctuation key that would not be saved under what it types here: on a Brazilian keyboard, for one, the
 * system's `;` is the key that types `ç`, so the name would point to another key than the one pressed.
 */
export function otherKey(e: Press, own?: string, mac = false): boolean {
  // the second comma of a Brazilian number pad has no name in a shortcut
  if (e.code === 'NumpadComma') return true
  if (!PUNCTUATION_CODE.test(e.code) || (!mac && e.keyCode === undefined)) return false
  const name = mac ? MAC_PUNCTUATION[e.code] : PUNCTUATION[e.keyCode!]
  // on a Mac Option makes the key type something else
  const typed = own ?? (e.shiftKey || (mac && e.altKey) ? undefined : e.key)
  return !name || (typed !== undefined && typed !== name)
}

const PAD_SIGNS: Record<string, string> = { NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec' }

/** The combination a key press means, or null while only modifiers are down. */
export function fromEvent(e: Press, mac = false): string | null {
  const named: Record<string, string> = { Space: 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete' }
  // with Num Lock off the number pad is the arrows and their neighbours, and is read as what it then types
  const pad = /^Numpad(\d)$/.exec(e.code)?.[1]
  if (e.code === 'NumpadComma') return null
  // the signs of the number pad are keys of their own, not the ones of the main keyboard that type the same
  const sign = e.key.length === 1 ? PAD_SIGNS[e.code] : undefined
  // a Latin letter is the one typed, wherever the layout has it (Dvorak, AZERTY); in other alphabets, and where
  // the combination types something else, the position names it
  const letter = /^[a-z]$/i.test(e.key) ? e.key.toUpperCase() : undefined
  const key = letter ?? /^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1] ?? (pad !== undefined && e.key === pad ? `num${pad}` : undefined) ?? sign
    ?? (/^F\d+$/.test(e.code) ? e.code : undefined) ?? (PUNCTUATION_CODE.test(e.code) ? (mac ? MAC_PUNCTUATION[e.code] : PUNCTUATION[e.keyCode ?? 0]) : undefined)
    ?? named[e.code] ?? named[e.key] ?? (e.key.length === 1 ? e.key : undefined)
  if (!key) return null
  if (mac) return [e.metaKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.ctrlKey && 'Super', key].filter(Boolean).join('+')
  const graph = altGraph(e)
  return [(e.ctrlKey || graph) && 'Ctrl', (e.altKey || graph) && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+')
}
