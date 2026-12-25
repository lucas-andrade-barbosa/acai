import { execFile } from 'node:child_process'
import { AppError } from '@shared/contract'
import type { MicList } from './mic-use'

/**
 * Linux keeps no list of who used the microphone; the sound server says who is recording now. PipeWire is asked with `pw-dump`;
 * a computer with PulseAudio alone, with `pactl`. It only reads; no sound device is touched. Programs get the name their Windows
 * version has, which is what `watch.ts` knows. Nothing is kept about any other program.
 */
const APPS: { as: string; program: RegExp; id: RegExp; title?: RegExp }[] = [
  { as: 'zoom.exe', program: /^zoom(\.real|launcher|webviewhost|-client)?$/, id: /^us\.zoom\.zoom$/, title: /^zoom\b/ },
  { as: 'teams.exe', program: /^(ms-)?teams(-for-linux|-insiders)?$/, id: /^com\.microsoft\.teams$|\.teams_for_linux$/, title: /^(microsoft )?teams\b/ },
  { as: 'slack.exe', program: /^slack$/, id: /^com\.slack\.slack$/, title: /^slack\b/ },
  { as: 'discord.exe', program: /^discord(-?(ptb|canary|development))?$|^vesktop$/, id: /^com\.discordapp\.discord(canary)?$|^dev\.vencord\.vesktop$/, title: /^discord\b/ },
  { as: 'webex.exe', program: /^(webex|ciscocollabhost|webexmta|atmgr)$/, id: /^com\.(cisco\.)?webex(\.|$)/, title: /^(cisco )?webex\b/ },
  { as: 'telegram.exe', program: /^telegram(-desktop)?$/, id: /^org\.telegram\.desktop$/, title: /^telegram\b/ },
  { as: 'signal.exe', program: /^signal(-desktop(-beta)?)?$/, id: /^org\.signal\.signal$/, title: /^signal$/ },
  { as: 'skype.exe', program: /^skype(forlinux)?$/, id: /^com\.skype\.client$/, title: /^skype\b/ },
  { as: 'chrome.exe', program: /^(google-)?chrome(-stable|-beta|-unstable)?$|^chromium(-browser|-freeworld)?$/, id: /^com\.google\.chrome(dev)?$|^org\.chromium\.chromium$|\.ungoogled_chromium$/, title: /^google chrome\b/ },
  { as: 'msedge.exe', program: /^msedge$|^microsoft-edge(-stable|-beta|-dev)?$/, id: /^com\.microsoft\.edge(dev)?$/, title: /^microsoft edge\b/ },
  { as: 'firefox.exe', program: /^firefox(-bin|-esr|-beta|-nightly|-developer-edition)?$/, id: /^org\.mozilla\.firefox$/, title: /^firefox\b/ },
  { as: 'brave.exe', program: /^brave(-browser(-stable|-beta|-nightly)?)?$/, id: /^com\.brave\.browser$/, title: /^brave\b/ },
  { as: 'opera.exe', program: /^opera(-stable|-beta)?$/, id: /^com\.opera\.opera$/, title: /^opera\b/ },
  { as: 'vivaldi.exe', program: /^vivaldi(-bin|-stable|-snapshot)?$/, id: /^com\.vivaldi\.vivaldi$/, title: /^vivaldi\b/ },
]

type Props = Record<string, unknown>
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value).toLowerCase() : ''

/** The sandbox says best which program it is (Flatpak, Snap, portal), then the name of its file, then the name it gave itself. */
export function appOfStream(props: Props): string | null {
  const id = text(props['pipewire.access.portal.app_id']) || text(props['application.id'])
  // the security label of a Snap program is `snap.<name>.<program>`
  const snap = /^snap\.([^. ]+)\./.exec(text(props['pipewire.sec.label']))?.[1] ?? ''
  // the file of a program updated while it runs is shown as deleted
  const program = text(props['application.process.binary']).replace(/ \(deleted\)$/, '')
  const title = text(props['application.name'])
  return (APPS.find((a) => a.id.test(id) || a.program.test(snap))
    ?? APPS.find((a) => a.program.test(program))
    ?? APPS.find((a) => a.title?.test(title)))?.as
    // every program built on Chromium calls itself this, so it only counts when nothing else says which one it is
    ?? (!program && title === 'chromium input' ? 'chrome.exe' : null)
}

/** one recording stream of a program that matters; `id` is never used again while the sound server runs */
export interface Stream { app: string; id: string }
const streamOf = (props: Props, fallback: unknown): Stream | null => {
  const app = appOfStream(props)
  return app ? { app, id: `${text(props['object.serial']) || text(fallback)}:${text(props['application.process.id'])}` } : null
}

interface PwObject { id: number; type: string; info?: { state?: string; props?: Props; 'input-node-id'?: number; 'output-node-id'?: number } }

/**
 * Who records from a microphone, according to `pw-dump`. Whoever captures what an output plays (a screen recorder, a volume meter)
 * is linked to the output and not to a source. Null when PipeWire has no sound device at all: it then runs for the screen only,
 * beside PulseAudio, and knows nothing about who records.
 */
export function parsePwDump(json: string): Stream[] | null {
  const all = JSON.parse(json) as PwObject[]
  const nodes = new Map<number, PwObject>(), clients = new Map<number, Props>()
  for (const o of all) {
    if (o.type === 'PipeWire:Interface:Node') nodes.set(o.id, o)
    else if (o.type === 'PipeWire:Interface:Client') clients.set(o.id, o.info?.props ?? {})
  }
  const kind = (node: PwObject | undefined): string => text(node?.info?.props?.['media.class'])
  if (![...nodes.values()].some((n) => /^audio\//.test(kind(n)))) return null
  const fed = new Set<number>()
  for (const o of all) {
    if (o.type === 'PipeWire:Interface:Link' && /^audio\/(source|duplex)/.test(kind(nodes.get(o.info?.['output-node-id'] ?? -1)))) fed.add(o.info!['input-node-id']!)
  }
  const out: Stream[] = []
  for (const node of nodes.values()) {
    // a paused stream stays linked and does not run
    if (kind(node) !== 'stream/input/audio' || node.info?.state !== 'running' || !fed.has(node.id)) continue
    const own = node.info.props!
    // a sink that is also a duplex device is still being listened to, not spoken into
    if (text(own['stream.capture.sink']) === 'true') continue
    const stream = streamOf({ ...clients.get(Number(own['client.id'])), ...own }, node.id)
    if (stream) out.push(stream)
  }
  return out
}

/** an entry of `pactl list`, from either of its two forms */
export interface PactlEntry { index: number; source?: number; corked?: boolean; monitor?: boolean; properties: Props }

export function parsePactlJson(json: string): PactlEntry[] {
  const list = JSON.parse(json) as { index: number; source?: number; corked?: boolean; monitor_of_sink?: string | null; properties?: Props }[]
  return list.map((e) => {
    const properties = e.properties ?? {}
    return { index: e.index, source: e.source, corked: e.corked, monitor: properties['device.class'] === 'monitor' || (!!e.monitor_of_sink && e.monitor_of_sink !== 'n/a'), properties }
  })
}

/** The plain form, for a `pactl` without JSON. It must be asked in the C locale, or the words are translated. */
export function parsePactlText(plain: string): PactlEntry[] {
  const out: PactlEntry[] = []
  let entry: PactlEntry | null = null
  for (const line of plain.split('\n')) {
    const head = /^(?:Source Output|Source) #(\d+)/.exec(line)
    if (head) { out.push(entry = { index: Number(head[1]), properties: {} }); continue }
    if (!entry) continue
    const property = /^\t\t([\w.-]+) = "(.*)"$/.exec(line)
    if (property) {
      entry.properties[property[1]!] = property[2]!
      if (property[1] === 'device.class' && property[2] === 'monitor') entry.monitor = true
      continue
    }
    const field = /^\t(Source|Corked|Monitor of Sink): (.*)$/.exec(line)
    if (field?.[1] === 'Source') entry.source = Number(field[2])
    else if (field?.[1] === 'Corked') entry.corked = field[2] === 'yes'
    else if (field && field[2] !== 'n/a') entry.monitor = true
  }
  if (!out.length && plain.trim()) throw new Error('not a list')
  return out
}

/** Runs a command of the sound server. `code` is null when it ended well. */
export type Run = (command: 'pw-dump' | 'pactl', args: string[]) => Promise<{ code: number | string | null; out: string }>
const run: Run = (command, args) => new Promise((resolve) => {
  execFile(command, args, { env: { ...process.env, LC_ALL: 'C' }, timeout: 5000, maxBuffer: 16 * 1024 * 1024 }, (error, out) => {
    resolve({ code: !error ? null : error.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'timeout' : error.code ?? 'failed', out })
  })
})

/** why the list could not be had, from the least telling to the most */
const CODES = ['mic_list_failed', 'mic_list_unreadable', 'mic_list_timeout'] as const
type Why = (typeof CODES)[number]
class Unanswered { constructor(readonly why: Why) {} }
const why = (code: number | string): Why => code === 'timeout' ? 'mic_list_timeout' : code === 'ENOENT' ? 'mic_list_failed' : 'mic_list_unreadable'
const read = <T>(parse: (out: string) => T, out: string): T => { try { return parse(out) } catch { throw new Unanswered('mic_list_unreadable') } }

async function fromPipeWire(exec: Run): Promise<Stream[]> {
  const { code, out } = await exec('pw-dump', [])
  if (code !== null) throw new Unanswered(why(code))
  const streams = read(parsePwDump, out)
  if (!streams) throw new Unanswered('mic_list_unreadable')
  return streams
}

async function pactlList(exec: Run, what: 'source-outputs' | 'sources'): Promise<PactlEntry[]> {
  const json = await exec('pactl', ['-f', 'json', 'list', what])
  if (json.code === null) {
    try { return parsePactlJson(json.out) } catch { /* some versions write JSON that does not parse; the plain form still does */ }
  } else if (json.code === 'timeout' || json.code === 'ENOENT') throw new Unanswered(why(json.code))
  const plain = await exec('pactl', ['list', what])
  if (plain.code !== null) throw new Unanswered(why(plain.code))
  return read(parsePactlText, plain.out)
}

async function fromPulseAudio(exec: Run, matter: (app: string) => boolean): Promise<Stream[]> {
  const found: { stream: Stream; source: number | undefined }[] = []
  for (const e of await pactlList(exec, 'source-outputs')) {
    const stream = e.corked ? null : streamOf(e.properties, e.index)
    if (stream && matter(stream.app)) found.push({ stream, source: e.source })
  }
  // the sources are only asked for when there is something to tell apart
  if (!found.length) return []
  const monitors = new Set((await pactlList(exec, 'sources')).filter((s) => s.monitor).map((s) => s.index))
  return found.filter((f) => f.source === undefined || !monitors.has(f.source)).map((f) => f.stream)
}

/**
 * The same answer as `micUsers` on Windows. The sound server does not say since when, so each stream is remembered from the first
 * time it is seen. A program that goes on with any of its streams keeps its time, even when it opens or closes others.
 */
export function linuxMicUsers(exec: Run = run, now: () => number = Date.now): (matter?: (app: string) => boolean) => Promise<MicList> {
  let seen = new Map<string, { since: number; ids: Set<string> }>()
  return async (matter = () => true) => {
    let streams: Stream[]
    try {
      streams = await fromPipeWire(exec)
    } catch (first) {
      if (!(first instanceof Unanswered)) throw first
      try {
        streams = await fromPulseAudio(exec, matter)
      } catch (second) {
        if (!(second instanceof Unanswered)) throw second
        throw new AppError(CODES[Math.max(CODES.indexOf(first.why), CODES.indexOf(second.why))]!, 'The sound system did not say which programs use the microphone.')
      }
    }
    const ids = new Map<string, Set<string>>()
    for (const s of streams) if (matter(s.app)) ids.set(s.app, (ids.get(s.app) ?? new Set()).add(s.id))
    const at = now()
    seen = new Map([...ids].map(([app, mine]) => {
      const before = seen.get(app)
      return [app, { since: before && [...mine].some((id) => before.ids.has(id)) ? before.since : at, ids: mine }]
    }))
    return { users: [...seen].map(([app, { since }]) => ({ app, since })), whole: true }
  }
}
