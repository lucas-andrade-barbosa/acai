/**
 * Notion, with a personal access token or an internal integration secret.
 * https://developers.notion.com/reference/post-page (content sent as `markdown`)
 */
import { truncate } from '../format'
import { entryAction, fakeDatabase, headers, titleOf } from '../notion-entry'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://api.notion.com/v1'

interface Page { id: string; url?: string; properties?: Record<string, { type?: string; title?: { plain_text?: string }[] }> }

async function findPages(connection: Connection, api: Api, query: string): Promise<Page[]> {
  const found = await api.json<{ results?: Page[] }>(`${BASE}/search`, {
    method: 'POST', headers: headers(connection),
    json: { ...(query ? { query } : {}), filter: { property: 'object', value: 'page' }, sort: { timestamp: 'last_edited_time', direction: 'descending' }, page_size: 50 },
  })
  return found.results ?? []
}

const fake: Fake = (request) => {
  const { method, url, headers: h, body } = request
  if (url.hostname !== 'api.notion.com') return null
  if (!/^Bearer (ntn|secret)_/.test(h.authorization ?? '')) return { status: 401, json: { code: 'unauthorized', message: 'API token is invalid.' } }
  if (!h['notion-version']) return { status: 400, json: { code: 'missing_version', message: 'Notion-Version header is missing.' } }
  const database = fakeDatabase(request)
  if (database) return database
  if (method === 'GET' && url.pathname === '/v1/users/me') return { json: { object: 'user', id: 'bot-1', name: 'Açaí', type: 'bot', bot: { workspace_name: 'Espaço Demo', workspace_id: (h.authorization ?? '').includes('outro') ? 'ws-2' : 'ws-1' } } }
  if (method === 'POST' && url.pathname === '/v1/search') {
    return { json: { results: [{ object: 'page', id: 'page-1', url: 'https://www.notion.so/page1', properties: { title: { type: 'title', title: [{ plain_text: 'Reuniões' }] } } }] } }
  }
  if (method === 'POST' && url.pathname === '/v1/pages') {
    const sent = JSON.parse(body) as { markdown?: unknown; properties?: { title?: unknown }; parent?: { page_id?: string } }
    if (typeof sent.markdown !== 'string' || !sent.properties?.title) return { status: 400, json: { code: 'validation_error', message: 'body failed validation' } }
    return { json: { object: 'page', id: 'new-page', url: 'https://www.notion.so/new-page' } }
  }
  return { status: 404, json: { message: 'not found' } }
}

export default {
  fake,
  provider: {
    id: 'notion', name: 'Notion', category: 'docs',
    description: { pt: 'Crie uma página, ou um item de banco de dados, com as notas da reunião.', en: 'Create a page, or a database item, with the meeting notes.' },
    helpUrl: 'https://www.notion.so/profile/integrations',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token de acesso do Notion', en: 'Notion access token' }, type: 'secret', placeholder: 'ntn_…' }] },
    async connect(connection, api) {
      const me = await api.json<{ id?: string; name?: string; bot?: { workspace_name?: string | null; workspace_id?: string } }>(`${BASE}/users/me`, { headers: headers(connection) })
      const account = me.bot?.workspace_name || me.name || 'Notion'
      // the same user id in another workspace is another destination
      return { account, identity: `${me.bot?.workspace_id ?? ''}:${me.id || account}` }
    },
    search: async (connection, api, query) => (await findPages(connection, api, query)).slice(0, 10).map((p) => ({ title: titleOf(p), ...(p.url ? { url: p.url } : {}) })),
    actions: [action({
      id: 'page', label: { pt: 'Criar página', en: 'Create a page' },
      options: [{
        id: 'parent', label: { pt: 'Dentro da página', en: 'Inside the page' }, type: 'choice', optional: true,
        choices: async (connection, api) => (await findPages(connection, api, '')).map((p) => ({ value: p.id, label: titleOf(p) })),
      }],
      compose: (note) => ({ title: truncate(note.title, 1900), markdown: `*${note.date}*\n\n${note.body}` }),
      show: (page) => `# ${page.title}\n\n${page.markdown}`,
      async run({ connection, api, payload, options, step }) {
        const url = await step('page', async () => {
          const page = await api.json<Page>(`${BASE}/pages`, {
            method: 'POST', headers: headers(connection),
            json: {
              // without a parent, only a personal token can create the page, as a private one
              ...(options.parent ? { parent: { type: 'page_id', page_id: options.parent } } : {}),
              properties: { title: { title: [{ text: { content: payload.title } }] } },
              markdown: payload.markdown,
            },
          })
          if (!page.id) throw new DeliveryError('bad_answer', 'Notion did not confirm the page.', 'maybe')
          return page.url ?? ''
        })
        return url ? { url } : {}
      },
    }), entryAction],
  },
} satisfies ProviderModule
