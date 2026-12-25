import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { enhanceContract } from '@shared/contracts/enhance'
import { notesContract } from '@shared/contracts/notes'
import type { TemplateStyle } from '@shared/types'
import { addStrings, translate } from '@app/core/i18n'
import { styleOn, styleText } from '@app/modules/enhance/control'
import { strings } from '@app/modules/enhance/strings'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import enhanceModule from '@main/modules/enhance'
import notesModule from '@main/modules/notes'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

vi.hoisted(() => { Object.assign(globalThis, { window: { location: { hash: '' }, matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, acai: { invoke: () => new Promise(() => {}), on: () => () => {} } } }) })

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
let t: ReturnType<typeof testHost>
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => { t = testHost([notesModule, aiModule, enhanceModule, language]); await t.host.start(); t.host.settings.set('enhance.title', false) })
afterEach(async () => { await t.dispose(); await server?.close(); server = null })

const api = () => t.client(enhanceContract)
const template = async (id: string) => (await api().templates()).find((x) => x.id === id)!
const write = (id: string, options: object = {}) => t.host.ctx('test').use('enhance').run(id, options)
async function meeting() {
  const { id } = await t.client(notesContract).create({})
  t.host.db.run("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:s, :id, 'mic', 0, 9000, 'O piloto da escola começa em março.')", { s: `${id}-s`, id })
  return id
}
async function connect(...script: Reply[]) {
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url })
  t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small')
  t.host.settings.set('ai.localWindow', 100_000)
}
const asked = (i: number) => JSON.stringify(server!.seen[i])

it('tells the AI how the template is written', async () => {
  await connect(...Array.from({ length: 4 }, () => ({ text: '### A\n- pronto' })))
  const make = async (style: TemplateStyle) => (await api().saveTemplate({ name: 'Meu', context: 'Fale do piloto', sections: [{ title: 'A' }], style })).id
  for (const style of [{}, { length: 'short', shape: 'text', tone: 'formal' }, { length: 'full', tone: 'plain' }] as TemplateStyle[]) await write(await meeting(), { templateId: await make(style) })
  expect(asked(0)).toContain('short \\"-\\" bullets')
  expect(asked(0)).not.toContain('How the person wants these notes written')
  for (const part of ['running text in short paragraphs', 'End each sentence with', 'Keep the notes short', 'formal, neutral register', 'Fale do piloto', '<sections>']) expect(asked(1)).toContain(part)
  expect(asked(1)).not.toContain('short \\"-\\" bullets')
  for (const part of ['Make the notes full', 'plain, everyday words', 'short \\"-\\" bullets', 'End each point with']) expect(asked(2)).toContain(part)
})

it('writes, and names the meeting, in the language of the note, then of the template, then the usual one', async () => {
  t.host.settings.set('enhance.language', 'es'); t.host.settings.set('enhance.title', true)
  const styles: [TemplateStyle, string | undefined, string][] = [[{}, undefined, 'Spanish'], [{ language: 'fr' }, undefined, 'French'], [{ language: 'fr' }, 'de', 'German'], [{ language: '' }, undefined, '']]
  await connect(...styles.flatMap(() => [{ text: '### A\n- pronto' }, { text: 'Piloto' }]))
  for (const [i, [style, own, expected]] of styles.entries()) {
    const { id: templateId } = await api().saveTemplate({ name: `M${i}`, style })
    await write(await meeting(), { templateId, ...(own ? { language: own } : {}) })
    for (const call of [asked(i * 2), asked(i * 2 + 1)]) {
      if (expected) expect(call).toContain(`Write in ${expected}`)
      else expect(call).not.toMatch(/Write in (Spanish|French|German)/)
    }
  }
})

it('keeps the style and the favourite, and puts a starter back without losing the favourite', async () => {
  const team = await template('acai-team')
  expect([team.style, team.favorite]).toEqual([{}, false])
  await api().saveTemplate({ ...team, favorite: true })
  expect(await template('acai-team')).toMatchObject({ builtin: true, favorite: true })
  await api().saveTemplate({ ...team, favorite: true, style: { length: 'short' } })
  expect(await template('acai-team')).toMatchObject({ builtin: false, style: { length: 'short' } })
  // what is left out stays
  await api().saveTemplate({ id: team.id, name: 'Time', sections: team.sections })
  expect(await template('acai-team')).toMatchObject({ name: 'Time', style: { length: 'short' }, favorite: true })
  await api().deleteTemplate({ id: 'acai-team' })
  expect(await template('acai-team')).toEqual({ ...team, favorite: true })
  await expect(api().saveTemplate({ name: 'X', style: { length: 'enormous' as 'full' } })).rejects.toThrow()
})

it('lists the favourites first, also for other features', async () => {
  const before = (await api().templates()).map((x) => x.id), last = before.at(-1)!
  await api().saveTemplate({ ...await template(last), favorite: true })
  expect((await api().templates()).map((x) => x.id)).toEqual([last, ...before.slice(0, -1)])
  expect(t.host.ctx('test').use('enhance').templates()[0]!.id).toBe(last)
  await api().saveTemplate({ ...await template(last), favorite: false })
  expect((await api().templates()).map((x) => x.id)).toEqual(before)
})

it('keeps the order of the person, for other features and the next start, and a favourite goes back to its place', async () => {
  const ids = async () => (await api().templates()).map((x) => x.id)
  const [first, second, third, ...rest] = await ids() as [string, string, string, ...string[]]
  await api().placeTemplate({ id: third, beside: first, where: 'before' })
  expect(await ids()).toEqual([third, first, second, ...rest])
  expect(t.sent.at(-1)?.channel).toContain('templatesChanged')
  await api().saveTemplate({ ...await template(second), favorite: true })
  expect(await ids()).toEqual([second, third, first, ...rest])
  // moved past one shown elsewhere
  await api().placeTemplate({ id: rest[0]!, beside: first, where: 'before' })
  await api().saveTemplate({ ...await template(second), favorite: false })
  expect(await ids()).toEqual([third, rest[0], first, second, ...rest.slice(1)])
  // the starters are written again at each start and in another language
  t.host.settings.set('app.language', 'en')
  await vi.waitFor(async () => expect((await template('acai-team')).name).toBe('Team meeting'))
  expect(await ids()).toEqual([third, rest[0], first, second, ...rest.slice(1)])
  const mine = await api().saveTemplate({ name: 'Cópia' })
  await api().placeTemplate({ id: mine.id, beside: third, where: 'after' })
  expect((await ids()).slice(0, 3)).toEqual([third, mine.id, rest[0]])
  await expect(api().placeTemplate({ id: 'nenhum', beside: first, where: 'after' })).rejects.toMatchObject({ code: 'template_not_found' })
  await expect(api().placeTemplate({ id: first, beside: 'nenhum', where: 'after' })).rejects.toMatchObject({ code: 'template_not_found' })
})

it('says how it is written in both languages', () => {
  addStrings(strings)
  const said = (style: TemplateStyle, lang: 'pt-BR' | 'en') => styleText((k, v) => translate(lang, k, v), style, lang)
  expect(said({}, 'pt-BR')).toBe('')
  expect(said({ length: 'short', shape: 'text', tone: 'formal', language: 'en' }, 'pt-BR')).toBe('notas curtas, texto corrido, tom formal, em inglês')
  expect(said({ length: 'full', tone: 'plain', language: '' }, 'en')).toBe('full notes, plain tone, in the language of the meeting')
  // the language of the note wins, also when it is "as spoken"
  const style: TemplateStyle = { length: 'short', language: 'en' }
  expect([null, 'es', ''].map((summaryLanguage) => said(styleOn({ summaryLanguage }, style), 'pt-BR'))).toEqual(['notas curtas, em inglês', 'notas curtas', 'notas curtas'])
})
