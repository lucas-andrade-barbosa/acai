/** Finding the link that joins the call, wherever a calendar puts it. */

const MEETING: RegExp[] = [
  /^https:\/\/([\w-]+\.)?zoom(gov)?\.(us|com)\/(j|my|w|s)\//i,
  /^https:\/\/teams\.(microsoft\.(com|us)|live\.com|cloud\.microsoft)\/(l\/meetup-join|meet)\//i,
  /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i,
  /^https:\/\/([\w-]+\.)?webex\.com\/(meet|join|[\w-]+\/j\.php|wbxmjs)/i,
  /^https:\/\/whereby\.com\/./i,
  /^https:\/\/meet\.jit\.si\/./i,
  /^https:\/\/([\w-]+\.)?gotomeeting\.com\/join\//i,
  /^https:\/\/meet\.goto\.com\/./i,
  /^https:\/\/chime\.aws\/./i,
  /^https:\/\/app\.slack\.com\/huddle\//i,
  /^https:\/\/discord\.(gg|com\/invite)\//i,
]

export const unescapeHtml = (s: string): string => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e]!)

/**
 * Calendar descriptions may be HTML. Keeps the text and the addresses behind links. One pass over the text, not
 * patterns: descriptions come from outside, and unclosed tags must not be able to stall the app.
 */
export function htmlToText(input: string): string {
  const html = input.slice(0, 40_000)
  if (!/<[a-z!/]/i.test(html)) return html
  const lower = html.toLowerCase()
  let out = ''
  let link: { href: string; from: number } | null = null
  let i = 0
  while (i < html.length) {
    const open = html.indexOf('<', i)
    const close = open < 0 ? -1 : html.indexOf('>', open + 1)
    if (close < 0) { out += html.slice(i); break }
    const tag = html.slice(open + 1, close)
    out += html.slice(i, tag ? open : close + 1)
    i = close + 1
    const [, slash, name = ''] = /^(\/?)([a-z][a-z0-9]*)/i.exec(tag) ?? []
    const element = name.toLowerCase()
    if (!slash && (element === 'style' || element === 'script')) {
      // what is inside is not text
      const end = lower.indexOf(`</${element}`, i)
      if (end >= 0) i = end
    } else if (!slash && element === 'a') {
      const href = /\shref="([^"]+)"/i.exec(tag)?.[1]
      link = href ? { href, from: out.length } : null
    } else if (slash && element === 'a' && link) {
      if (!out.slice(link.from).includes(link.href)) out += ` ${link.href}`
      link = null
    } else if (element === 'br' || (slash && /^(p|div|li|tr|h\d)$/.test(element))) out += '\n'
  }
  return unescapeHtml(out).replace(/\n{3,}/g, '\n\n').trim()
}

/** Outlook wraps links in a scanning address; the real one is in its `url` parameter. */
function unwrap(url: string): string {
  if (!URL.canParse(url)) return url
  const u = new URL(url)
  return u.hostname.endsWith('.safelinks.protection.outlook.com') ? u.searchParams.get('url') ?? url : url
}

/** The first meeting address among the fields, given in order of trust. */
export function findJoinUrl(...fields: (string | null | undefined)[]): string | null {
  for (const field of fields) {
    if (!field) continue
    for (const raw of unescapeHtml(field).match(/https:\/\/[^\s<>"'()[\]{}|\\^`]+/gi) ?? []) {
      const url = unwrap(raw.replace(/[.,;:!?]+$/, ''))
      if (MEETING.some((p) => p.test(url))) return url
    }
  }
  return null
}
