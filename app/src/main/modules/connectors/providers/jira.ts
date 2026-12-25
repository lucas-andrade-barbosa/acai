/**
 * Jira Cloud, with the account's e-mail and an API token: an issue for each action item. The reference goes in a
 * label, which is searched before creating. Jira's search can lag behind, so an unclear failure is left for the
 * person instead of being retried on its own.
 * https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/
 * https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/
 */
import { DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'
import { taskAction, type Search } from '../tasks'

const site = (c: Connection): string => new URL(c.credentials.site!).origin
const headers = (c: Connection) => ({ authorization: `Basic ${Buffer.from(`${c.credentials.email}:${c.credentials.token}`).toString('base64')}` })
const get = <T>(c: Connection, api: Api, path: string, query: Record<string, string> = {}): Promise<T> =>
  api.json<T>(`${site(c)}/rest/api/3${path}${Object.keys(query).length ? `?${new URLSearchParams(query)}` : ''}`, { headers: headers(c) })

const label = (mark: string): string => `acai-${mark}`
/** Atlassian Document Format: one paragraph for each line. */
const document = (text: string) => ({ type: 'doc', version: 1, content: text.split('\n').filter((l) => l.trim()).map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) })

interface Node { type?: string; text?: string; attrs?: { text?: string }; marks?: unknown[]; content?: Node[] }
const flat = (n: Node): string => (n.type === 'hardBreak' ? '\n' : n.text ?? n.attrs?.text ?? (n.content ?? []).map(flat).join(''))
const PLAIN = new Set(['doc', 'paragraph', 'text', 'hardBreak'])
/** Whether it has more than lines of text: mentions, cards, pictures, lists or formatting, which writing the text again would remove. */
const isRich = (n: Node): boolean => !PLAIN.has(n.type ?? '') || !!n.marks?.length || !!n.content?.some(isRich)

const issues: { key: string; project: string; labels: string[]; summary: string; description: Node; duedate: string | null; assignee: { accountId: string } | null }[] = []
const fake: Fake = ({ method, url, headers: h, body }) => {
  if (!url.hostname.endsWith('.atlassian.net')) return null
  const [, token = ''] = Buffer.from((h.authorization ?? '').replace('Basic ', ''), 'base64').toString().split(':')
  if (!token.startsWith('jira_')) return { status: 401, json: {} }
  const path = url.pathname.replace('/rest/api/3', '')
  if (method === 'GET' && path === '/myself') return { json: { accountId: 'a-1', displayName: 'Pessoa Demo' } }
  if (method === 'GET' && path === '/project/search') return { json: { isLast: true, values: [{ id: '10000', key: 'DEMO', name: 'Projeto Demo' }] } }
  if (method === 'GET' && path === '/user/search') {
    const email = url.searchParams.get('query') ?? ''
    return { json: email.endsWith('@desconhecido.com.br') ? [] : [{ accountId: `a-${email.split('@')[0]}`, emailAddress: email }] }
  }
  if (method === 'GET' && path === '/issue/createmeta/10000/issuetypes') return { json: { issueTypes: [{ id: '1', name: 'Subtarefa', subtask: true }, { id: '2', name: 'Bug', subtask: false }, { id: '3', name: 'Tarefa', subtask: false }] } }
  if (method === 'GET' && path === '/search/jql') {
    const jql = url.searchParams.get('jql') ?? ''
    return {
      json: {
        isLast: true, issues: issues.filter((i) => i.labels.some((l) => jql.includes(`"${l}"`))).map((i) => ({
          key: i.key, fields: { summary: i.summary, description: i.description, duedate: i.duedate, assignee: i.assignee, project: { id: i.project, name: 'Projeto Demo' } },
        })),
      },
    }
  }
  if (method === 'POST' && path === '/issue') {
    const fields = (JSON.parse(body) as { fields?: Record<string, any> }).fields
    if (!fields?.summary || fields.project?.id !== '10000' || !fields.issuetype?.id || fields.description?.type !== 'doc') return { status: 400, json: {} }
    const key = `DEMO-${issues.length + 1}`
    issues.push({ key, project: '10000', labels: fields.labels ?? [], summary: fields.summary, description: fields.description, duedate: fields.duedate ?? null, assignee: fields.assignee ? { accountId: fields.assignee.id } : null })
    return { status: 201, json: { id: String(10000 + issues.length), key } }
  }
  const issue = method === 'PUT' ? issues.find((i) => path === `/issue/${i.key}`) : undefined
  if (issue) {
    const { assignee, ...fields } = (JSON.parse(body) as { fields: Record<string, any> }).fields
    Object.assign(issue, fields, assignee ? { assignee: { accountId: assignee.id } } : {})
    return { status: 204 }
  }
  return { status: 404, json: {} }
}

export default {
  fake,
  provider: {
    id: 'jira', name: 'Jira', category: 'tasks',
    description: { pt: 'Transforme itens de ação em issues do Jira Cloud.', en: 'Turn action items into Jira Cloud issues.' },
    helpUrl: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    auth: {
      kind: 'fields', fields: [
        { id: 'site', label: { pt: 'Endereço do site (o e-mail e o token são enviados a ele, seja qual for o endereço https digitado)', en: 'Site address (your e-mail and token are sent to it, whatever https address is typed)' }, type: 'url', placeholder: 'https://suaempresa.atlassian.net' },
        { id: 'email', label: { pt: 'E-mail da conta', en: 'Account e-mail' }, type: 'text' },
        { id: 'token', label: { pt: 'Token de API', en: 'API token' }, type: 'secret' },
      ],
    },
    async connect(connection, api) {
      const me = await get<{ accountId?: string; displayName?: string }>(connection, api, '/myself')
      if (!me.accountId) throw new DeliveryError('bad_answer', 'The address does not answer as a Jira site.')
      const host = new URL(site(connection)).host
      return { account: `${me.displayName || connection.credentials.email} (${host})`, identity: `${host}/${me.accountId}` }
    },
    actions: [taskAction({
      id: 'project', label: { pt: 'Projeto', en: 'Project' }, type: 'choice',
      async choices(connection, api) {
        const out: { value: string; label: string }[] = []
        for (let page = 0; page < 20; page++) {
          const found = await get<{ values?: { id: string; key: string; name: string }[]; isLast?: boolean }>(connection, api, '/project/search', { startAt: String(out.length), maxResults: '50' })
          out.push(...(found.values ?? []).map((p) => ({ value: p.id, label: `${p.name} (${p.key})` })))
          if (found.isLast !== false || !found.values?.length) break
        }
        return out
      },
    }, {
      // every project is searched, to say where else a task is; only the chosen one counts as here
      async existing({ connection, api, options }, marks) {
        const out: Search = { here: new Map(), elsewhere: new Map() }
        for (const mark of marks) {
          const found = await get<{ issues?: { key?: string; fields?: { summary?: string; description?: Node | null; duedate?: string | null; assignee?: { accountId?: string; displayName?: string } | null; project?: { id?: string; name?: string } } }[] }>(
            connection, api, '/search/jql', { jql: `labels = "${label(mark)}"`, fields: 'summary,description,duedate,assignee,project', maxResults: '20' })
          for (const { key, fields = {} } of found.issues ?? []) {
            if (!key) continue
            const url = `${site(connection)}/browse/${key}`
            if (fields.project?.id !== options.project) { out.elsewhere.set(mark, { url, where: fields.project?.name ?? '' }); continue }
            const text = (fields.description?.content ?? []).map(flat).join('\n')
            out.here.set(mark, { id: key, url, title: fields.summary ?? '', text, ...(fields.description && isRich(fields.description) ? { rich: JSON.stringify(fields.description) } : {}), due: fields.duedate ?? null, assignees: fields.assignee?.accountId ? [{ id: fields.assignee.accountId, name: fields.assignee.displayName ?? '' }] : [] })
          }
        }
        return out
      },
      async assignee({ connection, api }, email) {
        const found = await get<{ accountId: string; emailAddress?: string }[]>(connection, api, '/user/search', { query: email })
        if (!Array.isArray(found)) return null
        // addresses can be hidden by the person's privacy settings: then only a single answer is taken
        const match = found.find((u) => u.emailAddress?.toLowerCase() === email.toLowerCase()) ?? (found.length === 1 && !found[0]!.emailAddress ? found[0] : undefined)
        return match?.accountId ?? null
      },
      async create({ connection, api, options }, draft, assignee) {
        const project = encodeURIComponent(options.project!)
        const types = (await get<{ issueTypes?: { id: string; name: string; subtask?: boolean }[] }>(connection, api, `/issue/createmeta/${project}/issuetypes`)).issueTypes ?? []
        const usable = types.filter((t) => !t.subtask)
        const type = usable.find((t) => /^(task|tarefa)$/i.test(t.name)) ?? usable[0]
        if (!type) throw new DeliveryError('rejected', 'This project has no issue type that can be created.')
        const made = await api.json<{ key?: string }>(`${site(connection)}/rest/api/3/issue`, {
          method: 'POST', headers: headers(connection),
          json: {
            fields: {
              project: { id: options.project }, issuetype: { id: type.id }, summary: draft.title, description: document(draft.text), labels: [label(draft.mark)],
              ...(draft.due ? { duedate: draft.due } : {}), ...(assignee ? { assignee: { id: assignee } } : {}),
            },
          },
        })
        if (!made.key) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return `${site(connection)}/browse/${made.key}`
      },
      async update({ connection, api }, found, { title, text, due, assignee }) {
        await api.json(`${site(connection)}/rest/api/3/issue/${encodeURIComponent(found.id)}`, {
          method: 'PUT', headers: headers(connection),
          json: { fields: { ...(title === undefined ? {} : { summary: title }), ...(text === undefined ? {} : { description: document(text) }), ...(due === undefined ? {} : { duedate: due }), ...(assignee ? { assignee: { id: assignee } } : {}) } },
        })
      },
    })],
  },
} satisfies ProviderModule
