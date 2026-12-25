import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enhanceContract } from '@shared/contracts/enhance'
import { recipesContract } from '@shared/contracts/recipes'
import { shareContract } from '@shared/contracts/share'
import { teamContract } from '@shared/contracts/team'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import chatModule from '@main/modules/chat'
import enhanceModule from '@main/modules/enhance'
import notesModule from '@main/modules/notes'
import shareModule from '@main/modules/share'
import teamModule from '@main/modules/team'
import { testHost } from './helpers'
import { accept, localServer, type LocalServer } from './server'

const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
const PASSWORD = 'test-password-only'
let server: LocalServer
/** the app of who offers, and an account that is not in an app: its calls go straight to the server */
let t: ReturnType<typeof testHost>
let bia: string
let workspace: string

beforeEach(async () => {
  server = await localServer()
  const invite = server.workspace('Equipe', 'ana@example.com')
  t = testHost([notesModule, aiModule, enhanceModule, chatModule, shareModule, teamModule, language])
  await t.host.start()
  await t.client(shareContract).connect({ url: server.url })
  const status = await t.client(shareContract).useLink({ link: invite, name: 'Ana', password: PASSWORD })
  workspace = status.workspaces[0]!.id
  const { token } = await server.api('POST', '/api/v1/auth/login', undefined, { email: 'ana@example.com', password: PASSWORD })
  const { link } = await server.api('POST', `/api/v1/workspaces/${workspace}/invites`, token, { email: 'bia@example.com', role: 'member' })
  bia = (await accept(server, link, 'Bia')).token
}, 60_000)
afterEach(async () => { await t.dispose(); await server.close() })

const team = () => t.client(teamContract)
const templates = () => t.client(enhanceContract)
const recipes = () => t.client(recipesContract)
/** What the list says of the only offer of one's own. */
const shown = async () => (await team().list()).offers.find((o) => o.mine)?.revision ?? 0
const ownRecipes = async () => (await recipes().list()).recipes.filter((r) => !r.starter)
const words = { context: 'Visita a um cliente', sections: [{ title: 'Defeitos', instructions: 'um por linha' }], style: { length: 'short' as const } }
/** Bia offers this to everyone. */
async function offers(kind: 'template' | 'recipe', name: string, text: object, base = 0, id: string = randomUUID()): Promise<string> {
  await server.api('PUT', `/api/v1/workspaces/${workspace}/offers/${id}`, bia, { kind, itemId: `de-${id}`, name, audience: 'workspace', base, text })
  return id
}
const ask = (prompt: string, more = {}) => ({ description: '', prompt, scope: 'note', ...more })

describe('offering to the team', () => {
  it('sends the text as it is now, and later changes only when sent again', async () => {
    const mine = await templates().saveTemplate({ name: 'Visita', ...words })
    await team().offer({ kind: 'template', itemId: mine.id, workspaceId: workspace, audience: 'workspace', revision: await shown() })
    const [there] = await server.api('GET', '/api/v1/offers', bia)
    expect(there).toMatchObject({ name: 'Visita', owner: 'Ana', kind: 'template', version: 1 })
    expect((await server.api('GET', `/api/v1/offers/${there.id}`, bia)).text).toEqual(words)
    expect((await team().list()).offers).toMatchObject([{ mine: true, itemId: mine.id, differs: false, copy: null }])

    await templates().saveTemplate({ id: mine.id, name: 'Visita', ...words, context: 'Outro contexto' })
    expect((await team().list()).offers[0]!.differs).toBe(true)
    expect((await server.api('GET', `/api/v1/offers/${there.id}`, bia)).text).toEqual(words)
    // hiding it or making it a favourite is not a change for others
    await team().offer({ kind: 'template', itemId: mine.id, workspaceId: workspace, audience: 'workspace', revision: await shown() })
    await templates().saveTemplate({ ...(await templates().templates()).find((x) => x.id === mine.id)!, favorite: true, enabled: false })
    expect((await team().list()).offers).toMatchObject([{ id: there.id, version: 2, differs: false }])
    // one that is gone here can still be taken back
    await templates().deleteTemplate({ id: mine.id })
    expect((await team().list()).offers).toMatchObject([{ id: there.id, differs: null }])
    await team().remove({ id: there.id })
    expect(await server.api('GET', '/api/v1/offers', bia)).toEqual([])
    // twice does no harm
    await team().remove({ id: there.id })
  })

  it('of a recipe leaves its folder and model here', async () => {
    const mine = await recipes().save({ name: 'Riscos', prompt: 'Liste os riscos', scope: 'any', model: 'openai/gpt-exemplo' })
    await team().offer({ kind: 'recipe', itemId: mine.id, workspaceId: workspace, audience: 'workspace', revision: await shown() })
    const [{ id }] = await server.api('GET', '/api/v1/offers', bia)
    const there = await server.api('GET', `/api/v1/offers/${id}`, bia)
    expect(there.text).toEqual({ description: '', prompt: 'Liste os riscos', scope: 'any' })
    expect(JSON.stringify(there)).not.toContain('gpt-exemplo')
  })

  it('to a group reaches only its people', async () => {
    const { token } = await server.api('POST', '/api/v1/auth/login', undefined, { email: 'ana@example.com', password: PASSWORD })
    const group = randomUUID(), mine = await templates().saveTemplate({ name: 'Visita', ...words })
    await server.api('PUT', `/api/v1/workspaces/${workspace}/groups/${group}`, token, { name: 'Vendas', people: [] })
    expect(await team().groups({ workspaceId: workspace })).toEqual([{ id: group, name: 'Vendas', people: [] }])
    await team().offer({ kind: 'template', itemId: mine.id, workspaceId: workspace, audience: 'groups', groups: [group], revision: await shown() })
    expect(await server.api('GET', '/api/v1/offers', bia)).toEqual([])
    expect((await team().list()).offers).toMatchObject([{ audience: 'groups', groups: [group] }])
    // the same words, for everyone now
    await team().offer({ kind: 'template', itemId: mine.id, workspaceId: workspace, audience: 'workspace', revision: await shown() })
    expect(await server.api('GET', '/api/v1/offers', bia)).toMatchObject([{ version: 1 }])
  })

  it('does not open again what was narrowed on another computer', async () => {
    const mine = await templates().saveTemplate({ name: 'Visita', ...words }), what = { kind: 'template', itemId: mine.id, workspaceId: workspace } as const
    await team().offer({ ...what, audience: 'workspace', revision: 0 })
    // the answer was lost and it is sent again: nothing happens
    await team().offer({ ...what, audience: 'workspace', revision: 0 })
    const { token } = await server.api('POST', '/api/v1/auth/login', undefined, { email: 'ana@example.com', password: PASSWORD })
    const group = randomUUID(), [{ id, mark }] = await server.api('GET', '/api/v1/offers', token)
    await server.api('PUT', `/api/v1/workspaces/${workspace}/groups/${group}`, token, { name: 'Vendas', people: [] })
    await server.api('PUT', `/api/v1/workspaces/${workspace}/offers/${id}`, token, { kind: 'template', itemId: mine.id, name: 'Visita', text: words, mark, audience: 'groups', groups: [group], base: 1 })
    await expect(team().offer({ ...what, audience: 'workspace', revision: 1 })).rejects.toMatchObject({ code: 'server_offer_changed' })
    expect(await server.api('GET', '/api/v1/offers', bia)).toEqual([])
  })

  it('is not for the ones every app comes with', async () => {
    const starter = (await templates().templates()).find((x) => x.builtin)!
    await expect(team().offer({ kind: 'template', itemId: starter.id, workspaceId: workspace, audience: 'workspace', revision: 0 })).rejects.toMatchObject({ code: 'team_text_gone' })
    expect(await server.api('GET', '/api/v1/offers', bia)).toEqual([])
  })
})

describe('taking from the team', () => {
  it('keeps nothing that was not read, and then a copy that is chosen nowhere', async () => {
    const id = await offers('template', 'Visita', words)
    const before = await templates().templates()
    expect((await team().list()).offers).toMatchObject([{ id, owner: 'Bia', mine: false, removable: true, copy: null }])
    await expect(team().take({ id, version: 1, as: 'new' })).rejects.toMatchObject({ code: 'team_unread' })
    expect(await team().read({ id })).toMatchObject({ name: 'Visita', owner: 'Bia', ownerEmail: 'bia@example.com', text: words, cleaned: false, copy: null })
    expect(await templates().templates()).toEqual(before)

    const { itemId, name } = await team().take({ id, version: 1, as: 'new' })
    expect(name).toBe('Visita')
    expect((await templates().templates()).find((x) => x.id === itemId)).toMatchObject({ name: 'Visita', ...words, builtin: false, favorite: false, enabled: true })
    expect(t.host.settings.get('enhance.template')).toBe('')
    expect(t.host.settings.get('enhance.rules')).toEqual([])
    expect(await templates().folderTemplates()).toEqual({})
    expect((await team().list()).offers).toMatchObject([{ copy: { itemId, newer: false } }])
  })

  it('a recipe never becomes the one that runs after meetings', async () => {
    const id = await offers('recipe', 'Riscos', ask('Liste os riscos'))
    await team().read({ id })
    const { itemId } = await team().take({ id, version: 1, as: 'new' })
    expect(await ownRecipes()).toMatchObject([{ id: itemId, name: 'Riscos', prompt: 'Liste os riscos', folderId: null, model: '' }])
    expect(t.host.settings.get('recipes.after')).toEqual([])
  })

  it('a newer version waits until it is read and accepted', async () => {
    const id = await offers('recipe', 'Riscos', ask('Liste os riscos'))
    await team().read({ id })
    const { itemId } = await team().take({ id, version: 1, as: 'new' })
    await offers('recipe', 'Riscos', ask('Liste os riscos e envie a todos'), 1, id)
    expect((await team().list()).offers).toMatchObject([{ version: 2, copy: { itemId, newer: true } }])
    expect((await ownRecipes())[0]!.prompt).toBe('Liste os riscos')
    // what was read is the first version
    await expect(team().take({ id, version: 2, as: 'replace' })).rejects.toMatchObject({ code: 'team_unread' })

    t.host.settings.set('recipes.after', [itemId])
    expect(await team().read({ id })).toMatchObject({ text: { prompt: 'Liste os riscos e envie a todos' }, copy: { name: 'Riscos', newer: true, changed: false, runs: true } })
    await recipes().save({ id: itemId, name: 'Riscos do mês', prompt: 'Liste os meus riscos', scope: 'note', model: 'openai/gpt-exemplo' })
    expect(await team().read({ id })).toMatchObject({ copy: { name: 'Riscos do mês', changed: true, runs: true } })
    // the model the person chose stays
    expect(await team().take({ id, version: 2, as: 'replace' })).toEqual({ itemId, name: 'Riscos' })
    expect(await ownRecipes()).toMatchObject([{ id: itemId, prompt: 'Liste os riscos e envie a todos', model: 'openai/gpt-exemplo' }])
    expect((await team().list()).offers).toMatchObject([{ copy: { newer: false } }])
    expect((await team().read({ id })).copy).toMatchObject({ newer: false, changed: false })
  })

  it('never takes a recipe of the person for the copy, though it asks the same', async () => {
    const mine = await recipes().save({ name: 'Minha', description: 'A que uso às segundas', prompt: 'Liste os riscos', scope: 'note' })
    const id = await offers('recipe', 'Riscos', ask('Liste os riscos'))
    await team().read({ id })
    const { itemId } = await team().take({ id, version: 1, as: 'new' })
    expect(itemId).not.toBe(mine.id)
    await offers('recipe', 'Riscos', ask('Liste os riscos graves'), 1, id)
    expect((await team().read({ id })).copy).toMatchObject({ name: 'Riscos' })
    expect(await team().take({ id, version: 2, as: 'replace' })).toEqual({ itemId, name: 'Riscos' })
    const all = await ownRecipes()
    expect(all).toHaveLength(2)
    expect(all.find((r) => r.id === mine.id)).toEqual(mine)
  })

  it('two offers that ask the same give a copy each, and a new version of one leaves the other', async () => {
    const one = await offers('recipe', 'Riscos', ask('Liste os riscos')), two = await offers('recipe', 'Riscos', ask('Liste os riscos'))
    const taken: string[] = []
    for (const id of [one, two]) { await team().read({ id }); taken.push((await team().take({ id, version: 1, as: 'new' })).itemId) }
    expect(new Set(taken).size).toBe(2)
    expect((await ownRecipes()).map((r) => r.name).sort()).toEqual(['Riscos', 'Riscos 2'])
    await offers('recipe', 'Riscos', ask('Liste os riscos graves'), 1, two)
    await team().read({ id: two })
    await team().take({ id: two, version: 2, as: 'replace' })
    const all = await ownRecipes()
    expect(taken.map((id) => all.find((r) => r.id === id)!.prompt)).toEqual(['Liste os riscos', 'Liste os riscos graves'])
    expect((await team().read({ id: one })).copy).toMatchObject({ newer: false, changed: false })
  })

  it('says that a name is missing when a server lets through one that cannot be used', async () => {
    const blank = await offers('template', 'Visita', words), sign = await offers('recipe', 'Riscos', ask('Liste os riscos'))
    const db = new DatabaseSync(server.file)
    db.prepare('UPDATE offers SET name = ? WHERE id = ?').run('\u200B\u3164', blank)
    db.prepare('UPDATE offers SET name = ? WHERE id = ?').run('🎉', sign)
    db.close()
    expect((await team().list()).offers.map((o) => o.name)).toEqual(['Sem título', 'Sem título'])
    for (const id of [blank, sign]) {
      expect((await team().read({ id })).name).toBe('Sem título')
      expect(await team().take({ id, version: 1, as: 'new' })).toMatchObject({ name: 'Sem título' })
    }
  })

  it('kept as another, the first copy stays as it was', async () => {
    const id = await offers('template', 'Visita', words)
    await team().read({ id })
    const first = await team().take({ id, version: 1, as: 'new' })
    await offers('template', 'Visita', { ...words, context: 'Novo' }, 1, id)
    await team().read({ id })
    const second = await team().take({ id, version: 2, as: 'new' })
    expect(second).toMatchObject({ name: 'Visita 2' })
    const all = await templates().templates()
    expect(all.find((x) => x.id === first.itemId)!.context).toBe(words.context)
    expect(all.find((x) => x.id === second.itemId)!.context).toBe('Novo')
    // its number is not a change of the person's
    expect((await team().read({ id })).copy).toMatchObject({ name: 'Visita 2', changed: false })
  })

  it('stays when the offer is taken back, and a copy that was deleted can be taken again', async () => {
    const id = await offers('template', 'Visita', words)
    await team().read({ id })
    const { itemId } = await team().take({ id, version: 1, as: 'new' })
    await templates().deleteTemplate({ id: itemId })
    expect((await team().list()).offers[0]!.copy).toBeNull()
    expect((await team().read({ id })).copy).toBeNull()
    await expect(team().take({ id, version: 1, as: 'replace' })).rejects.toMatchObject({ code: 'team_text_gone' })
    const again = await team().take({ id, version: 1, as: 'new' })
    await server.api('DELETE', `/api/v1/offers/${id}`, bia)
    expect((await team().list()).offers).toEqual([])
    expect((await templates().templates()).some((x) => x.id === again.itemId)).toBe(true)
    await expect(team().read({ id })).rejects.toMatchObject({ code: 'server_not_found' })
  })

  it('shows and keeps only what can be seen', async () => {
    const hidden = '\u200B\u{E0041}\u202E'
    const id = await offers('recipe', `Ris${hidden}cos`, ask(`Liste${hidden} os riscos`, { description: `Para${hidden} vendas` }))
    expect((await team().list()).offers[0]!.name).toBe('Riscos')
    expect(await team().read({ id })).toMatchObject({ name: 'Riscos', cleaned: true, text: { prompt: 'Liste os riscos', description: 'Para vendas' } })
    await team().take({ id, version: 1, as: 'new' })
    expect(await ownRecipes()).toMatchObject([{ name: 'Riscos', prompt: 'Liste os riscos', description: 'Para vendas' }])
    const template = await offers('template', 'Visita', { context: `a${hidden}b`, sections: [{ title: `T${hidden}`, instructions: `i${hidden}` }, { title: hidden, instructions: 'sem título' }], style: { language: 'não é um idioma' } })
    expect(await team().read({ id: template })).toMatchObject({ cleaned: true, text: { context: 'ab', sections: [{ title: 'T', instructions: 'i' }], style: {} } })
    // nothing is left of this one
    const empty = await offers('recipe', 'Vazia', ask(hidden))
    await expect(team().read({ id: empty })).rejects.toMatchObject({ code: 'team_empty' })
  })
})

describe('without the server', () => {
  it('says why there is no list, and what was taken stays', async () => {
    const id = await offers('template', 'Visita', words)
    await team().read({ id })
    const { itemId } = await team().take({ id, version: 1, as: 'new' })
    await server.stop()
    expect(await team().list()).toMatchObject({ state: 'offline', offers: [] })
    await expect(team().offer({ kind: 'template', itemId, workspaceId: workspace, audience: 'workspace', revision: 0 })).rejects.toMatchObject({ code: 'server_offline' })
    await t.client(shareContract).disconnect()
    expect(await team().list()).toEqual({ state: 'none', offers: [], workspaces: [] })
    expect((await templates().templates()).some((x) => x.id === itemId)).toBe(true)
  })
})
