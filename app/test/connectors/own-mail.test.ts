/** A note as a message in the person's own mail: what it holds, and the address that opens it. Nothing is sent by the app. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markdownToDoc } from '@shared/doc'
import { compose, guessMail, MAILS, type Mail } from '../../src/renderer/src/modules/connectors/compose'
import { setup, type World } from './harness'

describe('what the message holds', () => {
  let w: World
  beforeEach(async () => { w = await setup() })
  afterEach(() => w.dispose())

  it('is the summary as bare text, addressed to the others in the meeting', async () => {
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('- **Fechar** em março'), userDoc: markdownToDoc('rascunho meu') })
    const found = await w.api.mailText({ noteId: w.noteId })
    expect(found).toMatchObject({ title: 'Kickoff Aurora', from: 'summary', to: ['marina@cliente.com.br'] })
    expect(found.body).toBe('- Fechar em março')
    expect(w.server.seen).toEqual([])
  })

  it('is the person’s notes while there is no summary, and nothing of a note in the trash', async () => {
    w.notes.update(w.noteId, { aiDoc: null })
    expect(await w.api.mailText({ noteId: w.noteId })).toMatchObject({ from: 'notes', body: 'Cliente prefere quinta.' })
    w.t.host.db.run('UPDATE notes SET trashed_at = 1 WHERE id = :id', { id: w.noteId })
    await expect(w.api.mailText({ noteId: w.noteId })).rejects.toMatchObject({ code: 'note_trashed' })
  })
})

describe('the address', () => {
  const letter = { to: ['ana@exemplo.com.br', 'p&d@exemplo.com.br'], subject: 'Kickoff & prazo? 100%', text: "Preço: 10% a mais?\n#1 sim & não + d'água" }
  /** what the mail reads back from the address */
  const read = (mail: Mail, url: string) => {
    const u = new URL(url), p = u.searchParams
    return mail === 'program'
      ? { at: u.protocol, to: u.pathname.split(',').map(decodeURIComponent), subject: p.get('subject'), text: p.get('body') }
      : { at: u.origin + u.pathname, to: p.get('to')?.split(/[,;]/), subject: p.get(mail === 'gmail' ? 'su' : 'subject'), text: p.get('body') }
  }

  it.each([
    ['gmail', 'https://mail.google.com/mail/'], ['outlook', 'https://outlook.office.com/mail/deeplink/compose'],
    ['outlookHome', 'https://outlook.live.com/mail/0/deeplink/compose'], ['program', 'mailto:'],
  ] as const)('gives %s exactly the addresses, the subject and the text', (mail, at) => {
    const made = compose(mail, letter)
    const text = mail === 'program' ? letter.text.replace('\n', '\r\n') : letter.text
    expect(made).toMatchObject({ carries: 'all', copy: null })
    expect(read(mail, made.url)).toEqual({ at, to: letter.to, subject: letter.subject, text })
    expect(made.url).not.toMatch(/\+|\s/)
  })

  it('lets nothing written in the note add to the message', () => {
    for (const mail of MAILS) {
      const { url } = compose(mail, { to: ['a?bcc=x@exemplo.com.br'], subject: 'Oi\r\nBcc: x@exemplo.com.br', text: '&bcc=x@exemplo.com.br' })
      expect(new URL(url).searchParams.has('bcc')).toBe(false)
      expect(read(mail, url).subject).toBe('Oi Bcc: x@exemplo.com.br')
    }
  })

  it('leaves a long text out, to be pasted, and stays short enough to open', () => {
    for (const mail of MAILS) {
      // the apostrophe is written longer when the address is opened
      const text = "d'água ação ".repeat(120)
      const made = compose(mail, { ...letter, text })
      expect(made).toMatchObject({ carries: 'head', copy: text })
      expect(new URL(made.url).href.length).toBeLessThanOrEqual(2000)
      expect(read(mail, made.url)).toMatchObject({ to: letter.to, subject: letter.subject, text: null })
    }
  })

  it('copies all of it when not even the addresses fit', () => {
    const to = Array.from({ length: 120 }, (_, i) => `pessoa${i}@exemplo.com.br`)
    const made = compose('gmail', { ...letter, to })
    expect(made).toEqual({ url: 'https://mail.google.com/mail/?view=cm&fs=1', carries: 'nothing', copy: `${to.join(', ')}\n\n${letter.subject}\n\n${letter.text}` })
    expect(compose('program', { ...letter, to }).url).toBe('mailto:')
  })

  it('works with nobody to address and with half of a character', () => {
    expect(compose('program', { to: [], subject: 'Oi', text: '' }).url).toBe('mailto:?subject=Oi')
    expect(() => compose('gmail', { to: [], subject: 'corte \ud83d', text: '\ud83d' })).not.toThrow()
  })
})

it('guesses the mail by the calendars connected', () => {
  expect(guessMail([])).toBe('gmail')
  expect(guessMail([{ kind: 'link', name: 'x' }, { kind: 'google', name: 'ana@exemplo.com.br' }])).toBe('gmail')
  expect(guessMail([{ kind: 'microsoft', name: 'ana@exemplo.com.br' }])).toBe('outlook')
  expect(guessMail([{ kind: 'microsoft', name: 'ana@hotmail.com' }])).toBe('outlookHome')
})
