/**
 * The link that opens WhatsApp with a text ready. It names no number: the person chooses whom to send to, and sends.
 * Windows opens no address longer than 2081 characters, so a longer text is copied and only the title goes in the link.
 */
const LINK = 'https://wa.me/?text='
const LIMIT = 2000

export interface Ready {
  text: string; url: string
  /** how much of the text goes in the link */
  carries: 'all' | 'title' | 'nothing'
  /** what has to be pasted under what the link carries; null when the link carries all of it */
  copy: string | null
}

const link = (text: string): string => LINK + encodeURIComponent(text)
/** Measured as the address is opened, which encodes more than the text was, the apostrophe for one. */
const fits = (url: string): boolean => new URL(url).href.length <= LIMIT

export function whatsappLink(note: { title: string; date: string; body: string }): Ready {
  // half of a character, left where a text was cut, cannot be written in an address
  const title = note.title.toWellFormed(), rest = `${note.date}\n\n${note.body}`.toWellFormed()
  const text = `${title}\n${rest}`
  if (fits(link(text))) return { text, url: link(text), carries: 'all', copy: null }
  const head = link(`${title}\n`)
  return fits(head) ? { text, url: head, carries: 'title', copy: rest } : { text, url: LINK, carries: 'nothing', copy: text }
}
