/**
 * Greenhouse Recruiting (Harvest API v3), with credentials of the company's own: a note on one candidate.
 * https://harvestdocs.greenhouse.io/docs/authentication (custom integrations: client credentials)
 * https://harvestdocs.greenhouse.io/reference/get_v3-candidates-search
 * https://harvestdocs.greenhouse.io/reference/post_v3-notes
 * Versions 1 and 2 were to be removed on 31 August 2026.
 * A note here is about somebody's job. The candidate is whoever the person looks for and picks, each time: the
 * meeting's people are never looked up, no automation can write here, and the chat gets no search of the candidates.
 */
import { AppError } from '@shared/contract'
import { markdownToText } from '../format'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://harvest.greenhouse.io/v3'

interface Candidate { id: number; first_name?: string | null; last_name?: string | null; preferred_name?: string | null; title?: string | null; company?: string | null; email_addresses?: { value?: string }[] }

/** A token lasts an hour or so and is asked for each time, so it is kept nowhere. */
async function signIn(connection: Connection, api: Api): Promise<{ authorization: string }> {
  const { clientId, clientSecret, userId } = connection.credentials
  try {
    const { access_token: token } = await api.json<{ access_token?: string }>('https://auth.greenhouse.io/token', {
      method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}` },
      form: { grant_type: 'client_credentials', ...(userId ? { sub: userId } : {}) },
    })
    if (!token) throw new DeliveryError('bad_answer', 'Greenhouse did not give access.')
    return { authorization: `Bearer ${token}` }
  } catch (e) {
    // nothing of the note has left yet, so a lost answer here is not a note that may have arrived
    if (e instanceof DeliveryError && e.retry === 'maybe') throw new DeliveryError(e.code, e.message, 'yes', e.retryAfterMs)
    throw e
  }
}
const find = async (connection: Connection, api: Api, query: Record<string, string>): Promise<Candidate[]> =>
  api.json<Candidate[]>(`${BASE}/candidates/search?${new URLSearchParams(query)}`, { headers: await signIn(connection, api) })

function label(c: Candidate): string {
  const name = [c.preferred_name || c.first_name, c.last_name].filter(Boolean).join(' ')
  // two candidates may share a name
  return [name, [c.title, c.company].filter(Boolean).join(', '), c.email_addresses?.[0]?.value, `#${c.id}`].filter(Boolean).join(' · ')
}

/** What the service calls each, and what it says of who can read it. */
const VISIBLE = {
  admin_only: { pt: 'Só administradores da vaga e do site', en: 'Job Admins and Site Admins only' },
  private: { pt: 'Quem tem permissão de ver notas privadas', en: 'Users allowed to see private notes' },
  public: { pt: 'Todos com acesso ao candidato', en: 'Everyone with access to the candidate' },
}
type Visibility = keyof typeof VISIBLE

const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname === 'auth.greenhouse.io') {
    const [id = '', secret = ''] = Buffer.from((h.authorization ?? '').replace('Basic ', ''), 'base64').toString('utf8').split(':')
    if (method !== 'POST' || url.pathname !== '/token' || new URLSearchParams(body).get('grant_type') !== 'client_credentials') return { status: 400, json: { error: 'invalid_request' } }
    return id && /^gh-|.{20,}/.test(secret) ? { json: { token_type: 'Bearer', access_token: 'gh-acesso', expires_in: 3600 } } : { status: 401, json: { error: 'invalid_client' } }
  }
  if (url.hostname !== 'harvest.greenhouse.io') return null
  if (h.authorization !== 'Bearer gh-acesso') return { status: 401, json: { message: 'Unauthorized' } }
  if (method === 'GET' && url.pathname === '/v3/candidates/search') {
    const all = [
      { id: 501, first_name: 'Ana', last_name: 'Souza', preferred_name: null, title: 'Produtora', company: 'Estúdio Demo', email_addresses: [{ value: 'ana@exemplo.com.br', type: 'personal' }] },
      { id: 502, first_name: 'Ana', last_name: 'Souza', preferred_name: null, title: null, company: null, email_addresses: [] },
    ]
    return { json: all.filter((c) => `${c.first_name} ${c.last_name}`.toLowerCase().includes((url.searchParams.get('search') ?? '').toLowerCase())) }
  }
  if (method === 'POST' && url.pathname === '/v3/notes') {
    const sent = JSON.parse(body) as { candidate_id?: unknown; body?: string; visibility?: string; note_type?: string }
    return typeof sent.candidate_id === 'number' && sent.body && Object.hasOwn(VISIBLE, sent.visibility ?? '') && sent.note_type === 'NOTE'
      ? { status: 201, json: { id: 1, candidate_id: sent.candidate_id, body: sent.body, type: 'NOTE', visibility: ({ admin_only: 'admin_only_visible', private: 'privately_visible', public: 'publicly_visible' })[sent.visibility as Visibility] } }
      : { status: 422, json: { message: 'Unprocessable Content' } }
  }
  return { status: 404, json: { message: 'Not found' } }
}

export default {
  fake,
  provider: {
    id: 'greenhouse', name: 'Greenhouse', category: 'crm',
    description: { pt: 'Anote a entrevista no candidato que você escolher.', en: 'Note the interview on the candidate you choose.' },
    helpUrl: 'https://harvestdocs.greenhouse.io/docs/authentication',
    auth: { kind: 'fields', fields: [
      { id: 'clientId', label: { pt: 'Client ID (Harvest V3)', en: 'Client ID (Harvest V3)' }, type: 'text' },
      { id: 'clientSecret', label: { pt: 'Client Secret', en: 'Client Secret' }, type: 'secret' },
      { id: 'userId', label: { pt: 'Número do seu usuário, para a nota sair em seu nome', en: 'Your user number, so that the note is yours' }, type: 'text', optional: true, placeholder: '4000123' },
    ] },
    async connect(connection, api) {
      const { clientId, userId } = connection.credentials
      if (userId && !/^\d+$/.test(userId)) throw new DeliveryError('field_missing', 'The user number has only digits.')
      // shows that the user may search; of whoever answers, only the number is asked for
      await find(connection, api, { per_page: '1', fields: 'id' })
      return { account: userId ? `Greenhouse #${userId}` : 'Greenhouse', identity: `${clientId} ${userId ?? ''}` }
    },
    actions: [action({
      id: 'note', label: { pt: 'Anotar em um candidato', en: 'Add a note to a candidate' },
      options: [{
        id: 'candidate', label: { pt: 'Candidato', en: 'Candidate' }, type: 'choice', perNote: true, search: 'typed',
        // left alone, the search leaves out who applied only to closed jobs
        choices: async (connection, api, { text }) => (await find(connection, api, { search: text, job_status: 'all', per_page: '25', fields: 'id,first_name,last_name,preferred_name,title,company,email_addresses' }))
          .map((c) => ({ value: String(c.id), label: label(c) })),
      }, {
        id: 'visibility', label: { pt: 'Quem pode ler a nota lá', en: 'Who can read the note there' }, type: 'choice',
        choices: async (_connection, _api, { lang }) => Object.entries(VISIBLE).map(([value, words]) => ({ value, label: lang === 'en' ? words.en : words.pt })),
      }],
      compose(note, { candidate, visibility }) {
        if (candidate && !/^\d{1,15}$/.test(candidate)) throw new AppError('choose_again', 'Search again and choose where it goes.')
        if (visibility && !Object.hasOwn(VISIBLE, visibility)) throw new AppError('field_missing', 'Fill in: Who can read the note there.')
        return {
          lang: note.lang, candidate: candidate ? Number(candidate) : null, visibility: visibility ? visibility as Visibility : null,
          text: `${note.title}\n${note.date}\n\n${markdownToText(note.body)}`,
        }
      },
      show: (p) => (p.visibility ? `${p.lang === 'en' ? 'Who can read it there' : 'Quem pode ler lá'}: ${VISIBLE[p.visibility][p.lang === 'en' ? 'en' : 'pt']}\n\n${p.text}` : p.text),
      async run({ connection, api, payload, step }) {
        if (!payload.candidate || !payload.visibility) throw new DeliveryError('choose_again', 'Search again and choose where it goes.')
        const headers = await signIn(connection, api)
        await step('note', async () => {
          const made = await api.json<{ id?: number }>(`${BASE}/notes`, { method: 'POST', headers, json: { candidate_id: payload.candidate, note_type: 'NOTE', visibility: payload.visibility, body: payload.text } })
          if (!made.id) throw new DeliveryError('bad_answer', 'Greenhouse did not confirm the note.', 'maybe')
          return true
        // the number and not the name: the history on this computer does not say who applied for a job
        }, `candidate ${payload.candidate}`)
        return {}
      },
    })],
  },
} satisfies ProviderModule
