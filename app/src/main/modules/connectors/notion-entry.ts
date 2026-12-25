/**
 * A meeting as one item of a Notion database (a "data source" in the API). Only properties the database already has
 * are filled: its title, a date called like a meeting's date, and a text one for the people. A status that is not
 * filled gets the database's default from Notion, which the preview shows.
 * https://developers.notion.com/reference/post-search
 * https://developers.notion.com/reference/retrieve-a-data-source
 * https://developers.notion.com/reference/post-page
 * https://developers.notion.com/reference/query-a-data-source
 * https://developers.notion.com/reference/retrieve-page-markdown
 * https://developers.notion.com/reference/property-object#status
 * https://developers.notion.com/guides/data-apis/notion-flavored-markdown (`markdown_version: 'v2'`)
 */
import { z } from 'zod'
import { markdownToDoc } from '@shared/doc'
import type { DocNode } from '@shared/types'
import { htmlText, truncate } from './format'
import { action, DeliveryError, type Api, type Choice, type Connection, type Fake } from './provider'

const BASE = 'https://api.notion.com/v1'
export const VERSION = '2026-03-11'
export const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}`, 'notion-version': VERSION })

/** What is kept of the chosen database: its id and name, the names of the properties that get filled, and each status Notion fills by itself. */
interface Database { id: string; name: string; title: string; date: string; people: string; defaults: [string, string][] }
type Properties = Record<string, { type?: string; status?: { default_option?: string | null } }>
interface Source { id: string; title?: { plain_text?: string }[]; properties?: Properties; in_trash?: boolean; database_parent?: { page_id?: string } }
interface Page { id?: string; url?: string; properties?: Record<string, { type?: string; title?: { plain_text?: string }[] }> }

export const titleOf = (p: Page): string => Object.values(p.properties ?? {}).find((v) => v.type === 'title')?.title?.map((t) => t.plain_text ?? '').join('') || 'Sem título'

const DATE = /^(data|date|quando|when|data da reuni[aã]o|meeting date)$/i
const PEOPLE = /^(participantes|participants|attendees|presentes|pessoas|people)$/i

/** Each status and what it shows when nothing is written to it; '' when Notion does not say. One without a default stays empty. */
const defaultsOf = (properties: Properties = {}): [string, string][] => Object.entries(properties)
  .filter(([, p]) => p.type === 'status' && p.status?.default_option !== null)
  .map(([name, p]): [string, string] => [name, p.status?.default_option ?? '']).sort(([a], [b]) => (a < b ? -1 : 1))
const labelOf = (s: Source): string => truncate(s.title?.map((t) => t.plain_text ?? '').join('').trim() || 'Sem título', 80)
const value = (s: Source, label: string): string | null => {
  const all = Object.entries(s.properties ?? {})
  const title = all.find(([, p]) => p.type === 'title')?.[0]
  if (!title) return null
  const named = (type: string, name: RegExp): string => all.find(([n, p]) => p.type === type && name.test(n.trim()))?.[0] ?? ''
  return JSON.stringify([s.id, label, title, named('date', DATE), named('rich_text', PEOPLE), defaultsOf(s.properties)])
}
const stored = z.tuple([z.string().regex(/^[\w-]+$/), z.string(), z.string(), z.string(), z.string(), z.array(z.tuple([z.string(), z.string()]))])
function chosen(option: string | undefined): Database | null {
  try {
    const [id, name, title, date, people, defaults] = stored.parse(JSON.parse(option ?? ''))
    return { id, name, title, date, people, defaults }
  } catch { return null }
}

async function databases(connection: Connection, api: Api): Promise<Choice[]> {
  const all: Source[] = []
  let cursor: string | undefined
  for (let i = 0; i < 3; i++) {
    const found = await api.json<{ results?: Source[]; has_more?: boolean; next_cursor?: string | null }>(`${BASE}/search`, {
      method: 'POST', headers: headers(connection),
      json: { filter: { property: 'object', value: 'data_source' }, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
    })
    all.push(...(found.results ?? []).filter((s) => !s.in_trash && value(s, '')))
    if (!found.has_more || !found.next_cursor) break
    cursor = found.next_cursor
  }
  const labels = all.map(labelOf)
  const twice = (i: number): boolean => labels.indexOf(labels[i]!) !== labels.lastIndexOf(labels[i]!)
  // two with one name are told apart by the page they are in, and by their id where that is not enough
  const same = all.map((_, i) => i).filter(twice)
  const pages = new Map<string, string>()
  for (const id of new Set(same.flatMap((i) => all[i]!.database_parent?.page_id ?? []).slice(0, 20))) {
    const page = await seen(api.json<Page>(`${BASE}/pages/${encodeURIComponent(id)}`, { headers: headers(connection) }))
    if (page) pages.set(id, truncate(titleOf(page), 60))
  }
  for (const i of same) {
    const page = pages.get(all[i]!.database_parent?.page_id ?? '')
    if (page) labels[i] += ` · ${page}`
  }
  for (const i of all.map((_, i) => i).filter(twice)) labels[i] += ` · …${all[i]!.id.slice(-6)}`
  return all.map((s, i) => ({ value: value(s, labels[i]!)!, label: labels[i]! }))
}
/** A page the connection cannot open, or that is gone, says nothing about the others. */
const seen = <T>(answer: Promise<T>): Promise<T | null> => answer.catch((e: unknown) => {
  if (e instanceof DeliveryError && (e.code === 'not_found' || e.code === 'forbidden')) return null
  throw e
})

const escape = (s: string): string => s.replace(/[\\`*_~$[\]<>{}|^]|&(?=#?\w+;)|:(?=[\w+-]+:)/g, '\\$&')
/** Text that begins like a heading, a list or a line would become one. */
const plain = (line: string): string => line.replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=\s|$)|-(?=[-\s]*$)|=+(?=\s*$))/, '$1\\$2').replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2')
/**
 * The note as Notion-flavoured Markdown in which its text stays text: what `htmlText` shows in the preview is what
 * the page says. Links that only mean something inside the app are left as words.
 */
export function notionMarkdown(markdown: string): string {
  if (!markdown.trim()) return ''
  const inline = (nodes: DocNode[] = []): string => nodes.map((n) => {
    if (n.type === 'hardBreak') return '<br />'
    if (n.type !== 'text') return inline(n.content)
    // spaces stay outside the marks, or Markdown does not read them as marks
    const [, before, words, after] = /^(\s*)([^]*?)(\s*)$/.exec(n.text ?? '')!
    if (!words) return n.text ?? ''
    const marks = n.marks ?? []
    let out = marks.some((m) => m.type === 'code') ? `\`${words}\`` : escape(words)
    for (const m of marks) {
      const href = String(m.attrs?.href ?? '')
      if (m.type === 'bold') out = `**${out}**`
      else if (m.type === 'italic') out = `*${out}*`
      else if (m.type === 'strike') out = `~~${out}~~`
      else if (m.type === 'link' && /^(https?:|mailto:)/i.test(href)) out = `[${out}](${href})`
    }
    return `${before}${out}${after}`
  }).join('')
  const item = (n: DocNode, bullet: string): string => {
    const [first, ...rest] = n.content ?? []
    // what belongs to an item sits one tab deeper
    return [bullet + plain(inline(first?.content)), ...rest.map((c) => block(c).replace(/^/gm, '\t'))].join('\n')
  }
  const block = (n: DocNode): string => {
    switch (n.type) {
      case 'heading': return `${'#'.repeat(Number(n.attrs?.level ?? 1))} ${inline(n.content)}`
      case 'bulletList': return (n.content ?? []).map((i) => item(i, '- ')).join('\n')
      case 'orderedList': return (n.content ?? []).map((i, k) => item(i, `${Number(n.attrs?.start ?? 1) + k}. `)).join('\n')
      case 'taskList': return (n.content ?? []).map((i) => item(i, i.attrs?.checked ? '- [x] ' : '- [ ] ')).join('\n')
      case 'blockquote': return (n.content ?? []).map(block).join('\n').split('\n').map((l) => `> ${l}`).join('\n')
      case 'codeBlock': return `\`\`\`${String(n.attrs?.language ?? '')}\n${(n.content ?? []).map((t) => t.text ?? '').join('')}\n\`\`\``
      case 'horizontalRule': return '---'
      case 'image': return escape(`[🖼${n.attrs?.alt ? ` ${String(n.attrs.alt)}` : ''}]`)
      case 'table': {
        const rows = (n.content ?? []).map((r) => `| ${(r.content ?? []).map((c) => (c.content ?? []).map((p) => inline(p.content)).join('<br />')).join(' | ')} |`)
        return [rows[0], `|${' --- |'.repeat(n.content?.[0]?.content?.length ?? 1)}`, ...rows.slice(1)].join('\n')
      }
      default: return plain(inline(n.content))
    }
  }
  return (markdownToDoc(markdown).content ?? []).map(block).join('\n\n')
}

/** The line that lets a later try know the item is its own. */
const reference = (mark: string): string => `Ref. Açaí: ${mark}`

interface Filled { name: string; type: 'title' | 'date' | 'rich_text'; shown: string; value: string }
interface Entry { lang: 'pt-BR' | 'en'; database: Database | null; properties: Filled[]; body: string }

export const entryAction = action<Entry>({
  id: 'entry', label: { pt: 'Criar item em um banco de dados', en: 'Create a database item' },
  options: [{ id: 'database', label: { pt: 'Banco de dados', en: 'Database' }, type: 'choice', choices: databases }],
  compose(note, options) {
    const database = chosen(options.database)
    const properties: Filled[] = []
    const fill = (name: string, type: Filled['type'], shown: string, value = shown) => { if (name && shown) properties.push({ name, type, shown, value }) }
    if (database) {
      const title = truncate(note.title, 1900)
      fill(database.title, 'title', title)
      fill(database.date, 'date', note.date, new Date(note.startedAt ?? note.event?.startsAt ?? note.createdAt).toISOString())
      fill(database.people, 'rich_text', truncate(note.people.map((p) => p.name || p.email).filter(Boolean).join(', '), 1900))
    }
    return { lang: note.lang, database, properties, body: note.body }
  },
  show({ lang, database, properties, body }) {
    const en = lang === 'en'
    if (!database) return en ? 'Choose a database to see what goes into each property. If none is listed, share one with the connection in Notion.'
      : 'Escolha um banco de dados para ver o que vai em cada propriedade. Se nenhum aparecer, compartilhe um com a conexão no Notion.'
    return [
      [`${en ? 'Database' : 'Banco de dados'}: ${database.name}`, ...properties.map((p) => `${p.name}: ${p.shown}`),
        ...database.defaults.map(([name, option]) => `${name}: ${option ? `${option} (${en ? 'the default of the database' : 'padrão do banco'})` : en ? 'the default of the database' : 'o padrão do banco'}`),
        en ? 'No other property is filled in.' : 'Nenhuma outra propriedade é preenchida.'].join('\n'),
      htmlText(body),
      reference(en ? '(the code of this send)' : '(código deste envio)'),
    ].filter(Boolean).join('\n\n')
  },
  place: (options) => chosen(options.database)?.id ?? '',
  async find({ connection, api, options, mark }) {
    const database = chosen(options.database)
    if (!database) return null
    // what a lost answer left is among the newest; a page's text is the only place that says whose it is
    const newest = await api.json<{ results?: Page[] }>(`${BASE}/data_sources/${database.id}/query`, {
      method: 'POST', headers: headers(connection), json: { sorts: [{ timestamp: 'created_time', direction: 'descending' }], page_size: 20 },
    })
    for (const page of newest.results ?? []) {
      const text = await seen(api.json<{ markdown?: string }>(`${BASE}/pages/${encodeURIComponent(page.id ?? '')}/markdown`, { headers: headers(connection) }))
      if (text?.markdown?.includes(reference(mark))) return page.url ? { url: page.url } : {}
    }
    // moved, archived, in the trash, or behind newer ones: Notion does not say
    return 'unsure'
  },
  async run({ connection, api, payload, deliveryId, step }) {
    const { database, properties, body } = payload
    const url = await step('entry', async () => {
      // a property renamed or removed, or another default, since it was chosen: nothing is written, and the person looks again
      const now = database ? (await api.json<Source>(`${BASE}/data_sources/${database.id}`, { headers: headers(connection) })).properties : undefined
      if (!database || properties.some((p) => now?.[p.name]?.type !== p.type) || JSON.stringify(defaultsOf(now)) !== JSON.stringify(database.defaults)) throw new DeliveryError('database_changed', 'The database changed since it was chosen. Choose it again and look at the preview.')
      const page = await api.json<Page>(`${BASE}/pages`, {
        method: 'POST', headers: headers(connection),
        json: {
          parent: { type: 'data_source_id', data_source_id: database.id },
          properties: Object.fromEntries(properties.map((p) => [p.name, p.type === 'date' ? { date: { start: p.value } } : { [p.type]: [{ type: 'text', text: { content: p.value } }] }])),
          markdown: [notionMarkdown(body), reference(deliveryId)].filter(Boolean).join('\n\n'),
          markdown_version: 'v2',
        },
      })
      if (!page.id) throw new DeliveryError('bad_answer', 'Notion did not confirm the page.', 'maybe')
      return page.url ?? ''
    })
    return url ? { url } : {}
  },
})

const sources = [
  { object: 'data_source', id: 'ds-1', title: [{ plain_text: 'Reuniões' }], properties: { Nome: { type: 'title' }, Data: { type: 'date' }, Participantes: { type: 'rich_text' }, Status: { type: 'status', status: { default_option: 'Não iniciada' } } } },
  { object: 'data_source', id: 'ds-2', title: [{ plain_text: 'Tarefas' }], properties: { Tarefa: { type: 'title' }, Prazo: { type: 'date' } } },
]
const items: { id: string; source: string; markdown: string }[] = []
/** The database part of the stand-in for Notion; null for what is not about databases. */
export const fakeDatabase: Fake = ({ method, url, body }) => {
  const sent = body ? (JSON.parse(body) as { filter?: { value?: string }; parent?: { data_source_id?: string }; properties?: Record<string, unknown>; markdown?: string }) : {}
  if (method === 'POST' && url.pathname === '/v1/search' && sent.filter?.value === 'data_source') return { json: { results: sources, has_more: false } }
  const [, , kind, id, part] = url.pathname.split('/')
  if (kind === 'data_sources') {
    const source = sources.find((s) => s.id === id)
    if (!source) return { status: 404, json: { code: 'object_not_found' } }
    if (method === 'POST' && part === 'query') return { json: { results: items.filter((i) => i.source === id).reverse().map((i) => ({ object: 'page', id: i.id, url: `https://www.notion.so/${i.id}` })) } }
    return { json: source }
  }
  if (method === 'GET' && kind === 'pages' && part === 'markdown') return { json: { object: 'page_markdown', id, markdown: items.find((i) => i.id === id)?.markdown ?? '' } }
  const source = sources.find((s) => s.id === sent.parent?.data_source_id)
  if (method === 'POST' && url.pathname === '/v1/pages' && sent.parent?.data_source_id !== undefined) {
    if (!source || Object.keys(sent.properties ?? {}).some((n) => !(n in source.properties)) || typeof sent.markdown !== 'string') return { status: 400, json: { code: 'validation_error' } }
    const made = { id: `item-${items.length + 1}`, source: source.id, markdown: sent.markdown }
    items.push(made)
    return { json: { object: 'page', id: made.id, url: `https://www.notion.so/${made.id}` } }
  }
  return null
}
