/**
 * HubSpot, with a private app access token: a note on the contacts who were in the meeting.
 * https://developers.hubspot.com/docs/api-reference/latest/crm/activities/notes/guide
 * https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm
 * A note is read again and rewritten by its id (GET and PATCH on the same address) to bring it up to date.
 */
import { escapeHtml, forContacts, htmlWords, markdownToHtml, truncate } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://api.hubapi.com'
/** the association HubSpot defines from a note to a contact */
const NOTE_TO_CONTACT = 202
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}` })

interface Contact { id: string; properties?: { email?: string; firstname?: string; lastname?: string } }

async function search(connection: Connection, api: Api, body: object): Promise<Contact[]> {
  const found = await api.json<{ results?: Contact[] }>(`${BASE}/crm/v3/objects/contacts/search`, {
    method: 'POST', headers: headers(connection), json: { properties: ['email', 'firstname', 'lastname'], ...body },
  })
  return found.results ?? []
}

const noteHtml = (p: { title: string; date: string; body: string }): string =>
  truncate(`<p><strong>${escapeHtml(p.title)}</strong><br>${escapeHtml(p.date)}</p>${markdownToHtml(p.body)}`, 65_000)
/** what the stand-in was given, so it can be read back */
const kept = new Map<string, string>()

const contactUrl = (connection: Connection, id: string): string => `https://app.hubspot.com/contacts/${connection.config.portalId}/record/0-1/${id}`

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.hubapi.com') return null
  if (!/^Bearer pat-/.test(h.authorization ?? '')) return { status: 401, json: { message: 'Authentication credentials not found.' } }
  if (method === 'GET' && url.pathname === '/account-info/v3/details') return { json: { portalId: 123456 } }
  if (method === 'POST' && url.pathname === '/crm/v3/objects/contacts/search') {
    const value = (JSON.parse(body) as { filterGroups?: { filters?: { value?: string }[] }[] }).filterGroups?.[0]?.filters?.[0]?.value
    // anyone at a demo customer is known
    return { json: { results: value && !value.endsWith('@desconhecido.com.br') ? [{ id: `c-${value.split('@')[0]}`, properties: { email: value } }] : [] } }
  }
  if (method === 'POST' && url.pathname === '/crm/v3/objects/notes') {
    const sent = JSON.parse(body) as { properties?: { hs_timestamp?: string; hs_note_body?: string }; associations?: unknown[] }
    if (!sent.properties?.hs_timestamp || !sent.properties.hs_note_body || !sent.associations?.length) return { status: 400, json: { message: 'Property values were not valid' } }
    const id = `n-${kept.size + 1}`
    kept.set(id, sent.properties.hs_note_body)
    return { status: 201, json: { id } }
  }
  const one = /^\/crm\/v3\/objects\/notes\/([^/]+)$/.exec(url.pathname)?.[1]
  if (one && kept.has(one)) {
    if (method === 'PATCH') kept.set(one, (JSON.parse(body) as { properties: { hs_note_body: string } }).properties.hs_note_body)
    return { json: { id: one, properties: { hs_note_body: kept.get(one) } } }
  }
  return { status: 404, json: { message: 'not found' } }
}

export default {
  fake,
  provider: {
    id: 'hubspot', name: 'HubSpot', category: 'crm',
    description: { pt: 'Anexe a nota aos contatos que participaram.', en: 'Attach the note to the contacts who took part.' },
    helpUrl: 'https://developers.hubspot.com/docs/apps/legacy-apps/private-apps/overview',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token de acesso do app privado', en: 'Private app access token' }, type: 'secret', placeholder: 'pat-na1-…' }] },
    async connect(connection, api) {
      const account = await api.json<{ portalId?: number }>(`${BASE}/account-info/v3/details`, { headers: headers(connection) })
      if (!account.portalId) throw new DeliveryError('bad_answer', 'HubSpot did not name the account.')
      return { account: `HubSpot ${account.portalId}`, identity: String(account.portalId), config: { portalId: String(account.portalId) } }
    },
    async search(connection, api, query) {
      const found = await search(connection, api, { query, limit: 10 })
      return found.map((c) => ({ title: [c.properties?.firstname, c.properties?.lastname].filter(Boolean).join(' ') || c.properties?.email || c.id, url: contactUrl(connection, c.id), ...(c.properties?.email ? { text: c.properties.email } : {}) }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar nos contatos', en: 'Add a note to the contacts' },
      people: 'lookup',
      compose: (note) => ({ ...forCrm(note), body: truncate(note.body, 40_000), at: note.startedAt ?? note.createdAt }),
      show: (p) => forContacts(p),
      records: {
        read: async (connection, api, id) => (await api.json<{ properties?: { hs_note_body?: string } }>(`${BASE}/crm/v3/objects/notes/${encodeURIComponent(id)}?properties=hs_note_body`, { headers: headers(connection) })).properties?.hs_note_body ?? undefined,
        write: async (connection, api, id, payload) => { await api.json(`${BASE}/crm/v3/objects/notes/${encodeURIComponent(id)}`, { method: 'PATCH', headers: headers(connection), json: { properties: { hs_note_body: noteHtml(payload) } } }) },
        next: noteHtml, words: htmlWords,
      },
      async run({ connection, api, payload, step, remember }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        // looked up again on every try: a contact added after "no match" is found
        const contacts: string[] = [], found: string[] = []
        for (const email of payload.emails) {
          const [contact] = await search(connection, api, { filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: email }] }], limit: 1 })
          if (contact) { contacts.push(contact.id); found.push(email) }
        }
        if (!contacts.length) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        const note = await step('note', async () => {
          const made = await api.json<{ id?: string }>(`${BASE}/crm/v3/objects/notes`, {
            method: 'POST', headers: headers(connection),
            json: {
              properties: { hs_timestamp: new Date(payload.at).toISOString(), hs_note_body: noteHtml(payload) },
              associations: contacts.map((id) => ({ to: { id }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: NOTE_TO_CONTACT }] })),
            },
          })
          if (!made.id) throw new DeliveryError('bad_answer', 'HubSpot did not confirm the note.', 'maybe')
          return remember(made.id, found.join(', '))
        }, found.join(', '))
        return { url: contactUrl(connection, contacts[0]!), made: [note] }
      },
    })],
  },
} satisfies ProviderModule
