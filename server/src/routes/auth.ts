import { z } from 'zod'
import {
  acceptInvite, auditUser, changePassword, emailSchema, redeemMagicLink, requestMagicLink, verifyPassword,
} from '../accounts.ts'
import { VERSION, type App } from '../app.ts'
import { HttpError } from '../errors.ts'
import { json, noContent, type Call, type Reply, type Route } from '../http.ts'
import type { Me, ServerInfo, SignedIn, UserRef } from '../protocol.ts'
import { endSession, startSession, type SignInMethod } from '../sessions.ts'
import { workspacesOf } from '../workspaces.ts'

const token = z.string().min(20).max(200)

function signedIn(app: App, user: UserRef, via: SignInMethod, ip: string): Reply {
  const session = startSession(app.db, user.id, 'app', via)
  auditUser(app, user.id, user.email, ip, 'auth.signed_in')
  return json({ token: session.token, user, workspaces: workspacesOf(app, user.id) } satisfies SignedIn)
}

export const authRoutes: Route[] = [
  { method: 'GET', path: '/api/v1/server', open: true, run: ({ app }) => json({ app: 'acai', version: VERSION, email: app.mail.enabled } satisfies ServerInfo) },
  {
    method: 'POST', path: '/api/v1/auth/login', open: true,
    async run({ app, json: body, ip }) {
      const input = z.object({ email: emailSchema, password: z.string().min(1).max(200) }).parse(body)
      return signedIn(app, await verifyPassword(app, input.email, input.password, ip), 'password', ip)
    },
  },
  {
    method: 'POST', path: '/api/v1/auth/magic', open: true,
    run({ app, json: body, ip }) {
      requestMagicLink(app, z.object({ email: emailSchema }).parse(body).email, ip)
      return { status: 202 }
    },
  },
  {
    method: 'POST', path: '/api/v1/auth/magic/verify', open: true,
    run: ({ app, json: body, ip }) => signedIn(app, redeemMagicLink(app, z.object({ token }).parse(body).token, ip), 'magic', ip),
  },
  {
    method: 'POST', path: '/api/v1/auth/accept-invite', open: true,
    async run({ app, json: body, ip }) {
      const input = z.object({ token, name: z.string().max(100).optional(), password: z.string().max(200).optional() }).parse(body)
      return signedIn(app, await acceptInvite(app, { ...input, session: null, ip }), 'invite', ip)
    },
  },
  { method: 'POST', path: '/api/v1/auth/logout', run: ({ app, session }) => { endSession(app.db, session!.hash); return noContent() } },
  {
    method: 'GET', path: '/api/v1/me',
    run: ({ app, session }) => json({ user: { id: session!.userId, email: session!.email, name: session!.name }, workspaces: workspacesOf(app, session!.userId) } satisfies Me),
  },
  {
    method: 'POST', path: '/api/v1/me/password',
    async run({ app, json: body, session, ip }: Call) {
      const input = z.object({ current: z.string().max(200).optional(), password: z.string().max(200) }).parse(body)
      if (!session) throw new HttpError(401, 'sign_in')
      await changePassword(app, session, input.current, input.password, ip)
      return noContent()
    },
  },
]
