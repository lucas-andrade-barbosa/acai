/**
 * Trello, with the person's own API key and token: a card for each action item in a list. The open cards of the list
 * are read for the reference before creating. Trello does not let one member find another by e-mail, so cards are not
 * assigned.
 * https://developer.atlassian.com/cloud/trello/guides/rest-api/authorization/
 * https://developer.atlassian.com/cloud/trello/rest/api-group-cards/
 * https://developer.atlassian.com/cloud/trello/rest/api-group-members/
 */
import { DeliveryError, type Connection, type Fake, type ProviderModule } from '../provider'
import { day, markdown, marksIn, taskAction, unmarkdown, type Search } from '../tasks'

const BASE = 'https://api.trello.com/1'
// in a header, so neither shows up in an address
// at local noon, so the day is the same on both sides
const noon = (date: string): string => new Date(`${date}T12:00:00`).toISOString()
const headers = (c: Connection) => ({ authorization: `OAuth oauth_consumer_key="${c.credentials.key}", oauth_token="${c.credentials.token}"` })
const boardOf = (value: string): string => encodeURIComponent(value.split(':')[0] ?? '')

const cards: { id: string; board: string; idList: string; name: string; desc: string; due: string | null; shortUrl: string }[] = []
const names: Record<string, string> = { l1: 'A fazer', l2: 'Depois' }
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.trello.com') return null
  if (!/oauth_token="trello_/.test(h.authorization ?? '')) return { status: 401, text: 'invalid token' }
  const path = url.pathname.replace('/1', '')
  if (method === 'GET' && path.startsWith('/tokens/')) return { json: { permissions: [{ read: true, write: !path.includes('somente') }] } }
  if (method === 'GET' && path === '/members/me') return { json: { id: 'm-1', username: 'pessoademo', fullName: 'Pessoa Demo' } }
  if (method === 'GET' && path === '/members/me/boards') return { json: [{ id: 'b1', name: 'Produto', lists: Object.entries(names).map(([id, name]) => ({ id, name })) }] }
  if (method === 'GET' && path === '/boards/b1/cards/open') return { json: cards.filter((c) => c.board === 'b1') }
  if (method === 'POST' && path === '/cards') {
    const card = JSON.parse(body) as { idList?: string; name?: string; desc?: string; due?: string }
    if (!names[card.idList ?? ''] || !card.name) return { status: 400, text: 'invalid value' }
    const link = `https://trello.com/c/demo${cards.length + 1}`
    cards.push({ id: `c-${cards.length + 1}`, board: 'b1', idList: card.idList!, name: card.name, desc: card.desc ?? '', due: card.due ?? null, shortUrl: link })
    return { json: { id: `c-${cards.length}`, shortUrl: link } }
  }
  const list = /^\/lists\/(\w+)(\/cards)?$/.exec(path)
  if (method === 'GET' && list) return { json: list[2] ? cards.filter((c) => c.idList === list[1]) : { name: names[list[1]!] ?? '' } }
  const card = method === 'PUT' ? cards.find((c) => path === `/cards/${c.id}`) : undefined
  if (card) {
    Object.assign(card, JSON.parse(body))
    return { json: { id: card.id } }
  }
  return { status: 404, json: {} }
}

export default {
  fake,
  provider: {
    id: 'trello', name: 'Trello', category: 'tasks',
    description: { pt: 'Transforme itens de ação em cartões de uma lista.', en: 'Turn action items into cards of a list.' },
    helpUrl: 'https://trello.com/apps/admin',
    auth: {
      kind: 'fields', fields: [
        { id: 'key', label: { pt: 'Chave de API', en: 'API key' }, type: 'secret' },
        { id: 'token', label: { pt: 'Token', en: 'Token' }, type: 'secret' },
      ],
    },
    idempotent: true,
    async connect(connection, api) {
      const me = await api.json<{ id?: string; username?: string; fullName?: string }>(`${BASE}/members/me`, { headers: headers(connection) })
      if (!me.id) throw new DeliveryError('bad_answer', 'Trello did not say who this is.')
      // a token made without `write` would only fail at the first card. Trello asks for the token in this address
      const { permissions } = await api.json<{ permissions?: { write?: boolean }[] }>(`${BASE}/tokens/${encodeURIComponent(connection.credentials.token!)}`, { headers: headers(connection) })
      if (!permissions?.some((p) => p.write)) throw new DeliveryError('token_read_only', 'This token can only read. Make one that can also write.')
      return { account: me.fullName || me.username || 'Trello', identity: me.id }
    },
    actions: [taskAction({
      id: 'list', label: { pt: 'Lista', en: 'List' }, type: 'choice',
      async choices(connection, api) {
        const boards = await api.json<{ id: string; name: string; lists?: { id: string; name: string }[] }[]>(`${BASE}/members/me/boards?filter=open&fields=name&lists=open`, { headers: headers(connection) })
        return boards.flatMap((b) => (b.lists ?? []).map((l) => ({ value: `${b.id}:${l.id}`, label: `${b.name} · ${l.name}` })))
      },
    }, {
      // the chosen list counts as here; the rest of its board is searched to say where else a card is
      async existing({ connection, api, options }, marks) {
        interface Card { id: string; name?: string; desc?: string; due?: string | null; shortUrl?: string; idList?: string }
        const list = options.list!.split(':')[1]!
        const get = <T>(path: string) => api.json<T>(`${BASE}${path}`, { headers: headers(connection) })
        const inList = await get<Card[]>(`/lists/${encodeURIComponent(list)}/cards?fields=name,desc,due,shortUrl,idList`)
        const onBoard = await get<Card[]>(`/boards/${boardOf(options.list!)}/cards/open?fields=desc,shortUrl,idList`)
        // Trello stops at 1,000 cards without saying so
        const out: Search = { here: new Map(), elsewhere: new Map(), partial: inList.length >= 1000 || onBoard.length >= 1000 }
        for (const c of inList) for (const mark of marksIn(c.desc)) {
          out.here.set(mark, { id: c.id, url: c.shortUrl ?? '', title: c.name ?? '', text: unmarkdown(c.desc ?? ''), due: c.due ? day(Date.parse(c.due)) : null, assignees: [] })
        }
        const wanted = new Set(marks)
        for (const c of onBoard) for (const mark of marksIn(c.desc)) {
          if (!wanted.has(mark) || c.idList === list || out.here.has(mark) || !c.idList) continue
          const { name } = await get<{ name?: string }>(`/lists/${encodeURIComponent(c.idList)}?fields=name`)
          out.elsewhere.set(mark, { url: c.shortUrl ?? '', where: name ?? '' })
        }
        return out
      },
      async create({ connection, api, options }, draft) {
        const card = await api.json<{ id?: string; shortUrl?: string }>(`${BASE}/cards`, {
          method: 'POST', headers: headers(connection),
          json: { idList: options.list!.split(':')[1], name: draft.title, desc: markdown(draft.text), ...(draft.due ? { due: noon(draft.due) } : {}) },
        })
        if (!card.id) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return card.shortUrl ?? ''
      },
      async update({ connection, api }, found, { title, text, due }) {
        await api.json(`${BASE}/cards/${encodeURIComponent(found.id)}`, {
          method: 'PUT', headers: headers(connection),
          json: { ...(title === undefined ? {} : { name: title }), ...(text === undefined ? {} : { desc: markdown(text) }), ...(due === undefined ? {} : { due: due && noon(due) }) },
        })
      },
    })],
  },
} satisfies ProviderModule
