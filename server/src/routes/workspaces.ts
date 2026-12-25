import { z } from 'zod'
import { emailSchema } from '../accounts.ts'
import { auditLog, type Actor } from '../audit.ts'
import { deleteGroup, group, groupInput, groups, putGroup } from '../groups.ts'
import { json, noContent, type Call, type Route } from '../http.ts'
import { cancelInvite, invite, invites, members, removeMember, requireRole, ROLES, setRole } from '../workspaces.ts'

const role = z.enum(ROLES as [string, ...string[]]).transform((r) => r as (typeof ROLES)[number])
export const actor = ({ session, ip }: Call): Actor & { id: string } => ({ id: session!.userId, label: session!.email, ip })

export const workspaceRoutes: Route[] = [
  {
    method: 'GET', path: '/api/v1/workspaces/:ws/members',
    run({ app, params, session }) {
      requireRole(app, params.ws!, session!.userId)
      return json(members(app, params.ws!))
    },
  },
  {
    method: 'PATCH', path: '/api/v1/workspaces/:ws/members/:user',
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      setRole(call.app, call.params.ws!, call.params.user!, z.object({ role }).parse(call.json).role, actor(call))
      return noContent()
    },
  },
  {
    method: 'DELETE', path: '/api/v1/workspaces/:ws/members/:user',
    run(call) {
      removeMember(call.app, call.params.ws!, call.params.user!, actor(call))
      return noContent()
    },
  },
  {
    method: 'GET', path: '/api/v1/workspaces/:ws/groups',
    run({ app, params, session }) {
      requireRole(app, params.ws!, session!.userId)
      return json(groups(app, params.ws!))
    },
  },
  {
    method: 'PUT', path: '/api/v1/workspaces/:ws/groups/:group',
    run(call) {
      const { app, params } = call
      requireRole(app, params.ws!, call.session!.userId, 'admin')
      const id = z.uuid().parse(params.group)
      const { created } = putGroup(app, params.ws!, id, groupInput.parse(call.json), actor(call))
      return json(group(app, params.ws!, id), created ? 201 : 200)
    },
  },
  {
    method: 'DELETE', path: '/api/v1/workspaces/:ws/groups/:group',
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      deleteGroup(call.app, call.params.ws!, call.params.group!, actor(call))
      return noContent()
    },
  },
  {
    method: 'GET', path: '/api/v1/workspaces/:ws/invites',
    run({ app, params, session }) {
      requireRole(app, params.ws!, session!.userId, 'admin')
      return json(invites(app, params.ws!))
    },
  },
  {
    method: 'POST', path: '/api/v1/workspaces/:ws/invites',
    async run(call) {
      const actorRole = requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      const input = z.object({ email: emailSchema, role }).parse(call.json)
      call.app.limiter.take(`invite:by:${call.session!.userId}`, 60, 3_600_000)
      return json(await invite(call.app, { workspaceId: call.params.ws!, ...input, actor: actor(call), actorRole }), 201)
    },
  },
  {
    method: 'DELETE', path: '/api/v1/workspaces/:ws/invites/:invite',
    run(call) {
      requireRole(call.app, call.params.ws!, call.session!.userId, 'admin')
      cancelInvite(call.app, call.params.ws!, call.params.invite!, actor(call))
      return noContent()
    },
  },
  {
    method: 'GET', path: '/api/v1/workspaces/:ws/audit',
    run({ app, params, session, query }) {
      requireRole(app, params.ws!, session!.userId, 'admin')
      const before = Number(query.get('before'))
      return json(auditLog(app.db, params.ws!, Number.isSafeInteger(before) && before > 0 ? before : undefined))
    },
  },
]
