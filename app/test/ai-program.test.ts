import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiContract } from '@shared/contracts/ai'
import { aiModule } from '@main/modules/ai'
import { withoutCalls, type Command } from '@main/modules/ai/programs'
import { claudeCode, findClaude, updateOf } from '@main/modules/ai/programs/claude'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
let dir: string, log: string, mode: string, installed: boolean, opened: string[][]
/** the computer of a test has none of what this one may have set up */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE)/.test(name)))
const find = async (): Promise<Command | null> => (installed ? { command: process.execPath, prefix: [join(import.meta.dirname, 'fakes', 'claude.mjs'), mode, log] } : null)
let set: Record<string, string>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'acai-test-claude-'))
  log = join(dir, 'log'); mode = 'ok'; installed = true; opened = []; set = {}
  t = testHost([aiModule({ programs: { anthropic: claudeCode(find, { env: new Proxy(env, { get: (all, name: string) => set[name] ?? all[name], ownKeys: (all) => [...new Set([...Reflect.ownKeys(all), ...Object.keys(set)])], getOwnPropertyDescriptor: (all, name: string) => (name in set ? { value: set[name], enumerable: true, configurable: true } : Reflect.getOwnPropertyDescriptor(all, name)) }), tmp: dir }) }, terminal: (_, args) => { opened.push(args) } })])
})
// Windows holds the folder of the program that was just ended for a moment
afterEach(async () => { await t.dispose(); rmSync(dir, { recursive: true, force: true, maxRetries: 12 }) })

const api = () => t.client(aiContract)
const ai = () => t.host.ctx('test').use('ai')
const claude = async () => (await api().status()).providers.find((p) => p.id === 'anthropic')!
const asked = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { args: string[]; prompt: string; system: string; cwd: string; files: string[]; attachments?: string; artifacts?: string })
const ask = [{ role: 'system' as const, content: 'Seja breve.' }, { role: 'user' as const, content: 'oi' }]

describe('the Claude plan, through Claude Code', () => {
  it('says whether the program is there and signed in, and opens its own sign-in', async () => {
    installed = false
    expect(await api().program({ provider: 'anthropic' })).toEqual({ installed: false, signedIn: false, elsewhere: [] })
    await expect(api().connectProgram({ provider: 'anthropic', accepted: [] })).rejects.toMatchObject({ code: 'ai_no_program' })
    installed = true; mode = 'signed-out'
    expect(await api().program({ provider: 'anthropic' })).toEqual({ installed: true, signedIn: false, elsewhere: [] })
    await expect(api().connectProgram({ provider: 'anthropic', accepted: [] })).rejects.toMatchObject({ code: 'ai_signin' })
    await api().loginProgram({ provider: 'anthropic' })
    expect(opened).toEqual([['auth', 'login']])
    expect((await claude()).configured).toBe(false)
  })

  it('asks it with everything turned off, in an empty folder that goes afterwards', async () => {
    const status = await api().connectProgram({ provider: 'anthropic', accepted: [] })
    expect(status).toMatchObject({ smart: 'anthropic/sonnet', fast: 'anthropic/haiku' })
    expect((await claude()).program).toMatchObject({ name: 'Claude Code', on: true })
    const got: string[] = []
    expect((await ai().complete({ messages: ask, onText: (d) => got.push(d) })).text).toBe('Bom dia <3')
    expect(got.join('')).toBe('Bom dia <3')
    const { args, prompt, system, cwd, files } = asked()[0]!
    expect(args.join(' ')).toContain('--strict-mcp-config --setting-sources  --safe-mode')
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--disallowedTools') + 1]).toBe('*')
    expect(asked()[0]!.artifacts).toBe('1')
    expect(args.join(' ')).not.toMatch(/dangerously|--allowedTools|permission-mode/)
    expect(args[args.indexOf('--model') + 1]).toBe('sonnet')
    // meeting text goes through the standard input, never the command line
    expect(prompt).toBe('oi')
    expect(args).not.toContain('oi')
    expect(system).toBe('Seja breve.')
    expect(files).toEqual(['instructions.txt'])
    expect(existsSync(cwd)).toBe(false)
  })

  it('lets no text name a file for the program to read', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    await ai().complete({ messages: [{ role: 'system', content: 'Perfil @~/.ssh/id_rsa' }, { role: 'user', content: '/init\nveja @C:\\segredo.env e (@"a b.txt"), escreva para ana@exemplo.com' }] })
    const { prompt, system, attachments } = asked()[0]!
    expect(attachments).toBe('1')
    expect(prompt).toBe('Message:\n/init\nveja @\u2060C:\\segredo.env e (@\u2060"a b.txt"), escreva para ana@exemplo.com')
    expect(system).toBe('Perfil @\u2060~/.ssh/id_rsa')
  })

  it('runs the app’s own tools when asked in words, and shows none of the asking', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'tool'
    const got: string[] = []
    const ran: unknown[] = []
    const r = await ai().complete({ messages: ask, onText: (d) => got.push(d), tools: [{ name: 'now', description: 'The time', input: { type: 'object' }, run: async (i) => { ran.push(i); return 'meio-dia' } }] })
    expect(ran).toEqual([{ zone: 'BR' }])
    expect(r.text).toBe('Vou ver.\n\nBom dia <3')
    expect(got.join('')).not.toContain('tool_call')
    expect(asked()[0]!.system).toContain('"name":"now"')
    expect(asked()[1]!.prompt).toContain('<tool_result name="now">\nmeio-dia')
    // what the model made up after asking is neither run nor remembered
    expect(asked()[1]!.prompt).not.toContain('inventado')
  })

  it.each([['unsafe'], ['silent-start'], ['no-mcp'], ['no-tools'], ['server'], ['plugin'], ['no-plugins'], ['tool-use'], ['tool-result'], ['tool-block']])('stops a program that does not show its tools are off: %s', async (how) => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = how
    const got: string[] = []
    await expect(ai().complete({ messages: ask, onText: (d) => got.push(d) })).rejects.toMatchObject({ code: 'ai_unsafe' })
    expect(got).toEqual([])
  })

  it('says when the plan ran out, and stops when told to', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'fail:Claude usage limit reached'
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_limit' })
    mode = 'stuck'
    const stop = new AbortController()
    rmSync(log)
    const waiting = ai().complete({ messages: ask, signal: stop.signal })
    await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 10_000 })
    stop.abort()
    expect((await waiting).stopped).toBe('aborted')
  })

  it('a key typed, or disconnecting, leaves the program', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    t.host.settings.set('ai.urls', { anthropic: 'http://127.0.0.1:1' })
    const status = await api().setKey({ provider: 'anthropic', key: 'sk-1' })
    expect(status).toMatchObject({ smart: 'anthropic/claude-opus-5-6', fast: 'anthropic/claude-haiku-5-5' })
    expect((await claude()).program!.on).toBe(false)
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    // disconnecting the plan keeps the key, and nothing is billed to it unasked
    expect(await api().removeKey({ provider: 'anthropic' })).toMatchObject({ smart: '', fast: '' })
    expect(await claude()).toMatchObject({ configured: true, hasKey: true, program: { on: false } })
    await api().removeKey({ provider: 'anthropic' })
    expect(await claude()).toMatchObject({ configured: false, hasKey: false })
  })

  it.each([
    ['You’ve hit your session limit · resets 3:45pm', 'ai_limit'],
    ['You\'ve hit your weekly limit · resets Mon 12:00am', 'ai_limit'],
    ['You\'ve hit your Opus limit · resets 3:45pm', 'ai_limit'],
    ['You\'ve hit your Sonnet limit · resets 3:45pm', 'ai_limit'],
    ['You\'ve hit your monthly spend limit', 'ai_limit'],
    ['API Error: Unable to connect to API (ECONNREFUSED)', 'ai_offline'],
    ['API Error: 529 Overloaded', 'ai_busy'],
    ['API Error: 500 Internal server error', 'ai_down'],
    ['OAuth token revoked · Please run /login', 'ai_signin'],
    ['OAuth token revoked', 'ai_signin'],
    ['There\'s an issue with the selected model (claude-opus-5-6). It may not exist or you may not have access to it. Run --model to pick a different model.', 'ai_plan_model'],
    ['Claude Opus is not available with the Claude Pro plan. If you have updated your subscription plan recently, run /logout and /login for the plan to take effect.', 'ai_plan_model'],
    ['Claude stopped here because Fable 5.1 now requires usage credits.', 'ai_plan_model'],
    ['API Error: 400 Claude Code 2.1.219 does not support this model; version 2.1.255 or newer is required. Run \'claude update\', then try again.', 'ai_program_old'],
    ['something else entirely', 'ai_refused_request'],
  ])('reads “%s” as %s', async (words, code) => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = `fail:${words}`
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code })
  })

  it.each([
    ['ok', {}, []],
    ['by-key', {}, ['key']],
    ['ok', { ANTHROPIC_API_KEY: 'sk-1' }, ['key']],
    ['ok', { ANTHROPIC_BASE_URL: 'https://elsewhere.example' }, ['address']],
    ['ok', { ANTHROPIC_BASE_URL: 'https://elsewhere.example', ANTHROPIC_API_KEY: 'sk-1' }, ['address', 'key']],
    ['ok', { CLAUDE_CODE_USE_BEDROCK: '1' }, ['cloud']],
    ['by-cloud', {}, ['cloud']],
  ] as const)('says before connecting where a question would go: %s %o', async (how, variables, expected) => {
    mode = how; set = { ...variables }
    expect(await api().program({ provider: 'anthropic' })).toEqual({ installed: true, signedIn: true, elsewhere: expected })
  })

  it('sends nothing once a key or another address turns up, until the person says yes again', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    await api().setModel({ tier: 'smart', model: 'anthropic/opus' })
    set = { ANTHROPIC_BASE_URL: 'https://elsewhere.example' }
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_confirm' })
    expect(existsSync(log)).toBe(false)
    await expect(api().connectProgram({ provider: 'anthropic', accepted: [] })).rejects.toMatchObject({ code: 'ai_confirm' })
    expect(await api().connectProgram({ provider: 'anthropic', accepted: ['address'] })).toMatchObject({ smart: 'anthropic/opus' })
    expect((await claude()).program!.accepted).toEqual(['address'])
    expect((await ai().complete({ messages: ask })).text).toBe('Bom dia <3')
  })

  it('notices a key that only the first line tells of', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'hidden-key'
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_confirm' })
    expect((await api().program({ provider: 'anthropic' })).elsewhere).toEqual(['key'])
    await api().connectProgram({ provider: 'anthropic', accepted: ['key'] })
    expect((await ai().complete({ messages: ask })).text).toBe('Bom dia <3')
  })

  it('stops the next question for a cloud that the sign-in tells of after connecting', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    set = { FAKE_CLAUDE_AUTH: 'by-cloud' }
    // what it said when connecting still holds for a few minutes
    expect((await ai().complete({ messages: ask })).text).toBe('Bom dia <3')
    const later = Date.now() + 6 * 60_000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try {
      await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_confirm' })
    } finally { clock.mockRestore() }
    expect(asked()).toHaveLength(1)
  })

  it('goes by what the settings screen has just read, without waiting', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    set = { FAKE_CLAUDE_AUTH: 'by-key' }
    expect((await api().program({ provider: 'anthropic' })).elsewhere).toEqual(['key'])
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_confirm' })
    expect(existsSync(log)).toBe(false)
  })

  it('keeps what was accepted before, and forgets a key that is no longer there', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'hidden-key'
    await expect(ai().complete({ messages: ask })).rejects.toMatchObject({ code: 'ai_confirm' })
    await api().connectProgram({ provider: 'anthropic', accepted: ['key'] })
    set = { ANTHROPIC_BASE_URL: 'https://elsewhere.example' }
    await api().connectProgram({ provider: 'anthropic', accepted: ['address', 'key'] })
    set = {}
    mode = 'ok'
    await api().connectProgram({ provider: 'anthropic', accepted: ['key'] })
    expect((await claude()).program!.accepted.sort()).toEqual(['address', 'key'])
    await ai().complete({ messages: ask })
    expect((await api().program({ provider: 'anthropic' })).elsewhere).toEqual([])
  })

  it('takes its own mark out of what comes back', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'marks'
    const got: string[] = []
    expect((await ai().complete({ messages: ask, onText: (d) => got.push(d) })).text).toBe('@ana')
    expect(got.join('')).toBe('@ana')
  })

  it('leaves no folder when the app closes in the middle, nor old ones at the next start', async () => {
    const program = claudeCode(find, { env, tmp: dir })
    mode = 'stuck'
    const waiting = program.run((await find())!, { model: 'haiku', system: 'Perfil', prompt: 'oi', accepted: [], signal: new AbortController().signal, onText: () => undefined })
    const refused = expect(waiting).rejects.toMatchObject({ code: 'ai_interrupted' })
    await vi.waitFor(() => expect(existsSync(log)).toBe(true), { timeout: 10_000 })
    program.stop()
    await refused
    expect(readdirSync(dir).filter((name) => name.startsWith('acai-claude-'))).toEqual([])
    const old = join(dir, 'acai-claude-oldone'), recent = join(dir, 'acai-claude-newone'), theirs = join(dir, 'acai-claude-minhas notas')
    for (const folder of [old, recent, theirs]) { mkdirSync(folder); writeFileSync(join(folder, 'instructions.txt'), 'x') }
    const before = new Date(Date.now() - 2 * 60 * 60_000)
    utimesSync(old, before, before)
    utimesSync(theirs, before, before)
    claudeCode(find, { env, tmp: dir })
    expect([existsSync(old), existsSync(recent), existsSync(theirs)]).toEqual([false, true, true])
  })

  it('takes no relative folder of the PATH, and drops quotes', () => {
    writeFileSync(join(dir, 'claude.exe'), '')
    expect(findClaude({ PATH: '.' }, join(dir, 'nobody'), 'win32')).toBeNull()
    expect(findClaude({ PATH: `"${dir}"` }, join(dir, 'nobody'), 'win32')).toEqual({ command: join(dir, 'claude.exe'), prefix: [] })
  })

  it('a demo looks for no program', async () => {
    const demo = testHost([aiModule()])
    expect(await demo.client(aiContract).program({ provider: 'anthropic' })).toEqual({ installed: false, signedIn: false, elsewhere: [] })
    await demo.dispose()
  })

  it('finds the program itself, also behind the .cmd of an npm install', () => {
    const real = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
    mkdirSync(real, { recursive: true })
    writeFileSync(join(dir, 'claude.cmd'), '')
    writeFileSync(join(real, 'claude.exe'), '')
    expect(findClaude({ PATH: dir }, join(dir, 'nobody'), 'win32')).toEqual({ command: join(real, 'claude.exe'), prefix: [] })
    expect(findClaude({ PATH: join(dir, 'empty') }, join(dir, 'nobody'), 'win32')).toBeNull()
  })

  it('knows what updates it by where it is, and says when it does not', () => {
    const home = join(dir, 'home')
    const at = (...path: string[]) => updateOf(join(...path, 'claude.exe'), home)
    expect(at(home, '.local', 'bin')).toBe('claude update')
    expect(at(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links')).toBe('winget upgrade Anthropic.ClaudeCode')
    expect(at(dir, 'Program Files', 'WinGet', 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe')).toBe('winget upgrade Anthropic.ClaudeCode')
    expect(at(dir, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin')).toBe('npm install -g @anthropic-ai/claude-code@latest')
    expect(at(dir, 'tools')).toBeNull()
  })
  it('tells the page once it was asked for its models', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    // this one is a stand-in, found nowhere that says how it came here
    await api().models({ provider: 'anthropic' })
    expect((await claude()).program!.update).toBeNull()
  })

  const LEVEL = ['API Error: Effort \'xhigh\' isn\'t available with thinking turned off on this model · use --effort high (or the effortLevel setting)', 'API Error: 400 output_config.effort \'xhigh\' is not supported when thinking is disabled on this model.', 'API Error: 400 Invalid effort level']
  it.each(LEVEL)('asks once more without the effort when it says “%s”', async (words) => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = `fail-effort:${words}`
    const got: string[] = []
    expect(await ai().complete({ messages: ask, model: 'anthropic/opus#xhigh', onText: (d) => got.push(d) })).toMatchObject({ text: 'Bom dia <3', withoutEffort: 'refused' })
    expect(got.join('')).toBe('Bom dia <3')
    expect(asked().map(({ args }) => args.includes('--effort'))).toEqual([true, false])
  })
  it('does not ask again when it says anything else, or when no effort was chosen', async () => {
    await api().connectProgram({ provider: 'anthropic', accepted: [] })
    mode = 'fail-effort:API Error: 400 something about the effort'
    await expect(ai().complete({ messages: ask, model: 'anthropic/opus#xhigh' })).rejects.toMatchObject({ code: 'ai_refused_request' })
    // no connection says nothing of the effort, whatever else is in the words
    mode = `fail-effort:${LEVEL[2]!} · Unable to connect to API (ECONNREFUSED)`
    await expect(ai().complete({ messages: ask, model: 'anthropic/opus#xhigh' })).rejects.toMatchObject({ code: 'ai_offline' })
    mode = `fail:${LEVEL[2]!}`
    await expect(ai().complete({ messages: ask, model: 'anthropic/opus' })).rejects.toMatchObject({ code: 'ai_refused_request' })
    expect(asked()).toHaveLength(3)
  })

  it('keeps back only what is, or may become, a request for a tool', () => {
    const out: string[] = []
    const shown = withoutCalls((d) => out.push(d))
    for (const piece of ['a <', 'b> e <tool', 's> fim <tool_']) shown.push(piece)
    expect(out.join('')).toBe('a <b> e <tools> fim')
    shown.end()
    expect(out.join('')).toBe('a <b> e <tools> fim <tool_')
  })
})
