/**
 * Attio, with a workspace access token: a note on each person who was in the meeting.
 * https://docs.attio.com/rest-api/endpoint-reference/meta/identify
 * https://docs.attio.com/rest-api/endpoint-reference/notes/create-a-note
 * https://docs.attio.com/rest-api/guides/filtering-and-sorting
 * https://docs.attio.com/rest-api/endpoint-reference/notes/update-a-note (and get-a-note), to bring a note up to date
 */
import { markdownWords, withPeople } from '../format'
import { contacts, notLookedUp } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type Made, type ProviderModule } from '../provider'

const BASE = 'https://api.attio.com/v2'
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}` })

/** what the stand-in was given, so it can be read back */
const kept = new Map<string, { title: string; content_markdown: string }>()

interface Person { id?: { record_id?: string }; web_url?: string; values?: { name?: { full_name?: string }[] } }

const query = async (connection: Connection, api: Api, filter: object, limit: number): Promise<Person[]> =>
  (await api.json<{ data?: Person[] }>(`${BASE}/objects/people/records/query`, { method: 'POST', headers: headers(connection), json: { filter, limit } })).data ?? []

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.attio.com') return null
  const known = /^Bearer attio_/.test(h.authorization ?? '')
  if (method === 'GET' && url.pathname === '/v2/self') return { json: known ? { active: true, workspace_name: 'Empresa Demo', workspace_id: 'w-1' } : { active: false } }
  if (!known) return { status: 401, json: { message: 'Invalid token' } }
  if (method === 'POST' && url.pathname === '/v2/objects/people/records/query') {
    const email = (JSON.parse(body) as { filter?: { email_addresses?: string } }).filter?.email_addresses
    if (email?.endsWith('@desconhecido.com.br')) return { json: { data: [] } }
    const id = email?.split('@')[0] ?? 'marina'
    return { json: { data: [{ id: { record_id: `r-${id}` }, web_url: `https://app.attio.com/demo/person/r-${id}`, values: { name: [{ full_name: id }] } }] } }
  }
  if (method === 'POST' && url.pathname === '/v2/notes') {
    const data = (JSON.parse(body) as { data?: Record<string, string> }).data
    if (!data?.parent_record_id || data.parent_object !== 'people' || data.format !== 'markdown' || !data.title || !data.content) return { status: 400, json: { message: 'Body payload validation error.' } }
    const id = `n-${kept.size + 1}`
    kept.set(id, { title: data.title, content_markdown: data.content })
    return { json: { data: { id: { note_id: id } } } }
  }
  const one = /^\/v2\/notes\/([^/]+)$/.exec(url.pathname)?.[1]
  if (one && kept.has(one)) {
    if (method === 'PATCH') {
      const data = (JSON.parse(body) as { data: { title: string; content: string } }).data
      kept.set(one, { title: data.title, content_markdown: data.content })
    }
    return { json: { data: kept.get(one) } }
  }
  return { status: 404, json: { message: 'not found' } }
}

export default {
  fake,
  provider: {
    id: 'attio', name: 'Attio', category: 'crm',
    description: { pt: 'Anexe a nota às pessoas que participaram.', en: 'Attach the note to the people who took part.' },
    helpUrl: 'https://app.attio.com/_/settings/developers',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token de acesso do workspace', en: 'Workspace access token' }, type: 'secret' }] },
    async connect(connection, api) {
      const self = await api.json<{ active?: boolean; workspace_name?: string; workspace_id?: string }>(`${BASE}/self`, { headers: headers(connection) })
      // an unknown token is answered with 200 and `active: false`
      if (!self.active) throw new DeliveryError('auth_expired', 'Attio does not recognise this token.')
      return { account: self.workspace_name || 'Attio', identity: self.workspace_id || self.workspace_name || 'Attio' }
    },
    async search(connection, api, text) {
      return (await query(connection, api, { name: { full_name: { $contains: text } } }, 10))
        .map((p) => ({ title: p.values?.name?.[0]?.full_name ?? 'Sem nome', ...(p.web_url ? { url: p.web_url } : {}) }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar nas pessoas', en: 'Add a note to the people' },
      people: 'lookup',
      compose: (note) => ({ lang: note.lang, emails: contacts(note), more: notLookedUp(note), title: note.title, content: `*${note.date}*\n\n${note.body}` }),
      show: (p) => withPeople(p.lang, { pt: 'Contatos procurados', en: 'Contacts looked up' }, p.emails, `# ${p.title}\n${p.content}`, p.more),
      records: {
        async read(connection, api, id) {
          const { data } = await api.json<{ data?: { title?: string; content_markdown?: string } }>(`${BASE}/notes/${encodeURIComponent(id)}`, { headers: headers(connection) })
          return typeof data?.content_markdown === 'string' ? `${data.title ?? ''}\n${data.content_markdown}` : undefined
        },
        write: async (connection, api, id, payload) => { await api.json(`${BASE}/notes/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(connection), json: { data: { title: payload.title, format: 'markdown', content: payload.content } } }) },
        next: (p) => `${p.title}\n${p.content}`, words: markdownWords,
        // the content goes back as Markdown, and Attio's API neither gives nor takes a picture someone put in the note there
        alwaysLoses: true,
        loses: async () => [{ what: 'pictures', names: [] }],
      },
      async run({ connection, api, payload, step, remember }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        const made: Made[] = []
        let first: string | undefined
        let found = 0
        for (const email of payload.emails) {
          // looked up again on every try: a person added after "no match" is found
          const [record] = await query(connection, api, { email_addresses: email }, 1)
          const match = record?.id?.record_id ? { id: record.id.record_id, url: record.web_url ?? '' } : null
          if (!match) continue
          const note = await step(`note:${match.id}`, async () => {
            const created = await api.json<{ data?: { id?: { note_id?: string } } }>(`${BASE}/notes`, {
              method: 'POST', headers: headers(connection),
              json: { data: { parent_object: 'people', parent_record_id: match.id, title: payload.title, format: 'markdown', content: payload.content } },
            })
            const id = created.data?.id?.note_id
            return id ? remember(id, email) : null
          }, email)
          if (note && !made.some((m) => m.id === note.id)) made.push(note)
          found++
          first ||= match.url
        }
        if (!found) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        return { ...(first ? { url: first } : {}), made }
      },
    })],
  },
} satisfies ProviderModule
