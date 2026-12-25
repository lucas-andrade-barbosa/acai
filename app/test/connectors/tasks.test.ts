import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { modules } from '@main/modules/connectors/registry'
import { markdownToDoc } from '@shared/doc'
import { markOf, marksIn } from '@main/modules/connectors/tasks'
import { setup, type Seen, type World } from './harness'

interface Case {
  name: string; id: string; fields: Record<string, string>; place: string; value: string; assigns: boolean
  creates(r: Seen): boolean
  /** what the created task must carry, as that service names it */
  made(r: Seen): { title: unknown; due: unknown; assignee: unknown }
}

const CASES: Case[] = [
  {
    name: 'contract: linear', id: 'linear', fields: { token: 'lin_api_test' }, place: 'team', value: 't-1:p-1', assigns: true,
    creates: (r) => r.body.includes('issueCreate('),
    made: (r) => ({ title: r.json.variables.input.title, due: r.json.variables.input.dueDate, assignee: r.json.variables.input.assigneeId }),
  },
  {
    name: 'contract: jira', id: 'jira', fields: { site: 'https://demo.atlassian.net', email: 'eu@exemplo.com.br', token: 'jira_test' }, place: 'project', value: '10000', assigns: true,
    creates: (r) => r.method === 'POST' && r.path === '/rest/api/3/issue',
    made: (r) => ({ title: r.json.fields.summary, due: r.json.fields.duedate, assignee: r.json.fields.assignee?.id }),
  },
  {
    name: 'contract: asana', id: 'asana', fields: { token: 'asana_test' }, place: 'project', value: '20', assigns: true,
    creates: (r) => r.method === 'POST' && r.path === '/api/1.0/tasks',
    made: (r) => ({ title: r.json.data.name, due: r.json.data.due_on, assignee: r.json.data.assignee }),
  },
  {
    name: 'contract: trello', id: 'trello', fields: { key: 'k', token: 'trello_test' }, place: 'list', value: 'b1:l1', assigns: false,
    creates: (r) => r.method === 'POST' && r.path === '/1/cards',
    made: (r) => ({ title: r.json.name, due: r.json.due?.slice(0, 10), assignee: r.json.idMembers }),
  },
  {
    name: 'contract: clickup', id: 'clickup', fields: { token: 'pk_test' }, place: 'list', value: '9:50', assigns: true,
    creates: (r) => r.method === 'POST' && r.path === '/api/v2/list/50/task',
    made: (r) => ({ title: r.json.name, due: new Date(r.json.due_date).toLocaleDateString('sv'), assignee: r.json.assignees?.[0] }),
  },
  {
    name: 'contract: todoist', id: 'todoist', fields: { token: 'todoist_test' }, place: 'project', value: 'p2', assigns: true,
    creates: (r) => r.method === 'POST' && r.path === '/api/v1/tasks',
    made: (r) => ({ title: r.json.content, due: r.json.due_date, assignee: r.json.assignee_id }),
  },
]

let w: World
beforeEach(async () => { w = await setup() })
afterEach(async () => { await w.dispose() })

const INCLUDE = { summary: true, notes: true, transcript: false, people: true }
/** What the send screen does for an update: reads the task that is there, and sends the fields that start ticked or the given ones. */
async function approve(connectionId: string, options: Record<string, string>, fields?: string[]): Promise<Record<string, string>> {
  const found = (await w.api.compare({ noteId: w.noteId, connectionId, action: 'tasks', options, include: INCLUDE }))!
  return { ...options, seen: found.seen, fields: (fields ?? found.fields.filter((f) => f.tick).map((f) => f.id)).join(',') }
}

const DUE = new Date(2027, 2, 10, 12).getTime()

/** A recorded action item with an owner and a date. */
function record(id: string, title: string): string {
  const marina = w.t.host.db.get<{ id: string }>("SELECT id FROM people WHERE email = 'marina@cliente.com.br'")!.id
  w.t.host.db.run("INSERT INTO tasks (id, note_id, title, owner_id, due_at, status, created_at, updated_at) VALUES (:id, :note, :title, :owner, :due, 'open', :now, :now)",
    { id, note: w.noteId, title, owner: marina, due: DUE, now: Date.now() + id.length })
  return markOf(w.noteId, title)
}

const connect = async (c: Case): Promise<string> => (await w.api.connect({ provider: c.id, fields: c.fields })).connectionId
const creations = (c: Case) => w.server.seen.filter((r) => c.creates(r))

/** The service does what was asked and the answer is lost on the way back. */
function loseAnswer(c: Case): void {
  const fake = modules.find((m) => m.provider.id === c.id)!.fake!
  w.server.state.override = (r) => {
    if (!c.creates(r)) return null
    fake({ method: r.method, url: new URL(`https://${r.host}${r.path}?${r.query}`), headers: r.headers, body: r.body })
    w.server.state.override = null
    return 'hang'
  }
}

describe.each(CASES)('$name', (c) => {
  it('lists where to put them, shows each task before the click and creates what was shown', async () => {
    const mark = record('t1', 'Enviar proposta')
    record('t22', 'Agendar visita')
    const connectionId = await connect(c)
    const choices = await w.api.choices({ connectionId, action: 'tasks', option: c.place })
    expect(choices.map((x) => x.value)).toContain(c.value)

    const options = { [c.place]: c.value, items: mark }
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'tasks', options, include: { summary: true, notes: true, transcript: false, people: true } })
    expect(text).toContain(choices.find((x) => x.value === c.value)!.label)
    expect(text).toContain('1. Enviar proposta')
    expect(text).toContain('10 de março de 2027')
    expect(text).toContain('ninguém é atribuído')
    expect(text).toContain(`Ref. Açaí: ${mark}`)
    expect(text).not.toContain('Agendar visita')

    const delivery = await w.send(connectionId, 'tasks', options)
    expect(delivery).toMatchObject({ status: 'done' })
    expect(creations(c)).toHaveLength(1)
    const made = c.made(creations(c)[0]!)
    expect(made).toMatchObject({ title: 'Enviar proposta', due: '2027-03-10' })
    expect(made.assignee).toBeUndefined()
    expect(marksIn(creations(c)[0]!.body.replaceAll('\\n', '\n'))).toContain(mark)

    const items = await w.api.tasks({ noteId: w.noteId })
    expect(items.find((i) => i.id === mark)!.sent).toEqual([{ provider: c.id, providerName: expect.any(String), url: delivery.url, unassigned: false }])
    expect(delivery.url).toMatch(/^https:\/\//)
    expect(items.find((i) => i.title === 'Agendar visita')!.sent).toEqual([])
  })

  it('does not make the same task again when the item is sent a second time', async () => {
    const mark = record('t1', 'Revisar contrato')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark }
    const first = await w.send(connectionId, 'tasks', options)
    const second = await w.send(connectionId, 'tasks', options)
    expect(second).toMatchObject({ status: 'done', url: first.url })
    expect(creations(c)).toHaveLength(1)
  })

  it('does not make two tasks when the answer is lost', async () => {
    const mark = record('t1', 'Ligar para o cliente')
    const connectionId = await connect(c)
    loseAnswer(c)
    let delivery = await w.send(connectionId, 'tasks', { [c.place]: c.value, items: mark })
    // Jira's search can lag, so there the person decides when to try again
    if (c.id === 'jira') {
      expect(delivery).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
      await w.api.retry({ id: delivery.id })
    } else {
      expect(delivery.status).toBe('queued')
      w.clock.at += 31_000
      w.service.pump()
    }
    await w.service.idle()
    delivery = (await w.api.delivery({ id: delivery.id }))!
    expect(delivery.status).toBe('done')
    expect(creations(c)).toHaveLength(1)
  })

  it.runIf(c.assigns)('looks the owner up by e-mail only when asked', async () => {
    const mark = record('t1', 'Mandar o orçamento')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark, assign: '1' }
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'tasks', options, include: { summary: true, notes: true, transcript: false, people: true } })
    expect(text).toContain('procurado pelo e-mail marina@cliente.com.br')
    expect(await w.send(connectionId, 'tasks', options)).toMatchObject({ status: 'done' })
    expect(c.made(creations(c)[0]!).assignee).toBeTruthy()
  })
})

describe('tasks', () => {
  const [todoist, trello] = [CASES.find((c) => c.id === 'todoist')!, CASES.find((c) => c.id === 'trello')!]

  it('takes the unticked boxes of the note when no action item was recorded', async () => {
    expect(await w.api.tasks({ noteId: w.noteId })).toEqual([{ id: markOf(w.noteId, 'Enviar proposta'), title: 'Enviar proposta', owner: null, ownerEmail: null, dueAt: null, sent: [] }])
  })

  it('creates the task unassigned when nobody has that address, and says so', async () => {
    const mark = record('t1', 'Enviar ata')
    const connectionId = await connect(todoist)
    // that project is shared with nobody
    expect(await w.send(connectionId, 'tasks', { project: 'p1', items: mark, assign: '1' })).toMatchObject({ status: 'done' })
    expect((await w.api.tasks({ noteId: w.noteId }))[0]!.sent).toMatchObject([{ unassigned: true }])
  })

  it('leaves no owner in the task when people are left out', async () => {
    const mark = record('t1', 'Enviar fotos')
    const connectionId = await connect(todoist)
    await w.send(connectionId, 'tasks', { project: 'p2', items: mark, assign: '1' }, { summary: true, notes: true, transcript: false, people: false })
    const body = creations(todoist).at(-1)!.body
    expect(body).not.toContain('Marina')
    expect(body).not.toContain('assignee_id')
  })

  it('keeps the link of what was made when a later one fails', async () => {
    const one = record('t1', 'Primeiro item')
    const two = record('t22', 'Segundo item')
    const connectionId = await connect(trello)
    w.server.state.override = (r) => (trello.creates(r) && r.body.includes('Segundo item') ? { status: 400, text: 'invalid value' } : null)
    expect(await w.send(connectionId, 'tasks', { list: 'b1:l1', items: `${one},${two}` })).toMatchObject({ status: 'failed' })
    const items = await w.api.tasks({ noteId: w.noteId })
    expect(items.find((i) => i.id === one)!.sent).toHaveLength(1)
    expect(items.find((i) => i.id === two)!.sent).toHaveLength(0)
  })

  it('refuses to send to another list than the one in the preview', async () => {
    const mark = record('t1', 'Publicar o plano')
    const connectionId = await connect(todoist)
    const include = { summary: true, notes: true, transcript: false, people: true }
    const { hash } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'tasks', options: { project: 'p2', items: mark }, include })
    await expect(w.api.send({ noteId: w.noteId, connectionId, action: 'tasks', options: { project: 'p1', items: mark }, include, previewHash: hash })).rejects.toMatchObject({ code: 'preview_changed' })
    expect(creations(todoist)).toHaveLength(0)
  })

  it('does not save a Trello token that cannot write', async () => {
    await expect(w.api.connect({ provider: 'trello', fields: { key: 'k', token: 'trello_somente' } })).rejects.toMatchObject({ code: 'token_read_only' })
    expect((await w.api.catalog()).find((p) => p.id === 'trello')!.connections).toEqual([])
  })

  it('does not repeat a Jira issue the search does not show yet', async () => {
    const jira = CASES.find((c) => c.id === 'jira')!
    const mark = record('t1', 'Fechar o escopo')
    const connectionId = await connect(jira)
    w.server.state.override = (r) => (r.path === '/rest/api/3/search/jql' ? { json: { isLast: true, issues: [] } } : null)
    const first = await w.send(connectionId, 'tasks', { project: '10000', items: mark })
    expect(await w.send(connectionId, 'tasks', { project: '10000', items: mark })).toMatchObject({ status: 'done', url: first.url })
    expect(creations(jira)).toHaveLength(1)
  })

  it('never remembers the items, the list or the assignment for the next note', async () => {
    const mark = record('t1', 'Marcar retorno')
    const connectionId = await connect(todoist)
    await w.send(connectionId, 'tasks', { project: 'p2', items: mark, assign: '1' })
    expect((await w.api.lastDestination())!.options).toEqual({})
  })
})

/** What a Markdown field shows: the escapes gone, and the invisible joiner that keeps `@` from calling anyone. */
const shown = (markdown: string): string => markdown.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/\u2060/g, '').replace(/\n+/g, '\n')
/** Anything a Markdown field would turn into a link, a heading, a list, emphasis, code or a mention. */
const LIVE = [/(?<!\\)[[\]`*]/, /^\s*(#|[-+>]\s|\d+[.)]\s)/m, /(^|[^\w.])@\w/, /(^|\s)_\S/]

const MARKDOWN: Record<string, { title: boolean; text: boolean }> = {
  linear: { title: false, text: true }, jira: { title: false, text: false }, asana: { title: false, text: false },
  trello: { title: false, text: true }, clickup: { title: false, text: false }, todoist: { title: true, text: true },
}
const textOf = (c: Case, r: Seen): string => ({
  linear: () => r.json.variables.input.description,
  jira: () => r.json.fields.description.content.map((p: any) => p.content[0].text).join('\n'),
  asana: () => r.json.data.notes,
  trello: () => r.json.desc,
  clickup: () => r.json.description,
  todoist: () => r.json.description,
}[c.id]!())

describe.each(CASES)('$name, note text', (c) => {
  it('is shown there as the preview shows it: no links, headings, mentions or lists come alive', async () => {
    w.notes.update(w.noteId, { title: '# Plano [Q1](http://mal.example) *final*\n- @todos' })
    const title = '- [pague aqui](http://mal.example) @marina **hoje** `já` _sim_'
    const mark = record('t1', title)
    w.t.host.db.run("UPDATE people SET name = '1. Marina\n# _Alves_ @time' WHERE email = 'marina@cliente.com.br'")
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark }
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'tasks', options, include: { summary: true, notes: true, transcript: false, people: true } })
    await w.send(connectionId, 'tasks', options)
    const sent = creations(c)[0]!
    const made = { title: String(c.made(sent).title), text: textOf(c, sent) }
    for (const field of ['title', 'text'] as const) {
      const value = made[field]
      if (MARKDOWN[c.id]![field]) for (const live of LIVE) expect(value.replace(/http:\/\/[^\s\\)\]]+/g, 'URL')).not.toMatch(live)
      expect(text).toContain(MARKDOWN[c.id]![field] ? shown(value) : value)
    }
  })
})

describe('a task that already exists', () => {
  const by = (id: string) => CASES.find((c) => c.id === id)!
  const outcome = (delivery: unknown) => (delivery as { items?: { result: string; differs: string[]; url: string; where: string | null }[] }).items

  it.each([['linear', 't-1', 't-1:p-1'], ['trello', 'b1:l1', 'b1:l2'], ['jira', '10000', '10001']])('%s: in another list or project, says where and creates nothing', async (id, first, second) => {
    const c = by(id)
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    await w.send(connectionId, 'tasks', { [c.place]: first, items: mark })
    const before = w.server.seen.length
    const again = await w.send(connectionId, 'tasks', { [c.place]: second, items: mark })
    expect(outcome(again)).toMatchObject([{ result: 'elsewhere', url: expect.stringMatching(/^https:/) }])
    expect(outcome(again)![0]!.where).toBeTruthy()
    expect(w.server.seen.slice(before).filter((r) => r.method !== 'GET' && !r.body.includes('query('))).toEqual([])
  })

  it.each(CASES)('$id: there already, says so, and says what differs now without changing it', async (c) => {
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark }
    const first = await w.send(connectionId, 'tasks', options)
    expect(outcome(await w.send(connectionId, 'tasks', options))).toMatchObject([{ result: 'existed', differs: [], url: first.url }])
    w.t.host.db.run("UPDATE tasks SET due_at = :due WHERE id = 't1'", { due: new Date(2027, 3, 1, 12).getTime() })
    expect(outcome(await w.send(connectionId, 'tasks', options))).toMatchObject([{ result: 'existed', differs: expect.arrayContaining(['due']) }])
    expect(creations(c)).toHaveLength(1)
  })
})

describe('after something went wrong, or changed', () => {
  const by = (id: string) => CASES.find((c) => c.id === id)!
  const items = (delivery: unknown) => (delivery as { items: { item: string; title: string; result: string; unassigned: boolean; code: string | null }[] }).items
  const changes = (from: number) => w.server.seen.slice(from).filter((r) => r.method !== 'GET' && !r.body.includes('query('))

  it.each(CASES)('$id: updates that one task only when asked, and the preview says it', async (c) => {
    const mark = record('t1', 'Enviar proposta')
    const other = record('t22', 'Agendar visita')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: `${mark},${other}`, ...(c.assigns ? { assign: '1' } : {}) }
    await w.send(connectionId, 'tasks', options)
    w.t.host.db.run('UPDATE tasks SET due_at = :due', { due: new Date(2027, 3, 1, 12).getTime() })
    const ask = await approve(connectionId, { ...options, items: mark, update: mark })
    expect(ask.fields).toBe('due')
    const { text } = await w.api.preview({ noteId: w.noteId, connectionId, action: 'tasks', options: ask, include: INCLUDE })
    expect(text).toContain('só o que está abaixo é substituído')
    expect(text).toContain('Data: 1 de abril de 2027')
    expect(text).not.toMatch(/Texto:|Responsável:|Título:/)
    const before = w.server.seen.length
    expect(items(await w.send(connectionId, 'tasks', ask))).toMatchObject([{ result: 'updated' }])
    expect(changes(before)).toHaveLength(1)
    // nothing differs any more, and the other one was not touched
    expect(items(await w.send(connectionId, 'tasks', options))).toMatchObject([{ result: 'existed', differs: [] }, { result: 'existed', differs: ['due'] }])
    expect(creations(c)).toHaveLength(2)
    expect((await w.api.lastDestination())!.options).toEqual({})
  })

  it.each(CASES)('$id: one item failing does not stop the rest, and it is named', async (c) => {
    const marks = [record('t1', 'Primeiro'), record('t22', 'Segundo'), record('t333', 'Terceiro')]
    const connectionId = await connect(c)
    w.server.state.override = (r) => (c.creates(r) && r.body.includes('Segundo') && !r.body.includes('Terceiro') ? { status: 400, json: {} } : null)
    const delivery = await w.send(connectionId, 'tasks', { [c.place]: c.value, items: marks.join(',') })
    expect(delivery).toMatchObject({ status: 'failed', errorCode: 'stopped_partway', cause: { code: 'rejected' } })
    expect(items(delivery)).toMatchObject([{ title: 'Primeiro', result: 'created' }, { title: 'Segundo', result: 'failed', code: 'rejected' }, { title: 'Terceiro', result: 'created' }])
  })

  it.each(['trello', 'clickup', 'todoist', 'jira', 'asana'])('%s: a task made before and not found now is not made again unasked', async (id) => {
    const c = by(id)
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark }
    await w.send(connectionId, 'tasks', options)
    // completed, archived or deleted there: the service lists nothing
    w.server.state.override = (r) => (r.method === 'GET' && /\/(tasks?|cards(\/open)?|jql)$/.test(r.path) ? { json: id === 'trello' ? [] : { data: [], results: [], tasks: [], issues: [], last_page: true } } : null)
    expect(items(await w.send(connectionId, 'tasks', options))).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(1)
    expect(items(await w.send(connectionId, 'tasks', { ...options, again: mark }))).toMatchObject([{ result: 'created' }])
    expect(creations(c)).toHaveLength(2)
  })

  it('says so before creating when Trello only gives the first 1,000 cards', async () => {
    const c = by('trello')
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    w.server.state.override = (r) => (r.path === '/1/lists/l1/cards' ? { json: Array.from({ length: 1000 }, (_, i) => ({ id: `x${i}`, desc: '' })) } : null)
    expect(items(await w.send(connectionId, 'tasks', { list: 'b1:l1', items: mark }))).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(0)
  })

  it.each(CASES.map((c) => c.id))('%s: asks after the person retries an answer that was lost and the task is not there', async (id) => {
    const c = by(id)
    const mark = record('t1', 'Ligar')
    const connectionId = await connect(c)
    // the request may or may not have arrived, and nothing is there to be found
    w.server.state.override = (r) => (c.creates(r) ? 'hang' : null)
    const first = await w.send(connectionId, 'tasks', { [c.place]: c.value, items: mark })
    w.server.state.override = null
    w.service.cancel(first.id)
    await w.api.retry({ id: first.id })
    await w.service.idle()
    expect(items((await w.api.delivery({ id: first.id }))!)).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(1)
  })

  it.each(CASES.filter((c) => c.assigns))('$id: after a lost answer records what was really made, unassigned included', async (c) => {
    const mark = record('t1', 'Enviar ata')
    w.t.host.db.run("UPDATE people SET email = 'x@desconhecido.com.br' WHERE email = 'marina@cliente.com.br'")
    const connectionId = await connect(c)
    loseAnswer(c)
    const first = await w.send(connectionId, 'tasks', { [c.place]: c.value, items: mark, assign: '1' })
    if (c.id === 'jira') await w.api.retry({ id: first.id })
    else { w.clock.at += 31_000; w.service.pump() }
    await w.service.idle()
    expect(items((await w.api.delivery({ id: first.id }))!)).toMatchObject([{ result: 'created', unassigned: true }])
    expect((await w.api.tasks({ noteId: w.noteId }))[0]!.sent).toMatchObject([{ unassigned: true }])
  })

  it('looks for a ClickUp owner only in the workspace of the list', async () => {
    const c = by('clickup')
    const mark = record('t1', 'Enviar ata')
    const connectionId = await connect(c)
    w.server.state.override = (r) => (r.path === '/api/v2/team'
      ? { json: { teams: [{ id: '8', name: 'Outra', members: [{ user: { id: 99, email: 'marina@cliente.com.br' } }] }, { id: '9', name: 'Empresa Demo', members: [] }] } }
      : null)
    expect(items(await w.send(connectionId, 'tasks', { list: '9:50', items: mark, assign: '1' }))).toMatchObject([{ result: 'created', unassigned: true }])
  })

  it('does not assign an Asana person who is not in the workspace of the project', async () => {
    const c = by('asana')
    const mark = record('t1', 'Enviar ata')
    const connectionId = await connect(c)
    w.server.state.override = (r) => (r.path.startsWith('/api/1.0/users/marina') ? { json: { data: { gid: 'u-9', workspaces: [{ gid: '77' }] } } } : null)
    expect(items(await w.send(connectionId, 'tasks', { project: '20', items: mark, assign: '1' }))).toMatchObject([{ result: 'created', unassigned: true }])
  })

  it('does not follow a redirect from the Jira address', async () => {
    w.server.state.override = () => ({ status: 302, headers: { location: 'https://demo.atlassian.net/elsewhere' } })
    await expect(w.api.connect({ provider: 'jira', fields: by('jira').fields })).rejects.toBeTruthy()
    expect(w.server.seen).toHaveLength(1)
  })
})

/** Requests to a service that read its list of tasks, and the list as it would answer when it has nothing. */
const LISTS: Record<string, { is(r: Seen): boolean; empty: unknown; /** where the text is, in each task listed */ text: string; list(json: any): any[] }> = {
  linear: { is: (r) => r.body.includes('issues(filter'), empty: { data: { issues: { nodes: [] } } }, text: 'description', list: (j) => j.data.issues.nodes },
  jira: { is: (r) => r.path.endsWith('/search/jql'), empty: { issues: [] }, text: 'description', list: (j) => j.issues.map((i: any) => i.fields) },
  asana: { is: (r) => r.method === 'GET' && r.path === '/api/1.0/tasks', empty: { data: [] }, text: 'notes', list: (j) => j.data },
  trello: { is: (r) => r.method === 'GET' && /\/cards(\/open)?$/.test(r.path), empty: [], text: 'desc', list: (j) => j },
  clickup: { is: (r) => r.method === 'GET' && r.path.endsWith('/task'), empty: { tasks: [], last_page: true }, text: 'description', list: (j) => j.tasks },
  todoist: { is: (r) => r.method === 'GET' && r.path === '/api/v1/tasks', empty: { results: [] }, text: 'description', list: (j) => j.results },
}
const answer = (id: string, r: Seen): any => structuredClone(modules.find((m) => m.provider.id === id)!.fake!({ method: r.method, url: new URL(`https://${r.host}${r.path}?${r.query}`), headers: r.headers, body: r.body })!.json)
const itemsOf_ = async (id: string) => (await w.api.delivery({ id }))!.items
const writes = (from: number) => w.server.seen.slice(from).filter((r) => r.method !== 'GET' && !r.body.includes('query('))

/** The service makes the task and the answer is lost; from then on it answers as `then` says. */
async function lost(c: Case, mark: string, then: (r: Seen) => ReturnType<NonNullable<typeof w.server.state.override>>): Promise<string> {
  const connectionId = await connect(c)
  w.server.state.override = (r) => {
    if (!c.creates(r)) return null
    answer(c.id, r)
    w.server.state.override = then
    return 'hang'
  }
  return (await w.send(connectionId, 'tasks', { [c.place]: c.value, items: mark })).id
}

describe.each(CASES)('$name, an answer that was lost', (c) => {
  // finished, archived or deleted there: the list has nothing
  const nothing = (r: Seen) => (LISTS[c.id]!.is(r) ? { json: LISTS[c.id]!.empty } : null)
  /** the next attempt, whoever starts it */
  const onwards = async (id: string) => {
    if ((await w.api.delivery({ id }))!.status === 'failed') await w.api.retry({ id })
    else w.service.pump()
    await w.service.idle()
  }

  it('is not made again when the next attempt comes much later', async () => {
    const id = await lost(c, record('t1', 'Ligar'), nothing)
    w.clock.at += 10 * 60_000
    await onwards(id)
    expect(await itemsOf_(id)).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(1)
  })

  it('is not made again moments later either, when it is already finished or still on its way', async () => {
    const id = await lost(c, record('t1', 'Ligar'), nothing)
    w.clock.at += 31_000
    await onwards(id)
    expect(await itemsOf_(id)).toMatchObject([{ result: 'unknown' }])
    // Linear is asked again under the same id, and refuses it: there is still one
    expect(creations(c)).toHaveLength(c.id === 'linear' ? 2 : 1)
  })

  it('is not made again after a restart, however soon', async () => {
    const id = await lost(c, record('t1', 'Ligar'), nothing)
    w.service.stop()
    w.clock.at += 31_000
    w.service.start()
    await onwards(id)
    expect(await itemsOf_(id)).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(1)
  })

  it('is not made again when the person retries later and the first attempt finds no network', async () => {
    const id = await lost(c, record('t1', 'Ligar'), nothing)
    w.service.cancel(id)
    let offline = true
    w.server.state.override = (r) => (offline && LISTS[c.id]!.is(r) ? 'hang' : nothing(r))
    await w.api.retry({ id })
    await w.service.idle()
    offline = false
    w.clock.at += 31_000
    await onwards(id)
    expect(await itemsOf_(id)).toMatchObject([{ result: 'unknown' }])
    expect(creations(c)).toHaveLength(1)
  })
})

describe('found in another place', () => {
  const ELSEWHERE: Record<string, (json: any) => void> = {
    linear: (j) => { for (const i of j.data.issues.nodes) i.team = { id: 't-9', name: 'Outro' } },
    jira: (j) => { for (const i of j.issues) i.fields.project = { id: '10009', name: 'Outro' } },
  }
  const by = (id: string) => CASES.find((c) => c.id === id)!

  it.each(['linear', 'jira'])('%s: a task moved after its answer was lost is said to exist there', async (id) => {
    const c = by(id)
    const delivery = await lost(c, record('t1', 'Ligar'), (r) => {
      if (!LISTS[id]!.is(r)) return null
      const json = answer(id, r)
      ELSEWHERE[id]!(json)
      return { json }
    })
    w.clock.at += 31_000
    if (id === 'jira') await w.api.retry({ id: delivery })
    else w.service.pump()
    await w.service.idle()
    expect(await itemsOf_(delivery)).toMatchObject([{ result: 'elsewhere', where: expect.stringContaining('Outro'), url: expect.stringMatching(/^https:/) }])
    expect(creations(c)).toHaveLength(1)
  })

  it('trello: a card moved to another list moments after its answer was lost is not made again', async () => {
    const c = by('trello')
    const mark = record('t1', 'Ligar')
    const delivery = await lost(c, mark, (r) => {
      if (!LISTS.trello!.is(r)) return null
      const cards = answer('trello', { ...r, path: '/1/boards/b1/cards/open' } as Seen).map((k: any) => (k.desc.includes(mark) ? { ...k, idList: 'l2' } : k))
      return { json: r.path.includes('/lists/') ? cards.filter((k: any) => k.idList === 'l1') : cards }
    })
    w.clock.at += 31_000
    w.service.pump()
    await w.service.idle()
    expect(await itemsOf_(delivery)).toMatchObject([{ result: 'elsewhere', where: 'Depois' }])
    expect(creations(c)).toHaveLength(1)
    expect((await w.api.tasks({ noteId: w.noteId }))[0]!.sent).toHaveLength(1)
  })

  it('linear: a refusal of the second request does not say the first one was not made', async () => {
    const c = by('linear')
    const delivery = await lost(c, record('t1', 'Ligar'), (r) => (LISTS.linear!.is(r) ? { json: LISTS.linear!.empty } : null))
    w.clock.at += 31_000
    w.service.pump()
    await w.service.idle()
    expect(await itemsOf_(delivery)).toMatchObject([{ result: 'unknown' }])
  })
})

describe.each(CASES)('$name, changing a task that is there', (c) => {
  const NOTE = 'Telefone novo: 5555-0000 (Joana)'
  /** what a colleague wrote in the task since */
  const written = (r: Seen) => {
    if (!LISTS[c.id]!.is(r)) return null
    const json = answer(c.id, r)
    for (const t of LISTS[c.id]!.list(json)) {
      if (c.id === 'jira') t.description.content.push({ type: 'paragraph', content: [{ type: 'text', text: NOTE }] })
      else t[LISTS[c.id]!.text] += `\n\n${NOTE}`
    }
    return { json }
  }
  const start = async () => {
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark }
    await w.send(connectionId, 'tasks', options)
    w.server.state.override = written
    w.t.host.db.run('UPDATE tasks SET due_at = :due', { due: new Date(2027, 3, 1, 12).getTime() })
    return { mark, connectionId, ask: { ...options, update: mark } }
  }

  it('shows both texts, starts with the text unticked and sends the date alone', async () => {
    const { connectionId, ask } = await start()
    const found = await w.api.compare({ noteId: w.noteId, connectionId, action: 'tasks', options: ask, include: INCLUDE })
    expect(found!.fields).toMatchObject([{ id: 'text', now: expect.stringContaining(NOTE), next: expect.stringContaining('Kickoff Aurora'), tick: false }, { id: 'due', now: '2027-03-10', next: '2027-04-01', tick: true }])
    const from = w.server.seen.length
    expect((await w.send(connectionId, 'tasks', await approve(connectionId, ask))).items).toMatchObject([{ result: 'updated', differs: ['text'] }])
    const [sent, ...more] = writes(from)
    expect(more).toEqual([])
    expect(sent!.body).not.toMatch(/Kickoff|Enviar proposta/)
  })

  it('replaces the text when that is ticked', async () => {
    const { connectionId, ask } = await start()
    const from = w.server.seen.length
    await w.send(connectionId, 'tasks', await approve(connectionId, ask, ['text']))
    expect(writes(from)).toHaveLength(1)
    expect(writes(from)[0]!.body).toContain('Kickoff Aurora')
    expect(writes(from)[0]!.body).not.toContain('Enviar proposta')
  })

  it('changes nothing when the task changed there after the person looked, or was never looked at', async () => {
    const { mark, connectionId, ask } = await start()
    w.server.state.override = null
    const approved = await approve(connectionId, ask)
    w.server.state.override = written
    const from = w.server.seen.length
    expect((await w.send(connectionId, 'tasks', approved)).items).toMatchObject([{ result: 'stale' }])
    expect((await w.send(connectionId, 'tasks', { ...ask, fields: 'due' })).items).toMatchObject([{ result: 'stale' }])
    expect((await w.send(connectionId, 'tasks', { ...ask, items: mark })).items).toMatchObject([{ result: 'existed' }])
    expect(writes(from)).toEqual([])
  })

  it('does not replace what a colleague wrote while another item of the same send was being made', async () => {
    const { mark, connectionId, ask } = await start()
    w.server.state.override = null
    const other = record('t22', 'Agendar visita')
    // it comes first
    w.t.host.db.run("UPDATE tasks SET created_at = 1 WHERE id = 't22'")
    const approved = await approve(connectionId, { ...ask, items: `${other},${mark}` }, ['due', 'text'])
    // it is written the moment the new one is asked for
    w.server.state.override = (r) => { if (c.creates(r)) w.server.state.override = written; return null }
    const from = w.server.seen.length
    const { items } = await w.send(connectionId, 'tasks', approved)
    expect(Object.fromEntries(items!.map((i) => [i.item, i.result]))).toEqual({ [other]: 'created', [mark]: 'stale' })
    expect(writes(from)).toHaveLength(1)
  })

  it('says a change whose answer was lost was made', async () => {
    const { connectionId, ask } = await start()
    w.server.state.override = null
    const approved = await approve(connectionId, ask)
    const before = w.server.seen.length
    w.server.state.override = (r) => {
      if (r.method === 'GET' || r.body.includes('query(')) return null
      answer(c.id, r)
      w.server.state.override = null
      return 'hang'
    }
    const { id } = await w.send(connectionId, 'tasks', approved)
    if (c.id === 'jira') await w.api.retry({ id })
    else { w.clock.at += 31_000; w.service.pump() }
    await w.service.idle()
    expect(await itemsOf_(id)).toMatchObject([{ result: 'updated' }])
    expect(writes(before)).toHaveLength(1)
  })
})

describe.each(CASES)('$name, an item that was reworded', (c) => {
  it('is offered the task it had, by the title that has there, and takes it over', async () => {
    const old = record('t1', 'Mandar contrato')
    const connectionId = await connect(c)
    const place = { [c.place]: c.value }
    const first = await w.send(connectionId, 'tasks', { ...place, items: old })
    const former = () => w.api.former({ noteId: w.noteId, connectionId, action: 'tasks', options: place, include: INCLUDE })
    expect(await former()).toEqual([])
    w.t.host.db.run("UPDATE tasks SET title = 'Mandar o contrato revisado'")
    expect(await former()).toEqual([{ item: old, title: 'Mandar contrato', url: first.url }])

    const mark = markOf(w.noteId, 'Mandar o contrato revisado')
    const ask = await approve(connectionId, { ...place, items: mark, update: mark, of: old })
    expect(ask.fields).toBe('title')
    const from = w.server.seen.length
    expect((await w.send(connectionId, 'tasks', ask)).items).toMatchObject([{ result: 'updated', url: first.url }])
    expect(writes(from)).toHaveLength(1)
    // from now on that is its task, though the reference in the text is the first one
    expect(await former()).toEqual([])
    expect((await w.send(connectionId, 'tasks', { ...place, items: mark })).items).toMatchObject([{ result: 'existed', differs: [], url: first.url }])
    expect(creations(c)).toHaveLength(1)
  })
})

describe.each(CASES)('$name, an item that mentions someone who got another name', (c) => {
  it('is still the one that was sent', async () => {
    const [ana] = w.notes.setPeople(w.noteId, [{ name: 'Ana', email: null }])
    w.notes.setUserDoc(w.noteId, markdownToDoc(`- [ ] Ligar para [Ana](acai:/person/${ana!.id})`))
    const connectionId = await connect(c), place = { [c.place]: c.value }
    const first = await w.send(connectionId, 'tasks', { ...place, items: markOf(w.noteId, 'Ligar para Ana') })
    w.t.host.db.run("UPDATE people SET name = 'Joana' WHERE id = :id", { id: ana!.id }); w.notes.refreshMentions([ana!.id])

    const mark = markOf(w.noteId, 'Ligar para Joana')
    expect((await w.api.tasks({ noteId: w.noteId })).find((i) => i.id === mark)).toMatchObject({ title: 'Ligar para Joana', sent: [{ url: first.url }] })
    expect(await w.api.former({ noteId: w.noteId, connectionId, action: 'tasks', options: place, include: INCLUDE })).toEqual([])
    expect((await w.send(connectionId, 'tasks', { ...place, items: mark })).items).toMatchObject([{ result: 'existed', url: first.url }])
    expect(creations(c)).toHaveLength(1)
  })
})

describe.each(CASES)('$name, an item reworded after its answer was lost', (c) => {
  it('is offered the task that was made, and takes it over', async () => {
    const old = record('t1', 'Mandar contrato')
    const connectionId = await connect(c)
    const place = { [c.place]: c.value }
    loseAnswer(c)
    const { id } = await w.send(connectionId, 'tasks', { ...place, items: old })
    w.t.host.db.run("UPDATE tasks SET title = 'Mandar o contrato revisado'")
    if ((await w.api.delivery({ id }))!.status === 'queued') w.service.cancel(id)
    const former = () => w.api.former({ noteId: w.noteId, connectionId, action: 'tasks', options: place, include: INCLUDE })
    expect(await former()).toMatchObject([{ item: old, title: 'Mandar contrato' }])
    const mark = markOf(w.noteId, 'Mandar o contrato revisado')
    expect((await w.send(connectionId, 'tasks', await approve(connectionId, { ...place, items: mark, update: mark, of: old }))).items).toMatchObject([{ result: 'updated' }])
    expect(await former()).toEqual([])
    expect((await w.send(connectionId, 'tasks', { ...place, items: mark })).items).toMatchObject([{ result: 'existed', differs: [] }])
    expect(creations(c)).toHaveLength(1)
  })
})

describe('what a service shows in its own way', () => {
  const by = (id: string) => CASES.find((c) => c.id === id)!
  /** The task is there, and `change` is what was done to it since. */
  const there = async (id: string, change: (task: any) => void) => {
    const c = by(id)
    const mark = record('t1', 'Enviar proposta')
    const connectionId = await connect(c)
    const options = { [c.place]: c.value, items: mark, update: mark }
    await w.send(connectionId, 'tasks', { [c.place]: c.value, items: mark })
    const since = (what: (task: any) => void) => {
      w.server.state.override = (r) => {
        if (!LISTS[id]!.is(r)) return null
        const json = answer(id, r)
        LISTS[id]!.list(json).forEach(what)
        return { json }
      }
    }
    since(change)
    const compare = () => w.api.compare({ noteId: w.noteId, connectionId, action: 'tasks', options, include: INCLUDE })
    return { connectionId, options, compare, since }
  }

  const NODES: [string, any][] = [
    ['a mention', { type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'a-2', text: '@Rui' } }] }],
    ['a link card', { type: 'blockCard', attrs: { url: 'https://exemplo.com' } }],
    ['a picture', { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'm-1' } }] }],
    ['a link', { type: 'paragraph', content: [{ type: 'text', text: 'ata', marks: [{ type: 'link', attrs: { href: 'https://exemplo.com' } }] }] }],
  ]
  it.each(NODES)('jira: does not offer to replace a text that has %s, and says it is there', async (_, node) => {
    const { connectionId, options, compare } = await there('jira', (t) => { t.description.content.push(node) })
    w.notes.update(w.noteId, { title: 'Kickoff Boreal' })
    w.t.host.db.run('UPDATE tasks SET due_at = :due', { due: new Date(2027, 3, 1, 12).getTime() })
    const found = (await compare())!
    expect(found.rich).toBe(true)
    expect(found.fields.find((f) => f.id === 'text')).toMatchObject({ tick: false, now: expect.stringContaining(node.content?.[0].type === 'mention' ? '@Rui' : 'Kickoff Aurora') })
    const from = w.server.seen.length
    expect((await w.send(connectionId, 'tasks', await approve(connectionId, options, ['text', 'due']))).items).toMatchObject([{ result: 'updated', differs: ['text'] }])
    const [sent, ...more] = writes(from)
    expect(more).toEqual([])
    expect(Object.keys(sent!.json.fields)).toEqual(['duedate'])
  })

  it('jira: notices a picture added after the person looked', async () => {
    const { connectionId, options, since } = await there('jira', () => undefined)
    w.t.host.db.run('UPDATE tasks SET due_at = :due', { due: new Date(2027, 3, 1, 12).getTime() })
    const approved = await approve(connectionId, options, ['due'])
    // inside a line, so the words stay the same
    since((t) => { t.description.content[0].content.push({ type: 'mediaInline', attrs: { id: 'm-1' } }) })
    expect((await w.send(connectionId, 'tasks', approved)).items).toMatchObject([{ result: 'stale' }])
  })

  it('jira: says the task changed when only the text was ticked and a mention was added since', async () => {
    const { connectionId, options, since } = await there('jira', () => undefined)
    w.notes.update(w.noteId, { title: 'Kickoff Boreal' })
    const approved = await approve(connectionId, options, ['text'])
    since((t) => { t.description.content.push({ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'a-2', text: '@Rui' } }] }) })
    const from = w.server.seen.length
    expect((await w.send(connectionId, 'tasks', approved)).items).toMatchObject([{ result: 'stale', differs: ['text'] }])
    expect(writes(from)).toEqual([])
  })

  it('jira: a text of lines alone can still be replaced', async () => {
    const { compare } = await there('jira', (t) => { t.description.content.push({ type: 'paragraph', content: [{ type: 'text', text: 'um' }, { type: 'hardBreak' }, { type: 'text', text: 'dois' }] }) })
    const found = (await compare())!
    expect(found.rich).toBe(false)
    expect(found.fields).toMatchObject([{ id: 'text', now: expect.stringContaining('um\ndois') }])
  })

  it('trello: a card due in the evening is due that day', async () => {
    const zone = process.env['TZ']
    process.env['TZ'] = 'America/Sao_Paulo'
    try {
      expect(new Date('2027-03-11T00:30:00.000Z').getDate()).toBe(10)
      // the 10th at 21:30
      const { compare } = await there('trello', (t) => { t.due = '2027-03-11T00:30:00.000Z' })
      expect((await compare())!.fields).toEqual([])
    } finally { if (zone === undefined) delete process.env['TZ']; else process.env['TZ'] = zone }
  })
})

describe('how a send of several items is told', () => {
  const trello = CASES.find((c) => c.id === 'trello')!
  const two = async () => {
    const marks = [record('t1', 'Ligar'), record('t22', 'Agendar')]
    const connectionId = await connect(trello)
    return { marks, connectionId, options: { list: 'b1:l1', items: marks.join(',') } }
  }
  const second = (r: Seen) => trello.creates(r) && r.body.includes('Agendar')
  const seen = (id: string) => w.api.delivery({ id })

  it('may have arrived, when one was lost and the next only had to wait, however it ends', async () => {
    const { connectionId, options } = await two()
    w.server.state.override = (r) => (second(r) ? { status: 429, json: {} } : trello.creates(r) ? 'hang' : null)
    const { id } = await w.send(connectionId, 'tasks', options)
    expect(await seen(id)).toMatchObject({ status: 'queued' })
    w.service.cancel(id)
    expect(await seen(id)).toMatchObject({ status: 'cancelled', errorCode: 'uncertain' })
  })

  it('was not stopped partway when the first was only found there', async () => {
    const { marks, connectionId, options } = await two()
    await w.send(connectionId, 'tasks', { list: 'b1:l1', items: marks[0]! })
    w.server.state.override = (r) => (second(r) ? { status: 400, json: {} } : null)
    expect(await w.send(connectionId, 'tasks', options)).toMatchObject({ status: 'failed', errorCode: 'rejected', cause: null, items: [{ result: 'existed' }, { result: 'failed' }] })
  })

  it('has nothing left that may have arrived once the lost one was found', async () => {
    const { connectionId, options } = await two()
    loseAnswer(trello)
    const lose = w.server.state.override!
    const refuse = (r: Seen) => (second(r) ? { status: 429, json: {} } : null)
    w.server.state.override = (r) => { const a = refuse(r) ?? lose(r); if (a === 'hang') w.server.state.override = refuse; return a }
    const { id } = await w.send(connectionId, 'tasks', options)
    expect(await seen(id)).toMatchObject({ status: 'queued' })
    w.clock.at += 31_000
    w.server.state.override = (r) => (second(r) ? { status: 400, json: {} } : null)
    w.service.pump(); await w.service.idle()
    expect(await seen(id)).toMatchObject({ status: 'failed', errorCode: 'stopped_partway', cause: { code: 'rejected' }, items: [{ result: 'created' }, { result: 'failed' }] })
  })

  it('stops before the next item when it is cancelled on its way', async () => {
    const { connectionId, options } = await two()
    w.server.state.override = (r) => { if (trello.creates(r)) w.service.cancel(w.t.host.db.get<{ id: string }>('SELECT id FROM deliveries')!.id); return null }
    expect(await w.send(connectionId, 'tasks', options)).toMatchObject({ status: 'cancelled', errorCode: 'stopped_partway', cause: null, items: [{ result: 'created' }] })
    expect(creations(trello)).toHaveLength(1)
  })

  it('is refused for a rule: the person picks the items each time', async () => {
    const { connectionId, options } = await two()
    expect(() => w.service.checkDestination({ connectionId, action: 'tasks', options, include: INCLUDE })).toThrow(expect.objectContaining({ code: 'per_note' }))
  })
})

describe('the words of an item', () => {
  it('are not kept with what was sent, and are not shown once the item is gone', async () => {
    const trello = CASES.find((c) => c.id === 'trello')!
    const marks = [record('t1', 'Assunto reservado'), record('t22', 'Outro assunto')]
    const connectionId = await connect(trello)
    w.server.state.override = (r) => (trello.creates(r) && r.body.includes('Outro') ? { status: 400, json: {} } : null)
    const { id } = await w.send(connectionId, 'tasks', { list: 'b1:l1', items: marks.join(',') })
    expect(JSON.stringify(w.t.host.db.all('SELECT * FROM deliveries'))).not.toMatch(/reservado|assunto/)
    // done is not gone
    w.t.host.db.run("UPDATE tasks SET status = 'done' WHERE id = 't1'")
    expect(await itemsOf_(id)).toMatchObject([{ title: 'Assunto reservado', result: 'created' }, { title: 'Outro assunto', result: 'failed' }])
    w.t.host.db.run("DELETE FROM tasks WHERE id = 't1'")
    expect(await itemsOf_(id)).toMatchObject([{ title: null }, { title: 'Outro assunto' }])
  })
})
