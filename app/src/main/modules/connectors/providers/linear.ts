/**
 * Linear, with a personal API key: an issue for each action item. The issue id is made from the team and the item, so
 * the same item cannot be created twice.
 * https://linear.app/developers/graphql
 * https://github.com/linear/linear/blob/master/packages/sdk/src/schema.graphql
 */
import { createHash } from 'node:crypto'
import { errorName } from '../api'
import { DeliveryError, type Api, type Connection, type Fake, type ProviderModule } from '../provider'
import { markdown, marksIn, reference, taskAction, unmarkdown, type Search } from '../tasks'

const URL_ = 'https://api.linear.app/graphql'

async function graph<T>(connection: Connection, api: Api, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const answer = await api.json<{ data?: T; errors?: { extensions?: { code?: string } }[] }>(URL_, {
    method: 'POST', headers: { authorization: connection.credentials.token! }, json: { query, variables },
  })
  if (answer.errors?.length || !answer.data) {
    const code = errorName(answer.errors?.[0]?.extensions?.code)
    if (code === 'RATELIMITED') throw new DeliveryError('rate_limited', 'Too many requests for the service right now.', 'yes')
    if (code === 'AUTHENTICATION_ERROR') throw new DeliveryError('auth_expired', 'The service no longer accepts this access. Connect again.')
    throw new DeliveryError('rejected', `Linear ${code}`.trim())
  }
  return answer.data
}

/** Linear reads the description as Markdown, where one line break alone does not break the line. */
const description = (text: string): string => markdown(text).replace(/\n/g, '\n\n')
interface Issue { id: string; url: string; title: string; description?: string | null; dueDate?: string | null; assignee?: { id: string; name?: string } | null; team?: { id: string; name: string } | null; project?: { id: string; name: string } | null }

/** A version 4 UUID that is always the same for the same place and item (and delivery, when asked to create again). */
function issueId(place: string, mark: string): string {
  const h = createHash('sha256').update(`${place}\n${mark}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`
}

interface Team { id: string; name: string; projects?: { nodes?: { id: string; name: string }[] } }

const issues = new Map<string, Issue>()
const fake: Fake = ({ method, url, headers, body }) => {
  if (url.hostname !== 'api.linear.app') return null
  if (!headers.authorization?.startsWith('lin_api_')) return { status: 401, json: { errors: [{ extensions: { code: 'AUTHENTICATION_ERROR' } }] } }
  if (method !== 'POST') return { status: 405, json: {} }
  const { query, variables } = JSON.parse(body) as { query: string; variables: Record<string, any> }
  if (query.includes('viewer')) return { json: { data: { viewer: { id: 'u-1', name: 'Pessoa Demo', email: 'demo@exemplo.com.br' } } } }
  if (query.includes('teams')) return { json: { data: { teams: { nodes: [{ id: 't-1', name: 'Produto', projects: { nodes: [{ id: 'p-1', name: 'Lançamento' }] } }] } } } }
  if (query.includes('users')) return { json: { data: { users: { nodes: String(variables.email).endsWith('@desconhecido.com.br') ? [] : [{ id: `u-${String(variables.email).split('@')[0]}` }] } } } }
  if (query.includes('issueCreate')) {
    const input = variables.input as { id?: string; teamId?: string; projectId?: string; title?: string; description?: string; dueDate?: string; assigneeId?: string }
    if (!input.id || !input.teamId || !input.title || issues.has(input.id)) return { json: { errors: [{ extensions: { code: 'INVALID_INPUT' } }] } }
    const link = `https://linear.app/demo/issue/PRO-${issues.size + 1}`
    issues.set(input.id, {
      id: input.id, url: link, title: input.title, description: input.description ?? '', dueDate: input.dueDate ?? null,
      assignee: input.assigneeId ? { id: input.assigneeId } : null, team: { id: input.teamId, name: 'Produto' }, project: input.projectId ? { id: input.projectId, name: 'Lançamento' } : null,
    })
    return { json: { data: { issueCreate: { success: true, issue: { url: link } } } } }
  }
  if (query.includes('issueUpdate')) {
    const issue = issues.get(variables.id as string)
    const { assigneeId, ...input } = variables.input as { assigneeId?: string }
    if (!issue) return { json: { errors: [{ extensions: { code: 'INVALID_INPUT' } }] } }
    Object.assign(issue, input, assigneeId ? { assignee: { id: assigneeId } } : {})
    return { json: { data: { issueUpdate: { success: true } } } }
  }
  if (query.includes('issues')) {
    const wanted = (variables.filter as { or: { description: { contains: string } }[] }).or.map((o) => o.description.contains)
    return { json: { data: { issues: { nodes: [...issues.values()].filter((i) => wanted.some((w) => i.description?.includes(w))) } } } }
  }
  return { status: 400, json: {} }
}

const teamOf = (value: string): { teamId: string; projectId?: string } => {
  const [teamId = '', projectId] = value.split(':')
  return { teamId, ...(projectId ? { projectId } : {}) }
}

export default {
  fake,
  provider: {
    id: 'linear', name: 'Linear', category: 'tasks',
    description: { pt: 'Transforme itens de ação em issues.', en: 'Turn action items into issues.' },
    helpUrl: 'https://linear.app/settings/account/security',
    auth: { kind: 'fields', fields: [{ id: 'token', label: { pt: 'Chave de API pessoal', en: 'Personal API key' }, type: 'secret' }] },
    idempotent: true,
    async connect(connection, api) {
      const { viewer } = await graph<{ viewer: { id: string; name: string; email?: string } }>(connection, api, 'query { viewer { id name email } }')
      return { account: viewer.email || viewer.name, identity: viewer.id }
    },
    actions: [taskAction({
      id: 'team', label: { pt: 'Time ou projeto', en: 'Team or project' }, type: 'choice',
      async choices(connection, api) {
        const { teams } = await graph<{ teams: { nodes: Team[] } }>(connection, api, 'query { teams(first: 50) { nodes { id name projects(first: 50) { nodes { id name } } } } }')
        return teams.nodes.flatMap((team) => [{ value: team.id, label: team.name }, ...(team.projects?.nodes ?? []).map((p) => ({ value: `${team.id}:${p.id}`, label: `${team.name} · ${p.name}` }))])
      },
    }, {
      // the whole workspace is searched, to say where else a task is; only the chosen team or project counts as here
      // the id is ours, made from the item: it cannot be used twice
      refusesTwice: true,
      async existing({ connection, api, options }, marks) {
        const where = teamOf(options.team!)
        const found = await graph<{ issues: { nodes: Issue[] } }>(connection, api,
          'query($filter: IssueFilter) { issues(filter: $filter, includeArchived: true, first: 250) { nodes { id url title description dueDate assignee { id name } team { id name } project { id name } } } }',
          { filter: { or: marks.map((mark) => ({ description: { contains: reference(mark) } })) } })
        const out: Search = { here: new Map(), elsewhere: new Map(), partial: found.issues.nodes.length >= 250 }
        for (const issue of found.issues.nodes) {
          const here = issue.team?.id === where.teamId && (!where.projectId || issue.project?.id === where.projectId)
          for (const mark of marksIn(issue.description)) {
            if (here) out.here.set(mark, { id: issue.id, url: issue.url, title: issue.title, text: unmarkdown(issue.description ?? ''), due: issue.dueDate ?? null, assignees: issue.assignee ? [{ id: issue.assignee.id, name: issue.assignee.name ?? '' }] : [] })
            else out.elsewhere.set(mark, { url: issue.url, where: [issue.team?.name, issue.project?.name].filter(Boolean).join(' · ') })
          }
        }
        return out
      },
      async assignee({ connection, api }, email) {
        const { users } = await graph<{ users: { nodes: { id: string }[] } }>(connection, api, 'query($email: String!) { users(filter: { email: { eqIgnoreCase: $email } }) { nodes { id } } }', { email })
        return users.nodes[0]?.id ?? null
      },
      async create({ connection, api, options, deliveryId }, draft, assignee) {
        const where = teamOf(options.team!)
        const { issueCreate } = await graph<{ issueCreate: { issue?: { url?: string } } }>(connection, api,
          'mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { url } } }',
          { input: { id: issueId(`${options.team}${draft.again ? `\n${deliveryId}` : ''}`, draft.mark), ...where, title: draft.title, description: description(draft.text), ...(draft.due ? { dueDate: draft.due } : {}), ...(assignee ? { assigneeId: assignee } : {}) } })
        if (!issueCreate.issue?.url) throw new DeliveryError('bad_answer', 'The service did not confirm the task.', 'maybe')
        return issueCreate.issue.url
      },
      async update({ connection, api }, found, { title, text, due, assignee }) {
        await graph(connection, api, 'mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
          { id: found.id, input: { ...(title === undefined ? {} : { title }), ...(text === undefined ? {} : { description: description(text) }), ...(due === undefined ? {} : { dueDate: due }), ...(assignee ? { assigneeId: assignee } : {}) } })
      },
    })],
  },
} satisfies ProviderModule
