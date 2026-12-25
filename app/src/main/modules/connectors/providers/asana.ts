/**
 * Asana, with a personal access token: a task for each action item in a project. The project's tasks are read for the
 * reference before creating.
 * https://developers.asana.com/reference/createtask
 * https://developers.asana.com/reference/gettasks
 * https://developers.asana.com/reference/getuser
 */
import { DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'
import { marksIn, taskAction, type Search } from '../tasks'

const BASE = 'https://app.asana.com/api/1.0'
const headers = (c: Connection) => ({ authorization: `Bearer ${c.credentials.token}` })
interface Page<T> { data?: T[]; next_page?: { offset?: string } | null }

async function all<T>(connection: Connection, api: Api, path: string, query: Record<string, string>): Promise<T[]> {
  const out: T[] = []
  let offset: string | undefined
  for (let page = 0; page < 100; page++) {
    const found = await api.json<Page<T>>(`${BASE}${path}?${new URLSearchParams({ ...query, limit: '100', ...(offset ? { offset } : {}) })}`, { headers: headers(connection) })
    out.push(...(found.data ?? []))
    offset = found.next_page?.offset
    if (!offset) break
  }
  return out
}

const tasks: { gid: string; project: string; name: string; notes: string; due_on: string | null; assignee: { gid: string } | null; permalink_url: string }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (url.hostname !== 'app.asana.com') return null
  if (!/^Bearer asana_/.test(h.authorization ?? '')) return { status: 401, json: {} }
  const path = url.pathname.replace('/api/1.0', '')
  if (method === 'GET' && path === '/users/me') return { json: { data: { gid: '1', name: 'Pessoa Demo', email: 'demo@exemplo.com.br' } } }
  if (method === 'GET' && path === '/workspaces') return { json: { data: [{ gid: '10', name: 'Empresa Demo' }], next_page: null } }
  if (method === 'GET' && path === '/projects') return { json: { data: [{ gid: '20', name: 'Lançamento' }], next_page: null } }
  if (method === 'GET' && path === '/projects/20') return { json: { data: { gid: '20', workspace: { gid: '10' } } } }
  if (method === 'GET' && path.startsWith('/users/')) {
    const email = decodeURIComponent(path.slice('/users/'.length))
    return email.endsWith('@desconhecido.com.br') ? { status: 404, json: {} } : { json: { data: { gid: `u-${email.split('@')[0]}`, workspaces: [{ gid: '10' }] } } }
  }
  if (method === 'GET' && path === '/tasks') return { json: { data: tasks.filter((t) => t.project === url.searchParams.get('project')), next_page: null } }
  if (method === 'POST' && path === '/tasks') {
    const data = (JSON.parse(body) as { data?: { name?: string; notes?: string; projects?: string[]; due_on?: string; assignee?: string } }).data
    if (!data?.name || !data.projects?.[0]) return { status: 400, json: {} }
    const link = `https://app.asana.com/0/${data.projects[0]}/${tasks.length + 1}`
    tasks.push({ gid: String(tasks.length + 1), project: data.projects[0], name: data.name, notes: data.notes ?? '', due_on: data.due_on ?? null, assignee: data.assignee ? { gid: data.assignee } : null, permalink_url: link })
    return { status: 201, json: { data: { gid: String(tasks.length), permalink_url: link } } }
  }
  const task = method === 'PUT' ? tasks.find((t) => path === `/tasks/${t.gid}`) : undefined
  if (task) {
    const { assignee, ...data } = (JSON.parse(body) as { data: Record<string, any> }).data
    Object.assign(task, data, assignee ? { assignee: { gid: assignee } } : {})
    return { json: { data: { gid: task.gid } } }
  }
  return { status: 404, json: {} }
}

export default {
  fake,
  provider: {
    id: 'asana', name: 'Asana', category: 'tasks',
    description: { pt: 'Transforme itens de ação em tarefas de um projeto.', en: 'Turn action items into tasks of a project.' },
    helpUrl: 'https://app.asana.com/0/my-apps',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Token de acesso pessoal', en: 'Personal access token' }, type: 'secret' }] },
    idempotent: true,
    async connect(connection, api) {
      const { data } = await api.json<{ data?: { gid?: string; name?: string; email?: string } }>(`${BASE}/users/me?opt_fields=name,email`, { headers: headers(connection) })
      if (!data?.gid) throw new DeliveryError('bad_answer', 'Asana did not say who this is.')
      return { account: data.email || data.name || 'Asana', identity: data.gid }
    },
    actions: [taskAction({
      id: 'project', label: { pt: 'Projeto', en: 'Project' }, type: 'choice',
      async choices(connection, api) {
        const workspaces = await all<{ gid: string; name: string }>(connection, api, '/workspaces', {})
        const out: { value: string; label: string }[] = []
        for (const w of workspaces) {
          const projects = await all<{ gid: string; name: string }>(connection, api, '/projects', { workspace: w.gid, archived: 'false' })
          out.push(...projects.map((p) => ({ value: p.gid, label: workspaces.length > 1 ? `${w.name} · ${p.name}` : p.name })))
        }
        return out
      },
    }, {
      async existing({ connection, api, options }) {
        const found = await all<{ gid: string; name?: string; notes?: string; due_on?: string | null; assignee?: { gid?: string; name?: string } | null; permalink_url?: string }>(
          connection, api, '/tasks', { project: options.project!, opt_fields: 'name,notes,due_on,assignee.name,permalink_url' })
        const out: Search = { here: new Map(), elsewhere: new Map(), partial: found.length >= 10_000 }
        for (const t of found) for (const mark of marksIn(t.notes)) out.here.set(mark, { id: t.gid, url: t.permalink_url ?? '', title: t.name ?? '', text: t.notes ?? '', due: t.due_on ?? null, assignees: t.assignee?.gid ? [{ id: t.assignee.gid, name: t.assignee.name ?? '' }] : [] })
        return out
      },
      // only someone who is in the project's workspace
      async assignee({ connection, api, options }, email) {
        const project = await api.json<{ data?: { workspace?: { gid?: string } } }>(`${BASE}/projects/${encodeURIComponent(options.project!)}?opt_fields=workspace`, { headers: headers(connection) })
        const { data } = await api.json<{ data?: { gid?: string; workspaces?: { gid?: string }[] } }>(`${BASE}/users/${encodeURIComponent(email)}?opt_fields=workspaces`, { headers: headers(connection) })
        const workspace = project.data?.workspace?.gid
        return data?.workspaces?.some((w) => w.gid === workspace) ? data.gid ?? null : null
      },
      async create({ connection, api, options }, draft, assignee) {
        const { data } = await api.json<{ data?: { gid?: string; permalink_url?: string } }>(`${BASE}/tasks`, {
          method: 'POST', headers: headers(connection),
          json: { data: { name: draft.title, notes: draft.text, projects: [options.project], ...(draft.due ? { due_on: draft.due } : {}), ...(assignee ? { assignee } : {}) } },
        })
        if (!data?.gid) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return data.permalink_url ?? ''
      },
      async update({ connection, api }, found, { title, text, due, assignee }) {
        await api.json(`${BASE}/tasks/${encodeURIComponent(found.id)}`, {
          method: 'PUT', headers: headers(connection),
          json: { data: { ...(title === undefined ? {} : { name: title }), ...(text === undefined ? {} : { notes: text }), ...(due === undefined ? {} : { due_on: due }), ...(assignee ? { assignee } : {}) } },
        })
      },
    })],
  },
} satisfies ProviderModule
