import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'

export const DEFAULT_API_PORT = 4817

export interface ApiStatus {
  /** the server is listening right now */
  running: boolean
  url: string
  error: '' | 'port_in_use' | 'no_keystore' | 'failed'
  /** a command line that lists the notes, with a placeholder where the token goes */
  example: string
}

/** The switches and the port are settings (`api.enabled`, `api.allowWrites`, `api.port`); these are the rest. */
export const apiContract = defineContract('api', {
  status: method(noInput).returns<ApiStatus>(),
  /** the only secret that reaches the window, and only when the person asks to see it */
  token: method(noInput).returns<string>(),
  /** replaces the token; programs using the old one stop working at once */
  regenerate: method(noInput).returns<string>(),
  /** main writes to the clipboard, so copying does not bring the token into the window */
  copy: method(z.object({ what: z.enum(['token', 'example']) })).returns<void>(),
}, {} as { status: ApiStatus })
