/** Telling a calendar's address from any other text, and whose it is. */
export type CalendarService = 'google' | 'microsoft'

const HOSTS: Record<string, CalendarService> = { 'calendar.google.com': 'google', 'outlook.office365.com': 'microsoft', 'outlook.office.com': 'microsoft', 'outlook.live.com': 'microsoft' }

const parse = (text: string): URL | null => {
  const address = text.trim().replace(/^webcal:\/\//i, 'https://')
  return address.length <= 2000 && !/\s/.test(address) && URL.canParse(address) && /^https?:\/\//i.test(address) ? new URL(address) : null
}

/** Whose calendar a private address is, by its host. */
export const serviceOfAddress = (text: string): CalendarService | undefined => HOSTS[parse(text)?.hostname ?? '']

/** the code a site uses to show a calendar, or that page itself */
// the whole text, so that nothing else copied along with it passes for one
const EMBED = /^\s*(?:https:\/\/calendar\.google\.com\/calendar\/(?:u\/\d+\/)?embed(?:\?\S*)?|<iframe\b[^<>]*\bsrc=["']https:\/\/calendar\.google\.com\/calendar\/(?:u\/\d+\/)?embed[^"'<>]*["'][^<>]*>\s*<\/iframe>)\s*$/i

/**
 * `ics`: an address to subscribe to. `embed`: what shows a calendar on a site. `page`: another of a calendar's web pages.
 * null: something else, which is none of our business.
 */
export function addressKind(text: string): 'ics' | 'embed' | 'page' | null {
  if (text.length <= 4000 && EMBED.test(text)) return 'embed'
  const url = parse(text)
  if (!url) return null
  if (/\.ics$/i.test(url.pathname)) return 'ics'
  const service = HOSTS[url.hostname]
  if (service === 'google') return /^\/calendar\//.test(url.pathname) ? 'page' : null
  return service && /calendar/i.test(url.pathname) ? 'page' : null
}

/** Google's address for a calendar anyone may see: it only answers when the calendar is public. */
export const isPublicAddress = (text: string): boolean => serviceOfAddress(text) === 'google' && /\/public\//.test(text)
