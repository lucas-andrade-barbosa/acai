/**
 * Swaps CPF, card and phone numbers and e-mail addresses for markers before text goes to an AI service, and puts
 * them back into what it answers, so the service never sees them and the person's notes keep them.
 * What is found is what is written with digits in the common formats: not every way of writing them, and not numbers
 * said in words, names, addresses, images or audio. Too much is better than too little, since everything comes back.
 */
export interface Mask {
  hide(text: string): string
  /** `json` when the text is JSON source, where what goes back in has to be escaped */
  show(text: string, json?: boolean): string
  /** the same for a value of any shape, such as what the model passes to a tool */
  showAll<T>(value: T): T
  /** what looks like a marker in this text and has no value here, so that `show` would leave it in */
  strange(text: string): string[]
  /** puts values back into text that arrives in pieces, which may cut a marker in two */
  stream(emit: (text: string) => void): { push(delta: string): void; end(): void }
}

/** tells the model what the markers are; the examples have no number, so that repeating them brings nothing back */
export const MASK_NOTE = 'Some personal values in this material were replaced by markers such as [CPF_n] or [EMAIL_n], n being a number. When you refer to one, copy the marker exactly.'

type Kind = 'EMAIL' | 'CARD' | 'CPF' | 'PHONE'
// a marker, also as a model may rewrite it: in small letters, escaped for Markdown, or several in one pair of brackets
const ONE = String.raw`(?:EMAIL|CARD|CPF|PHONE)\\?_\d+`
const MARKER = new RegExp(String.raw`\\?\[\s*${ONE}(?:\s*[,;/]\s*${ONE})*\s*\\?\]`, 'gi')
/** one of an outside program's (see `markers` in privacy.ts), which lost its brackets on the way */
const BARE = new RegExp(String.raw`\b(?:EMAIL|CARD|CPF|PHONE)\\?_\d{7,8}\b`, 'gi')
const KINDS = ['EMAIL', 'CARD', 'CPF', 'PHONE']

/** whether the end of a piece of text may be the start of a marker, the rest of which is still to come */
function partial(tail: string): boolean {
  if (tail.length > 80 || !/^\\?\[[\sA-Za-z0-9_,;/\\]*$/.test(tail)) return false
  const inner = tail.slice(tail.indexOf('[') + 1).trimStart().toUpperCase()
  return KINDS.some((kind) => kind.startsWith(inner) || inner.startsWith(kind))
}

const digits = (s: string): string => s.replace(/\D/g, '')

function luhn(value: string): boolean {
  let sum = 0
  const d = digits(value)
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i])
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2
    sum += n
  }
  return sum % 10 === 0
}

function cpfDigits(value: string): boolean {
  const d = digits(value)
  if (/^(\d)\1*$/.test(d)) return false
  const check = (length: number): number => {
    let sum = 0
    for (let i = 0; i < length; i++) sum += Number(d[i]) * (length + 1 - i)
    return ((sum * 10) % 11) % 10
  }
  return check(9) === Number(d[9]) && check(10) === Number(d[10])
}

/** `2024-2025` and `3000-4000` are spans, not telephones */
function span(value: string): boolean {
  const [a = 0, b = 0] = value.split(/\D+/).map(Number)
  return value.length === 9 && ((a >= 1900 && a < 2300 && b >= 1900 && b < 2300) || (a % 100 === 0 && b % 100 === 0))
}
/** `+10.500.000` is a quantity */
const quantity = (value: string): boolean => /^\+\d{1,3}(\.\d{3})+$/.test(value)

// a number is not found inside a longer word or number
const bounded = (body: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, 'gu')
// nor, where it could as well be something else, right after a currency or the name of a record. Only on the same line:
// when in doubt, it is hidden
const SAME = String.raw`[^\S\r\n]`
const RECORD = `(?:protocolo|pedido|processo|chamado|contrato|ticket|ordem|nota fiscal|nfe?|sku)${SAME}{0,2}(?:(?:n[º°o.]{1,2}|#|:)${SAME}{0,2})?`
const local = (body: string): RegExp => new RegExp(
  `(?<![\\p{L}\\p{N}])(?<!(?:\\$|€|£)${SAME}{0,2})(?<!(?<!\\p{L})${RECORD})(?:${body})(?![\\p{L}\\p{N}])(?!${SAME}?(?:reais|mil)(?![\\p{L}]))`, 'giu')

/** `2550-3150 pessoas` counts people: two round halves followed by what was counted */
const COUNT = String.raw`[2-5]\d[05]0[ -]\d{2}[05]0${SAME}?(?:pessoas|usuários|unidades|itens|acessos)(?![\p{L}])`

// in this order: what an earlier rule took is a marker by the time the later ones look
const RULES: { kind: Kind; find: RegExp; is?: (value: string) => boolean }[] = [
  { kind: 'EMAIL', find: /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu },
  // written in the groups cards are printed in
  { kind: 'CARD', find: bounded(String.raw`\d{4}([ .-])\d{4}\1\d{4}\1\d{1,7}|\d{4}([ .-])\d{6}\2\d{4,5}`) },
  { kind: 'CARD', find: bounded(String.raw`[2-6](?:\d{12,18}|(?:[ .-]\d){12,18})`), is: luhn },
  { kind: 'CPF', find: bounded(String.raw`\d{3}\.\d{3}\.\d{3}-\d{2}`) },
  { kind: 'CPF', find: bounded(String.raw`\d{3}[ .,/-]{0,3}\d{3}[ .,/-]{0,3}\d{3}[ .,/-]{0,3}\d{2}`), is: cpfDigits },
  // a digit at a time, as dictated
  { kind: 'CPF', find: bounded(String.raw`\d(?:[ .,-]{1,2}\d){10}`), is: cpfDigits },
  // with a country code
  { kind: 'PHONE', find: /(?<![\p{L}\p{N}])\+\d{1,3}[ .-]?(?:\(\d{1,4}\)[ .-]?)?\d(?:[ .-]?\d){6,11}(?![\p{N}])/gu, is: (v) => !quantity(v) },
  // digits alone: a mobile is always hidden, the shorter ones could as well be the number of a record
  { kind: 'PHONE', find: bounded(String.raw`55[1-9][1-9]9\d{8}`) },
  { kind: 'PHONE', find: local(String.raw`55[1-9][1-9][2-5]\d{7}`) },
  // toll-free and paid service numbers
  { kind: 'PHONE', find: bounded(String.raw`0[3589]00[ .-]?\d{3}[ .-]?\d{4}`) },
  // Brazilian, with the area code
  { kind: 'PHONE', find: /\(\d{2}\)[ ]?(?:9[ ]?)?\d{4}[ .-]?\d{4}(?![\p{N}])/gu },
  { kind: 'PHONE', find: bounded(String.raw`[1-9][1-9][ .-](?:9[ .]?\d{4}[ .-]?\d{4}|[2-5]\d{3}[ .-]\d{4}|9\d{2}[ .-]\d{3}[ .-]\d{3})`) },
  { kind: 'PHONE', find: bounded(String.raw`[1-9][1-9]9\d{8}`) },
  { kind: 'PHONE', find: local(String.raw`[1-9][1-9][2-5]\d{7}`) },
  { kind: 'PHONE', find: bounded(String.raw`[1-9] [1-9] 9(?: \d){8}`) },
  // without it
  { kind: 'PHONE', find: local(String.raw`9\d{4}[ .-]?\d{4}`) },
  { kind: 'PHONE', find: local(String.raw`(?!${COUNT})[2-5]\d{3}[ -]\d{4}`), is: (v) => !span(v) },
]

/** Markdown writes a sign that is only text with a backslash before it. */
const ESCAPED = /\\([!-/:-@[-`{-~])/g
/** Looks for values in the text as it reads, without those backslashes, and takes them out together with the value. */
function replaceValues(text: string, find: RegExp, by: (value: string) => string): string {
  if (!text.includes('\\')) return text.replace(find, (found) => by(found))
  // where a backslash was, counted without the ones before it
  const cuts: number[] = []
  const plain = text.replace(ESCAPED, (_all, sign: string, at: number) => { cuts.push(at - cuts.length); return sign })
  let out = '', last = 0, passed = 0
  for (const m of plain.matchAll(find)) {
    const value = by(m[0])
    if (value === m[0]) continue
    while (cuts[passed]! < m.index) passed++
    const start = m.index + passed
    while (cuts[passed]! < m.index + m[0].length) passed++
    out += text.slice(last, start) + value
    last = m.index + m[0].length + passed
  }
  return out + text.slice(last)
}

/** Numbers its markers from after `first`: at most eight digits, or a marker would itself be taken for a telephone. */
export function createMask(first = 0): Mask {
  const markers = new Map<string, string>()
  const values = new Map<string, string>()
  const count: Record<Kind, number> = { EMAIL: first, CARD: first, CPF: first, PHONE: first }
  const marker = (kind: Kind, value: string): string => {
    const known = markers.get(value)
    if (known) return known
    const made = `[${kind}_${++count[kind]}]`
    markers.set(value, made)
    values.set(made, value)
    return made
  }
  // something written like a marker is the person's own text: it gets a marker of its own, so that it comes back as
  // written and never as somebody's number
  const literal = (text: string): string => text.replace(MARKER, (found) => marker(/[a-z]+/i.exec(found)![0].toUpperCase() as Kind, found))
  const hide = (text: string): string => RULES.reduce((out, rule) => replaceValues(out, rule.find, (found) => (rule.is && !rule.is(found) ? found : marker(rule.kind, found))), literal(text))
  /** undefined when the mask never made one of them */
  const behind = (found: string): string[] | undefined => {
    const back = [...found.matchAll(/([a-z]+)\\?_(\d+)/gi)].map((m) => values.get(`[${m[1]!.toUpperCase()}_${m[2]}]`))
    return back.every((value) => value !== undefined) ? back : undefined
  }
  const strange = (text: string): string[] => {
    const rest = text.replace(MARKER, (found) => (behind(found) ? '' : found))
    return [...rest.match(MARKER) ?? [], ...rest.replace(MARKER, '').match(BARE) ?? []]
  }
  const show = (text: string, json = false): string => text.replace(MARKER, (found) => {
    const back = behind(found)
    // one the mask never made leaves the whole as it is
    if (!back) return found
    const value = back.join(', ')
    return json ? JSON.stringify(value).slice(1, -1) : value
  })
  const showAll = <T>(value: T): T => {
    if (typeof value === 'string') return show(value) as T
    if (Array.isArray(value)) return value.map(showAll) as T
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, showAll(v)])) as T
    return value
  }
  return {
    hide, show, showAll, strange,
    stream(emit) {
      let held = ''
      return {
        push(delta) {
          held += delta
          let open = held.lastIndexOf('[')
          if (held[open - 1] === '\\') open--
          // a backslash at the end may be the escape of a marker still to come
          const end = held.endsWith('\\') ? held.length - 1 : held.length
          const cut = open >= 0 && partial(held.slice(open)) ? open : end
          if (cut) emit(show(held.slice(0, cut)))
          held = held.slice(cut)
        },
        end() {
          if (held) emit(show(held))
          held = ''
        },
      }
    },
  }
}
