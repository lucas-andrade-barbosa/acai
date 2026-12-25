/** A repeating meeting's note goes to the folders of the last one: it can be switched off, and undone from the notice. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { automationsContract } from '@shared/contracts/automations'
import { calendarContract, type Filed } from '@shared/contracts/calendar'
import { includeSchema } from '@shared/contracts/connectors'
import { automationsModule } from '@main/modules/automations'
import { FILING_GRACE } from '@main/modules/automations/service'
import { calendarModule } from '@main/modules/calendar'
import { setup, type World } from './connectors/harness'

const series = (uid: string, title: string, hour: number) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `SUMMARY:${title}`,
  `DTSTART:20260302T${hour}0000Z`, 'DURATION:PT30M', 'RRULE:FREQ=WEEKLY;COUNT=6', 'END:VEVENT'].join('\r\n')
const FEED = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', series('a', 'Semanal', 13), series('b', 'Comercial', 15), 'END:VCALENDAR'].join('\r\n')

let w: World
let now = Date.parse('2026-03-02T12:00:00Z')
beforeEach(async () => {
  now = Date.parse('2026-03-02T12:00:00Z')
  w = await setup([calendarModule({ now: () => now, http: async () => new Response(FEED) }), automationsModule({ gatherMs: 0 })])
  await calendar().addLink({ url: 'https://exemplo.com.br/agenda.ics' })
})
afterEach(() => w.dispose())

const calendar = () => w.t.client(calendarContract)
const automations = () => w.t.client(automationsContract)
const settle = async () => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 4)); await w.service.idle() } }
const later = async (ms = FILING_GRACE + 1000) => { w.clock.at += ms; w.service.pump(); await settle() }
const posts = () => w.server.seen.filter((r) => r.method === 'POST')
const folder = (name: string) => w.notes.saveFolder({ name }).id
const folders = (id: string) => w.notes.get(id).folderIds
const notices = () => w.t.sent.filter((s) => s.channel.includes('filed')).map((s) => s.payload as Filed)
const events = async () => (await calendar().upcoming({ days: 1 })).sort((a, b) => a.startsAt - b.startsAt)
const open = async (eventId: string) => (await calendar().openNote({ eventId })).noteId

/** The first week's notes, each filed by the person, and then it is the second week. */
async function firstWeek(...names: string[]) {
  const found = await events()
  const ids: string[] = []
  for (const [i, name] of names.entries()) {
    const id = folder(name)
    w.notes.addToFolder([await open(found[i]!.id)], id)
    ids.push(id)
  }
  now = Date.parse('2026-03-09T12:00:00Z')
  return ids
}
async function rule(folderId: string) {
  const { connectionId } = await w.api.connect({ provider: 'webhook', fields: { url: 'https://exemplo.com.br/hook', name: 'CRM', secret: 'whsec_c2VncmVkbw==' } })
  const { id } = await automations().save({ name: 'Para o CRM', trigger: { kind: 'folder', targetId: folderId }, destination: { connectionId, action: 'send', options: {}, include: includeSchema.parse({ summary: false, notes: false, people: false }) } })
  await automations().setEnabled({ id, enabled: true })
  return id
}

describe('filing a repeating meeting', () => {
  it('is on at first and says what it did', async () => {
    const [clients] = await firstWeek('Clientes')
    const next = await open((await events())[0]!.id)
    expect(folders(next)).toEqual([clients])
    expect(notices()).toEqual([{ noteId: next, title: 'Semanal', folders: [{ id: clients, name: 'Clientes' }] }])
  })

  it('does nothing when switched off', async () => {
    await firstWeek('Clientes')
    w.t.host.settings.set('calendar.fileSeries', false)
    const next = await open((await events())[0]!.id)
    expect([folders(next), notices()]).toEqual([[], []])
  })

  it('can be undone before anything is sent, and filing it by hand later sends it', async () => {
    const [clients] = await firstWeek('Clientes')
    await rule(clients!)
    const next = await open((await events())[0]!.id)
    await settle()
    // the send waits for the notice
    expect(posts()).toHaveLength(0)
    expect(await calendar().undoFiling({ noteId: next, folderIds: [clients!] })).toEqual({ removed: [clients], sent: [], shared: [] })
    await later()
    expect([folders(next), posts().length]).toEqual([[], 0])
    expect((await w.api.history({}))[0]).toMatchObject({ status: 'cancelled', errorCode: 'filing_undone' })
    w.notes.addToFolder([next], clients!)
    await settle()
    expect(posts()).toHaveLength(1)
  })

  it('sends after the notice has had its time when nothing is undone', async () => {
    const [clients] = await firstWeek('Clientes')
    await rule(clients!)
    await open((await events())[0]!.id)
    await settle()
    await later(FILING_GRACE / 2)
    expect(posts()).toHaveLength(0)
    await later()
    expect(posts()).toHaveLength(1)
  })

  it('says when a send had already left', async () => {
    const [clients] = await firstWeek('Clientes')
    await rule(clients!)
    const next = await open((await events())[0]!.id)
    await settle()
    await later()
    expect(await calendar().undoFiling({ noteId: next, folderIds: [clients!] })).toEqual({ removed: [clients], sent: ['Para o CRM'], shared: [] })
    expect(folders(next)).toEqual([])
  })

  it('leaves what the person did after it was filed', async () => {
    const [clients] = await firstWeek('Clientes')
    const next = await open((await events())[0]!.id)
    const mine = folder('Minha')
    w.notes.addToFolder([next], mine)
    w.notes.removeFromFolder([next], clients!)
    expect(await calendar().undoFiling({ noteId: next, folderIds: [clients!, mine] })).toEqual({ removed: [], sent: [], shared: [] })
    expect(folders(next)).toEqual([mine])
    // put back by the person, it is theirs
    w.notes.addToFolder([next], clients!)
    await calendar().undoFiling({ noteId: next, folderIds: [clients!] })
    expect(folders(next)).toEqual([mine, clients])
  })

  it('tells each of two notes filed at once, and undoes only the one asked', async () => {
    const [clients, sales] = await firstWeek('Clientes', 'Vendas')
    const found = await events()
    const [a, b] = await Promise.all([open(found[0]!.id), open(found[1]!.id)])
    expect(notices().slice(-2).map((n) => [n.noteId, n.folders.map((f) => f.id)])).toEqual([[a, [clients]], [b, [sales]]])
    await calendar().undoFiling({ noteId: a, folderIds: [clients!] })
    expect([folders(a), folders(b)]).toEqual([[], [sales]])
  })

  it('names the rule when its answer was lost, since it may have arrived', async () => {
    const [clients] = await firstWeek('Clientes')
    await rule(clients!)
    w.server.state.override = (r) => (r.method === 'POST' ? 'hang' : null)
    const next = await open((await events())[0]!.id)
    await settle()
    await later()
    expect(posts()).toHaveLength(1)
    expect((await w.api.history({}))[0]).toMatchObject({ status: 'queued' })
    expect((await calendar().undoFiling({ noteId: next, folderIds: [clients!] })).sent).toEqual(['Para o CRM'])
  })

  for (const what of ['deleted', 'moved to another folder'] as const) {
    it(`names a rule that was ${what} after it sent`, async () => {
      const [clients] = await firstWeek('Clientes')
      const id = await rule(clients!)
      const next = await open((await events())[0]!.id)
      await settle()
      await later()
      expect(posts()).toHaveLength(1)
      if (what === 'deleted') await automations().remove({ id })
      else {
        const [saved] = await automations().list()
        await automations().save({ id, name: saved!.name, trigger: { kind: 'folder', targetId: folder('Outra') }, destination: saved!.destination })
      }
      expect((await calendar().undoFiling({ noteId: next, folderIds: [clients!] })).sent).toEqual(['Para o CRM'])
    })
  }
})
