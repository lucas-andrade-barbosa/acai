import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

/** `ready`: the calendar can sign in, with the person's own client or the one this build came with. */
export interface SignInStatus {
  google: { clientId: string; hasSecret: boolean; ready: boolean; /** Google will warn that it has not reviewed the app */ warns: boolean }
  microsoft: { clientId: string; tenant: string; ready: boolean }
}

/** The person's own app registrations with Google and Microsoft, shared by the calendar and the connectors. */
export const oauthContract = defineContract('oauth', {
  status: method(noInput).returns<SignInStatus>(),
  save: method(z.object({
    provider: z.enum(['google', 'microsoft']), clientId: z.string().trim().max(300),
    /** write only: it is never sent back; empty keeps what is stored */
    clientSecret: z.string().trim().max(300).optional(),
    /** Microsoft only: the organisation's id or domain, for an app registered for it alone */
    tenant: z.string().trim().regex(/^[A-Za-z0-9.-]*$/).max(120).optional(),
  })).returns<void>(),
}, {} as Record<never, never>)
