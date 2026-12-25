import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { enhanceContract, USUAL_TEMPLATE, type TemplateRule } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import { strings } from '@app/modules/enhance/strings'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import enhanceModule from '@main/modules/enhance'
import { titleHas } from '@main/modules/enhance/rules'
import notesModule from '@main/modules/notes'
import { testHost } from './helpers'

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
let t: ReturnType<typeof testHost>
let own: string[] = []
const calendar = defineModule({ id: 'calendar', setup: (ctx) => ctx.provide('calendar', { ownAddresses: () => new Set(own) } as never) })
beforeEach(async () => { own = []; t = testHost([notesModule, aiModule, calendar, enhanceModule, language]); await t.host.start(); t.host.settings.set('enhance.title', false); t.host.settings.set('enhance.template', 'acai-ideas') })
afterEach(async () => { await t.dispose() })

const api = () => t.client(enhanceContract)
const notes = () => t.client(notesContract)
const chosen = async (id: string) => (await api().state({ noteId: id })).template
const usual = { templateId: 'acai-ideas', from: { by: 'usual' } }
const by = (rule: TemplateRule) => ({ templateId: rule.templateId, from: { by: 'rule', rule } })
const rule = (when: TemplateRule['when'], templateId: string | null = 'acai-team'): TemplateRule => ({ id: `r-${JSON.stringify(when)}`, templateId, when })
const words = (text: string, templateId?: string | null) => rule({ is: 'words', words: text }, templateId)
const set = (...rules: TemplateRule[]) => t.host.settings.set('enhance.rules', rules)
let n = 0
const event = (title: string, seriesId: string | null = null, startsAt = 1000, attendees: { email: string; self?: boolean }[] = []) => {
  const id = `e${++n}`
  t.host.db.run('INSERT INTO events (id, account_id, calendar_id, title, starts_at, ends_at, series_id, attendees) VALUES (:id, :account, :calendar, :title, :startsAt, :endsAt, :seriesId, :attendees)', { id, account: 'a', calendar: 'c', title, startsAt, endsAt: startsAt + 1, seriesId, attendees: JSON.stringify(attendees) })
  return id
}
async function meeting(title = '', eventId?: string) {
  const { id } = await notes().create({})
  t.host.db.run('UPDATE notes SET title = :title, title_source = :source, event_id = :eventId WHERE id = :id', { id, title, source: title ? 'user' : 'none', eventId: eventId ?? null })
  return id
}
const heard = (id: string, source = 'mic', voice: string | null = null) => t.host.db.run("INSERT INTO segments (id, note_id, source, voice, start_ms, end_ms, text) VALUES (:s, :id, :source, :voice, 0, 9000, 'O piloto da escola começa em março.')", { s: `s${++n}`, id, source, voice })

describe('a template by type of meeting', () => {
  it('has no rules of its own', async () => {
    expect(t.host.settings.get('enhance.rules')).toEqual([])
    expect(await chosen(await meeting('Daily'))).toEqual(usual)
  })

  it('comes after the person and the folder and before the usual one, for the writer too', async () => {
    const daily = words('daily'), id = await meeting('Daily do produto')
    heard(id)
    set(daily)
    expect(await chosen(id)).toEqual(by(daily))
    const { id: folderId } = await notes().saveFolder({ name: 'Vendas' })
    await notes().addToFolder({ ids: [id], folderId })
    expect(await chosen(id)).toEqual(by(daily))
    await api().setFolderTemplate({ folderId, templateId: 'acai-project' })
    expect((await chosen(id)).templateId).toBe('acai-project')
    // a folder that asks for the usual one gets it
    await api().setFolderTemplate({ folderId, templateId: USUAL_TEMPLATE })
    expect(await chosen(id)).toEqual(usual)
    await api().setFolderTemplate({ folderId, templateId: null })
    await t.host.ctx('test').use('enhance').run(id)
    expect([await chosen(id), (await notes().get({ id })).templateId]).toEqual([by(daily), 'acai-team'])
    await t.host.ctx('test').use('enhance').run(id, { templateId: 'acai-board' })
    expect(await chosen(id)).toEqual({ templateId: 'acai-board', from: { by: 'person' } })
  })

  it('is the first that fits, in the order of the person', async () => {
    const a = words('daily', 'acai-team'), b = words('produto', null), id = await meeting('Daily do produto')
    set(a, b); expect(await chosen(id)).toEqual(by(a))
    set(b, a); expect(await chosen(id)).toEqual(by(b))
  })

  it('leaves written notes alone when the rules change', async () => {
    const id = await meeting('Daily'), daily = words('daily')
    heard(id); set(daily)
    await t.host.ctx('test').use('enhance').run(id)
    const { aiText } = await notes().get({ id })
    for (const rules of [[{ ...daily, templateId: 'acai-project' }], [words('daily', 'acai-board')], [words('dai')], []]) {
      set(...rules)
      expect(await chosen(id)).toEqual({ templateId: 'acai-team', from: { by: 'note' } })
    }
    expect(await notes().get({ id })).toMatchObject({ aiText, templateId: 'acai-team' })
    set(daily)
    expect(await chosen(id)).toEqual(by(daily))
  })

  it('goes with its template, and open windows are told', async () => {
    const mine = await api().saveTemplate({ name: 'Meu', sections: [{ title: 'A' }] }), other = words('outra'), id = await meeting('Daily')
    const told = () => t.sent.filter((s) => s.channel === 'enhance:templatesChanged').length, before = told()
    set(words('daily', mine.id), other)
    expect(told()).toBe(before + 1)
    await api().deleteTemplate({ id: mine.id })
    expect(t.host.settings.get('enhance.rules')).toEqual([other])
    // one that points nowhere, from another copy of the settings, is passed over
    set(words('daily', 'gone'))
    expect(await chosen(id)).toEqual(usual)
  })
})

describe('what a rule looks at', () => {
  it('finds words of a title', () => {
    for (const [title, text, fits] of [
      ['Reunião semanal de vendas', 'REUNIAO', true], ['Reunião semanal de vendas', 'vendas semanal', true], ['Reunião de vendas', 'vendas semanal', false],
      ['Reunião de vendas', 'daily, venda', true], ['Revendas', 'vendas', false], ['RH: férias', 'rh', true], ['Rhodia', 'rh', false], ['1:1 com Ana', '1:1', true], ['Dentista 1:15', '1:1', false], ['Sala 11:1', '1:1', false], ['Conversa 1:1', '1:1', true], ['Sprint 2026', '202', false], ['Daily', ' , ', false], ['', 'daily', false],
      ['Reunia\u0303o', 'reunião', true],
    ] as const) expect([title, text, titleHas(title, text)]).toEqual([title, text, fits])
  })

  it('reads the title of the event as well, and never one the AI gave', async () => {
    const daily = words('daily'); set(daily)
    expect(await chosen(await meeting('Conversa', event('Daily')))).toEqual(by(daily))
    const id = await meeting('Daily do time')
    t.host.db.run("UPDATE notes SET title_source = 'ai' WHERE id = :id", { id })
    expect(await chosen(id)).toEqual(usual)
  })

  it('knows a repeating meeting, whatever it is called now', async () => {
    const weekly = rule({ is: 'series', seriesId: 's1', title: 'Semanal' }); set(weekly)
    expect(await chosen(await meeting('', event('Outro nome', 's1')))).toEqual(by({ ...weekly, when: { ...weekly.when, title: 'Outro nome' } as never }))
    expect(await chosen(await meeting('', event('Semanal', 's2')))).toEqual(usual)
    expect(await chosen(await meeting('Semanal'))).toEqual(usual)
    const old = await meeting('', event('Semanal', 's1', 900))
    event('Mais novo', 's1', 5000)
    // the reason uses the name the series has now, and the old one once it is gone from the calendars
    expect(await chosen(old)).toEqual(by({ ...weekly, when: { ...weekly.when, title: 'Mais novo' } as never }))
    t.host.db.run("UPDATE events SET status = 'cancelled' WHERE series_id = 's1'")
    expect(await chosen(old)).toEqual(by(weekly))
    t.host.db.run("UPDATE events SET status = 'confirmed'")
    expect((await api().ruleSubjects()).repeating).toEqual([{ seriesId: 's1', title: 'Mais novo', startsAt: 5000 }, { seriesId: 's2', title: 'Semanal', startsAt: 1000 }])
  })

  const WHO = (['alone', 'company', 'outside'] as const).map((who) => rule({ is: 'who', who }))
  const fits = async (id: string) => { const { from } = await chosen(id); return from.by === 'rule' && from.rule.when.is === 'who' ? from.rule.when.who : from.by }
  type Who = { name: string; email?: string; isMe?: boolean }
  const me: Who = { name: 'Eu', email: 'eu@mail.acme.com.br', isMe: true }, ana = { name: 'Ana', email: 'ana@acme.com.br' }, rui = { name: 'Rui', email: 'rui@cliente.com' }, gil = { name: 'Gil', email: 'gil@gmail.com' }
  async function met(people: Who[], eventId?: string) {
    const id = await meeting('', eventId)
    t.host.ctx('test').use('notes').setPeople(id, people.map((p) => ({ email: null, ...p })))
    return id
  }
  const is = async (...people: Who[]) => fits(await met(people))
  const company = async () => (await api().ruleSubjects()).company

  it('knows who takes part, and says nothing when it cannot know', async () => {
    set(...WHO)
    expect([await is(ana), await company()]).toEqual(['usual', { name: null, address: false }]) // nobody is marked as the person yet
    await met([me])
    expect(await company()).toEqual({ name: 'Acme', address: true })
    expect([await is(me, ana), await is(me, ana, rui), await is(me, ana, { name: 'Bia' }), await is(rui, { name: 'Bia' })]).toEqual(['company', 'outside', 'usual', 'outside'])
    // an address of a mail provider says nothing
    expect([await is(gil), await is(me, ana, gil), await is(rui, gil)]).toEqual(['usual', 'usual', 'outside'])

    // the company someone was given counts more than the address, and against an address of the person's own nothing is said
    t.host.db.run("INSERT INTO companies (id, name, created_at) VALUES ('c2', 'Outra', 1)")
    t.host.db.run("UPDATE people SET company_id = (SELECT company_id FROM people WHERE is_me = 1) WHERE email = 'gil@gmail.com'")
    expect(await is(gil)).toBe('company')
    t.host.db.run("UPDATE people SET company_id = 'c2' WHERE email IN ('gil@gmail.com', 'ana@acme.com.br')")
    expect([await is(gil), await is(ana)]).toEqual(['outside', 'usual'])
    // without companies the addresses say it
    t.host.db.run('UPDATE people SET company_id = NULL')
    expect([await is(ana), await is(rui), await company()]).toEqual(['company', 'outside', { name: 'acme.com.br', address: true }])
  })

  it('says that nobody else was there only when the event says so', async () => {
    set(...WHO)
    own = ['eu@acme.com.br']
    // a room heard by one microphone, typed notes and notes brought in, all with nobody listed
    const room = await meeting(); heard(room)
    expect([await fits(room), await is(), await is(me), await fits(await meeting('', event('Sala')))]).toEqual(['usual', 'usual', 'usual', 'usual'])
    const mine = { email: 'eu@acme.com.br' }, solo = () => event('Foco', null, 1000, [mine, { email: 'apelido@acme.com.br', self: true }])
    expect([await fits(await meeting('', solo())), await is(me), await fits(await met([me], solo()))]).toEqual(['alone', 'usual', 'alone'])
    // the event has others, though they were taken off the note
    expect(await fits(await meeting('', event('Conversa', null, 1000, [mine, rui])))).toBe('usual')
    // someone else was heard, also when what they said was deleted
    const spoke = async (...voices: [string, string | null][]) => { const id = await meeting('', solo()); for (const v of voices) heard(id, ...v); return id }
    expect([await fits(await spoke(['mic', null])), await fits(await spoke(['mic', null], ['system', null])), await fits(await spoke(['mic', '1'], ['mic', '2']))]).toEqual(['alone', 'usual', 'usual'])
    const id = await spoke(['system', null])
    t.host.db.run("UPDATE segments SET redacted = 1, text = '' WHERE note_id = :id", { id })
    expect(await fits(id)).toBe('usual')
  })

  it('takes the addresses of every connected calendar for the person', async () => {
    set(...WHO)
    own = ['eu@acme.com.br', 'eu@consultoria.com']
    const second = { name: 'Eu', email: 'Eu@Consultoria.com' }
    expect([await is(me, second), await is(second)]).toEqual(['usual', 'usual'])
    t.host.db.run("UPDATE people SET email = 'Eu@Consultoria.com' WHERE email = 'eu@consultoria.com'")
    expect(await is(second)).toBe('usual')
    expect(await fits(await met([me, second], event('Foco', null, 1000, [{ email: 'eu@acme.com.br' }, { email: 'eu@consultoria.com' }])))).toBe('alone')
    expect([await is(me, second, ana), await is(second, { name: 'Lia', email: 'lia@consultoria.com' }), await is(me, second, rui)]).toEqual(['company', 'company', 'outside'])
  })

  it('knows colleagues when the person typed their company by hand', async () => {
    set(...WHO)
    await met([me])
    const typed = (name: string, email: string | null) => {
      t.host.db.run("INSERT OR REPLACE INTO companies (id, name, created_at) VALUES ('mine', :name, 1)", { name })
      t.host.db.run("UPDATE people SET company_id = 'mine', email = :email WHERE is_me = 1", { email })
    }
    // the company made from the address of a colleague is another one, with the same address
    typed('Acme Tecnologia', 'eu@acme.com.br')
    expect([await is(ana), await is(ana, rui), await company()]).toEqual(['company', 'outside', { name: 'Acme Tecnologia', address: true }])
    // no address of the company is known: the same name is enough, and another one says nothing
    typed(' acme ', 'eu@gmail.com')
    expect([await is(ana), await is(rui), await company()]).toEqual(['company', 'usual', { name: ' acme ', address: false }])
    t.host.db.run('UPDATE people SET company_id = NULL WHERE is_me = 0')
    expect(await is(rui)).toBe('usual')
  })

  it('has a name in both languages', () => {
    for (const lang of ['pt-BR', 'en'] as const) for (const key of ['rule.words', 'rule.series', 'rule.who.alone', 'rule.who.company', 'rule.who.outside', 'rule.alone', 'rule.company.address', 'enhance.why.next', 'enhance.why.gone']) expect(strings[lang][key]).toBeTruthy()
    expect(strings['pt-BR']['rule.who.outside']).toBe('reunião com gente de fora')
  })
})
