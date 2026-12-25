import { z } from 'zod'
import { defineContract, method, noInput } from '../contract'
import type { Id } from '../types'

/** Why a server is not in use; the text is under `toolServers.problem.<code>`. */
export type ServerProblem = 'offline' | 'late' | 'key' | 'moved' | 'busy' | 'down' | 'big' | 'bad' | 'refused' | 'unsupported' | 'restored' | 'no_key'
export interface ServerTool {
  name: string; title: string; description: string
  /** what it takes, as the model reads it: JSON Schema */
  schema: string
  /** false when it says that it changes something, and when it does not say */
  reads: boolean
  allowed: boolean; asks: boolean
  /** new texts since the person last saw it, which turned it off */
  changed: boolean
  /** stands for everything the server says about it; `setTool` takes the one the person had in front of them */
  print: string
}
export interface ToolServer {
  id: Id; name: string; address: string
  /** the header the key goes in, when it is not the usual one */
  header: string | null
  /** it was added with a key; `hasKey` is whether that key is on this computer */
  keyed: boolean; hasKey: boolean
  problem: ServerProblem | null
  /** how many of its tools Açaí cannot use */
  leftOut: number
  tools: ServerTool[]
}

const byId = z.object({ id: z.string().min(1).max(100) })
const key = z.string().trim().max(5000)
export const toolServersContract = defineContract('toolServers', {
  list: method(noInput).returns<ToolServer[]>(),
  /** asks the server for its tools first: one that does not answer is not kept */
  add: method(z.object({ name: z.string().trim().min(1).max(60), address: z.string().trim().min(1).max(500), header: z.string().trim().max(100).default(''), key: key.default('') })).returns<{ id: Id }>(),
  /** asks again for its tools */
  look: method(byId).returns<void>(),
  setKey: method(byId.extend({ key: key.min(1) })).returns<void>(),
  setTool: method(byId.extend({ tool: z.string().max(200), print: z.string().max(100), allowed: z.boolean(), asks: z.boolean() })).returns<void>(),
  remove: method(byId).returns<void>(),
}, {} as { changed: null })
