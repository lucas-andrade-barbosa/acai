/**
 * RD Station CRM (API v1), with the user's own token: a note on the chosen deal.
 * https://developers.rdstation.com/reference/crm-v1-token
 * https://developers.rdstation.com/reference/crm-v1-create-activity
 * https://developers.rdstation.com/reference/crm-v1-list-deals
 * The API takes the token in the address, so addresses are never logged or shown.
 */
import { markdownToText } from '../format'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://crm.rdstation.com/api/v1'
const url = (c: Connection, path: string, params: Record<string, string> = {}): string => `${BASE}${path}?${new URLSearchParams({ token: c.credentials.token!, ...params })}`

interface Deal { _id?: string; id?: string; name?: string }

const deals = async (connection: Connection, api: Api, params: Record<string, string>): Promise<Deal[]> =>
  (await api.json<{ deals?: Deal[] }>(url(connection, '/deals', params))).deals ?? []

/** Pages of 200, up to 2000 deals. */
async function allDeals(connection: Connection, api: Api): Promise<Deal[]> {
  const all: Deal[] = []
  for (let page = 1; page <= 10; page++) {
    const answer = await api.json<{ deals?: Deal[]; has_more?: boolean }>(url(connection, '/deals', { limit: '200', page: String(page) }))
    all.push(...(answer.deals ?? []))
    if (!answer.has_more) break
  }
  return all
}

const fake: Fake = ({ method, url: u, body }) => {
  if (u.hostname !== 'crm.rdstation.com') return null
  if (!/^rd-|^[a-f0-9]{24}$/.test(u.searchParams.get('token') ?? '')) return { status: 401, json: { error: 'Invalid token.' } }
  if (method === 'GET' && u.pathname === '/api/v1/token/check') return { json: { name: 'Você', email: 'voce@empresa-demo.com.br', organization: 'Empresa Demo' } }
  if (method === 'GET' && u.pathname === '/api/v1/users/me') return { json: { _id: 'u-1', name: 'Você' } }
  if (method === 'GET' && u.pathname === '/api/v1/deals') return { json: { total: 1, has_more: false, deals: [{ _id: 'd-1', name: 'Projeto Aurora' }] } }
  if (method === 'POST' && u.pathname === '/api/v1/activities') {
    const sent = (JSON.parse(body) as { activity?: { deal_id?: string; user_id?: string; text?: string } }).activity
    return sent?.deal_id && sent.user_id && sent.text ? { json: { _id: 'a-1', type: 'note' } } : { status: 422, json: { errors: 'deal_id, user_id and text are required' } }
  }
  return { status: 404, json: { error: 'not found' } }
}

export default {
  fake,
  provider: {
    id: 'rdstation', name: 'RD Station CRM', category: 'crm',
    description: { pt: 'Anote a reunião em uma negociação.', en: 'Note the meeting on a deal.' },
    helpUrl: 'https://ajuda.rdstation.com/s/article/Gerar-e-visualizar-Token',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token do usuário', en: 'User token' }, type: 'secret' }] },
    async connect(connection, api) {
      const who = await api.json<{ organization?: string; email?: string }>(url(connection, '/token/check'))
      const me = await api.json<{ _id?: string; id?: string }>(url(connection, '/users/me'))
      const userId = me._id ?? me.id
      if (!userId) throw new DeliveryError('bad_answer', 'RD Station did not name the user.')
      const account = who.organization || who.email || 'RD Station'
      return { account, identity: `${account} ${userId}`, config: { userId } }
    },
    async search(connection, api, query) {
      return (await deals(connection, api, { name: query, limit: '10' })).map((d) => ({ title: d.name ?? 'Sem nome' }))
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar na negociação', en: 'Add a note to a deal' },
      options: [{
        id: 'deal', label: { pt: 'Negociação', en: 'Deal' }, type: 'choice', perNote: true,
        choices: async (connection, api) => (await allDeals(connection, api)).flatMap((d) => ((d._id ?? d.id) ? [{ value: (d._id ?? d.id)!, label: d.name ?? 'Sem nome' }] : [])),
      }],
      compose: (note) => `${note.title}\n${note.date}\n\n${markdownToText(note.body)}`,
      show: (text) => text,
      async run({ connection, api, payload: text, options, step }) {
        await step('note', async () => {
          await api.json(url(connection, '/activities'), { method: 'POST', json: { activity: { deal_id: options.deal, user_id: connection.config.userId, text } } })
          return true
        })
        return {}
      },
    })],
  },
} satisfies ProviderModule
