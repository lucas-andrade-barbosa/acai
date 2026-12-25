/** Taking a summary to WhatsApp: what goes, and the link that carries it. Nothing is sent by the app. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { markdownToDoc } from '@shared/doc'
import { whatsappLink } from '../../src/renderer/src/modules/connectors/wa'
import { exportNote } from '@main/modules/connectors/note'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const text = () => w.api.whatsappText({ noteId: w.noteId })

describe('what goes', () => {
  it('is the summary as bare text, without the people or the own notes', async () => {
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('## Decisões\n\n- **Fechar** em março'), userDoc: markdownToDoc('rascunho meu') })
    const found = await text()
    expect(found.from).toBe('summary')
    expect(found.body).toContain('Fechar em março')
    expect(found.body).not.toMatch(/[*#]|rascunho|marina@/)
  })

  it('is the person’s notes while there is no summary, and nothing when there is neither', async () => {
    w.notes.update(w.noteId, { aiDoc: null, userDoc: markdownToDoc('Cliente prefere quinta.') })
    expect(await text()).toMatchObject({ from: 'notes', body: 'Cliente prefere quinta.' })
    w.notes.update(w.noteId, { userDoc: markdownToDoc('') })
    expect(await text()).toMatchObject({ from: null, body: '' })
    expect(w.server.seen).toEqual([])
  })
})

describe('what stays on this computer', () => {
  const secret = markdownToDoc('![contrato-joao.png](acai-file://abc/contrato-joao.png)\n\nVer a [planilha](file:///C:/Users/joao/precos.xlsx) e o [site](https://exemplo.com).')

  it('sends no picture name, no file address and no mark of Markdown', async () => {
    w.notes.update(w.noteId, { aiDoc: null, userDoc: secret })
    expect(JSON.stringify(secret)).toContain('"type":"image"')
    const { body } = await text()
    expect(body).toBe('(imagem)\n\nVer a planilha e o site (https://exemplo.com).')
  })

  it('keeps what is struck through visibly struck, as WhatsApp writes it', async () => {
    w.notes.update(w.noteId, { aiDoc: markdownToDoc('De ~~R$ 10 mil~~ para **R$ 8 mil**, ~~sem **desconto** ~~hoje.') })
    expect((await text()).body).toBe('De ~R$ 10 mil~ para R$ 8 mil, ~sem desconto~ hoje.')
  })

  it('gives no text of a note in the trash', async () => {
    w.t.host.db.run('UPDATE notes SET trashed_at = 1 WHERE id = :id', { id: w.noteId })
    await expect(text()).rejects.toMatchObject({ code: 'note_trashed' })
  })

  it('leaves them out of what goes to the other services too', () => {
    w.notes.update(w.noteId, { aiDoc: secret, userDoc: secret })
    const sent = JSON.stringify(exportNote({ ...w.t.host, use: () => w.notes } as never, w.noteId, { summary: true, notes: true, transcript: false, people: false }))
    expect(sent).toContain('planilha')
    expect(sent).not.toMatch(/acai-file|file:|contrato|precos|!\[/)
  })
})

describe('the link', () => {
  const note = { title: 'Kickoff & prazo', date: '10 de março', body: 'Preço: 10% a mais?\n#1 sim' }

  it('carries exactly the text shown, and names no number', () => {
    const made = whatsappLink(note)
    const url = new URL(made.url)
    expect([url.origin, url.pathname, made.copy]).toEqual(['https://wa.me', '/', null])
    expect(url.searchParams.get('text')).toBe(made.text)
    expect(made.text).toBe('Kickoff & prazo\n10 de março\n\nPreço: 10% a mais?\n#1 sim')
  })

  it('carries only the title when the whole would be too long to open, and the rest is copied', () => {
    const made = whatsappLink({ ...note, body: 'ação '.repeat(300) })
    expect(made.url.length).toBeLessThanOrEqual(2000)
    expect(new URL(made.url).searchParams.get('text')! + made.copy).toBe(made.text)
  })

  it('stays short enough even with a title that long, and says that nothing goes in it', () => {
    const made = whatsappLink({ ...note, title: 'á'.repeat(500) })
    expect([made.url, made.copy, made.carries]).toEqual(['https://wa.me/?text=', made.text, 'nothing'])
  })

  it('measures the address as it is opened', () => {
    const made = whatsappLink({ ...note, body: "d'água ".repeat(130) })
    expect([made.carries, new URL(made.url).href.length <= 2000]).toEqual(['title', true])
  })

  it('does not fail on half of a character', () => {
    expect(() => whatsappLink({ ...note, body: 'corte \ud83d' })).not.toThrow()
  })
})
