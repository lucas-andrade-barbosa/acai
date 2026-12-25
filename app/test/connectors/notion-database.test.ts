import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { htmlText } from '@main/modules/connectors/format'
import { notionMarkdown } from '@main/modules/connectors/notion-entry'
import { modules } from '@main/modules/connectors/registry'
import { setup, type World } from './harness'

let w: World
beforeEach(async () => { w = await setup() })
afterEach(() => w.dispose())
const include = { summary: true, notes: true, transcript: false, people: true }
const creations = () => w.server.seen.filter((r) => r.method === 'POST' && r.path === '/v1/pages')

async function connect() {
  const { connectionId } = await w.api.connect({ provider: 'notion', fields: { token: 'ntn_teste' } })
  const list = await w.api.choices({ connectionId, action: 'entry', option: 'database' })
  const database = (label: string) => list.find((c) => c.label === label)!.value
  const preview = (options: Record<string, string>) => w.api.preview({ noteId: w.noteId, connectionId, action: 'entry', options, include })
  return { connectionId, list, database, preview }
}
/** The item is made, and the answer never gets back. */
const loseAnswer = () => {
  const fake = modules.find((m) => m.provider.id === 'notion')!.fake!
  w.server.state.override = (r) => {
    if (r.method !== 'POST' || r.path !== '/v1/pages') return null
    fake({ method: r.method, url: new URL(`https://${r.host}${r.path}`), headers: r.headers, body: r.body })
    w.server.state.override = null
    return 'hang'
  }
}

describe('notion database item', () => {
  it('shows what goes into each property, and writes that and no other', async () => {
    const { connectionId, list, database, preview } = await connect()
    expect(list.map((c) => c.label)).toEqual(['Reuniões', 'Tarefas'])
    const { text } = await preview({ database: database('Reuniões') })
    expect(text).toContain('Banco de dados: Reuniões\nNome: Kickoff Aurora\nData: ')
    expect(text).toContain('Participantes: ')
    expect(text).toContain('\nStatus: Não iniciada (padrão do banco)\nNenhuma outra propriedade é preenchida.')
    const d = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    expect(d).toMatchObject({ status: 'done', url: expect.stringContaining('notion.so/item-') })
    const { json } = creations()[0]!
    expect(json.parent).toEqual({ type: 'data_source_id', data_source_id: 'ds-1' })
    expect(Object.keys(json.properties)).toEqual(['Nome', 'Data', 'Participantes'])
    expect(json.properties.Nome).toEqual({ title: [{ type: 'text', text: { content: 'Kickoff Aurora' } }] })
    expect(Date.parse(json.properties.Data.date.start)).not.toBeNaN()
    expect(text).toContain(`Participantes: ${json.properties.Participantes.rich_text[0].text.content}`)
    expect(json.markdown_version).toBe('v2')
    expect(json.markdown).toContain(`Ref. Açaí: ${d.id}`)
  })

  it('leaves a date that is not the meeting date alone', async () => {
    const { connectionId, database } = await connect()
    await w.send(connectionId, 'entry', { database: database('Tarefas') })
    expect(Object.keys(creations()[0]!.json.properties)).toEqual(['Tarefa'])
  })

  it('does not send to another database than the one previewed', async () => {
    const { connectionId, database, preview } = await connect()
    const { hash } = await preview({ database: database('Reuniões') })
    await expect(w.api.send({ noteId: w.noteId, connectionId, action: 'entry', options: { database: database('Tarefas') }, include, previewHash: hash })).rejects.toMatchObject({ code: 'preview_changed' })
    await expect(w.api.send({ noteId: w.noteId, connectionId, action: 'entry', options: {}, include, previewHash: (await preview({})).hash })).rejects.toMatchObject({ code: 'field_missing' })
    expect(creations()).toHaveLength(0)
  })

  it('writes nothing when a property it showed is gone', async () => {
    const { connectionId, database } = await connect()
    w.server.state.override = (r) => (r.path === '/v1/data_sources/ds-1' ? { json: { properties: { Nome: { type: 'title' }, Data: { type: 'rich_text' } } } } : null)
    expect(await w.send(connectionId, 'entry', { database: database('Reuniões') })).toMatchObject({ status: 'failed', errorCode: 'database_changed' })
    expect(creations()).toHaveLength(0)
  })

  it('makes one item when the answer is lost, on a retry and on a second send', async () => {
    const { connectionId, database } = await connect()
    const options = { database: database('Reuniões') }
    loseAnswer()
    const first = await w.send(connectionId, 'entry', options)
    expect(first).toMatchObject({ status: 'failed', errorCode: 'uncertain' })
    await w.api.retry({ id: first.id })
    await w.service.idle()
    expect(await w.api.delivery({ id: first.id })).toMatchObject({ status: 'done', url: expect.stringContaining('notion.so/item-') })
    expect(creations()).toHaveLength(1)

    loseAnswer()
    await w.send(connectionId, 'entry', options)
    w.t.host.ctx('test').use('notes').setUserDoc(w.noteId, { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Outra coisa.' }] }] })
    expect(await w.send(connectionId, 'entry', options)).toMatchObject({ status: 'failed', errorCode: 'already_there' })
    expect(creations()).toHaveLength(2)
  })

  /** What Notion answers for `path`; the rest as always. */
  const answer = (path: string | RegExp, json: unknown, status = 200) => {
    w.server.state.override = (r) => ((typeof path === 'string' ? r.path === path : path.test(r.path)) ? { status, json } : null)
  }
  const retry = async (id: string) => { await w.api.retry({ id }); await w.service.idle(); return w.api.delivery({ id }) }

  it('asks before making another when what was lost is not found', async () => {
    const { connectionId, database } = await connect()
    loseAnswer()
    const { id } = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    // archived, moved, or behind newer ones: Notion does not list it
    answer('/v1/data_sources/ds-1/query', { results: [] })
    w.clock.at += 3 * 86_400_000
    expect(await retry(id)).toMatchObject({ status: 'failed', errorCode: 'maybe_there' })
    expect(creations()).toHaveLength(1)
    // trying again is the answer
    expect(await retry(id)).toMatchObject({ status: 'done' })
    expect(creations()).toHaveLength(2)
  })

  it('is never named as stopped partway once the person was told', async () => {
    const { connectionId, database } = await connect()
    loseAnswer()
    const { id } = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    const refuse = (then: object | null) => { w.server.state.override = (r) => (r.path === '/v1/data_sources/ds-1/query' ? { json: { results: [] } } : r.method === 'POST' && r.path === '/v1/pages' ? then : null) }
    refuse(null)
    // its own words, without a second reason beside them
    expect(await retry(id)).toMatchObject({ status: 'failed', errorCode: 'maybe_there', cause: null })
    // refused this time: the first one may still be there
    refuse({ status: 403, json: {} })
    expect(await retry(id)).toMatchObject({ status: 'failed', errorCode: 'uncertain', errorMessage: null, cause: { code: 'forbidden' } })
    // waiting for another go, and cancelled
    refuse({ status: 429, json: {} })
    expect(await retry(id)).toMatchObject({ status: 'queued' })
    w.service.cancel(id)
    expect(await w.api.delivery({ id })).toMatchObject({ status: 'cancelled', errorCode: 'uncertain', errorMessage: null, cause: null })
    refuse(null)
    expect(await retry(id)).toMatchObject({ status: 'done' })
    expect(creations().length).toBe(4)
  })

  it('asks again when the second one is lost too', async () => {
    const { connectionId, database } = await connect()
    const lost = (r: { method: string; path: string }) => (r.path === '/v1/data_sources/ds-1/query' ? { json: { results: [] } } : r.method === 'POST' && r.path === '/v1/pages' ? 'hang' as const : null)
    w.server.state.override = lost
    const { id } = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    expect(await retry(id)).toMatchObject({ errorCode: 'maybe_there' })
    expect(await retry(id)).toMatchObject({ errorCode: 'uncertain' })
    expect(await retry(id)).toMatchObject({ errorCode: 'maybe_there' })
    expect(creations()).toHaveLength(2)
  })

  it('asks once when the note is sent again and the lost one is not found', async () => {
    const { connectionId, database } = await connect()
    const options = { database: database('Reuniões') }
    loseAnswer()
    await w.send(connectionId, 'entry', options)
    answer('/v1/data_sources/ds-1/query', { results: [] })
    const second = await w.send(connectionId, 'entry', options)
    expect(second).toMatchObject({ status: 'failed', errorCode: 'maybe_there' })
    expect(creations()).toHaveLength(1)
    expect(await retry(second.id)).toMatchObject({ status: 'done' })
  })

  it('knows the database by its id after it, or a property, got another name', async () => {
    const { connectionId, database } = await connect()
    const before = database('Reuniões')
    loseAnswer()
    const first = await w.send(connectionId, 'entry', { database: before })
    const renamed = { id: 'ds-1', title: [{ plain_text: 'Encontros' }], properties: { Título: { type: 'title' }, Quando: { type: 'date' } } }
    w.server.state.override = (r) => (r.path === '/v1/search' ? { json: { results: [renamed] } } : r.path === '/v1/data_sources/ds-1' ? { json: renamed } : null)
    const [now] = await w.api.choices({ connectionId, action: 'entry', option: 'database' })
    expect(now!.value).not.toBe(before)
    expect(await w.send(connectionId, 'entry', { database: now!.value })).toMatchObject({ status: 'failed', errorCode: 'already_there' })
    expect(await w.api.delivery({ id: first.id })).toMatchObject({ status: 'done' })
    expect(creations()).toHaveLength(1)
  })

  it('makes one in another database without asking about the first', async () => {
    const { connectionId, database } = await connect()
    loseAnswer()
    await w.send(connectionId, 'entry', { database: database('Reuniões') })
    expect(await w.send(connectionId, 'entry', { database: database('Tarefas') })).toMatchObject({ status: 'done' })
  })

  it('passes over a listed page it cannot open', async () => {
    const { connectionId, database } = await connect()
    loseAnswer()
    const { id } = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    const listed = modules.find((m) => m.provider.id === 'notion')!.fake!({ method: 'POST', url: new URL('https://api.notion.com/v1/data_sources/ds-1/query'), headers: { authorization: 'Bearer ntn_teste', 'notion-version': 'x' }, body: '{}' })!.json as { results: unknown[] }
    w.server.state.override = (r) => (r.path === '/v1/data_sources/ds-1/query' ? { json: { results: [{ id: 'gone' }, { id: 'closed' }, ...listed.results] } }
      : r.path === '/v1/pages/gone/markdown' ? { status: 404, json: {} } : r.path === '/v1/pages/closed/markdown' ? { status: 403, json: {} } : null)
    expect(await retry(id)).toMatchObject({ status: 'done', url: expect.stringContaining('notion.so/item-') })
    expect(creations()).toHaveLength(1)
  })

  it('still says so when the database itself is gone', async () => {
    const { connectionId, database } = await connect()
    loseAnswer()
    const { id } = await w.send(connectionId, 'entry', { database: database('Reuniões') })
    answer('/v1/data_sources/ds-1/query', {}, 404)
    expect(await retry(id)).toMatchObject({ status: 'failed', errorCode: 'uncertain', cause: { code: 'not_found' } })
    expect(creations()).toHaveLength(1)
  })

  it('shows a status only when Notion fills it, and writes nothing after its default changed', async () => {
    const { connectionId, preview } = await connect()
    const list = async (status: object) => {
      answer(/^\/v1\/(search|data_sources\/ds-1)$/, { id: 'ds-1', properties: { Nome: { type: 'title' }, Fase: { type: 'status', ...status } }, results: [{ id: 'ds-1', title: [{ plain_text: 'Reuniões' }], properties: { Nome: { type: 'title' }, Fase: { type: 'status', ...status } } }] })
      return (await w.api.choices({ connectionId, action: 'entry', option: 'database' }))[0]!.value
    }
    expect((await preview({ database: await list({ status: { default_option: null } }) })).text).not.toContain('Fase')
    expect((await preview({ database: await list({}) })).text).toContain('Fase: o padrão do banco')
    const database = await list({ status: { default_option: 'Aberta' } })
    expect((await preview({ database })).text).toContain('Fase: Aberta (padrão do banco)')
    await list({ status: { default_option: 'Feita' } })
    // listed as before, and changed by the time it is written
    const changed = w.server.state.override!
    w.server.state.override = (r) => (r.path === '/v1/search' ? null : changed(r))
    expect(await w.send(connectionId, 'entry', { database })).toMatchObject({ status: 'failed', errorCode: 'database_changed' })
    expect(creations()).toHaveLength(0)
  })

  it('tells databases of the same name apart, in the list and in the preview', async () => {
    const { connectionId, preview } = await connect()
    const named = (id: string, title: string, page?: string) => ({ id, title: [{ plain_text: title }], properties: { Nome: { type: 'title' } }, ...(page ? { database_parent: { type: 'page_id', page_id: page } } : {}) })
    w.server.state.override = (r) => {
      if (r.path === '/v1/search') return { json: { results: [named('ds-aaaaaa', 'Atas', 'p-1'), named('ds-bbbbbb', 'Atas', 'p-2'), named('ds-cccccc', 'Atas', 'p-2'), named('ds-dddddd', 'Atas', 'closed'), named('ds-eeeeee', 'Metas', 'p-1')] } }
      if (r.path === '/v1/pages/closed') return { status: 404, json: {} }
      const page = /^\/v1\/pages\/p-(\d)$/.exec(r.path)
      return page ? { json: { id: page[1], properties: { title: { type: 'title', title: [{ plain_text: `Cliente ${page[1]}` }] } } } } : null
    }
    const list = await w.api.choices({ connectionId, action: 'entry', option: 'database' })
    expect(list.map((c) => c.label)).toEqual(['Atas · Cliente 1', 'Atas · Cliente 2 · …bbbbbb', 'Atas · Cliente 2 · …cccccc', 'Atas', 'Metas'])
    expect((await preview({ database: list[0]!.value })).text).toContain('Banco de dados: Atas · Cliente 1\n')
    expect(w.server.seen.filter((r) => r.path.startsWith('/v1/pages/'))).toHaveLength(3)
  })

  it('does not turn text into a heading, a list, a line, an emoji or another character', () => {
    const line = (text: string) => notionMarkdown(text)
    expect(['\\# 1 lugar', '\\- 5%', '\\+ 5%', '10\\. andar', '3\\) opção', '\\---', ':ok: e &lt;b&gt;'].map(line)).toEqual(
      ['\\# 1 lugar', '\\- 5%', '\\+ 5%', '10\\. andar', '3\\) opção', '\\---', '\\:ok: e \\&lt;b\\&gt;'])
    expect(line('antes  \ndepois')).toBe('antes<br />depois')
    expect(line('#tag, 10.5 e -5')).toBe('#tag, 10.5 e -5')
  })

  it('keeps text as text: what the preview reads is what Notion is told to show', () => {
    const markdown = 'Custo de R$ 5 a_b <br> {x} [sic] e [aqui](acai:/cite/1)\n\n**forte** e [ata](https://exemplo.com)\n\n| A | B |\n| --- | --- |\n| 1 \\| 2 | 3 |\n\n- [ ] ligar\n  - amanhã\n\n```\n<div> $x\n```\n\n![quadro](acai-file:abc)'
    const sent = notionMarkdown(markdown)
    expect(sent).toBe('Custo de R\\$ 5 a\\_b \\<br\\> \\{x\\} \\[sic\\] e aqui\n\n**forte** e [ata](https://exemplo.com)\n\n| A | B |\n| --- | --- |\n| 1 \\| 2 | 3 |\n\n- [ ] ligar\n\t- amanhã\n\n```\n<div> $x\n```\n\n\\[🖼 quadro\\]')
    expect(htmlText(markdown)).toContain('Custo de R$ 5 a_b <br> {x} [sic] e aqui')
  })
})
