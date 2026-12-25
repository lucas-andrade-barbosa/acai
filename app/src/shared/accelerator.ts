/** Key combinations written the way Electron reads them: `Ctrl+Alt+R`. */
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

/** Windows types a symbol by its number with Alt and the number pad, which a shortcut on them would block. */
export const blocksAltCodes = (keys: string): boolean => /^Alt\+(Shift\+)?num(\d|add)$/.test(keys)

/** Combinations every program relies on. */
export const RESERVED = new Set(['Ctrl+A', 'Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+S', 'Ctrl+P', 'Ctrl+F', 'Ctrl+N', 'Ctrl+O', 'Ctrl+W', 'Ctrl+Q', 'Ctrl+T', 'Alt+F4', 'Ctrl+Alt+Delete', 'Super+L', 'Super+D'])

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

/** what a punctuation name stands for when a shortcut is registered, by virtual key */
const PUNCTUATION: Record<number, string> = { 186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'" }
const PUNCTUATION_CODE = /^(Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlRo|IntlBackslash)$/

/**
 * True for a punctuation key that would not be saved under what it types here: on a Brazilian keyboard, for one, the
 * system's `;` is the key that types `ç`, so the name would point to another key than the one pressed.
 */
export function otherKey(e: Press, own?: string): boolean {
  // the second comma of a Brazilian number pad has no name in a shortcut
  if (e.code === 'NumpadComma') return true
  if (!PUNCTUATION_CODE.test(e.code) || e.keyCode === undefined) return false
  const name = PUNCTUATION[e.keyCode]
  const typed = own ?? (e.shiftKey ? undefined : e.key)
  return !name || (typed !== undefined && typed !== name)
}

const PAD_SIGNS: Record<string, string> = { NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv', NumpadDecimal: 'numdec' }

/** The combination a key press means, or null while only modifiers are down. */
export function fromEvent(e: Press): string | null {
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
    ?? (/^F\d+$/.test(e.code) ? e.code : undefined) ?? (PUNCTUATION_CODE.test(e.code) ? PUNCTUATION[e.keyCode ?? 0] : undefined)
    ?? named[e.code] ?? named[e.key] ?? (e.key.length === 1 ? e.key : undefined)
  if (!key) return null
  const graph = altGraph(e)
  return [(e.ctrlKey || graph) && 'Ctrl', (e.altKey || graph) && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+')
}
