/**
 * Pipedrive, with a personal API token: a note on each person who was in the meeting.
 * https://pipedrive.readme.io/docs/core-api-concepts-authentication
 * https://developers.pipedrive.com/docs/api/v1/Persons (search, v2) and /Notes (v1)
 */
import { escapeHtml, forContacts, htmlWords, markdownToHtml } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type Made, type ProviderModule } from '../provider'

const headers = (c: Connection) => ({ 'x-api-token': c.credentials.token! })

/** The company's own address, learned from the account. The token is only ever sent to pipedrive.com. */
const base = (c: Connection): string => {
  const domain = c.config.domain ?? ''
  if (!/^[a-z0-9-]+$/i.test(domain)) throw new DeliveryError('not_connected', 'Connect Pipedrive again.')
  return `https://${domain}.pipedrive.com`
}

const noteHtml = (p: { title: string; date: string; body: string }): string => `<p><strong>${escapeHtml(p.title)}</strong><br>${escapeHtml(p.date)}</p>${markdownToHtml(p.body)}`
/** what the stand-in was given, so it can be read back */
const kept = new Map<string, string>()

interface Found { data?: { items?: { item?: { id: number; name?: string } }[] } }

const find = async (connection: Connection, api: Api, term: string, extra: Record<string, string>): Promise<{ id: number; name?: string }[]> =>
  ((await api.json<Found>(`${base(connection)}/api/v2/persons/search?${new URLSearchParams({ term, ...extra })}`, { headers: headers(connection) })).data?.items ?? []).flatMap((i) => (i.item ? [i.item] : []))

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (!/(^|\.)pipedrive\.com$/.test(url.hostname)) return null
  if (!/^pd-|^[a-f0-9]{40}$/.test(h['x-api-token'] ?? '')) return { status: 401, json: { success: false, error: 'unauthorized access' } }
  if (method === 'GET' && url.pathname === '/v1/users/me') return { json: { success: true, data: { company_domain: 'empresa-demo', company_name: 'Empresa Demo' } } }
  if (method === 'GET' && url.pathname === '/api/v2/persons/search') {
    const term = url.searchParams.get('term') ?? ''
    if (term.endsWith('@desconhecido.com.br')) return { json: { success: true, data: { items: [] } } }
    return { json: { success: true, data: { items: [{ item: { id: term.startsWith('rafael') ? 8 : 7, name: term.split('@')[0] } }] } } }
  }
  if (method === 'POST' && url.pathname === '/api/v1/notes') {
    const sent = JSON.parse(body) as { content?: string; person_id?: number }
    if (!sent.content || !sent.person_id) return { status: 400, json: { success: false, error: 'content is required' } }
    const id = kept.size + 1
    kept.set(String(id), sent.content)
    return { status: 201, json: { success: true, data: { id } } }
  }
  const one = /^\/api\/v1\/notes\/(\d+)$/.exec(url.pathname)?.[1]
  if (one && kept.has(one)) {
    if (method === 'PUT') kept.set(one, (JSON.parse(body) as { content: string }).content)
    return { json: { success: true, data: { id: Number(one), content: kept.get(one), active_flag: true } } }
  }
  return { status: 404, json: { success: false, error: 'not found' } }
}

export default {
  fake,
  provider: {
    id: 'pipedrive', name: 'Pipedrive', category: 'crm',
    description: { pt: 'Anexe a nota às pessoas que participaram.', en: 'Attach the note to the people who took part.' },
    helpUrl: 'https://pipedrive.readme.io/docs/how-to-find-the-api-token',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token pessoal da API', en: 'Personal API token' }, type: 'secret' }] },
    async connect(connection, api) {
      // the one request that does not need the company's own address yet
      const me = await api.json<{ data?: { company_domain?: string; company_name?: string } }>('https://api.pipedrive.com/v1/users/me', { headers: headers(connection) })
      const domain = me.data?.company_domain
      if (!domain) throw new DeliveryError('bad_answer', 'Pipedrive did not name the company.')
      return { account: me.data?.company_name || domain, identity: domain.toLowerCase(), config: { domain } }
    },
    async search(connection, api, query) {
      return (await find(connection, api, query, { limit: '10' })).map((p) => ({ title: p.name ?? String(p.id), url: `${base(connection)}/person/${p.id}` }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar nas pessoas', en: 'Add a note to the people' },
      people: 'lookup',
      compose: forCrm,
      show: forContacts,
      records: {
        async read(connection, api, id) {
          const found = await api.json<{ data?: { content?: string; active_flag?: boolean } }>(`${base(connection)}/api/v1/notes/${encodeURIComponent(id)}`, { headers: headers(connection) })
          // a deleted note may still be readable, marked as no longer active: the published reference does not say, so this is only a guard
          if (found.data?.active_flag === false) throw new DeliveryError('not_found', 'The note was deleted.')
          return found.data?.content ?? undefined
        },
        write: async (connection, api, id, payload) => { await api.json(`${base(connection)}/api/v1/notes/${encodeURIComponent(id)}`, { method: 'PUT', headers: headers(connection), json: { content: noteHtml(payload) } }) },
        next: noteHtml, words: htmlWords,
      },
      async run({ connection, api, payload, step, remember }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        const content = noteHtml(payload)
        const made: Made[] = []
        let first = 0
        for (const email of payload.emails) {
          // looked up again on every try: a person added after "no match" is found
          const id = (await find(connection, api, email, { fields: 'email', exact_match: 'true', limit: '1' }))[0]?.id ?? 0
          if (!id) continue
          const note = await step(`note:${id}`, async () => {
            const created = await api.json<{ data?: { id?: number } }>(`${base(connection)}/api/v1/notes`, { method: 'POST', headers: headers(connection), json: { content, person_id: id } })
            return created.data?.id ? remember(String(created.data.id), email) : null
          }, email)
          if (note && !made.some((m) => m.id === note.id)) made.push(note)
          first ||= id
        }
        if (!first) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        return { url: `${base(connection)}/person/${first}`, made }
      },
    })],
  },
} satisfies ProviderModule
