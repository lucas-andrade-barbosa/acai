/**
 * Claude Code, as Anthropic ships it, in its print mode. The person installs it and signs in to it themselves; a paid
 * plan (Pro or higher) is needed, or a key of their own set up in it.
 */
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import { AppError } from '@shared/contract'
import type { Listed } from '../types'
import { choices, FAMILIES, onlyHere, takes, type Offered } from './claude-models'
import { EffortRefused, type Account, type Command, type Elsewhere, type Program } from './index'

/** nothing written for this long, and the program is taken to be stuck */
const IDLE_MS = 5 * 60_000
const FOLDER = 'acai-claude-'
/** as `mkdtemp` names them, and nothing a person would */
const OWN = new RegExp(`^${FOLDER}\\w{6}$`)

/**
 * Everything that would let text from a meeting act on this computer is left out, and so is what the person added to it.
 * `--tools ""` is about the built-in tools; the deny rule covers any that comes from elsewhere.
 */
const LOCKED = ['--tools', '', '--disallowedTools', '*', '--strict-mcp-config', '--setting-sources', '', '--safe-mode', '--disable-slash-commands', '--no-chrome', '--no-session-persistence']

/** Its own program file. A `claude.cmd` of an npm install is followed to it, as a .cmd cannot be started without a shell. */
export function findClaude(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): Command | null {
  // only whole paths: `.` in the PATH would run a `claude` found wherever the app was started
  const listed = (env.PATH ?? env.Path ?? '').split(delimiter).map((dir) => dir.replaceAll('"', '').trim()).filter((dir) => isAbsolute(dir))
  const folders = [...listed, join(home, '.local', 'bin')]
  const names = platform === 'win32'
    ? (dir: string) => [join(dir, 'claude.exe'), ...(existsSync(join(dir, 'claude.cmd')) ? [join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')] : [])]
    : (dir: string) => [join(dir, 'claude')]
  const found = folders.flatMap(names).find((path) => existsSync(path))
  return found ? { command: found, prefix: [] } : null
}

/**
 * What updates it, by where it is: code.claude.com/docs/en/setup#update-claude-code. A copy that WinGet installed answers
 * `claude update` with "up to date" whatever its version, so that is only given for the copy of Anthropic's own installer.
 */
export function updateOf(command: string, home = homedir()): string | null {
  const places = [command]
  // WinGet puts a link to the program in a folder of the PATH
  try { places.push(realpathSync(command)) } catch { /* the path says enough, or nothing does */ }
  const at = (part: RegExp): boolean => places.some((path) => part.test(path.replaceAll('\\', '/')))
  if (at(/\/WinGet\/(Links|Packages)\//i)) return 'winget upgrade Anthropic.ClaudeCode'
  if (at(/\/node_modules\/@anthropic-ai\/claude-code\//i)) return 'npm install -g @anthropic-ai/claude-code@latest'
  return dirname(command).toLowerCase() === join(home, '.local', 'bin').toLowerCase() ? 'claude update' : null
}

/** Without what another Claude Code session would leave behind, which changes how this one behaves. */
function clean(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env }
  delete copy.CLAUDECODE
  delete copy.CLAUDE_CODE_ENTRYPOINT
  // Claude Code reads the files an `@path` in the question names, on its own and before any tool: a meeting must not be able to
  copy.CLAUDE_CODE_DISABLE_ATTACHMENTS = '1'
  copy.CLAUDE_CODE_DISABLE_ARTIFACT = '1'
  // a model the plan does not have is an error the person reads, not another model answering in its place
  copy.CLAUDE_CODE_DISABLE_MODEL_ACCESS_FALLBACK = '1'
  return copy
}

/** The second lock on the same door: an `@` that does not sit in an e-mail address no longer names a file. */
const unmentioned = (text: string): string => text.replace(/(?<![A-Za-z0-9])@/g, '@\u2060')
/** and what comes back is rid of the mark */
const plain = (text: string): string => text.replaceAll('\u2060', '')

/** Where a question would go, when that is not just the person's own plan. Nothing is changed: the person is told. */
function elsewhere(env: NodeJS.ProcessEnv, method = '', provider = ''): Elsewhere[] {
  const found: Elsewhere[] = []
  if (env.ANTHROPIC_BASE_URL) found.push('address')
  if (env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY || method === 'third_party' || (provider && provider !== 'firstParty')) found.push('cloud')
  if (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN || !['', 'none', 'claude.ai', 'oauth_token', 'third_party'].includes(method)) found.push('key')
  return found
}
/** The person said yes to what was there when they connected, and to nothing that has turned up since. */
const unconfirmed = (): AppError => new AppError('ai_confirm', 'Claude Code: the way it is set up on this computer changed')

/** What `auth status` says. Only how the sign-in was made is read from it, never who it is or what was kept. */
const account = (at: Command, env: NodeJS.ProcessEnv): Promise<Account> => new Promise((resolve) => {
  // with the settings left out as for a question, so it tells of the sign-in that a question will find
  const child = spawn(at.command, [...at.prefix, '--setting-sources', '', 'auth', 'status'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env: clean(env), timeout: 30_000 })
  let said = ''
  child.stdout.on('data', (d: Buffer) => { said = (said + d.toString()).slice(0, 10_000) })
  child.on('error', () => resolve({ signedIn: false, elsewhere: [] }))
  child.on('close', (code) => {
    let found: { loggedIn?: boolean; authMethod?: string; apiProvider?: string } = {}
    try { found = JSON.parse(said) as typeof found } catch { /* an older version writes words */ }
    resolve({ signedIn: code === 0 && found.loggedIn !== false, elsewhere: elsewhere(env, found.authMethod, found.apiProvider) })
  })
})

interface Block { type?: string }
interface Line {
  type?: string; subtype?: string
  tools?: unknown; mcp_servers?: unknown; plugins?: unknown
  event?: { type?: string; delta?: { type?: string; text?: string }; content_block?: Block }
  message?: { content?: unknown }
  is_error?: boolean; result?: string
  /** in the first line: `none` when no key is used */
  apiKeySource?: string
}

const none = (list: unknown): boolean => Array.isArray(list) && !list.length
/** Only what it says of itself in full counts: a list that is missing proves nothing. Its own built-in parts cannot be left out. */
const isLocked = (line: Line): boolean => none(line.tools) && none(line.mcp_servers) &&
  Array.isArray(line.plugins) && line.plugins.every((p) => (p as { path?: unknown } | null)?.path === 'builtin')
/** a tool asked for or answered, however it is announced */
const ACTS = /tool_use|tool_result/
const acted = (line: Line): boolean => ACTS.test(line.type ?? '') || ACTS.test(line.event?.content_block?.type ?? '') ||
  (Array.isArray(line.message?.content) && (line.message.content as Block[]).some((block) => ACTS.test(block.type ?? '')))

/** as the API and Claude Code itself put it: code.claude.com/docs/en/errors#effort-isnt-available-with-thinking-turned-off */
const NO_EFFORT = /invalid effort level|effort ['"]?\w+['"]? (isn['’]t available|is not (available|supported))/i

function failure(words: string, effort?: string): AppError {
  const say = (code: string, what: string) => new AppError(code, `Claude Code: ${what}${words ? ` (${words.replace(/\s+/g, ' ').trim().slice(0, 300)})` : ''}`)
  // "You've hit your session limit · resets 3:45pm", and the weekly, model and spend ones
  if (/hit your .{0,40}limit|usage limit|rate limit|limit reached|credit balance/i.test(words)) return say('ai_limit', 'the plan has reached its limit')
  // these name the model, and tell to sign in again or to change the credits, so they come before those
  if (/does not support this model; version/i.test(words)) return say('ai_program_old', 'this version is too old for this model, update it')
  if (/issue with the selected model|not available with the .{0,40}plan|model .{0,80}is not available|not a recognized model|(requires|uses|required for) .{0,20}(usage credits|1M context)/i.test(words)) return say('ai_plan_model', 'this model is not in the plan')
  if (/log ?in|authenticat|credential|api key|oauth token|revoked/i.test(words)) return say('ai_signin', 'sign in again')
  if (/unable to connect|connection error|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT/i.test(words)) return say('ai_offline', 'no connection')
  if (effort && NO_EFFORT.test(words)) return new EffortRefused('ai_refused_request', 'Claude Code: the effort was not accepted')
  if (/overloaded|\b529\b/i.test(words)) return say('ai_busy', 'the service is overloaded')
  if (/\b50[0-4]\b|internal server error/i.test(words)) return say('ai_down', 'the service is unavailable')
  if (/prompt is too long|context.{0,20}(window|length)/i.test(words)) return say('ai_too_long', 'the text is too long for this model')
  if (/unknown option/i.test(words)) return say('ai_program_old', 'this version is too old, update it')
  return say('ai_refused_request', 'the request was not accepted')
}

/** How long what `auth status` said is taken to still hold, so that a question does not start the program twice. */
const STATUS_MS = 5 * 60_000
/** and how long its list of models is, which changes when it is updated */
const LISTED_MS = 60 * 60_000
const LIST_MS = 12_000

interface Where {
  env: NodeJS.ProcessEnv; tmp: string; running: Set<() => void>
  /** whether the latest first line told of a key */
  billed: boolean
  seen?: { of: string; when: number; elsewhere: Elsewhere[] }
  /** the latest list of models */
  listed?: { of: string; when: number; models: Promise<Listed[]> }
  /** what it said for that list, and which copy did */
  told: { at: Command; offered: Offered[]; version: string } | undefined
  latest: Record<string, string>
  /** the app is closing: nothing more is started to fill a menu */
  stopped: boolean
}

async function status(at: Command, where: Where): Promise<Account> {
  const found = await account(at, where.env)
  // one that could not be read, or says nobody is signed in, is asked again next time
  where.seen = found.signedIn ? { of: JSON.stringify(at), when: Date.now(), elsewhere: found.elsewhere } : undefined
  return found
}

/** Where a question would go, by the environment as it is now and by what the program says of its sign-in. */
async function goes(at: Command, where: Where): Promise<Elsewhere[]> {
  const { seen } = where
  const said = seen && seen.of === JSON.stringify(at) && Date.now() - seen.when < STATUS_MS ? seen.elsewhere : (await status(at, where)).elsewhere
  return [...elsewhere(where.env), ...said]
}

const pause = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }

/**
 * Removes a run's folder: the one file written in it, then the folder, which must by then be empty. Nothing is removed
 * recursively and no link is followed, as a junction in the temporary folder can lead to anywhere on the disk.
 */
function remove(folder: string): void {
  try {
    if (!lstatSync(folder).isDirectory()) return
    try { unlinkSync(join(folder, 'instructions.txt')) } catch { /* not written, or gone */ }
    for (let attempt = 0; ; attempt++) {
      try { rmdirSync(folder); return } catch (e) {
        // Windows holds the folder for a moment after the program that stood in it has ended
        if (attempt >= 8 || !['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) return
        pause(50)
      }
    }
  } catch { /* gone already */ }
}

/** Folders left by a run that was cut off, by a crash say: the instructions in them may name the person. */
function clearLeft(tmp: string): void {
  try {
    for (const name of readdirSync(tmp)) {
      if (!OWN.test(name)) continue
      // a recent one may belong to another copy of the app that is running
      try { if (Date.now() - lstatSync(join(tmp, name)).mtimeMs > 60 * 60_000) remove(join(tmp, name)) } catch { /* gone already */ }
    }
  } catch { /* no temporary folder to read */ }
}

async function run(at: Command, { model, effort, system, prompt, signal, onText, accepted }: Parameters<Program['run']>[1], where: Where): Promise<string> {
  const { env, tmp, running } = where
  signal.throwIfAborted()
  if ((await goes(at, where)).some((place) => !accepted.includes(place))) throw unconfirmed()
  signal.throwIfAborted()
  // empty but for the instructions, which do not fit on a command line
  const folder = mkdtempSync(join(tmp, FOLDER))
  let gone = Promise.resolve()
  let end: (() => void) | undefined
  try {
    const instructions = join(folder, 'instructions.txt')
    writeFileSync(instructions, unmentioned(system))
    const args = [...at.prefix, '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...LOCKED, '--system-prompt-file', instructions, '--model', model, ...(effort ? ['--effort', effort] : [])]
    return await new Promise<string>((resolve, reject) => {
      const own = clean(env)
      // it would win over what the person chose here
      if (effort) delete own.CLAUDE_CODE_EFFORT_LEVEL
      const child = spawn(at.command, args, { cwd: folder, windowsHide: true, env: own })
      gone = new Promise((ended) => { child.once('close', () => ended()) })
      let text = '', said = '', locked = false, settled = false
      let idle: NodeJS.Timeout | undefined
      const finish = (error: unknown, answer = ''): void => {
        if (settled) return
        settled = true
        clearTimeout(idle)
        signal.removeEventListener('abort', stop)
        child.kill()
        if (error) reject(error)
        else resolve(answer)
      }
      const stop = (): void => finish(signal.reason)
      const unsafe = (what: string): void => finish(new AppError('ai_unsafe', `Claude Code ${what}, so it was stopped`))
      const wait = (): void => { clearTimeout(idle); idle = setTimeout(() => finish(new AppError('ai_interrupted', 'Claude Code: no answer in time')), IDLE_MS) }
      signal.addEventListener('abort', stop, { once: true })
      // it goes when the app goes, and its folder with it: there is no later for the app to do it in
      end = () => { finish(new AppError('ai_interrupted', 'Claude Code: the app is closing')); remove(folder) }
      running.add(end)
      process.once('exit', end)
      wait()
      child.on('error', () => finish(new AppError('ai_no_program', 'Claude Code could not be started')))
      child.stderr.on('data', (d: Buffer) => { said = (said + d.toString()).slice(-2000) })
      child.stdin.on('error', () => undefined)
      createInterface({ input: child.stdout }).on('line', (raw) => {
        if (settled) return
        wait()
        let line: Line
        try { line = JSON.parse(raw) as Line } catch { return }
        if (line.type === 'system' && line.subtype === 'init') {
          locked = isLocked(line)
          where.billed = !!line.apiKeySource && line.apiKeySource !== 'none'
          if (!locked) unsafe('did not show its tools and add-ons off')
          // a key the sign-in did not tell of, one set by an administrator say
          else if (where.billed && !accepted.includes('key')) finish(unconfirmed())
          return
        }
        if (acted(line)) return unsafe('used a tool')
        const delta = line.type === 'stream_event' && line.event?.delta?.type === 'text_delta' ? plain(line.event.delta.text ?? '') : ''
        if (delta) {
          if (!locked) return unsafe('did not say that its tools are off')
          text += delta
          onText(delta)
        }
        if (line.type === 'result') {
          if (line.is_error || line.subtype !== 'success') return finish(failure(line.result ?? said, effort))
          if (!locked) return unsafe('did not say that its tools are off')
          const whole = plain(line.result ?? '')
          if (!text && whole) onText(whole)
          finish(null, text || whole)
        }
      })
      // 'close' comes after the last line has been read
      child.on('close', () => finish(said ? failure(said, effort) : new AppError('ai_interrupted', 'Claude Code: the answer was cut off')))
      // nor is what starts like a command taken for one
      child.stdin.end(unmentioned(/^\s*[/!#]/.test(prompt) ? `Message:\n${prompt}` : prompt))
    })
  } finally {
    // Windows keeps the folder of a program that is still running
    let late: NodeJS.Timeout | undefined
    await Promise.race([gone, new Promise<void>((resolve) => { late = setTimeout(resolve, 3000) })])
    clearTimeout(late)
    remove(folder)
    if (end) { running.delete(end); process.off('exit', end) }
  }
}

/** What the program itself lists. It is asked for its settings only: no question goes to a model, and nothing of the account is read. */
async function offers(at: Command, { env, tmp, running }: Where): Promise<{ offered: Offered[]; version: string }> {
  const said = (args: string[], input: string, enough: (all: string) => boolean): Promise<string> => new Promise((resolve) => {
    const folder = mkdtempSync(join(tmp, FOLDER))
    const child = spawn(at.command, [...at.prefix, ...args], { cwd: folder, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: clean(env), timeout: LIST_MS })
    let all = ''
    const end = (): void => { child.kill(); running.delete(end); process.off('exit', end) }
    running.add(end)
    process.once('exit', end)
    child.stdin.on('error', () => undefined)
    child.stdout.on('data', (d: Buffer) => { all = (all + d.toString()).slice(0, 1_000_000); if (enough(all)) end() })
    child.on('error', () => { end(); remove(folder); resolve('') })
    child.on('close', () => { end(); remove(folder); resolve(all) })
    // left open: it stops when there is no more to read, before it has answered
    child.stdin.write(input)
  })
  const [list, version] = await Promise.all([
    said(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', ...LOCKED], `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`, (all) => /"control_response"[^\n]*\n/.test(all)),
    said(['--version'], '', (all) => all.includes('\n')),
  ])
  let offered: unknown
  for (const raw of list.split('\n')) {
    try {
      const line = JSON.parse(raw) as { type?: string; response?: { response?: { models?: unknown } } }
      if (line.type === 'control_response') offered = line.response?.response?.models
    } catch { /* not a line of its own */ }
  }
  return { offered: Array.isArray(offered) ? offered as Offered[] : [], version: /\d+\.\d+\.\d+/.exec(version)?.[0] ?? '' }
}

function models(at: Command, where: Where): Promise<Listed[]> {
  if (where.stopped) return Promise.resolve(FAMILIES)
  const of = JSON.stringify(at)
  if (where.listed?.of !== of || Date.now() - where.listed.when > LISTED_MS) {
    const list = offers(at, where).catch(() => ({ offered: [], version: '' })).then(({ offered, version }) => {
      where.told = { at, offered, version }
      const found = choices(offered, version)
      // it did not tell: asked again before long
      if (found === FAMILIES) { if (where.listed?.models === list) where.listed.when -= LISTED_MS - STATUS_MS }
      else where.latest = Object.fromEntries(found.filter((m) => onlyHere(m.id)).map((m) => [m.id, m.name]))
      return found
    })
    where.listed = { of, when: Date.now(), models: list }
  }
  return where.listed.models
}

export function claudeCode(find: () => Promise<Command | null> = async () => findClaude(), { env = process.env, tmp = tmpdir() }: { env?: NodeJS.ProcessEnv; tmp?: string } = {}): Program {
  const where: Where = { env, tmp, running: new Set(), billed: false, told: undefined, latest: {}, stopped: false }
  clearLeft(tmp)
  return {
    name: 'Claude Code',
    installUrl: 'https://code.claude.com/docs/en/setup',
    models: (at) => models(at, where),
    latest: () => where.latest,
    asked: () => !!where.listed && Date.now() - where.listed.when <= LISTED_MS,
    onlyHere,
    takes: async (at, model) => {
      await models(at, where)
      return !!where.told && takes(where.told.offered, where.told.version, model)
    },
    update: () => (where.told ? updateOf(where.told.at.command) : null),
    tiers: { smart: 'sonnet', fast: 'haiku' },
    find,
    account: async (at) => {
      const found = await status(at, where)
      return where.billed && !found.elsewhere.includes('key') ? { ...found, elsewhere: [...found.elsewhere, 'key'] } : found
    },
    login: ['auth', 'login'],
    run: (at, ask) => run(at, ask, where),
    stop: () => { where.stopped = true; for (const end of where.running) end() },
  }
}
