/**
 * Agendor (API v3), with the person's own token: a finished meeting on each person, or company, who was in it.
 * https://api.agendor.com.br/docs/ (its data: https://api.agendor.com.br/v3/swagger.json)
 *   Authentication: `Authorization: Token …`; an unknown token is answered with 401
 *   Get current user, List people, List organizations (`email` finds addresses that *begin* with what is given)
 *   Create task for person, Create task for organization
 *   Get task of person / organization, Update task of person / organization (PUT, `text` required)
 * Whether PUT keeps what is left out is not said, so what the task has is sent back with the new text.
 */
import type { Loss } from '@shared/contracts/connectors'
import { markdownToText, withPeople } from '../format'
import { forCrm } from '../note'
import { action, DeliveryError, type Api, type Connection, type Fake, type Made, type ProviderModule } from '../provider'

const BASE = 'https://api.agendor.com.br/v3'
const headers = (c: Connection) => ({ authorization: `Token ${c.credentials.token}` })

type Kind = 'people' | 'organizations'
interface Entry { id: number; name?: string; email?: string | null; contact?: { email?: string | null } | null; _webUrl?: string | null }
interface Target { kind: Kind; id: number; url?: string }

const list = async (connection: Connection, api: Api, kind: Kind, query: Record<string, string>): Promise<Entry[]> =>
  (await api.json<{ data?: Entry[] }>(`${BASE}/${kind}?${new URLSearchParams(query)}`, { headers: headers(connection) })).data ?? []

interface Task {
  id?: number; text?: string; type?: string | { name?: string } | null; dueDate?: string | null; finishedAt?: string | null
  finishedBy?: number | { id?: number } | null; assignedUsers?: { id?: number }[] | null; metrics?: (number | { id?: number; name?: string; value?: number | string | null })[] | null
}
/** all that an update takes */
const TYPES = ['VISITA', 'REUNIAO', 'LIGACAO', 'EMAIL', 'PROPOSTA', 'WHATSAPP']
/** A record is `people/7/123`: whose task it is, and which. */
const taskUrl = (record: string): string => {
  const [kind, entry, task] = record.split('/')
  return `${BASE}/${kind === 'organizations' ? kind : 'people'}/${Number(entry)}/tasks/${Number(task)}`
}
async function task(connection: Connection, api: Api, record: string): Promise<Task> {
  const found = (await api.json<{ data?: Task }>(taskUrl(record), { headers: headers(connection) })).data
  if (!found) throw new DeliveryError('bad_answer', 'Agendor did not give the task.')
  return found
}
const typeName = (t: Task): string => (typeof t.type === 'string' ? t.type : t.type?.name ?? '').trim()
const typeSent = (t: Task): string | undefined => {
  const type = typeName(t).normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^A-Z]/g, '')
  return TYPES.includes(type) ? type : undefined
}
/** What the task has besides its text, named as an update takes it. */
function asItIs(t: Task): Record<string, unknown> {
  const type = typeSent(t)
  const by = typeof t.finishedBy === 'number' ? t.finishedBy : t.finishedBy?.id
  const assigned = (t.assignedUsers ?? []).flatMap((u) => (u.id ? [u.id] : []))
  // an update takes the ids of the metrics; nothing says what becomes of each one's value
  const metrics = (t.metrics ?? []).flatMap((m) => { const id = typeof m === 'number' ? m : m.id; return id ? [id] : [] })
  return {
    ...(type ? { type } : {}), ...(t.dueDate ? { due_date: t.dueDate } : {}), ...(t.finishedAt ? { finished_date: t.finishedAt } : {}),
    ...(by ? { finished_by: by } : {}), ...(assigned.length ? { assigned_users: assigned } : {}), ...(metrics.length ? { metrics } : {}),
  }
}
/** What `asItIs` cannot send back: the values of the metrics, and a type that an update does not take. */
function loses(t: Task): Loss[] {
  const valued = (t.metrics ?? []).flatMap((m) => (typeof m === 'object' && (m.value ?? '') !== '' ? [m.name?.trim() || `#${m.id ?? '?'}`] : []))
  const type = typeName(t)
  return [...(valued.length ? [{ what: 'metrics' as const, names: valued }] : []), ...(type && !typeSent(t) ? [{ what: 'type' as const, names: [type] }] : [])]
}
const bare = (text: string): string => text.replace(/\r\n/g, '\n').trim()

/** The page Agendor names for an entry, when it really is one of its own. */
function page(entry: Entry): { url?: string } {
  try {
    const url = new URL(entry._webUrl ?? '')
    return url.protocol === 'https:' && /(^|\.)agendor\.com\.br$/.test(url.hostname) ? { url: url.href } : {}
  } catch { return {} }
}

/** The person with exactly this address, else the company. The oldest of several, so that a second try finds the same one. */
async function find(connection: Connection, api: Api, email: string): Promise<Target | null> {
  const wanted = email.trim().toLowerCase()
  for (const kind of ['people', 'organizations'] as const) {
    const [entry] = (await list(connection, api, kind, { email, per_page: '100' }))
      .filter((e) => [e.email, e.contact?.email].some((a) => a?.trim().toLowerCase() === wanted)).sort((a, b) => a.id - b.id)
    if (entry) return { kind, id: entry.id, ...page(entry) }
  }
  return null
}

/** what the stand-in was given, so it can be read back */
const kept = new Map<string, Task>()

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.agendor.com.br') return null
  if (!/^Token (ag-|.{20,}$)/.test(h.authorization ?? '')) return { status: 401, json: { errors: ['Token could not be authenticated'] } }
  if (method === 'GET' && url.pathname === '/v3/users/me') return { json: { data: { id: 31, accountId: 900, name: 'Você' } } }
  const kind = /^\/v3\/(people|organizations)$/.exec(url.pathname)?.[1]
  if (method === 'GET' && kind) {
    const email = url.searchParams.get('email') ?? '', name = url.searchParams.get('name')
    if (name) return { json: { data: kind === 'people' ? [{ id: 7, name: `${name} Demo`, contact: { email: 'demo@cliente.com.br' }, _webUrl: 'https://web.agendor.com.br/sistema/pessoas/7' }] : [] } }
    // shared mailboxes belong to a company
    const known = !email.endsWith('@desconhecido.com.br') && email.startsWith('contato@') === (kind === 'organizations')
    const id = kind === 'organizations' ? 70 : email.startsWith('rafael') ? 8 : 7
    return { json: { data: known ? [{ id, name: email.split('@')[0], contact: { email }, _webUrl: `https://web.agendor.com.br/demo/${kind}/${id}` }] : [] } }
  }
  if (method === 'POST' && /^\/v3\/(people|organizations)\/\d+\/tasks$/.test(url.pathname)) {
    const sent = JSON.parse(body) as { text?: string; type?: string; finished_date?: string; finished_by?: number }
    if (!sent.text) return { status: 400, json: { errors: ['text is missing'] } }
    const made: Task = { id: kept.size + 1, text: sent.text, type: sent.type ?? null, finishedAt: sent.finished_date ?? null, finishedBy: sent.finished_by ? { id: sent.finished_by } : null }
    kept.set(`${url.pathname}/${made.id}`, made)
    return { status: 201, json: { data: made } }
  }
  const one = kept.get(url.pathname)
  if (one && method === 'GET') return { json: { data: one } }
  if (one && method === 'PUT') {
    const sent = JSON.parse(body) as { text?: string; type?: string; finished_date?: string; finished_by?: number }
    if (!sent.text) return { status: 400, json: { errors: ['text is missing'] } }
    // what is left out is lost, the stricter of the two readings
    const now: Task = { id: one.id, metrics: (sent as { metrics?: number[] }).metrics ?? null, text: sent.text, type: sent.type ?? null, finishedAt: sent.finished_date ?? null, finishedBy: sent.finished_by ? { id: sent.finished_by } : null }
    kept.set(url.pathname, now)
    return { json: { data: now } }
  }
  return { status: 404, json: { errors: ['Not found'] } }
}

export default {
  fake,
  provider: {
    id: 'agendor', name: 'Agendor', category: 'crm',
    description: { pt: 'Registre a reunião nas pessoas e empresas que participaram.', en: 'Record the meeting on the people and companies who took part.' },
    helpUrl: 'https://web.agendor.com.br/sistema/integracoes',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token da API', en: 'API token' }, type: 'secret' }] },
    async connect(connection, api) {
      const me = (await api.json<{ data?: { id?: number; accountId?: number; name?: string } }>(`${BASE}/users/me`, { headers: headers(connection) })).data
      if (!me?.id) throw new DeliveryError('bad_answer', 'Agendor did not name the user.')
      // what is recorded is recorded as this user, so another user of the same account is another connection
      return { account: me.name || `Agendor ${me.id}`, identity: `${me.accountId ?? ''} ${me.id}`, config: { userId: String(me.id) } }
    },
    async search(connection, api, query) {
      return (await list(connection, api, 'people', { name: query, per_page: '10' })).map((p) => ({ title: p.name ?? String(p.id), ...page(p), ...(p.contact?.email ? { text: p.contact.email } : {}) }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Registrar como reunião concluída', en: 'Record as a finished meeting' },
      people: 'lookup',
      compose(note) {
        const { lang, emails, more, title, date, body } = forCrm(note)
        return { lang, emails, more, text: `${title}\n${date}\n\n${markdownToText(body)}`, at: note.endedAt ?? note.startedAt ?? note.createdAt }
      },
      show: (p) => withPeople(p.lang, { pt: 'Pessoas e empresas procuradas', en: 'People and companies looked up' }, p.emails, p.text, p.more),
      records: {
        read: async (connection, api, id) => (await task(connection, api, id)).text ?? undefined,
        write: async (connection, api, id, payload) => {
          await api.json(taskUrl(id), { method: 'PUT', headers: headers(connection), json: { ...asItIs(await task(connection, api, id)), text: payload.text } })
        },
        next: (payload) => payload.text, words: bare,
        loses: async (connection, api, id) => loses(await task(connection, api, id)),
      },
      async run({ connection, api, payload, step, remember }) {
        if (!payload.emails.length) throw new DeliveryError('no_people', 'The meeting has no people with an email address.')
        // everyone is looked up before anything is written, and again on every try: a person added since is found
        const targets = new Map<string, Target & { email: string }>()
        for (const email of payload.emails) {
          const target = await find(connection, api, email)
          const key = target && `${target.kind}:${target.id}`
          if (key && !targets.has(key)) targets.set(key, { ...target, email })
        }
        if (!targets.size) throw new DeliveryError('no_match', 'None of the people in the meeting is a contact there.')
        const records: Made[] = []
        for (const [key, { kind, id, email }] of targets) {
          const written = await step(key, async () => {
            const made = await api.json<{ data?: { id?: number } }>(`${BASE}/${kind}/${id}/tasks`, {
              method: 'POST', headers: headers(connection),
              // finished: a meeting that took place is not something left to do
              json: { text: payload.text, type: 'REUNIAO', finished_date: new Date(payload.at).toISOString(), finished_by: Number(connection.config.userId) },
            })
            if (!made.data?.id) throw new DeliveryError('bad_answer', 'Agendor did not confirm the record.', 'maybe')
            return remember(`${kind}/${id}/${made.data.id}`, email)
          }, email)
          // a send queued before records were kept left `true`
          if (typeof written === 'object') records.push(written)
        }
        const url = [...targets.values()][0]!.url
        return { ...(url ? { url } : {}), made: records }
      },
    })],
  },
} satisfies ProviderModule
