import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { aroundContract } from '@shared/contracts/around'
import { markdownToDoc } from '@shared/doc'
import type { CalendarEvent } from '@shared/types'
import aiModule from '@main/modules/ai'
import aroundModule from '@main/modules/around'
import { notificationsModule } from '@main/modules/notifications/notifications'
import notesModule from '@main/modules/notes'
import peopleModule from '@main/modules/people'
import { SAMPLE } from '@main/modules/notes/sample'
import { defineModule } from '@main/core/module'
import { fakeAiServer } from './fakes/ai-server'
import { testHost } from './helpers'

const HOUR = 3_600_000
const attendee = (email: string, self = false) => ({ name: email.split('@')[0]!, email, self, organizer: false, response: 'accepted' })
const event = (id: string, emails: string[], more: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id, accountId: 'a', calendarId: 'c', title: 'Alinhamento', startsAt: Date.now() + HOUR, endsAt: Date.now() + 2 * HOUR, allDay: false, location: null, joinUrl: null,
  description: '', seriesId: null, status: 'confirmed', attendees: [attendee('eu@exemplo.com.br', true), ...emails.map((e) => attendee(e))], ...more,
})

let events: CalendarEvent[] = []
let isLocked = false
const others = defineModule({
  id: 'others',
  settings: { 'app.language': z.string().default('pt-BR') },
  setup(ctx) {
    ctx.provide('privacy' as never, { locked: () => isLocked, mask: () => null } as never)
    ctx.provide('calendar', { upcoming: (o: { from: number; to: number }) => events.filter((e) => e.startsAt < o.to && e.endsAt > o.from), event: (id: string) => events.find((e) => e.id === id) ?? null, current: () => null } as never)
  },
})
let t: ReturnType<typeof testHost>
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => { events = []; isLocked = false; t = testHost([notesModule, peopleModule, aiModule, aroundModule, others]); await t.host.start() })
afterEach(async () => { await t.dispose(); await server?.close(); server = null })

const api = () => t.client(aroundContract)
const notes = () => t.host.ctx('test').use('notes')
function meeting(title: string, emails: string[], o: { own?: string; said?: string[]; hidden?: string[]; redacted?: string[] } = {}) {
  const note = notes().create({ title })
  if (o.own) notes().update(note.id, { userDoc: markdownToDoc(o.own) })
  notes().setPeople(note.id, [{ name: 'Eu', email: 'eu@exemplo.com.br', isMe: true }, ...emails.map((email) => ({ name: email.split('@')[0]!, email }))])
  t.host.db.run(`UPDATE people SET is_me = 1 WHERE email = 'eu@exemplo.com.br'`)
  const put = (text: string, i: number, flag: 'hidden' | 'redacted' | null) => t.host.db.run(
    `INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text${flag ? `, ${flag}` : ''}) VALUES (:id, :noteId, 'system', 'Marina', :at, :at + 1000, :text${flag ? ', 1' : ''})`,
    { id: `${note.id}-${flag ?? 's'}${i}`, noteId: note.id, at: i * 10_000, text })
  o.said?.forEach((s, i) => put(s, i, null))
  o.hidden?.forEach((s, i) => put(s, i + 20, 'hidden'))
  o.redacted?.forEach((s, i) => put(s, i + 40, 'redacted'))
  return note.id
}
type Lists = Record<'agreed' | 'open' | 'unanswered', { text: string; refs: string[] }[]>
async function connect(answer: unknown) {
  server = await fakeAiServer(() => ({ text: JSON.stringify(answer) }))
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
  t.host.settings.set('ai.localWindow', 100_000)
}
const sent = (i = 0) => JSON.stringify(server!.seen[i]!.body)
const lists = (more: Partial<Lists>): Lists => ({ agreed: [], open: [], unanswered: [], ...more })

describe('preparing for a meeting', () => {
  it('uses the notes of the series and of meetings with exactly these people, and no others', async () => {
    meeting('Com os dois', ['marina@cliente.com.br', 'rui@cliente.com.br'], { own: 'piloto em março' })
    meeting('Conversa só com o Rui', ['rui@cliente.com.br'], { own: 'salário e desligamento' })
    meeting('Os dois e mais alguém', ['marina@cliente.com.br', 'rui@cliente.com.br', 'joao@outra.com.br'], { own: 'assunto de três' })
    meeting('Colega deles', ['bia@cliente.com.br'], { own: 'assunto alheio' })
    const inSeries = meeting('Semana passada', ['zeca@gmail.com'], { own: 'revisão do funil' })
    const trashed = meeting('Na lixeira', ['marina@cliente.com.br', 'rui@cliente.com.br'], { own: 'descartado' })
    notes().trash([trashed])
    meeting('Só ocultas', ['marina@cliente.com.br', 'rui@cliente.com.br'], { hidden: ['escondido'], redacted: ['apagado'] })
    const sample = meeting('Exemplo', ['marina@cliente.com.br', 'rui@cliente.com.br'], { own: 'nota de exemplo' })
    t.host.db.run(`UPDATE notes SET source = :source, meta = '{"sample":1}' WHERE id = :id`, { source: SAMPLE.source, id: sample })
    t.host.db.run(`INSERT INTO events (id, series_id, account_id, calendar_id, title, starts_at, ends_at) VALUES ('before', 'weekly', 'a', 'c', 'Antes', 0, 1)`)
    notes().update(inSeries, { eventId: 'before' })
    events = [event('e', ['marina@cliente.com.br', 'rui@cliente.com.br'], { seriesId: 'weekly' })]
    await connect(lists({}))
    const state = await api().prepare({ eventId: 'e' })
    for (const used of ['piloto em março', 'revisão do funil']) expect(sent()).toContain(used)
    for (const left of ['salário', 'assunto de três', 'assunto alheio', 'descartado', 'escondido', 'apagado', 'nota de exemplo']) expect(sent()).not.toContain(left)
    expect(state.used.map((n) => n.title).sort()).toEqual(['Com os dois', 'Semana passada'])
  })

  it('says who is coming from the invitation, the People page and earlier notes, and asks the AI nothing', async () => {
    const M = 'marina@cliente.com.br', R = 'rui@cliente.com.br'
    const olds = ['Um', 'Dois', 'Três', 'Quatro'].map((title) => meeting(title, [M], { own: 'assunto reservado' }))
    olds.forEach((id, i) => t.host.db.run('UPDATE notes SET started_at = :at WHERE id = :id', { id, at: (i + 1) * HOUR }))
    notes().trash([meeting('Na lixeira', [M, 'zeca@fora.com.br'])])
    const later = meeting('Depois', [M]); t.host.db.run('UPDATE notes SET started_at = :at WHERE id = :id', { id: later, at: Date.now() + 50 * HOUR })
    const sample = meeting('Exemplo', [R]); t.host.db.run(`UPDATE notes SET source = :source, meta = '{"sample":1}' WHERE id = :id`, { source: SAMPLE.source, id: sample })
    const people = t.host.ctx('test').use('people'), marina = people.find('marina')[0]!
    t.host.db.run(`UPDATE people SET name = 'Marina Alves', job_title = 'Diretora', about = 'Prefere falar de manhã' WHERE id = :id`, { id: marina.id })
    t.host.db.run('INSERT INTO people_emails (email, person_id) VALUES (:e, :id)', { e: 'marina@antigo.com.br', id: marina.id })
    events = [event('e', [], { attendees: [
      attendee('eu@exemplo.com.br', true), { ...attendee(R), response: 'declined' },
      { name: 'Marina\u202e  A.', email: 'Marina@antigo.com.br', self: false, organizer: true, response: 'needsAction' }, attendee(M),
      { name: 'zeca@fora.com.br', email: 'zeca@fora.com.br', self: false, organizer: false, response: 'tentative' },
      { ...attendee('outlook@fora.com.br'), response: 'needs-action' }, { ...attendee('lista@fora.com.br'), response: null }, { ...attendee('outra@fora.com.br'), response: 'delegated' },
    ] })]
    await connect(lists({}))
    const { coming, used } = await api().brief({ eventId: 'e' })
    expect(coming.map((c) => [c.name, c.organizer, c.response, c.notes])).toEqual([['Marina A.', true, 'waiting', 4], ['zeca@fora.com.br', false, 'tentative', 0], ['outlook', false, 'waiting', 0], ['lista', false, null, 0], ['outra', false, null, 0], ['rui', false, 'declined', 0]])
    expect(coming[0]!.person).toMatchObject({ id: marina.id, name: 'Marina Alves', jobTitle: 'Diretora', about: 'Prefere falar de manhã' })
    expect(coming[0]!.latest.map((n) => n.title)).toEqual(['Quatro', 'Três', 'Dois'])
    // only in the trash: not on the People page either
    expect(coming[1]!.person).toBeNull()
    // naming a note here does not give it to the brief
    expect(used).toEqual([])
    await api().prepare({ eventId: 'e' })
    expect(server!.seen).toEqual([])
  })

  it('takes a note added by hand, lists what it used, and lets each be taken out', async () => {
    const both = meeting('Com os dois', ['marina@cliente.com.br', 'rui@cliente.com.br'], { own: 'piloto' })
    const alone = meeting('Só com o Rui', ['rui@cliente.com.br'], { own: 'assunto reservado' })
    events = [event('e', ['marina@cliente.com.br', 'rui@cliente.com.br'])]
    await api().prepare({ eventId: 'e' })
    expect((await api().candidates({ eventId: 'e', query: '' })).map((n) => n.noteId)).toEqual([alone])
    await api().setNote({ eventId: 'e', noteId: alone, use: true })
    expect((await api().brief({ eventId: 'e' })).brief).toBeNull()
    const added = await api().prepare({ eventId: 'e' })
    expect(added.used.map((n) => [n.noteId, n.byHand])).toEqual([[alone, true], [both, false]])
    await api().setNote({ eventId: 'e', noteId: both, use: false })
    expect((await api().brief({ eventId: 'e' })).used.map((n) => n.noteId)).toEqual([alone])
  })

  it('drops a brief when someone new is invited to the meeting', async () => {
    meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' })
    events = [event('e', ['marina@cliente.com.br'])]
    expect((await api().prepare({ eventId: 'e' })).brief).not.toBeNull()
    events = [event('e', ['marina@cliente.com.br', 'nova@outra.com.br'])]
    expect(await api().brief({ eventId: 'e' })).toMatchObject({ brief: null, used: [] })
  })

  it('keeps only what names a line, with its source, and drops it all when that line is redacted', async () => {
    const id = meeting('Com Marina', ['marina@cliente.com.br'], { said: ['O piloto começa em março.'] })
    events = [event('e', ['marina@cliente.com.br'])]
    await connect(lists({ agreed: [{ text: 'Piloto em março', refs: ['1.1'] }, { text: 'Inventado', refs: ['9.9'] }], open: [{ text: 'Sem fonte', refs: [] }] }))
    const { brief } = await api().prepare({ eventId: 'e' })
    expect(brief!.agreed).toEqual([{ text: 'Piloto em março', sources: [expect.objectContaining({ noteId: id, title: 'Com Marina', href: expect.stringContaining(`/note/${id}`) })] }])
    expect(brief!.open).toEqual([])
    expect((await api().brief({ eventId: 'e' })).brief).not.toBeNull()
    t.host.db.run('UPDATE segments SET redacted = 1 WHERE note_id = :id', { id })
    expect((await api().brief({ eventId: 'e' })).brief).toBeNull()
    expect(t.host.db.all('SELECT 1 FROM around_briefs')).toEqual([])
  })

  it('gives the room short notes leave to the long ones, and says when something was left out', async () => {
    const long = Array.from({ length: 60 }, (_, i) => `fala ${i} ${'sobre o piloto na escola '.repeat(8)}`)
    meeting('Curta', ['marina@cliente.com.br'], { own: 'combinado o preço' })
    meeting('Longa', ['marina@cliente.com.br'], { said: long })
    events = [event('e1', ['marina@cliente.com.br'])]
    await connect(lists({})); t.host.settings.set('ai.localWindow', 12_000)
    expect((await api().prepare({ eventId: 'e1' })).brief).toMatchObject({ partial: false })
    expect(sent()).toContain('fala 59')
    t.host.settings.set('ai.localWindow', 5000)
    expect((await api().prepare({ eventId: 'e1' })).brief).toMatchObject({ partial: true })
    expect(sent(1)).toContain('combinado o preço')
    expect(sent(1)).not.toContain('fala 59')
  })

  it('forgets a brief when its note is deleted for good', async () => {
    const id = meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' })
    events = [event('e', ['marina@cliente.com.br'])]
    await api().prepare({ eventId: 'e' })
    notes().trash([id])
    t.host.db.run('DELETE FROM notes WHERE id = :id', { id })
    expect(t.host.db.all('SELECT 1 FROM around_briefs')).toEqual([])
  })

  it('says there are no notes, and asks the AI nothing', async () => {
    events = [event('e', ['nova@cliente.com.br'])]
    await connect(lists({}))
    expect(await api().prepare({ eventId: 'e' })).toMatchObject({ used: [], brief: null })
    expect(server!.seen).toHaveLength(0)
  })

  it('prepares the day by itself only once turned on, and only for the service agreed to', async () => {
    meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' })
    events = [event('e', ['marina@cliente.com.br'], { startsAt: Date.now() + 1000 })]
    const synced = () => t.host.ctx('test').bus.emit('calendar.synced', { accountId: 'a' })
    const written = () => t.host.db.all('SELECT 1 FROM around_briefs').length
    synced()
    expect((await api().status()).auto).toEqual({ briefs: false, followUps: false })
    expect(written()).toBe(0)
    await expect(api().setAuto({ kind: 'briefs', on: true, consent: 'other' })).rejects.toMatchObject({ code: 'around_provider_changed' })
    await api().setAuto({ kind: 'briefs', on: true, consent: 'fake' })
    await vi.waitFor(() => expect(written()).toBe(1))
    // another service has not been agreed to
    t.host.settings.set('ai.urls', { custom: 'http://127.0.0.1:1/v1' })
    t.host.settings.set('ai.smart', 'custom/big')
    expect((await api().status()).auto.briefs).toBe(false)
  })
})

describe('by itself', () => {
  const soon = (id: string, minutes: number) => event(id, ['marina@cliente.com.br'], { startsAt: Date.now() + minutes * 60_000 })
  const synced = () => t.host.ctx('test').bus.emit('calendar.synced', { accountId: 'a' })
  const written = () => t.host.db.all<{ event_id: string }>('SELECT event_id FROM around_briefs ORDER BY event_id').map((r) => r.event_id)
  const agreed = async () => (await api().status()).consent!
  async function slow(ms: number) {
    server = await fakeAiServer(() => ({ text: JSON.stringify(lists({})), slowMs: ms }))
    t.host.settings.set('ai.urls', { custom: server.url })
    t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
    t.host.settings.set('ai.localWindow', 100_000)
  }
  beforeEach(() => { meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' }) })

  it('holds to the server agreed to, which it names, not only to the service', async () => {
    await slow(1)
    expect((await api().status()).server).toContain(` · big (${server!.url})`)
    await api().setAuto({ kind: 'followUps', on: true, consent: await agreed() })
    expect((await api().status()).auto.followUps).toBe(true)
    t.host.settings.set('ai.urls', { custom: 'http://192.168.0.9:8000/v1' })
    expect((await api().status()).auto.followUps).toBe(false)
    t.host.settings.set('ai.urls', { custom: server!.url })
    t.host.settings.set('ai.smart', 'custom/other')
    expect((await api().status()).auto.followUps).toBe(false)
  })

  it.each([['at noon', 12], ['with midnight before the next meeting', 23]])('writes one at a time, and only shortly before the meeting, %s', async (_name, hour) => {
    // the clock goes on from the next ten to one, or ten to midnight: never back, or the note made above would be of after the meeting
    const real = Date.now.bind(Date), ahead = new Date().setHours(hour, 50, 0, 0) - real(), shift = ahead < 0 ? ahead + 24 * HOUR : ahead, clock = vi.spyOn(Date, 'now').mockImplementation(() => real() + shift)
    onTestFinished(() => clock.mockRestore())
    await slow(150)
    events = [soon('a', 10), soon('b', 20), soon('later', 180)]
    await api().setAuto({ kind: 'briefs', on: true, consent: await agreed() })
    synced()
    // the second is asked for only once the first is written
    await vi.waitFor(() => expect(server!.seen).toHaveLength(2), { timeout: 8000, interval: 5 })
    expect(written()).toContain('a')
    await vi.waitFor(() => expect(written()).toEqual(['a', 'b']), { timeout: 8000 })
    expect(server!.seen).toHaveLength(2)
  })

  it.each([
    ['turned off', async () => { await api().setAuto({ kind: 'briefs', on: false, consent: '' }) }],
    ['the app locks', () => { isLocked = true; t.host.ctx('test').bus.emit('privacy.lockChanged', { locked: true }) }],
  ])('stops at once what it was writing when %s', async (_name, stop) => {
    await slow(3000)
    events = [soon('a', 10), soon('b', 20)]
    await api().setAuto({ kind: 'briefs', on: true, consent: await agreed() })
    await vi.waitFor(() => expect(server!.seen).toHaveLength(1))
    await stop()
    const around = t.host.ctx('test').use('around' as never) as { busy(): boolean }
    await vi.waitFor(() => expect(around.busy()).toBe(false), { timeout: 1000 })
    expect(server!.seen).toHaveLength(1)
    expect(written()).toEqual([])
  })

  it('gives up on a meeting after a few tries', async () => {
    server = await fakeAiServer(() => ({ status: 400, message: 'no' }))
    t.host.settings.set('ai.urls', { custom: server.url })
    t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
    events = [soon('a', 10)]
    await api().setAuto({ kind: 'briefs', on: true, consent: await agreed() })
    const around = t.host.ctx('test').use('around' as never) as { busy(): boolean }
    for (let i = 0; i < 6; i++) {
      await vi.waitFor(() => expect(around.busy()).toBe(false))
      t.host.db.run('UPDATE around_tries SET at = 0')
      synced()
    }
    await vi.waitFor(() => expect(around.busy()).toBe(false))
    expect(t.host.db.get<{ tries: number }>('SELECT tries FROM around_tries')!.tries).toBe(3)
  })
})

describe('stopped half way', () => {
  async function slow() {
    server = await fakeAiServer(() => ({ text: JSON.stringify(lists({})), slowMs: 3000 }))
    t.host.settings.set('ai.urls', { custom: server.url })
    t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
    t.host.settings.set('ai.localWindow', 100_000)
  }

  it('is no error to take a note out while the brief is being written', async () => {
    const id = meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' })
    events = [event('e', ['marina@cliente.com.br'])]
    await slow()
    const writing = api().prepare({ eventId: 'e' })
    await vi.waitFor(() => expect(server!.seen).toHaveLength(1))
    await api().setNote({ eventId: 'e', noteId: id, use: false })
    await expect(writing).resolves.toMatchObject({ brief: null, used: [] })
  })

  it('keeps a follow-up it was writing by itself for the next start when the app closes', async () => {
    const id = meeting('Kickoff', ['marina@cliente.com.br'], { said: ['Eu mando a proposta na sexta.'] })
    await slow()
    await api().setAuto({ kind: 'followUps', on: true, consent: (await api().status()).consent! })
    t.host.ctx('test').bus.emit('note.enhanced', { id })
    await vi.waitFor(() => expect(server!.seen).toHaveLength(1))
    await aroundModule.stop!()
    expect(t.host.db.all('SELECT note_id FROM around_owed')).toEqual([{ note_id: id }])
  })
})

describe('the follow-up message', () => {
  const finished = (emails: string[], more: Parameters<typeof meeting>[2] = { said: ['Eu mando a proposta na sexta.'] }) => meeting('Kickoff', emails, more)
  const stored = () => t.host.db.all('SELECT 1 FROM around_followups').length

  it('is offered only for a meeting with people from outside, and written only when asked', async () => {
    const inside = finished(['ana@exemplo.com.br'])
    const outside = finished(['marina@cliente.com.br'])
    expect((await api().followUp({ noteId: inside })).eligible).toBe(false)
    await expect(api().writeFollowUp({ noteId: inside })).rejects.toMatchObject({ code: 'not_eligible' })
    expect(await api().followUp({ noteId: outside })).toMatchObject({ eligible: true, followUp: null })
    t.host.ctx('test').bus.emit('note.enhanced', { id: outside })
    expect(stored()).toBe(0)
  })

  it('leaves out hidden and redacted lines, and links the person did not write', async () => {
    const id = finished(['marina@cliente.com.br'], { said: ['Proposta na sexta.'], hidden: ['escondido'], redacted: ['apagado'] })
    await connect({ subject: 'Obrigado', body: 'Veja [aqui](https://example.com/x).' })
    const { followUp } = await api().writeFollowUp({ noteId: id })
    expect(sent()).toContain('Proposta na sexta.')
    expect(sent()).not.toMatch(/escondido|apagado/)
    expect(followUp!.body).not.toContain('https://example.com/x')
  })

  it('keeps what the person edited, marked when the note changes; an untouched one goes', async () => {
    const id = finished(['marina@cliente.com.br'])
    await api().writeFollowUp({ noteId: id })
    t.host.db.run('UPDATE segments SET redacted = 1 WHERE note_id = :id', { id })
    notes().update(id, { userDoc: markdownToDoc('outra coisa') })
    expect((await api().followUp({ noteId: id })).followUp).toBeNull()
    await api().writeFollowUp({ noteId: id })
    await api().saveFollowUp({ noteId: id, subject: 'Meu assunto', body: 'Meu texto' })
    notes().update(id, { userDoc: markdownToDoc('mudou') })
    expect((await api().followUp({ noteId: id })).followUp).toMatchObject({ body: 'Meu texto', edited: true, outdated: true })
    notes().trash([id])
    expect((await api().followUp({ noteId: id })).followUp).toBeNull()
  })

  it('goes the moment a line it was made from is redacted, without being opened', async () => {
    const id = finished(['marina@cliente.com.br'])
    await api().writeFollowUp({ noteId: id })
    t.host.db.run('UPDATE segments SET redacted = 1 WHERE note_id = :id', { id })
    t.host.ctx('test').bus.emit('note.updated', { id, fields: ['transcript'] })
    expect(stored()).toBe(0)
  })

  it('says when the note did not fit whole, also after it is edited', async () => {
    const id = meeting('Piloto', ['marina@cliente.com.br'], { said: Array.from({ length: 60 }, (_, i) => `fala ${i} ${'sobre o piloto na escola '.repeat(8)}`) })
    await connect({ subject: 'Piloto', body: 'Obrigado.' }); t.host.settings.set('ai.localWindow', 5000)
    expect((await api().writeFollowUp({ noteId: id })).followUp).toMatchObject({ partial: true })
    await api().saveFollowUp({ noteId: id, subject: 'Piloto', body: 'Obrigado, Marina.' })
    expect((await api().followUp({ noteId: id })).followUp).toMatchObject({ partial: true, edited: true })
    t.host.settings.set('ai.localWindow', 100_000)
    expect((await api().writeFollowUp({ noteId: id })).followUp).toMatchObject({ partial: false })
  })

  it('is written when the notes are, once turned on', async () => {
    const id = finished(['marina@cliente.com.br'])
    await api().setAuto({ kind: 'followUps', on: true, consent: 'fake' })
    t.host.ctx('test').bus.emit('note.enhanced', { id })
    await vi.waitFor(() => expect(stored()).toBe(1))
  })
})

describe('the reminder', () => {
  it('offers to prepare only when there are notes, and opens the page', async () => {
    meeting('Com Marina', ['marina@cliente.com.br'], { own: 'piloto' })
    events = [event('known', ['marina@cliente.com.br']), event('new', ['nova@outra.com.br'])]
    const shown: { actions: { label: string; run: () => void }[] }[] = []
    const show = vi.fn()
    const desktop = defineModule({ id: 'desk', setup(ctx) { ctx.provide('desktop', { show, openEvent: () => null, record: async () => {} } as never) } })
    const own = testHost([notesModule, aiModule, aroundModule, others, desktop,
      notificationsModule(() => ({ show: (n) => { shown.push(n); return true }, openUrl: () => {}, screenLocked: () => false, inFront: () => false, locale: () => 'pt-BR', now: () => events[0]!.startsAt - 60_000 }))])
    const ctx = own.host.ctx('test'), mine = ctx.use('notes')
    const note = mine.create({ title: 'Com Marina' })
    mine.update(note.id, { userDoc: markdownToDoc('piloto') })
    mine.setPeople(note.id, [{ name: 'Marina', email: 'marina@cliente.com.br' }])
    events = events.map((e) => ({ ...e, joinUrl: 'https://meet.example.com/x' }))
    await own.host.start()
    ctx.bus.emit('calendar.synced', { accountId: 'a' })
    await vi.waitFor(() => expect(shown).toHaveLength(2))
    expect(shown.map((n) => n.actions.map((a) => a.label).includes('Preparar'))).toEqual([true, false])
    shown[0]!.actions.at(-1)!.run()
    await vi.waitFor(() => expect(show).toHaveBeenCalledWith('/prepare/known'))
    await own.dispose()
  })
})
