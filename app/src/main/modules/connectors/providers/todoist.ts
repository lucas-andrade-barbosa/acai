/**
 * Todoist, with the personal API token: a task for each action item in a project. The project's open tasks are read
 * for the reference before creating.
 * https://developer.todoist.com/api/v1/
 */
import { DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'
import { markdown, marksIn, taskAction, unmarkdown, type Search } from '../tasks'

const BASE = 'https://api.todoist.com/api/v1'
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}` })
const link = (id: string): string => `https://app.todoist.com/app/task/${id}`

async function all<T>(connection: Connection, api: Api, path: string, query: Record<string, string> = {}): Promise<T[]> {
  const out: T[] = []
  let cursor: string | null | undefined
  for (let page = 0; page < 50; page++) {
    const found = await api.json<{ results?: T[]; next_cursor?: string | null }>(`${BASE}${path}?${new URLSearchParams({ ...query, limit: '200', ...(cursor ? { cursor } : {}) })}`, { headers: headers(connection) })
    out.push(...(found.results ?? []))
    cursor = found.next_cursor
    if (!cursor) break
  }
  return out
}

const tasks: { id: string; project_id: string; content: string; description: string; due: { date: string } | null; responsible_uid: string | null }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'api.todoist.com') return null
  if (!/^Bearer todoist_/.test(h.authorization ?? '')) return { status: 401, json: {} }
  const path = url.pathname.replace('/api/v1', '')
  if (method === 'GET' && path === '/user') return { json: { id: '1', email: 'demo@exemplo.com.br', full_name: 'Pessoa Demo' } }
  if (method === 'GET' && path === '/projects') return { json: { results: [{ id: 'p1', name: 'Entrada' }, { id: 'p2', name: 'Lançamento' }], next_cursor: null } }
  if (method === 'GET' && path === '/projects/p2/collaborators') return { json: { results: [{ id: '7', email: 'marina@cliente.com.br' }], next_cursor: null } }
  if (method === 'GET' && path === '/projects/p1/collaborators') return { json: { results: [], next_cursor: null } }
  if (method === 'GET' && path === '/tasks') return { json: { results: tasks.filter((t) => t.project_id === url.searchParams.get('project_id')), next_cursor: null } }
  if (method === 'POST' && path === '/tasks') {
    const task = JSON.parse(body) as { content?: string; description?: string; project_id?: string; due_date?: string; assignee_id?: string }
    if (!task.content || !task.project_id) return { status: 400, json: {} }
    const id = `demo${tasks.length + 1}`
    tasks.push({ id, project_id: task.project_id, content: task.content, description: task.description ?? '', due: task.due_date ? { date: task.due_date } : null, responsible_uid: task.assignee_id ?? null })
    return { json: { id } }
  }
  const task = method === 'POST' ? tasks.find((t) => path === `/tasks/${t.id}`) : undefined
  if (task) {
    const sent = JSON.parse(body) as { content?: string; description?: string; due_date?: string; due_string?: string; assignee_id?: string }
    Object.assign(task, sent.content ? { content: sent.content } : {}, sent.description === undefined ? {} : { description: sent.description },
      sent.due_date ? { due: { date: sent.due_date } } : sent.due_string ? { due: null } : {}, sent.assignee_id ? { responsible_uid: sent.assignee_id } : {})
    return { json: { id: task.id } }
  }
  return { status: 404, json: {} }
}

export default {
  fake,
  provider: {
    id: 'todoist', name: 'Todoist', category: 'tasks',
    description: { pt: 'Transforme itens de ação em tarefas de um projeto.', en: 'Turn action items into tasks of a project.' },
    helpUrl: 'https://app.todoist.com/app/settings/integrations',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token de API', en: 'API token' }, type: 'secret' }] },
    idempotent: true,
    async connect(connection, api) {
      const user = await api.json<{ id?: string; email?: string; full_name?: string }>(`${BASE}/user`, { headers: headers(connection) })
      if (!user.id) throw new DeliveryError('bad_answer', 'Todoist did not say who this is.')
      return { account: user.email || user.full_name || 'Todoist', identity: String(user.id) }
    },
    actions: [taskAction({
      id: 'project', label: { pt: 'Projeto', en: 'Project' }, type: 'choice',
      async choices(connection, api) {
        return (await all<{ id: string; name: string }>(connection, api, '/projects')).map((p) => ({ value: p.id, label: p.name }))
      },
    }, {
      async existing({ connection, api, options }) {
        const found = await all<{ id: string; content?: string; description?: string; due?: { date?: string } | null; responsible_uid?: string | null }>(connection, api, '/tasks', { project_id: options.project! })
        const out: Search = { here: new Map(), elsewhere: new Map(), partial: found.length >= 10_000 }
        for (const t of found) for (const mark of marksIn(t.description)) {
          out.here.set(mark, { id: t.id, url: link(t.id), title: unmarkdown(t.content ?? ''), text: unmarkdown(t.description ?? ''), due: t.due?.date?.slice(0, 10) ?? null, assignees: t.responsible_uid ? [{ id: t.responsible_uid, name: '' }] : [] })
        }
        return out
      },
      // only people the project is shared with can be assigned
      async assignee({ connection, api, options }, email) {
        const people = await all<{ id: string; email?: string }>(connection, api, `/projects/${encodeURIComponent(options.project!)}/collaborators`)
        return people.find((p) => p.email?.toLowerCase() === email.toLowerCase())?.id ?? null
      },
      async create({ connection, api, options }, draft, assignee) {
        const task = await api.json<{ id?: string }>(`${BASE}/tasks`, {
          method: 'POST', headers: headers(connection),
          // Todoist reads both as Markdown
          json: { content: markdown(draft.title), description: markdown(draft.text), project_id: options.project, ...(draft.due ? { due_date: draft.due } : {}), ...(assignee ? { assignee_id: assignee } : {}) },
        })
        if (!task.id) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return link(task.id)
      },
      async update({ connection, api }, found, { title, text, due, assignee }) {
        await api.json(`${BASE}/tasks/${encodeURIComponent(found.id)}`, {
          method: 'POST', headers: headers(connection),
          json: { ...(title === undefined ? {} : { content: markdown(title) }), ...(text === undefined ? {} : { description: markdown(text) }), ...(due === undefined ? {} : due ? { due_date: due } : { due_string: 'no date' }), ...(assignee ? { assignee_id: assignee } : {}) },
        })
      },
    })],
  },
} satisfies ProviderModule
