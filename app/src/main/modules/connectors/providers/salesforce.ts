/**
 * Salesforce, signing in through an External Client App of the person's own org: a note linked to the contacts
 * who were in the meeting.
 * https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_web_server_flow.htm&type=5
 * https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/sforce_api_objects_contentnote.htm
 * https://developer.salesforce.com/docs/atlas.en-us.object_reference.meta/object_reference/sforce_api_objects_contentdocumentlink.htm
 */
import { escapeHtml, forContacts, markdownToHtml, truncate } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const VERSION = 'v62.0'
const SALESFORCE = /(^|\.)salesforce\.(com|mil)$/
/** must be typed exactly like this as the callback address of the app */
export const SALESFORCE_PORT = 1717

/** An https address of Salesforce, or nothing: codes and tokens go there. */
function address(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null
  if (url?.protocol !== 'https:' || !SALESFORCE.test(url.hostname)) throw new DeliveryError('bad_address', 'Use your Salesforce address, such as https://suaempresa.my.salesforce.com.')
  return url.origin
}
const base = (c: Connection): string => address(c.config.instance_url ?? '')
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.accessToken}` })
const literal = (s: string): string => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const soql = async (connection: Connection, api: Api, query: string): Promise<{ Id: string; Name?: string; Email?: string }[]> =>
  (await api.json<{ records?: { Id: string; Name?: string; Email?: string }[] }>(`${base(connection)}/services/data/${VERSION}/query?${new URLSearchParams({ q: query })}`, { headers: headers(connection) })).records ?? []

const create = async (connection: Connection, api: Api, object: string, record: object): Promise<string> => {
  const made = await api.json<{ id?: string }>(`${base(connection)}/services/data/${VERSION}/sobjects/${object}`, { method: 'POST', headers: headers(connection), json: record })
  if (!made.id) throw new DeliveryError('bad_answer', 'Salesforce did not confirm the record.', 'maybe')
  return made.id
}

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (!SALESFORCE.test(url.hostname)) return null
  if (!/^Bearer .+/.test(h.authorization ?? '')) return { status: 401, json: [{ errorCode: 'INVALID_SESSION_ID' }] }
  if (url.pathname === '/services/oauth2/userinfo') return { json: { preferred_username: 'voce@empresa-demo.com.br' } }
  if (url.pathname === `/services/data/${VERSION}/query`) {
    const q = url.searchParams.get('q') ?? ''
    return { json: { records: q.includes('@desconhecido.com.br') && !q.includes('@cliente') ? [] : [{ Id: '003DEMO', Name: 'Contato Demo' }] } }
  }
  if (method === 'POST' && url.pathname === `/services/data/${VERSION}/sobjects/ContentNote`) {
    const sent = JSON.parse(body) as { Title?: string; Content?: string }
    return sent.Title && sent.Content ? { status: 201, json: { id: '069DEMO', success: true } } : { status: 400, json: [{ message: 'Required fields are missing' }] }
  }
  if (method === 'POST' && url.pathname === `/services/data/${VERSION}/sobjects/ContentDocumentLink`) {
    const sent = JSON.parse(body) as { ContentDocumentId?: string; LinkedEntityId?: string }
    return sent.ContentDocumentId && sent.LinkedEntityId ? { status: 201, json: { id: '06ADEMO', success: true } } : { status: 400, json: [{ message: 'Required fields are missing' }] }
  }
  return { status: 404, json: [{ errorCode: 'NOT_FOUND' }] }
}

export default {
  fake,
  provider: {
    id: 'salesforce', name: 'Salesforce', category: 'crm',
    description: { pt: 'Anexe a nota aos contatos que participaram.', en: 'Attach the note to the contacts who took part.' },
    helpUrl: 'https://help.salesforce.com/s/articleView?id=xcloud.external_client_apps.htm&type=5',
    auth: {
      kind: 'oauth', client: 'own', keep: ['instance_url'], demo: { instance_url: 'https://empresa-demo.my.salesforce.com' },
      fields: [
        { id: 'clientId', label: { pt: 'Consumer Key do app', en: 'The app’s Consumer Key' }, type: 'text' },
        { id: 'clientSecret', label: { pt: 'Consumer Secret (se o app exigir)', en: 'Consumer Secret (if the app requires it)' }, type: 'secret', optional: true },
        { id: 'domain', label: { pt: 'Endereço da sua organização', en: 'Your org’s address' }, type: 'url', optional: true, placeholder: 'https://suaempresa.my.salesforce.com' },
      ],
      config: ({ clientId, clientSecret }, fields) => {
        const host = fields.domain ? address(fields.domain) : 'https://login.salesforce.com'
        return { authUrl: `${host}/services/oauth2/authorize`, tokenUrl: `${host}/services/oauth2/token`, clientId, clientSecret, scopes: ['api', 'refresh_token'], redirectHost: 'localhost', port: SALESFORCE_PORT }
      },
    },
    async connect(connection, api) {
      const me = await api.json<{ preferred_username?: string }>(`${base(connection)}/services/oauth2/userinfo`, { headers: headers(connection) })
      const account = me.preferred_username || new URL(base(connection)).hostname
      return { account, identity: `${base(connection)} ${account}` }
    },
    async search(connection, api, query) {
      const like = literal(`%${query.replace(/[%_]/g, '\\$&')}%`)
      return (await soql(connection, api, `SELECT Id, Name FROM Contact WHERE Name LIKE ${like} LIMIT 10`)).map((c) => ({ title: c.Name ?? c.Id, url: `${base(connection)}/${c.Id}` }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar nos contatos', en: 'Add a note to the contacts' },
      people: 'lookup',
      compose: (note) => ({ ...forCrm(note), title: truncate(note.title, 250) }),
      show: forContacts,
      async run({ connection, api, payload, step }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        // looked up again on every try: a contact added after "no match" is found
        const contacts = await soql(connection, api, `SELECT Id, Email FROM Contact WHERE Email IN (${payload.emails.map(literal).join(',')}) LIMIT 50`)
        if (!contacts.length) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        const noteId = await step('note', () => create(connection, api, 'ContentNote', {
          Title: payload.title,
          Content: Buffer.from(`<p>${escapeHtml(payload.date)}</p>${markdownToHtml(payload.body)}`, 'utf8').toString('base64'),
        }))
        for (const { Id: contact, Email } of contacts) {
          await step(`link:${contact}`, () => create(connection, api, 'ContentDocumentLink', { ContentDocumentId: noteId, LinkedEntityId: contact, ShareType: 'V' }), Email)
        }
        return { url: `${base(connection)}/${noteId}` }
      },
    })],
  },
} satisfies ProviderModule
