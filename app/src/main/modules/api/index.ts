import type { Server } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import { apiContract, DEFAULT_API_PORT, type ApiStatus } from '@shared/contracts/api'
import { mcpContract, type McpStatus, type Setup } from '@shared/contracts/mcp'
import { defineModule, type Ctx, type MainModule } from '../../core/module'
import { Changes, CHANGES_MIGRATION } from './changes'
import { ADDRESS, apiServer, HttpError, sameToken } from './http'
import { assistants } from './mcp'
import { newToken, Programs, PROGRAMS_MIGRATION } from './programs'
import { route } from './routes'

/** Scripts have one token; each assistant has a key of its own. Neither opens the other door. */
type Door = 'api' | 'mcp'
const PLACE = '<token>'
const TOKEN = 'api.token'
/** `api.` keeps both on this computer: a backup brought from another does not open a door here */
const SWITCH = { api: 'api.enabled', mcp: 'api.assistants' } as const
const doorOf = (path: string): Door => (path === '/mcp' ? 'mcp' : 'api')

/** Electron is imported only when something is copied, so the rest runs without it. */
const systemCopy = async (text: string): Promise<void> => { const { clipboard } = await import('electron'); await clipboard.writeText(text) }

export function apiModule(copy: (text: string) => void | Promise<void> = systemCopy): MainModule {
  let server: Server | null = null
  let listening: number | null = null
  let error: ApiStatus['error'] = ''
  let stopped = false
  let changes: Changes, programs: Programs
  /** switches are applied one after another, never two at once */
  let queue: Promise<void> = Promise.resolve()

  const open = (ctx: Ctx, door: Door): boolean => ctx.settings.get<boolean>(SWITCH[door])
  const address = (ctx: Ctx): string => `http://${ADDRESS}:${listening ?? ctx.settings.get<number>('api.port')}`
  const status = (ctx: Ctx): ApiStatus => {
    const url = address(ctx)
    const curl = process.platform === 'win32' ? 'curl.exe' : 'curl'
    return { running: listening !== null && open(ctx, 'api'), url, error, example: `${curl} -H "Authorization: Bearer ${PLACE}" "${url}/v1/notes?limit=10"` }
  }
  const setups = (ctx: Ctx): Record<Setup, string> => {
    const url = `${address(ctx)}/mcp`
    const claude = (key: string) => `claude mcp add --transport http acai ${url} --header "Authorization: Bearer ${key}"`
    const json = (acai: object) => JSON.stringify({ mcpServers: { acai } }, null, 2)
    // the app's own program runs the small script that joins an assistant to the address, so nothing else has to be installed
    const program = { command: process.execPath, args: [join(ctx.paths.resources, 'mcp-stdio.mjs')], env: { ELECTRON_RUN_AS_NODE: '1', ACAI_MCP_URL: url, ACAI_MCP_TOKEN: PLACE } }
    // JSON's strings, backslashes included, are also TOML's
    const toml = ['[mcp_servers.acai]', `command = ${JSON.stringify(program.command)}`, `args = ${JSON.stringify(program.args)}`,
      `env = { ${Object.entries(program.env).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')} }`].join('\n')
    return {
      program: json(program),
      address: json({ type: 'http', url, headers: { Authorization: `Bearer ${PLACE}` } }),
      // the terminal keeps what is typed, not what this asks for
      command: claude(process.platform === 'win32' ? "$(Read-Host 'Açaí key')" : `$(printf 'Açaí key: ' >&2; read -rs k; printf %s "$k")`),
      commandWithKey: claude(PLACE),
      // ChatGPT's desktop app and Codex read the same file, which is not JSON
      codex: toml,
    }
  }
  const mcpStatus = (ctx: Ctx): McpStatus => ({
    running: listening !== null && open(ctx, 'mcp'), url: `${address(ctx)}/mcp`, error,
    setups: Object.entries(setups(ctx)).map(([id, text]) => ({ id: id as Setup, text })),
  })
  const token = (ctx: Ctx): string => {
    const known = ctx.secrets.get(TOKEN)
    if (known) return known
    const made = newToken()
    ctx.secrets.set(TOKEN, made)
    return made
  }
  const renew = (ctx: Ctx): string => {
    const made = newToken()
    ctx.secrets.set(TOKEN, made)
    // connections opened with the old token are dropped too
    server?.closeAllConnections()
    return made
  }

  const close = async (): Promise<void> => {
    const old = server
    server = null
    listening = null
    if (!old) return
    old.closeAllConnections()
    await new Promise<void>((resolve) => old.close(() => resolve()))
  }

  const apply = async (ctx: Ctx): Promise<void> => {
    const doors = stopped ? [] : (['api', 'mcp'] as const).filter((d) => open(ctx, d))
    const port = ctx.settings.get<number>('api.port')
    if (!doors.length || listening !== port) { await close(); error = '' }
    if (doors.length) {
      try { if (doors.includes('api')) token(ctx) } catch { error = 'no_keystore' }
      if (!error && listening === null) {
        const opens = (path: string, given: string): boolean => {
          if (doorOf(path) === 'mcp') return !!programs.who(given)
          const known = ctx.secrets.get(TOKEN)
          return !!known && sameToken(given, known)
        }
        const next = apiServer({
          opens,
          handle: (request) => {
            const door = doorOf(request.path)
            const still = (): void => {
              if (stopped || !open(ctx, door)) throw new HttpError(403, 'turned_off', 'This is turned off in Açaí.')
              if (!opens(request.path, request.token)) throw new HttpError(401, 'unauthorized', 'Missing or wrong token.')
            }
            still()
            // a body can take its time: by its end the door may have closed, or the key be gone
            const checked = { ...request, json: async () => { const body = await request.json(); still(); return body } }
            return door === 'mcp' ? assistants(ctx, programs, changes, checked, still) : route(ctx, checked)
          },
          failed: (name) => ctx.log.error('request failed', { error: name }),
        })
        await new Promise<void>((resolve) => {
          next.once('error', (e: NodeJS.ErrnoException) => {
            error = e.code === 'EADDRINUSE' || e.code === 'EACCES' ? 'port_in_use' : 'failed'
            ctx.log.warn('local API did not start', { error: e.code })
            resolve()
          })
          // the loopback address only: nothing on the network can reach it
          next.listen(port, ADDRESS, () => {
            server = next
            listening = port
            next.on('error', (e) => ctx.log.warn('local API error', { error: e.name }))
            ctx.log.info('local API listening', { port })
            resolve()
          })
        })
      }
    }
    if (!stopped) { ctx.broadcast(apiContract, 'status', status(ctx)); ctx.broadcast(mcpContract, 'status', mcpStatus(ctx)) }
  }
  const schedule = (ctx: Ctx): Promise<void> => (queue = queue.then(() => apply(ctx)).catch((e: unknown) => ctx.log.error('local API switch failed', { error: (e as Error).name })))

  return defineModule({
    id: 'api',
    migrations: [CHANGES_MIGRATION, PROGRAMS_MIGRATION],
    settings: {
      'api.enabled': z.boolean().default(false),
      /** creating and editing through the API, off unless the person turns it on too */
      'api.allowWrites': z.boolean().default(false),
      /** the same notes for outside assistants (`mcp.ts`); who may change notes is chosen for each one */
      'api.assistants': z.boolean().default(false),
      /** what the person wrote about themselves, for scripts and assistants alike */
      'api.readProfile': z.boolean().default(false),
      'api.port': z.number().int().min(1024).max(65_535).default(DEFAULT_API_PORT),
    },
    setup(ctx) {
      stopped = false
      changes = new Changes(ctx, (change) => ctx.broadcast(mcpContract, 'changed', change))
      programs = new Programs(ctx, (what) => ctx.broadcast(mcpContract, what, null))
      ctx.bus.on('setting.changed', ({ key }) => { if ([SWITCH.api, SWITCH.mcp, 'api.port'].includes(key)) void schedule(ctx) })
      ctx.handle(apiContract, {
        status: async () => { await queue; return status(ctx) },
        token: () => token(ctx),
        regenerate: () => renew(ctx),
        copy: async ({ what }) => { await copy(what === 'token' ? token(ctx) : status(ctx).example.replace(PLACE, token(ctx))) },
      })
      ctx.handle(mcpContract, {
        status: async () => { await queue; return mcpStatus(ctx) },
        programs: () => programs.list(),
        add: ({ name }) => programs.add(name),
        allowWrites: ({ id, writes }) => programs.allowWrites(id, writes),
        // its key is looked at on every request, so nothing has to be cut, and the others go on
        remove: ({ id }) => programs.remove(id),
        copy: async ({ id, what }) => { const key = programs.token(id); await copy(what === 'key' ? key : setups(ctx)[what].replace(PLACE, key)) },
        requests: () => programs.requests(),
        forgetRequests: () => programs.forget(),
        changes: () => changes.list(),
        swap: ({ id }) => changes.swap(id),
      })
    },
    start(ctx) {
      // not every test has what writes the AI notes
      try { ctx.use('enhance').whenReplaced((program, noteId, before, there) => changes.written(program, noteId, before, there)) } catch { /* then nothing replaces them */ }
      return schedule(ctx)
    },
    async stop() {
      stopped = true
      await queue
      await close()
    },
  })
}

export default apiModule()
