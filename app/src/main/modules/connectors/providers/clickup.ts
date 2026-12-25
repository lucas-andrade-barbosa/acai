/**
 * ClickUp, with a personal token: a task for each action item in a list. The list's tasks are read for the reference
 * before creating.
 * https://developer.clickup.com/docs/authentication
 * https://developer.clickup.com/reference/createtask
 * https://developer.clickup.com/reference/gettasks
 */
import { DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'
import { marksIn, taskAction, type Search } from '../tasks'

const BASE = 'https://api.clickup.com/api/v2'
const get = <T>(c: Connection, api: Api, path: string): Promise<T> => api.json<T>(`${BASE}${path}`, { headers: { authorization: c.credentials.token! } })

interface Named { id: string; name: string }
interface Team extends Named { members?: { user?: { id: number; email?: string } }[] }

const tasks: { id: string; list: string; name: string; description: string; due_date: string | null; assignees: { id: number }[]; url: string }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.clickup.com') return null
  if (!h.authorization?.startsWith('pk_')) return { status: 401, json: {} }
  const path = url.pathname.replace('/api/v2', '')
  if (method === 'GET' && path === '/user') return { json: { user: { id: 1, username: 'Pessoa Demo', email: 'demo@exemplo.com.br' } } }
  if (method === 'GET' && path === '/team') return { json: { teams: [{ id: '9', name: 'Empresa Demo', members: [{ user: { id: 7, email: 'marina@cliente.com.br' } }] }] } }
  if (method === 'GET' && path === '/team/9/space') return { json: { spaces: [{ id: '30', name: 'Produto' }] } }
  if (method === 'GET' && path === '/space/30/folder') return { json: { folders: [{ id: '40', name: 'Sprint', lists: [{ id: '50', name: 'A fazer' }] }] } }
  if (method === 'GET' && path === '/space/30/list') return { json: { lists: [{ id: '51', name: 'Solta' }] } }
  const list = /^\/list\/(\d+)\/task$/.exec(path)?.[1]
  if (list && method === 'GET') return { json: { tasks: tasks.filter((t) => t.list === list), last_page: true } }
  if (list && method === 'POST') {
    const task = JSON.parse(body) as { name?: string; description?: string; due_date?: number; assignees?: number[] }
    if (!task.name) return { status: 400, json: {} }
    const link = `https://app.clickup.com/t/demo${tasks.length + 1}`
    tasks.push({ id: `demo${tasks.length + 1}`, list, name: task.name, description: task.description ?? '', due_date: task.due_date ? String(task.due_date) : null, assignees: (task.assignees ?? []).map((id) => ({ id })), url: link })
    return { json: { id: `demo${tasks.length}`, url: link } }
  }
  const task = method === 'PUT' ? tasks.find((t) => path === `/task/${t.id}`) : undefined
  if (task) {
    const { assignees, due_date, ...fields } = JSON.parse(body) as { assignees?: { add: number[] }; due_date?: number | null; name?: string; description?: string }
    Object.assign(task, fields, due_date === undefined ? {} : { due_date: due_date ? String(due_date) : null }, assignees ? { assignees: assignees.add.map((id) => ({ id })) } : {})
    return { json: { id: task.id } }
  }
  return { status: 404, json: {} }
}

/** A choice is the workspace and the list, so that owners are looked for in that workspace only. */
const listOf = (value: string): string => encodeURIComponent(value.split(':')[1] ?? '')
// milliseconds at local noon, so the day is the same on both sides
const noon = (day: string): number => new Date(`${day}T12:00:00`).getTime()
const day = (ms: string | null | undefined): string | null => (ms ? new Date(Number(ms)).toLocaleDateString('sv') : null)

const teams = async (connection: Connection, api: Api): Promise<Team[]> => (await get<{ teams?: Team[] }>(connection, api, '/team')).teams ?? []

export default {
  fake,
  provider: {
    id: 'clickup', name: 'ClickUp', category: 'tasks',
    description: { pt: 'Transforme itens de ação em tarefas de uma lista.', en: 'Turn action items into tasks of a list.' },
    helpUrl: 'https://app.clickup.com/settings/apps',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token pessoal', en: 'Personal token' }, type: 'secret', placeholder: 'pk_…' }] },
    idempotent: true,
    async connect(connection, api) {
      const { user } = await get<{ user?: { id?: number; username?: string; email?: string } }>(connection, api, '/user')
      if (user?.id === undefined) throw new DeliveryError('bad_answer', 'ClickUp did not say who this is.')
      return { account: user.email || user.username || 'ClickUp', identity: String(user.id) }
    },
    actions: [taskAction({
      id: 'list', label: { pt: 'Lista', en: 'List' }, type: 'choice',
      async choices(connection, api) {
        const out: { value: string; label: string }[] = []
        for (const team of await teams(connection, api)) {
          const { spaces } = await get<{ spaces?: Named[] }>(connection, api, `/team/${encodeURIComponent(team.id)}/space?archived=false`)
          for (const space of spaces ?? []) {
            const at = `/space/${encodeURIComponent(space.id)}`
            const { folders } = await get<{ folders?: (Named & { lists?: Named[] })[] }>(connection, api, `${at}/folder?archived=false`)
            const { lists } = await get<{ lists?: Named[] }>(connection, api, `${at}/list?archived=false`)
            for (const folder of folders ?? []) out.push(...(folder.lists ?? []).map((l) => ({ value: `${team.id}:${l.id}`, label: `${space.name} · ${folder.name} · ${l.name}` })))
            out.push(...(lists ?? []).map((l) => ({ value: `${team.id}:${l.id}`, label: `${space.name} · ${l.name}` })))
          }
        }
        return out
      },
    }, {
      adds: true,
      async existing({ connection, api, options }) {
        const out: Search = { here: new Map(), elsewhere: new Map() }
        for (let page = 0; page < 100; page++) {
          const found = await get<{ tasks?: { id: string; name?: string; description?: string; text_content?: string; due_date?: string | null; assignees?: { id: number; username?: string }[]; url?: string }[]; last_page?: boolean }>(
            connection, api, `/list/${listOf(options.list!)}/task?include_closed=true&subtasks=true&page=${page}`)
          for (const t of found.tasks ?? []) {
            const text = t.description || t.text_content || ''
            for (const mark of marksIn(text)) out.here.set(mark, { id: t.id, url: t.url ?? '', title: t.name ?? '', text, due: day(t.due_date), assignees: (t.assignees ?? []).map((a) => ({ id: String(a.id), name: a.username ?? '' })) })
          }
          if (found.last_page !== false || !found.tasks?.length) return out
        }
        return { ...out, partial: true }
      },
      async assignee({ connection, api, options }, email) {
        const team = (await teams(connection, api)).find((t) => t.id === options.list!.split(':')[0])
        const user = team?.members?.find((m) => m.user?.email?.toLowerCase() === email.toLowerCase())?.user
        return user ? String(user.id) : null
      },
      async create({ connection, api, options }, draft, assignee) {
        const task = await api.json<{ id?: string; url?: string }>(`${BASE}/list/${listOf(options.list!)}/task`, {
          method: 'POST', headers: { authorization: connection.credentials.token! },
          json: {
            name: draft.title, description: draft.text,
            ...(draft.due ? { due_date: noon(draft.due), due_date_time: false } : {}),
            ...(assignee ? { assignees: [Number(assignee)] } : {}),
          },
        })
        if (!task.id) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return task.url ?? ''
      },
      async update({ connection, api }, found, { title, text, due, assignee }) {
        await api.json(`${BASE}/task/${encodeURIComponent(found.id)}`, {
          method: 'PUT', headers: { authorization: connection.credentials.token! },
          json: {
            ...(title === undefined ? {} : { name: title }), ...(text === undefined ? {} : { description: text }), ...(due === undefined ? {} : { due_date: due ? noon(due) : null, due_date_time: false }),
            // added to whoever is there: nobody else is taken off
            ...(assignee ? { assignees: { add: [Number(assignee)], rem: [] } } : {}),
          },
        })
      },
    })],
  },
} satisfies ProviderModule
