/**
 * Featurebase, with a workspace API key: the meeting as customer feedback on a board.
 * https://help.featurebase.app/api-reference
 *   Create a new post, List all boards, List all brands
 *   https://help.featurebase.app/en/articles/5769841-collecting-feedback-through-the-api
 * It goes as a `call`, which Featurebase always keeps off the portal and waiting for approval: boards are often public.
 * The same `source.externalId` gives back the first post, so trying again never makes a second one.
 */
import { escapeHtml, htmlText, markdownToHtml, truncate } from '../format'
import { action, DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'

const BASE = 'https://do.featurebase.app/v2'
const VERSION = '2026-09-03.pulsar'
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.key}`, 'featurebase-version': VERSION })

/** who the post is attributed to: a guest of this name, since nobody is named as its author */
const SOURCE = 'Açaí'
const TITLE_MAX = 512
/** Featurebase refuses a call of more than 120,000 characters, title and date included. */
const BODY_MAX = 119_000

const brand = async (connection: Connection, api: Api) => {
  const { data = [] } = await api.json<{ data?: { id: string; name?: string; isDefault?: boolean }[] }>(`${BASE}/brands?limit=100`, { headers: headers(connection) })
  return data.find((b) => b.isDefault) ?? data[0]
}

const posts = new Map<string, object>()
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'do.featurebase.app') return null
  if (!/^Bearer sk_/.test(h.authorization ?? '')) return { status: 401, json: { error: { type: 'authentication_error', status: 401 } } }
  if (method === 'GET' && url.pathname === '/v2/brands') return { json: { object: 'list', data: [{ object: 'brand', id: '507f1f77bcf86cd799439011', name: 'Default Brand', isDefault: true }], nextCursor: null } }
  if (method === 'GET' && url.pathname === '/v2/boards') return { json: [{ object: 'board', id: '507f1f77bcf86cd799439011', name: 'Feature Requests' }] }
  if (method !== 'POST' || url.pathname !== '/v2/posts') return { status: 404, json: { error: { type: 'invalid_request_error', code: 'resource_not_found', status: 404 } } }
  const sent = JSON.parse(body) as { title?: string; content?: string; source?: { channel?: string; externalId?: string } }
  const id = sent.source?.externalId
  if (!id || !sent.source?.channel || (sent.title ?? '').length < 2 || !sent.content) return { status: 400, json: { error: { type: 'invalid_request_error', code: 'invalid_request', status: 400 } } }
  const before = posts.get(id)
  if (before) return { json: { ...before, deduped: true } }
  const post = { object: 'post', id: `post-${posts.size + 1}`, title: sent.title, portalHidden: true, inReview: true, postUrl: `https://demo.featurebase.app/p/post-${posts.size + 1}` }
  posts.set(id, post)
  return { status: 201, json: post }
}

export default {
  fake,
  provider: {
    id: 'featurebase', name: 'Featurebase', category: 'tasks',
    description: { pt: 'Leve o que o cliente pediu na reunião para um quadro de feedback.', en: 'Bring what the customer asked for in the meeting to a feedback board.' },
    helpUrl: 'https://help.featurebase.app/api-reference/6403913-getting-started-with-the-featurebase-api',
    idempotent: true,
    auth: { kind: 'fields', fields: [{ id: 'key', label: { pt: 'Chave de API do espaço', en: 'Workspace API key' }, type: 'secret', placeholder: 'sk_…' }] },
    async connect(connection, api) {
      // the API does not name the workspace itself; its default brand is as lasting, and its own
      const own = await brand(connection, api)
      if (!own?.id) throw new DeliveryError('bad_answer', 'Featurebase did not name the workspace.')
      return { account: own.name || 'Featurebase', identity: own.id }
    },
    actions: [action({
      id: 'feedback', label: { pt: 'Enviar como feedback', en: 'Send as feedback' },
      options: [{
        id: 'board', label: { pt: 'Quadro', en: 'Board' }, type: 'choice',
        choices: async (connection, api) => (await api.json<{ id: string; name: string }[]>(`${BASE}/boards`, { headers: headers(connection) })).map((b) => ({ value: b.id, label: b.name })),
      }],
      compose: (note) => ({
        lang: note.lang, date: note.date, body: truncate(note.body, BODY_MAX),
        // a title of one letter is refused
        title: note.title.length < 2 ? `${note.title} (${note.date})` : truncate(note.title, TITLE_MAX),
      }),
      show: (p) => `${p.lang === 'en' ? `Author: ${SOURCE}. Arrives hidden from the portal and waiting for approval in Featurebase.` : `Autor: ${SOURCE}. Chega oculto no portal e aguardando aprovação no Featurebase.`}\n\n${p.title}\n\n${p.date}\n\n${htmlText(p.body)}`,
      async run({ connection, api, payload, options, deliveryId }) {
        try {
          const post = await api.json<{ id?: string; postUrl?: string }>(`${BASE}/posts`, {
            method: 'POST', headers: headers(connection),
            json: {
              boardId: options.board, intakeMode: 'feedback', title: payload.title, content: `<p>${escapeHtml(payload.date)}</p>${markdownToHtml(payload.body)}`,
              source: { channel: 'call', externalId: deliveryId, label: SOURCE },
              // already so for a call; said again because a meeting must not become public
              portalHidden: true, inReview: true,
            },
          })
          if (!post.id) throw new DeliveryError('bad_answer', 'Featurebase did not confirm the post.', 'maybe')
          return post.postUrl?.startsWith('https://') ? { url: post.postUrl } : {}
        } catch (e) {
          // an earlier try made it, and it was filed or removed there since
          if (e instanceof DeliveryError && e.message.startsWith('HTTP 409')) return {}
          throw e
        }
      },
    })],
  },
} satisfies ProviderModule
