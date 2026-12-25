/**
 * Takes what identifies a person or opens an account out of log text before it leaves the computer. Logs are not
 * supposed to hold any of it; an error message from a library or the system can. When in doubt, it goes.
 */
export interface Identity { home: string; user: string; host: string }

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** where the app's own code lives: the part of a stack trace worth keeping */
const APP_CODE = /(?:app\.asar|node_modules|out[\\/]+(?:main|preload|renderer))[\\/]/
const appCode = (path: string): string => {
  const at = APP_CODE.exec(path)
  const kept = at && /^[\w.@\\/-]+(?::\d+){0,2}\)?/.exec(path.slice(at.index))?.[0]
  return kept ? `[path]/${kept}` : '[path]'
}
const MAX_LINE = 2000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SECRETS: [RegExp, string][] = [
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{6,}/gi, '$1 [secret]'],
  [/\b([\w-]*(?:token|secret|passw(?:or)?d|senha|api[_-]?key|authorization|cookie|credential|refresh)[\w-]*)(["']?\s*[:=]\s*["']?)(?!Bearer\b|Basic\b|\[)[^\s"',;}&]+/gi, '$1$2[secret]'],
  [/\b(?:(?:sk|pk|rk)[-_][\w-]{8,}|xox[a-z]-[\w-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w+|AIza[\w-]{20,}|ya29\.[\w.-]+|AKIA[A-Z0-9]{12,}|eyJ[\w-]+\.[\w-]+\.[\w-]*)/g, '[secret]'],
  // any other long run of letters and digits is taken for a key; record ids stay
  [/(?<![\w-])(?=[\w+=-]*\d)(?=[\w+=-]*[A-Za-z])[\w+=-]{24,}/g, '[secret]'],
]

/** quoted text that is a code word, a number, an id or a place in the app's own code; anything else may be a title, a name or what someone said */
const HARMLESS = /^(?:|(?:UND_)?ERR_[A-Z0-9_]{1,50}|(?:(?:new )?[\w.$<>]{1,80} (?:\[as [\w.$]{1,40}\] )?)?[\w-]{1,60}\.[cm]?js:\d+:\d+|\[\w+\]|\[path\]\/[\w.@\\/:-]+|pt-BR|(?:[A-Z][A-Za-z]{0,30})?Error|E[A-Z]{2,14}|[a-z][A-Za-z_.:-]{0,40}|[\d.:-]{1,40}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/

// an apostrophe inside a word neither opens nor closes
const QUOTED = /(?<!\p{L})(["'`])((?:\\.|(?!\1(?!\p{L}))[^\\])*)\1(?!\p{L})|(?<!\p{L})(["'`])(?=[^\s:,}\])]).*$/gu

export function redactLine(line: string, who: Identity): string {
  // very long lines would stall the patterns; the cut word goes too, or half an address could slip through
  let out = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE).replace(/\S*$/, '')}[…]` : line
  // addresses keep the host only: paths and queries carry ids, names and keys
  out = out.replace(/\b([a-z][a-z0-9+.-]{1,20}):\/\/([^\s"'<>`]*)/gi, (_m, scheme: string, rest: string) => {
    if (scheme.toLowerCase() === 'file') return appCode(rest)
    const host = rest.split(/[/?#]/)[0]!.replace(/^.*@/, '')
    return `${scheme}://${host}${rest.length > host.length ? '/[…]' : ''}`
  })
  out = out.replace(/\?[^\s"'<>]*=[^\s"'<>]*/g, '?[…]')
  out = out.replace(/[^\s"'<>()[\]{},;:=\\/|?&#]+(?:@|%40)[^\s"'<>()[\]{},;:=\\/|?&#]+\.\p{L}{2,}/gu, '[email]')
  if (who.home.length > 1) out = out.replace(new RegExp(who.home.split(/[\\/]+/).map(escaped).join('[\\\\/]+'), 'gi'), '~')
  // a path runs to the end of the line or of its quotes, because folder and file names have spaces
  out = out.replace(/(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\(?=\w)|~[\\/]|(?<![\w.:\]/])\/(?=(?:Users|home|root|var|tmp|private|opt|mnt|media|srv|etc|usr|Volumes|Applications|Library)\/))[^\n"']*/g, appCode)
  for (const [pattern, to] of SECRETS) out = out.replace(pattern, (m: string, ...groups: unknown[]) => (UUID.test(m) ? m : to.replace(/\$(\d)/g, (_x, n) => String(groups[Number(n) - 1]))))
  // fields that hold what people write or who they are
  out = out.replace(/("(?:[\w.-]*(?:title|name)|text|content|query|subject|email|file|path)"\s*:\s*)"(?:\\.|[^"\\])*"/gi, '$1"[…]"')
  // other quoted text, consumed pair by pair so a kept one never shifts the next; an unclosed quote takes the rest of the line
  out = out.replace(QUOTED, (m: string, quote: string | undefined, inner: string | undefined, open: string | undefined, at: number, all: string) => {
    if (!quote) return `${open}[…]`
    const key = /^\s*:/.test(all.slice(at + m.length)) && /^[\w.-]{0,40}$/.test(inner!)
    return key || HARMLESS.test(inner!) ? m : `${quote}[…]${quote}`
  })
  // last, so that an address holding the user name is already gone
  for (const [value, to] of [[who.user, '[user]'], [who.host, '[host]']] as const) {
    if (value.length < 2) continue
    // short names only as whole words, or they would eat ordinary ones
    const pattern = value.length >= 4 ? escaped(value) : `(?<![\\p{L}\\p{N}])${escaped(value)}(?![\\p{L}\\p{N}])`
    out = out.replace(new RegExp(pattern, 'giu'), to)
  }
  return out
}

const HEADER = /^\d{4}-\d\d-\d\dT[\d:.]+Z (?:info|warn|error) \[/
/** a frame ends in a place in code; a message line that merely starts with "at" does not */
const FRAME = /^\s+at .*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\))\s*$/

/** Keeps log lines and stack frames. Anything else is the rest of a multi-line message, which could say anything. */
export function redactLog(lines: string[], who: Identity): string[] {
  const out: string[] = []
  for (const line of lines) {
    if (HEADER.test(line) || FRAME.test(line)) out.push(redactLine(line, who))
    else if (out.at(-1) !== '    […]') out.push('    […]')
  }
  return out
}
