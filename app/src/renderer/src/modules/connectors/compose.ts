/**
 * The address that opens a message ready in the person's own mail, for them to review and send there. Nothing is sent from here.
 *
 * Only `mailto:` is a standard (RFC 6068). Google does not document Gmail's compose address, and Microsoft does not document
 * Outlook's: both are widely used, and either may stop filling the message in one day. `mailto:` is the way out, and stays offered.
 * Windows opens no address longer than 2081 characters, so a longer text is copied, to be pasted in the message.
 */
const LIMIT = 2000

export const MAILS = ['gmail', 'outlook', 'outlookHome', 'program'] as const
export type Mail = typeof MAILS[number]
export interface Letter { to: string[]; subject: string; text: string }
export interface Composed {
  url: string
  /** `head`: the addresses and the subject go, and the text is copied; `nothing`: not even those fit, and all of it is copied */
  carries: 'all' | 'head' | 'nothing'
  /** what has to be pasted; null when the address carries all of it */
  copy: string | null
}

const query = (base: string, params: Record<string, string>): string => {
  // spaces as %20: Outlook shows a `+` as it is after a sign-in
  const filled = Object.entries(params).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')
  return filled ? `${base}${base.includes('?') ? '&' : '?'}${filled}` : base
}

const link: Record<Mail, (letter: Letter) => string> = {
  gmail: ({ to, subject, text }) => query('https://mail.google.com/mail/?view=cm&fs=1', { to: to.join(','), su: subject, body: text }),
  outlook: ({ to, subject, text }) => query('https://outlook.office.com/mail/deeplink/compose', { to: to.join(';'), subject, body: text }),
  outlookHome: ({ to, subject, text }) => query('https://outlook.live.com/mail/0/deeplink/compose', { to: to.join(';'), subject, body: text }),
  // a line ends in CR LF, and what an address may hold besides letters, such as `&` or `?`, would end it
  program: ({ to, subject, text }) => query(`mailto:${to.map((a) => encodeURIComponent(a).replace('%40', '@')).join(',')}`, { subject, body: text.replace(/\r?\n/g, '\r\n') }),
}

/** Measured as the address is opened, which encodes more than the text was, the apostrophe for one. */
const fits = (url: string): boolean => new URL(url).href.length <= LIMIT

export function compose(mail: Mail, letter: Letter): Composed {
  // half of a character, left where a text was cut, cannot be written in an address; a subject is one line
  const subject = letter.subject.toWellFormed().replace(/\s+/g, ' ').trim(), text = letter.text.toWellFormed()
  const all = link[mail]({ to: letter.to, subject, text })
  if (fits(all)) return { url: all, carries: 'all', copy: null }
  const head = link[mail]({ to: letter.to, subject, text: '' })
  if (fits(head)) return { url: head, carries: 'head', copy: text }
  return { url: link[mail]({ to: [], subject: '', text: '' }), carries: 'nothing', copy: [letter.to.join(', '), subject, text].filter(Boolean).join('\n\n') }
}

/** Where the person's mail most likely is, by the calendars connected; Gmail when nothing tells. */
export function guessMail(accounts: { kind: string; name: string }[]): Mail {
  const account = accounts.find((a) => a.kind === 'google' || a.kind === 'microsoft')
  if (account?.kind !== 'microsoft') return 'gmail'
  return /@(outlook|hotmail|live|msn)\.[a-z.]+$/i.test(account.name) ? 'outlookHome' : 'outlook'
}
