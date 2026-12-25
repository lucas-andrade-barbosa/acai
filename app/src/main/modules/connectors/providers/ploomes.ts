/**
 * Ploomes, with the User-Key of an integration user: an interaction record on each customer who was in the meeting.
 * https://developers.ploomes.com/ (its data: https://developers.ploomes.com/json/openapi.json)
 *   introduction: the User-Key header, OData queries, 120 requests a minute for the whole account, 10 MB a request
 *   GET /Account, GET /Contacts (a person or a company, told apart by TypeId), POST /InteractionRecords
 *   GET /InteractionRecords with `$filter` (there is none by id), PATCH /InteractionRecords({Id})
 * Whether PATCH keeps what is left out is not said, so the fields it lists as required are sent back as they are.
 * Custom fields come only with `$expand=OtherProperties`. What PATCH does with them is not said, and they are not sent back.
 * Answers are not described there. What is relied on comes from the page's own script: lists come under `value`, and
 * an unknown key is answered with 401, 403 or 404. So is the id of a new record: without one in the answer the send is
 * done all the same, and is not offered to be brought up to date.
 */
import { markdownToText, truncate, withPeople } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type Made, type ProviderModule } from '../provider'

const BASE = 'https://public-api2.ploomes.com'
/** `Title` holds this much, by the documentation; the whole title is in the content too */
const TITLE_MAX = 100
const headers = (c: Connection) => ({ 'user-key': c.credentials.key! })

interface Contact { Id?: number; Email?: string | null }
interface Interaction { Id?: number; ContactId?: number; DealId?: number | null; Date?: string; TypeId?: number; Title?: string | null; Content?: string
  Latitude?: number | null; Longitude?: number | null; EmailRecipients?: string | null; EmailSubject?: string | null
  /** each has the key of its field and a value under the name of its kind: `StringValue`, `IntegerValue`… */
  OtherProperties?: unknown }
/** what else the documentation lists for a record, sent back as it is when there */
const ALSO = ['Latitude', 'Longitude', 'EmailRecipients', 'EmailSubject'] as const

/** One record, asked for by id; `not_found` when it is not there any more. */
async function interaction(connection: Connection, api: Api, id: string): Promise<Interaction> {
  const [found] = await read<Interaction>(connection, api, '/InteractionRecords', { filter: `Id eq ${Number(id)}`, select: ['Id', 'ContactId', 'DealId', 'Date', 'TypeId', 'Title', 'Content', ...ALSO].join() })
  // the id is checked here too: a search that ignored it would hand over someone else's record, to be written over
  if (found?.Id !== Number(id)) throw new DeliveryError('not_found', 'The record is not there any more.')
  return found
}
/** Whether someone filled in a custom field. One that refuses to tell must not stop the update for good, so that counts as none. */
async function hasFields(connection: Connection, api: Api, id: string): Promise<boolean> {
  const [found] = await read<Interaction>(connection, api, '/InteractionRecords', { filter: `Id eq ${Number(id)}`, select: 'Id', expand: 'OtherProperties' })
    .catch((e: unknown) => { if (e instanceof DeliveryError && e.code === 'rejected') return []; throw e })
  const fields: unknown[] = found?.Id === Number(id) && Array.isArray(found.OtherProperties) ? found.OtherProperties : []
  return fields.some((f) => Object.entries(f ?? {}).some(([k, v]) => k.endsWith('Value') && v !== null && v !== ''))
}
const bare = (text: string): string => text.replace(/\r\n/g, '\n').trim()

async function read<T>(connection: Connection, api: Api, path: string, query: Record<string, string>): Promise<T[]> {
  const search = Object.entries(query).map(([k, v]) => `$${k}=${encodeURIComponent(v)}`).join('&')
  try {
    return (await api.json<{ value?: T[] }>(`${BASE}${path}?${search}`, { headers: headers(connection) })).value ?? []
  } catch (e) {
    if (e instanceof DeliveryError && (e.code === 'forbidden' || e.code === 'not_found')) throw new DeliveryError('auth_expired', 'The service no longer accepts this access. Connect again.')
    throw e
  }
}

const same = (a: string | null | undefined, b: string): boolean => a?.trim().toLowerCase() === b.trim().toLowerCase()

/** The oldest customer with this address, so that a second try finds the same one. The address is checked here too. */
async function find(connection: Connection, api: Api, email: string): Promise<number | null> {
  const found = await read<Contact>(connection, api, '/Contacts', { top: '10', select: 'Id,Email', orderby: 'Id asc', filter: `Email eq '${email.replace(/'/g, "''")}'` })
  return found.find((c) => c.Id && same(c.Email, email))?.Id ?? null
}

/** what the stand-in was given, so it can be read back */
const kept = new Map<number, Interaction>()

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'public-api2.ploomes.com') return null
  if (!/^pl-|^.{32,}$/.test(h['user-key'] ?? '')) return { status: 403 }
  if (method === 'GET' && url.pathname === '/Account') return { json: { value: [{ Id: 4001, Name: 'Empresa Demo' }] } }
  if (method === 'GET' && url.pathname === '/Contacts') {
    const email = /^Email eq '(.*)'$/.exec(url.searchParams.get('$filter') ?? '')?.[1]?.replace(/''/g, "'")
    if (!email || email.endsWith('@desconhecido.com.br')) return { json: { value: [] } }
    return { json: { value: [{ Id: email.startsWith('rafael') ? 8 : 7, Email: email }] } }
  }
  const sent = method === 'POST' || method === 'PATCH' ? JSON.parse(body) as Interaction : {}
  const whole = !!(sent.ContactId && sent.Content && sent.Date && (sent.Title ?? '').length <= TITLE_MAX)
  if (method === 'POST' && url.pathname === '/InteractionRecords') {
    if (!whole) return { status: 400 }
    const id = kept.size + 1
    kept.set(id, { Id: id, TypeId: 1, ...sent })
    return { json: { value: [{ Id: id }] } }
  }
  if (method === 'GET' && url.pathname === '/InteractionRecords') {
    const found = kept.get(Number(/^Id eq (\d+)$/.exec(url.searchParams.get('$filter') ?? '')?.[1]))
    return { json: { value: found ? [found] : [] } }
  }
  const one = Number(/^\/InteractionRecords\((\d+)\)$/.exec(url.pathname)?.[1])
  if (method === 'PATCH' && kept.has(one)) {
    if (!whole) return { status: 400 }
    kept.set(one, { ...kept.get(one), ...sent })
    return { json: { value: [{ Id: one }] } }
  }
  return { status: 404 }
}

export default {
  fake,
  provider: {
    id: 'ploomes', name: 'Ploomes', category: 'crm',
    description: { pt: 'Registre a reunião nos clientes que participaram.', en: 'Record the meeting on the customers who took part.' },
    helpUrl: 'https://developers.ploomes.com/',
    auth: { kind: 'fields', fields: [{ id: 'key', label: { pt: 'User-Key de um usuário de integração', en: 'User-Key of an integration user' }, type: 'secret' }] },
    async connect(connection, api) {
      const [account] = await read<{ Id?: number; Name?: string }>(connection, api, '/Account', { select: 'Id,Name' })
      if (!account?.Id) throw new DeliveryError('bad_answer', 'Ploomes did not name the account.')
      return { account: account.Name || `Ploomes ${account.Id}`, identity: String(account.Id) }
    },
    actions: [action({
      id: 'note', label: { pt: 'Registrar nos clientes', en: 'Record on the customers' },
      people: 'lookup',
      compose(note) {
        const { lang, emails, more, title, date, body } = forCrm(note)
        return { lang, emails, more, title: truncate(title, TITLE_MAX), text: `${title}\n${date}\n\n${markdownToText(body)}`, at: note.startedAt ?? note.createdAt }
      },
      show: (p) => withPeople(p.lang, { pt: 'Clientes procurados', en: 'Customers looked up' }, p.emails, p.text, p.more),
      records: {
        // the title is compared too: someone may have renamed the record there
        read: async (connection, api, id) => {
          const found = await interaction(connection, api, id)
          return typeof found.Content === 'string' ? `${found.Title ?? ''}\n${found.Content}` : undefined
        },
        write: async (connection, api, id, payload) => {
          const found = await interaction(connection, api, id)
          const { ContactId, DealId, Date: date, TypeId } = found
          const also = Object.fromEntries(ALSO.flatMap((k) => (found[k] === undefined || found[k] === null || found[k] === '' ? [] : [[k, found[k]]])))
          await api.json(`${BASE}/InteractionRecords(${Number(id)})`, {
            method: 'PATCH', headers: headers(connection),
            json: { ContactId, ...(DealId ? { DealId } : {}), Date: date, TypeId, ...also, Title: payload.title, Content: payload.text },
          })
        },
        next: (payload) => `${payload.title}\n${payload.text}`, words: bare,
        loses: async (connection, api, id) => (await hasFields(connection, api, id) ? [{ what: 'fields', names: [] }] : []),
      },
      async run({ connection, api, payload, step, remember }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        // everyone is looked up before anything is written, and again on every try: a customer added since is found
        const customers = new Map<number, string>()
        for (const email of payload.emails) {
          const id = await find(connection, api, email)
          if (id && !customers.has(id)) customers.set(id, email)
        }
        if (!customers.size) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        const made: Made[] = []
        for (const [id, email] of customers) {
          const written = await step(`note:${id}`, async () => {
            const answer = await api.json<{ value?: { Id?: number }[] }>(`${BASE}/InteractionRecords`, {
              method: 'POST', headers: headers(connection),
              // no type: the documentation says it is then type 1, and does not say what the others are
              json: { ContactId: id, Date: new Date(payload.at).toISOString(), Title: payload.title, Content: payload.text },
            })
            const record = answer.value?.[0]?.Id
            return record ? remember(String(record), email) : true
          }, email)
          // a send queued before records were kept left `true`
          if (typeof written === 'object') made.push(written)
        }
        return { made }
      },
    })],
  },
} satisfies ProviderModule
