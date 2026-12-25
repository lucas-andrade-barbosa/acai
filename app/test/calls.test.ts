import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { callsModule, type CallPorts } from '@main/modules/calls/calls'
import { appOf, decode, fromFileTime, micUsers, parseUse, type MicUser } from '@main/modules/calls/mic-use'
import { CallWatch, nameOf } from '@main/modules/calls/watch'
import notes from '@main/modules/notes'
import recording from '@main/modules/recording'
import { logTo } from '@main/core/log'
import { defineModule } from '@main/core/module'
import type { RecordingState } from '@main/services'
import { AppError } from '@shared/contract'
import { CALL_APPS, callsContract, type CallQuestion } from '@shared/contracts/calls'
import { recordingContract } from '@shared/contracts/recording'
import { testHost } from './helpers'

vi.mock('electron', () => ({ powerMonitor: { on() {}, off() {} }, shell: {} }))

const ROOT = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone'
const START = '0x1db5a0a4d9f8000'
const entry = (key: string, stop: string, start = START) => [`${ROOT}\\${key}`, '    Value    REG_SZ    Allow', `    LastUsedTimeStart    REG_QWORD    ${start}`, `    LastUsedTimeStop    REG_QWORD    ${stop}`, ''].join('\r\n')

describe('who uses the microphone', () => {
  it('reads what Windows wrote down, in any language', () => {
    const text = [
      ROOT, '    Value    REG_SZ    Allow', '', entry('MSTeams_8wekyb3d8bbwe', '0x0'), entry('NonPackaged\\C:#Program Files#Zoom#bin#Zoom.exe', '0x0'),
      entry('NonPackaged\\C:#Apps#chrome.exe', '0x1dd4bd466a2b042'), 'Fim da pesquisa: 3 correspondência(s) encontrada(s).', '',
    ].join('\r\n')
    expect(parseUse(text)).toEqual([{ app: 'msteams_8wekyb3d8bbwe', since: fromFileTime(START) }, { app: 'zoom.exe', since: fromFileTime(START) }])
    expect(parseUse('')).toEqual([])
    expect(new Date(fromFileTime(START)).getUTCFullYear()).toBe(2024)
    expect(appOf(`${ROOT}\\NonPackaged\\C:#A#B.exe`)).toBe('b.exe')
  })
  it('asks Windows once while nobody that matters uses it, and then only about who does', async () => {
    const asked: string[][] = []
    const list = [entry('NonPackaged\\C:#a#Zoom.exe', '0x1dd4bd466a2b042'), entry('NonPackaged\\C:#a#Audacity.exe', '0x0'), entry('MSTeams_8wekyb3d8bbwe', '0x0')]
    const run = (from: string[]) => async (args: string[]) => { asked.push(args); return { code: null, out: Buffer.from(args.includes('/s') ? from.join('\r\n') : from.find((e) => e.startsWith(args[1]!))!) } }
    const matter = (app: string) => nameOf(app) !== null
    expect(await micUsers(run(list.slice(0, 2)), matter)).toEqual({ users: [], whole: true })
    expect(asked).toHaveLength(1)
    asked.length = 0
    expect(await micUsers(run(list), matter)).toEqual({ users: [{ app: 'msteams_8wekyb3d8bbwe', since: fromFileTime(START) }], whole: true })
    expect(asked.slice(1)).toEqual([['query', `${ROOT}\\MSTeams_8wekyb3d8bbwe`]])
  })
  it('finds a program in a folder whose name the console cannot write', async () => {
    const text = entry('NonPackaged\\C:#Users#??#Zoom.exe', '0x0')
    expect(await micUsers(async (args) => args.includes('/s') ? { code: null, out: Buffer.from(text) } : { code: 1, out: Buffer.from('') })).toEqual({ users: [{ app: 'zoom.exe', since: fromFileTime(START) }], whole: true })
  })
  it('does not count a program that let go between the two questions, and knows when an answer is missing', async () => {
    const text = entry('MSTeams_8wekyb3d8bbwe', '0x0')
    const run = (then: { code: number | string | null; out: string }) => async (args: string[]) => args.includes('/s') ? { code: null, out: Buffer.from(text) } : { ...then, out: Buffer.from(then.out) }
    expect(await micUsers(run({ code: null, out: entry('MSTeams_8wekyb3d8bbwe', '0x1dd4bd466a2b042') }))).toEqual({ users: [], whole: true })
    expect(await micUsers(run({ code: 1, out: '' }))).toEqual({ users: [], whole: true })
    expect(await micUsers(run({ code: 'timeout', out: '' }))).toEqual({ users: [], whole: false })
  })
  it('asks Windows for the whole list, and reads paths with accents', async () => {
    const asked: string[][] = []
    // `João` and `Reunião` as reg.exe writes them on a computer in Portuguese
    const out = Buffer.from(entry('NonPackaged\\C:#Users#Jo\xc6o#Reuni\xc6o.exe', '0x0') + '\r\n' + entry('NonPackaged\\C:#Users#Jo\xc6o#Zoom.exe', '0x0'), 'latin1')
    const list = await micUsers(async (args) => { asked.push(args); return { code: null, out } })
    // such a name cannot be given back to reg.exe safely, so the list is asked for as a whole
    expect(asked.map((args) => args.includes('/s'))).toEqual([true, true])
    expect(list.users.map((u) => u.app)).toEqual(['reunião.exe', 'zoom.exe'])
    expect(list.whole).toBe(true)
    expect(decode(Buffer.from('João', 'utf8'))).toBe('João')
    expect(decode(Buffer.from([0x80, 0x87, 0xa0, 0xc6, 0xe4, 0xff]))).toBe('Ççáãõ\u00a0')
  })
  it('does not lose the other programs because of one that cannot be read', async () => {
    const text = [entry('NonPackaged\\C:#a#Slack.exe', '0x0', 'nonsense'), entry('NonPackaged\\C:#a#Zoom.exe', '0x0')].join('\r\n')
    expect(await micUsers(async () => ({ code: 1, out: Buffer.from(text) }))).toEqual({ users: [{ app: 'zoom.exe', since: fromFileTime(START) }], whole: false })
  })
  it('knows an empty list from one that Windows does not hand over', async () => {
    const asked: string[][] = []
    // as reg.exe answers when no program ever used the microphone: nothing matches, and that is its error 1
    const none = async (args: string[]) => { asked.push(args); return args.includes('/v') ? { code: 1, out: Buffer.from('\r\nFim da pesquisa: 0 correspond\xc7ncia(s) encontrada(s).\r\n', 'latin1') } : { code: null, out: Buffer.from(`${ROOT}\r\n    Value    REG_SZ    Allow\r\n`) } }
    expect(await micUsers(none)).toEqual({ users: [], whole: true })
    expect(asked).toHaveLength(2)
  })
  it('fails with a code and nothing about the programs', async () => {
    for (const [code, expected] of [[1, 'mic_list_unreadable'], ['timeout', 'mic_list_timeout'], ['ENOENT', 'mic_list_failed']] as const) {
      const e = await micUsers(async () => ({ code, out: Buffer.from('') })).then(() => null, (x: AppError) => x)
      expect(e?.code).toBe(expected)
      expect(e?.message).not.toMatch(/HKCU|HKEY|\\/)
    }
  })
  it('knows programs for calls and browsers, and nothing else', () => {
    expect(['zoom.exe', 'ms-teams.exe', 'msteams_8wekyb3d8bbwe', 'chrome.exe', 'discord.exe', '5319275a.whatsappdesktop_cv1g1gvanyjgm'].map(nameOf)).toEqual(['Zoom', 'Microsoft Teams', 'Microsoft Teams', 'Chrome', 'Discord', 'WhatsApp'])
    expect(['audacity.exe', 'electron.exe', 'açaí.exe', 'chromedriver.exe', 'zoomit.exe'].map(nameOf)).toEqual([null, null, null, null, null])
    // as the current versions from their own sites and from the Microsoft Store are called
    expect(['com.tinyspeck.slackdesktop_8yrtsj140pw4g', '91750d7e.slack_8she8kybcnzg4', 'thebrowsercompany.arc_ttt1ap7aakyb4', 'whatsapp.root.exe', 'mozilla.firefox_n80bbvh6b1yt2'].map(nameOf)).toEqual(['Slack', 'Slack', 'Arc', 'WhatsApp', 'Firefox'])
    // Windows' own voice typing, and the part of Edge that other programs show pages with
    expect(['textinputhost.exe', 'microsoftwindows.client.cbs_cw5n1h2txyewy', 'msedgewebview2.exe'].map(nameOf)).toEqual([null, null, null])
  })
})

describe('a program with the microphone', () => {
  const setup = () => {
    const log: string[] = []
    let now = 1_000_000
    const w = new CallWatch({ began: (a) => log.push(`+${a}`), ended: (a) => log.push(`-${a}`) }, 1000, { sureMs: 15_000, awayMs: 180_000 }, () => now)
    /** looks every 5 s for a while */
    const run = (seconds: number, app: string | null) => { const since = now; for (let i = 0; i < seconds; i += 5) { w.look(app ? [{ app, since }] : []); now += 5000 } }
    return { w, log, run, pass: (ms: number) => { now += ms }, set: (ms: number) => { now = ms } }
  }
  it('is not in a call for a few seconds, however often', () => {
    const { log, run } = setup()
    for (let i = 0; i < 20; i++) { run(10, 'whatsapp.exe'); run(5, null) }
    // it let go and took it again between two looks
    for (let i = 0; i < 20; i++) run(10, 'whatsapp.exe')
    expect(log).toEqual([])
  })
  it('is in one call through mutes and reconnections, until it stays away', () => {
    const { log, run } = setup()
    run(20, 'zoom.exe')
    for (let i = 0; i < 5; i++) { run(120, null); run(5, 'zoom.exe') }
    expect(log).toEqual(['+Zoom'])
    run(180, null)
    expect(log).toEqual(['+Zoom'])
    run(5, null)
    expect(log).toEqual(['+Zoom', '-Zoom'])
    run(20, 'zoom.exe')
    expect(log).toEqual(['+Zoom', '-Zoom', '+Zoom'])
  })
  it('that was already in a call when the app opened is noticed at once, unless the mark is older than the computer being on', () => {
    const { w, log } = setup()
    w.look([{ app: 'zoom.exe', since: 500_000 }, { app: 'chrome.exe', since: 10 }])
    expect(log).toEqual(['+Zoom'])
  })
  it('is not away while nobody could see the list', () => {
    const { w, log, run, pass } = setup()
    run(20, 'zoom.exe'); run(10, null)
    w.miss(); pass(300_000); w.miss(); pass(300_000)
    run(165, null)
    expect(w.left('Zoom')).toBe(false)
    expect([log, w.busy()]).toEqual([['+Zoom'], true])
    run(20, null)
    expect([log, w.busy()]).toEqual([['+Zoom', '-Zoom'], false])
  })
  it('is noticed after the clock was set back', () => {
    const { log, run, set, w } = setup()
    set(500_000)
    w.look([{ app: 'zoom.exe', since: 900_000 }]); set(520_000); w.look([{ app: 'zoom.exe', since: 900_000 }])
    expect(log).toEqual(['+Zoom'])
    run(5, null)
    expect(log).toHaveLength(1)
  })
})

const TIMES = { everyMs: 5000, slowMs: 300_000, sureMs: 15_000, awayMs: 180_000, silentMs: 120_000 }
type Asked = Parameters<CallPorts['ask']>[0]

describe('a call', () => {
  let t: ReturnType<typeof testHost>, users: MicUser[], whole: boolean, fail: Error | null, looks: number, asked: Asked[], open: Set<Asked>, stopped: string[]
  let state: RecordingState, quiet: number | null, goesOn: () => boolean, locked: boolean, kept: boolean, shown: number, startError: Error | null, wentOn: number, copied: string[], copyFails: boolean, link: string | null
  const last = <T>(name: string): T | undefined => t.sent.filter((s) => s.channel === `calls:${name}`).at(-1)?.payload as T | undefined
  const question = async (): Promise<CallQuestion | null> => (await t.client(callsContract).state()).question
  const answer = (kind: CallQuestion['kind'], yes: boolean, app = 'Zoom') => t.client(callsContract).answer({ kind, app, yes })
  const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000)
  const uses = (app: string | null) => { users = app ? [{ app, since: Date.now() }] : [] }
  const startByHand = () => t.host.ctx('test').use('recording').start('hand')
  const stand = () => [
    defineModule({ id: 'recording', settings: { 'recording.enabled': z.boolean().default(true), 'recording.silence': z.number().default(10), 'recording.keepSound': z.boolean().default(false) }, setup(ctx) {
      ctx.provide('recording', {
        state: () => ({ state, noteId: state === 'idle' ? null : 'n', startedAt: null }), quietMs: () => quiet, holdWhile: (f: () => boolean) => { goesOn = f }, goOn: () => { wentOn++ }, keepsSound: () => kept,
        start: async (noteId: string) => { if (startError) throw startError; state = 'recording'; ctx.bus.emit('recording.started', { noteId }) },
        stop: async (reason: string) => { if (state === 'idle') return; state = 'idle'; stopped.push(reason); ctx.bus.emit('recording.stopped', { noteId: 'n', reason }) },
      } as never)
    } }),
    defineModule({ id: 'stoplink', setup(ctx) { ctx.provide('stopLink', { linkFor: async () => (state === 'recording' ? link : null) }) } }),
    defineModule({ id: 'desktop', setup(ctx) { ctx.provide('desktop', { show: () => { shown++ }, record: async () => { if (state !== 'idle' || locked) return; await ctx.use('recording').start('n') } } as never) } }),
    defineModule({ id: 'privacy', settings: { 'privacy.consentPt': z.string().default('') }, setup(ctx) { ctx.provide('privacy' as never, { locked: () => locked } as never) } }),
    defineModule({ id: 'notifications', settings: { 'notifications.quiet': z.boolean().default(false), 'notifications.quietFrom': z.string().default('22:00'), 'notifications.quietTo': z.string().default('07:00'), 'notifications.pausedUntil': z.number().nullable().default(null) }, setup() {} }),
  ]
  const ports = (): CallPorts => ({
    users: async () => { looks++; if (fail) throw fail; return { users, whole } },
    ask: (q) => { asked.push(q); open.add(q); return () => { open.delete(q) } }, copy: async (text) => { if (copyFails) throw new Error('busy'); copied.push(text) }, locale: () => 'pt-BR', bootedAt: () => 0, now: () => Date.now(), times: TIMES,
  })
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 14) })
    users = []; whole = true; fail = null; looks = 0; asked = []; open = new Set(); stopped = []; state = 'idle'; quiet = 0; goesOn = () => false; locked = false; kept = false; shown = 0; startError = null; wentOn = 0; copied = []; copyFails = false; link = null
    t = testHost([...stand(), callsModule(ports)], { fake: false })
    await t.host.start()
  })
  afterEach(async () => { await t.dispose(); vi.useRealTimers() })
  /** in a call that is being recorded from its question */
  const recorded = async () => { uses('zoom.exe'); await wait(25); await answer('record', true); expect(state).toBe('recording') }

  it('is never looked at where the system cannot say who uses the microphone', async () => {
    await t.dispose()
    t = testHost([...stand(), callsModule(() => ({ ...ports(), never: true }))], { fake: false })
    await t.host.start()
    looks = 0; uses('zoom.exe')
    await wait(60)
    expect([looks, asked.length]).toEqual([0, 0])
    expect(await t.client(callsContract).state()).toEqual({ question: null, blind: false, never: true })
  })
  it('is offered, recorded on a yes, and ends the recording once it is over and both sides are silent', async () => {
    uses('zoom.exe'); await wait(25)
    expect(asked.map((q) => q.title)).toEqual(['Você está em uma chamada no Zoom?'])
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
    // an open question is no reason for restoring a backup to wait
    expect(t.host.ctx('test').busy()).toBeNull()
    asked[0]!.actions[0]!.run(); await wait(0)
    expect(state).toBe('recording')
    expect(open.size).toBe(0)
    expect(last('question')).toBeNull()
    uses(null); quiet = 170_000; await wait(170)
    expect(stopped).toEqual([])
    quiet = 190_000; await wait(20)
    expect(stopped).toEqual(['call-ended'])
    expect(asked).toHaveLength(1)
  })
  it('tells the rest of the app that a call goes on, recorded or not', async () => {
    const talking = () => t.host.ctx('test').use('calls').talking()
    expect(talking()).toBe(false)
    uses('zoom.exe'); await wait(25)
    expect(talking()).toBe(true)
    await answer('record', false)
    expect(talking()).toBe(true)
    uses(null); await wait(200)
    expect(talking()).toBe(false)
  })
  describe('with the notice offered', () => {
    beforeEach(() => { t.host.settings.set('calls.notice', true) })
    it('is recorded and its notice copied with one button, in the person’s words by then', async () => {
      uses('zoom.exe'); await wait(25)
      expect(asked[0]!.actions.map((a) => a.label)).toEqual(['Gravar', 'Gravar e copiar aviso', 'Não', 'Não avisar para o Zoom'])
      expect(copied).toEqual([])
      t.host.settings.set('privacy.consentPt', 'Vou transcrever.'); t.host.settings.set('recording.keepSound', true)
      asked[0]!.actions[1]!.run(); await wait(0)
      expect(state).toBe('recording')
      expect(copied).toEqual(['Vou transcrever. O som da reunião também fica guardado no meu computador.'])
      // the notification is gone by now: a late click is no wish to copy
      asked[0]!.actions[1]!.run(); await wait(0)
      expect(copied).toHaveLength(1)
    })
    it('says that the sound is kept also while that is only until there is a speech model', async () => {
      kept = true
      t.host.settings.set('privacy.consentPt', 'Vou transcrever.')
      uses('zoom.exe'); await wait(25)
      asked[0]!.actions[1]!.run(); await wait(0)
      expect(copied).toEqual(['Vou transcrever. O som da reunião também fica guardado no meu computador.'])
    })
    it('copies it once the recording has started, with the link to ask to stop', async () => {
      link = 'https://server.test/r/x'
      t.host.settings.set('privacy.consentPt', 'Vou transcrever.')
      uses('zoom.exe'); await wait(25)
      asked[0]!.actions[1]!.run(); await wait(0)
      expect(copied).toEqual(['Vou transcrever.\n\nPara me pedir que pare de transcrever: https://server.test/r/x'])
    })
    it('copies nothing on a plain yes, and nothing by itself', async () => {
      await recorded()
      expect(copied).toEqual([])
    })
    it('is recorded although the notice could not be copied, and that is said', async () => {
      copyFails = true
      uses('zoom.exe'); await wait(25)
      asked[0]!.actions[1]!.run(); await wait(0)
      expect(state).toBe('recording')
      expect(last('failed')).toMatchObject({ code: 'notice_not_copied' })
    })
    it('offers it in no other question', async () => {
      await recorded(); uses(null); quiet = 0; await wait(200)
      expect(asked.at(-1)!.actions.map((a) => a.label)).toEqual(['Parar', 'Continuar'])
    })
  })
  it('is not over because of a mute or a reconnection, nor because nobody speaks', async () => {
    await recorded()
    quiet = 3_600_000
    for (let i = 0; i < 5; i++) { uses(null); await wait(150); uses('zoom.exe'); await wait(5) }
    await wait(3600)
    expect(stopped).toEqual([])
    expect(asked).toHaveLength(1)
    expect(goesOn()).toBe(true)
  })
  it('holds back silence only while it goes on, whoever started the recording', async () => {
    uses('zoom.exe'); await wait(25); await answer('record', false)
    await startByHand()
    expect(goesOn()).toBe(true)
    uses(null); await wait(170)
    expect(goesOn()).toBe(true)
    await wait(30)
    expect(goesOn()).toBe(false)
    await t.host.ctx('test').use('recording').stop('user')
    await recorded()
    expect(goesOn()).toBe(true)
    uses(null); await wait(100)
    expect(goesOn()).toBe(true)
    await wait(100)
    expect(goesOn()).toBe(false)
  })
  it('asks when the program is gone but there is still sound, and goes on recording', async () => {
    await recorded()
    uses(null); quiet = 0; await wait(200)
    expect(asked.at(-1)!.title).toBe('A chamada acabou?')
    expect(asked.at(-1)!.actions.map((a) => a.label)).toEqual(['Parar', 'Continuar'])
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
    await wait(600)
    expect(stopped).toEqual([])
    expect(asked).toHaveLength(2)
    asked[1]!.actions[1]!.run(); await wait(0)
    expect(open.size).toBe(0)
    quiet = 600_000; await wait(600)
    expect(stopped).toEqual([])
    expect(asked).toHaveLength(2)
    // back in the call: now there is an end to wait for again
    uses('zoom.exe'); await wait(60); uses(null); await wait(200)
    expect(stopped).toEqual(['call-ended'])
  })
  it('stops on the answer that it is over, or when silence comes after the question', async () => {
    await recorded()
    uses(null); await wait(200); await answer('over', true)
    expect(stopped).toEqual(['user'])
    await recorded()
    uses(null); await wait(200)
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
    quiet = 120_000; await wait(5)
    expect(stopped).toEqual(['user', 'call-ended'])
    expect(open.size).toBe(0)
  })
  it('takes the question about its end back when the program returns', async () => {
    await recorded()
    uses(null); await wait(200)
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
    uses('zoom.exe'); await wait(5)
    expect(await question()).toBeNull()
    expect(open.size).toBe(0)
  })
  it('asks instead of stopping when the sound or the list cannot be trusted', async () => {
    await recorded()
    uses(null); quiet = null; await wait(200)
    expect(stopped).toEqual([])
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
    await answer('over', true)
    await recorded()
    whole = false; uses(null); quiet = 600_000; await wait(200)
    expect(stopped).toEqual(['user'])
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
  })

  it('does not end a recording that has nothing to do with it', async () => {
    const over: string[] = []
    t.host.bus.on('call.ended', (e) => { over.push(e.app) })
    await startByHand()
    quiet = 600_000
    uses('whatsapp.exe'); await wait(60); uses(null); await wait(200)
    expect(over).toEqual(['WhatsApp'])
    expect(state).toBe('recording')
    expect(asked).toHaveLength(0)
    expect(goesOn()).toBe(false)
  })
  it('that was going on when a recording was started by hand does not end it either', async () => {
    uses('zoom.exe'); await wait(25)
    await startByHand()
    quiet = 600_000; uses(null); await wait(200)
    expect(state).toBe('recording')
    expect(await question()).toBeNull()
  })
  it('ends a recording started by hand when the person says that it is of the call', async () => {
    uses('zoom.exe'); await wait(25)
    await startByHand()
    expect(open.size).toBe(0)
    expect(last('question')).toEqual({ kind: 'mine', app: 'Zoom' })
    await answer('mine', true)
    expect(goesOn()).toBe(true)
    quiet = 600_000; uses(null); await wait(200)
    expect(stopped).toEqual(['call-ended'])
  })
  it('does not end its recording when that is turned off', async () => {
    t.host.settings.set('calls.stop', false)
    await recorded()
    quiet = 600_000; uses(null); await wait(400)
    expect(state).toBe('recording')
    expect(asked).toHaveLength(1)
  })
  it('that began during another recording is offered after it', async () => {
    await recorded()
    users = [...users, { app: 'chrome.exe', since: Date.now() }]; await wait(25)
    expect(await question()).toBeNull()
    await t.host.ctx('test').use('recording').stop('user')
    expect(await question()).toEqual({ kind: 'record', app: 'Chrome' })
  })

  const silent = (asking: boolean, ends = true) => t.host.bus.emit('recording.silent', { noteId: 'n', asking, ends })
  it('or none: a silent recording is asked about in the window and outside, and stops on a yes', async () => {
    await startByHand(); silent(true)
    expect(await question()).toEqual({ kind: 'silent', app: '' })
    expect(asked.map((q) => [q.title, q.body, q.actions.map((a) => a.label)])).toEqual([['Ainda está gravando', 'Ninguém fala há 10 minutos. Sem resposta, a gravação para daqui a 10 minutos.', ['Parar', 'Continuar']]])
    silent(false)
    expect([await question(), open.size]).toEqual([null, 0])
    silent(true)
    // turning off what is about calls does not take it away
    t.host.settings.set('calls.ask', false); t.host.settings.set('calls.stop', false)
    expect(await question()).toEqual({ kind: 'silent', app: '' })
    asked[1]!.actions[0]!.run(); await wait(0)
    expect([stopped, wentOn, open.size]).toEqual([['user'], 0, 0])
  })
  it('or none: "Continuar", or closing the question, goes on in silence', async () => {
    await startByHand(); silent(true)
    asked[0]!.actions[1]!.run(); await wait(0)
    expect([state, wentOn, await question()]).toEqual(['recording', 1, null])
    silent(true); asked[1]!.no(); await wait(0)
    expect([state, wentOn]).toEqual(['recording', 2])
  })
  it('or none: the question goes with the recording, and in the quiet hours the notification comes without a sound', async () => {
    await startByHand(); silent(true)
    expect(asked[0]!.silent).toBe(false)
    await t.host.ctx('test').use('recording').stop('trashed')
    expect([await question(), open.size]).toEqual([null, 0])
    t.host.settings.set('notifications.quiet', true)
    t.host.settings.set('notifications.quietFrom', '13:00'); t.host.settings.set('notifications.quietTo', '15:00')
    await startByHand(); silent(true)
    expect(await question()).toEqual({ kind: 'silent', app: '' })
    silent(true, false)
    expect(asked.slice(1).map((q) => [q.title, q.silent])).toEqual([['Ainda está gravando', true], ['Ainda está gravando?', true]])
    // the time after which it stops is the same at any hour
    expect(asked[1]!.body).toContain('para daqui a 10 minutos')
  })
  it('or none: one that cannot end the recording says so, comes again, and stops on a yes', async () => {
    await startByHand(); silent(true, false)
    expect(await question()).toEqual({ kind: 'still', app: '' })
    expect([asked[0]!.title, asked[0]!.body, asked[0]!.actions.map((a) => a.label)]).toEqual(['Ainda está gravando?', 'O Açaí não ouve ninguém há pelo menos 10 minutos. A gravação continua até você parar.', ['Parar', 'Continuar']])
    silent(true, false)
    expect([asked.length, open.size]).toEqual([2, 1])
    silent(false)
    expect([await question(), open.size]).toEqual([null, 0])
    silent(true, false); asked[2]!.actions[1]!.run(); await wait(0)
    expect([state, wentOn, await question()]).toEqual(['recording', 1, null])
    silent(true, false); await answer('still', true, '')
    expect(stopped).toEqual(['user'])
  })
  it('that a recording may be of is asked about again after a question about silence, while it goes on', async () => {
    uses('zoom.exe'); await wait(25); await startByHand()
    expect(await question()).toEqual({ kind: 'mine', app: 'Zoom' })
    silent(true, false); silent(true, false)
    expect(await question()).toEqual({ kind: 'still', app: '' })
    silent(false)
    expect(await question()).toEqual({ kind: 'mine', app: 'Zoom' })
    silent(true, false); uses(null); await wait(200); silent(false)
    expect(await question()).toBeNull()
  })
  it('that a recording may be of is not asked about again once its program is silenced meanwhile', async () => {
    uses('zoom.exe'); await wait(25); await startByHand(); silent(true, false)
    t.host.settings.set('calls.silenced', ['Zoom'])
    expect(await question()).toEqual({ kind: 'still', app: '' })
    silent(false)
    expect(await question()).toBeNull()
  })
  it('is asked about once: a no holds until the program has been away for minutes', async () => {
    uses('zoom.exe'); await wait(25)
    await answer('record', false)
    expect(open.size).toBe(0)
    expect(last('question')).toBeNull()
    for (let i = 0; i < 6; i++) { uses(null); await wait(120); uses('zoom.exe'); await wait(60) }
    expect(asked).toHaveLength(1)
    uses(null); await wait(200); uses('zoom.exe'); await wait(25)
    expect(asked).toHaveLength(2)
  })
  it('takes the closed notification for a no, and closes the card with it', async () => {
    uses('zoom.exe'); await wait(25)
    asked[0]!.no(); await wait(0)
    expect(last('question')).toBeNull()
    await wait(600)
    expect(asked).toHaveLength(1)
    // a late answer to a question that is gone
    asked[0]!.actions[0]!.run(); await wait(0)
    expect(state).toBe('idle')
  })
  it('is not asked about in a program the person silenced from the notification, until it is brought back', async () => {
    uses('discord.exe'); await wait(25)
    expect(asked[0]!.actions.map((a) => a.label)).toEqual(['Gravar', 'Não', 'Não avisar para o Discord'])
    asked[0]!.actions[2]!.run()
    expect(t.host.settings.get('calls.silenced')).toEqual(['Discord'])
    expect([await question(), last('question'), open.size, state]).toEqual([null, null, 0, 'idle'])
    // the next call there says nothing, and neither does one during another recording
    uses(null); await wait(200); uses('discord.exe'); await wait(25)
    expect([asked.length, await question()]).toEqual([1, null])
    uses(null); await wait(200); await startByHand(); uses('discord.exe'); await wait(25)
    expect(await question()).toBeNull()
    await t.host.ctx('test').use('recording').stop('user'); await wait(0)
    expect([asked.length, await question()]).toEqual([1, null])
    // others are asked about as before
    uses('zoom.exe'); await wait(25)
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
    uses(null); await wait(200)
    t.host.settings.set('calls.silenced', [])
    uses('discord.exe'); await wait(25)
    expect(await question()).toEqual({ kind: 'record', app: 'Discord' })
  })
  it('that waited behind one that is silenced is offered then', async () => {
    locked = true
    uses('discord.exe'); await wait(25)
    // asked for behind the lock; another one begins meanwhile
    asked[0]!.actions[0]!.run(); await wait(0)
    users = [...users, { app: 'zoom.exe', since: Date.now() }]; await wait(25)
    expect(await question()).toEqual({ kind: 'record', app: 'Discord' })
    await t.client(callsContract).silence({ app: 'Discord' })
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
    locked = false; t.host.bus.emit('privacy.lockChanged', { locked: false }); await wait(0)
    expect(state).toBe('idle')
  })
  it('knows the name of every program that can be silenced', () => {
    expect(new Set(['zoom.exe', 'ms-teams.exe', 'slack.exe', 'discord.exe', 'webex.exe', 'whatsapp.exe', 'telegram.exe', 'skype.exe', 'signal.exe', 'goto.exe', 'ringcentral.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'brave.exe', 'opera.exe', 'vivaldi.exe', 'arc.exe'].map(nameOf))).toEqual(new Set(CALL_APPS))
  })
  it('is not made of voice messages and microphone tests', async () => {
    for (let i = 0; i < 10; i++) { uses('whatsapp.exe'); await wait(10); uses(null); await wait(5) }
    expect(asked).toHaveLength(0)
  })
  it('that is over takes the question back', async () => {
    uses('zoom.exe'); await wait(25); uses(null); await wait(200)
    expect(open.size).toBe(0)
    expect(await question()).toBeNull()
  })

  it('is recorded after unlocking when the app was locked', async () => {
    locked = true
    uses('zoom.exe'); await wait(25)
    asked[0]!.actions[0]!.run(); await wait(0)
    expect(state).toBe('idle')
    expect(shown).toBe(1)
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
    locked = false; t.host.bus.emit('privacy.lockChanged', { locked: false }); await wait(0)
    expect(state).toBe('recording')
    expect(await question()).toBeNull()
    expect(goesOn()).toBe(true)
  })
  it('is recorded after unlocking although another one began meanwhile, which is offered later', async () => {
    const unlock = async () => { locked = false; t.host.bus.emit('privacy.lockChanged', { locked: false }); await wait(0) }
    const second = async () => { users = [...users, { app: 'chrome.exe', since: Date.now() }]; await wait(25) }
    locked = true
    uses('zoom.exe'); await wait(25)
    asked[0]!.actions[0]!.run(); await wait(0); await second()
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
    await unlock()
    expect(state).toBe('recording')
    users = users.filter((u) => u.app === 'chrome.exe'); quiet = 600_000; await wait(200)
    expect(stopped).toEqual(['call-ended'])
    expect(await question()).toEqual({ kind: 'record', app: 'Chrome' })
    // or as soon as the first one is over behind the lock
    uses(null); await wait(200); locked = true
    uses('zoom.exe'); await wait(25); await answer('record', true); await second()
    users = users.filter((u) => u.app === 'chrome.exe'); await wait(200)
    expect(await question()).toEqual({ kind: 'record', app: 'Chrome' })
    await unlock()
    expect(state).toBe('idle')
  })
  it('is not recorded after unlocking when nobody asked, or when it ended meanwhile', async () => {
    const unlock = async () => { locked = false; t.host.bus.emit('privacy.lockChanged', { locked: false }); await wait(0) }
    locked = true
    uses('zoom.exe'); await wait(25); await unlock()
    expect(state).toBe('idle')
    locked = true
    asked[0]!.actions[0]!.run(); await wait(0)
    uses(null); await wait(200); await unlock()
    expect(state).toBe('idle')
  })
  it('makes no notification in the quiet hours, only the card', async () => {
    t.host.settings.set('notifications.quiet', true)
    t.host.settings.set('notifications.quietFrom', '13:00'); t.host.settings.set('notifications.quietTo', '15:00')
    uses('zoom.exe'); await wait(25)
    expect(asked).toHaveLength(0)
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
  })
  it('asks about the recording in progress through a pause', async () => {
    t.host.settings.set('notifications.pausedUntil', Date.now() + 3_600_000)
    await startByHand(); silent(true); await wait(0)
    expect(asked.map((q) => q.silent)).toEqual([false])
  })
  it('makes no notification while notices are paused from the tray, only the card', async () => {
    t.host.settings.set('notifications.pausedUntil', Date.now() + 3_600_000)
    uses('zoom.exe'); await wait(25)
    expect(asked).toHaveLength(0)
    expect(await question()).toEqual({ kind: 'record', app: 'Zoom' })
  })
  it('closes an open question when that is turned off', async () => {
    uses('zoom.exe'); await wait(25)
    t.host.settings.set('calls.ask', false)
    expect(open.size).toBe(0)
    expect(last('question')).toBeNull()
    t.host.settings.set('calls.ask', true); uses(null); await wait(200)
    await recorded(); uses(null); await wait(200)
    expect(await question()).toEqual({ kind: 'over', app: 'Zoom' })
    t.host.settings.set('calls.stop', false)
    expect(open.size).toBe(0)
    expect(await question()).toBeNull()
  })
  it('closes an open question when recording is turned off, and stops looking', async () => {
    uses('zoom.exe'); await wait(25)
    t.host.settings.set('recording.enabled', false)
    expect(open.size).toBe(0)
    expect(await question()).toBeNull()
    const before = looks
    await wait(60)
    expect(looks).toBe(before)
    t.host.settings.set('recording.enabled', true); await wait(10)
    expect(looks).toBeGreaterThan(before)
  })
  it('is not looked for when nothing of this is wanted', async () => {
    t.host.settings.set('calls.stop', false); t.host.settings.set('calls.ask', false)
    uses('zoom.exe'); await wait(60)
    expect(looks).toBe(0)
  })

  it('says once that Windows does not answer, looks less often, and writes only a code', async () => {
    const log = join(t.dir, 'main.log')
    logTo(log)
    fail = Object.assign(new Error('Command failed: reg.exe query HKCU\\Software\\C:#Users#Maria#Zoom.exe'), { code: 1 })
    await wait(3600)
    expect(looks).toBeLessThan(25)
    expect(t.sent.filter((s) => s.channel === 'calls:blind')).toEqual([{ channel: 'calls:blind', payload: true }])
    expect((await t.client(callsContract).state()).blind).toBe(true)
    fail = null; await wait(300)
    expect(last('blind')).toBe(false)
    const before = looks
    await wait(60)
    expect(looks - before).toBeGreaterThanOrEqual(11)
    const lines = readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('[calls]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/looking for calls failed \{"code":"unknown"\}$/)
  })
  it('does not count as over while Windows does not answer', async () => {
    await recorded()
    fail = new AppError('mic_list_timeout', 'x'); quiet = 600_000; await wait(1200)
    expect(stopped).toEqual([])
    expect(goesOn()).toBe(false)
    // the first look after it: the program may only be muted
    fail = null; uses(null); t.host.settings.set('calls.ask', true); await wait(10)
    expect(stopped).toEqual([])
  })
  it('does not end its recording for the time in which the list could not be read', async () => {
    await recorded()
    uses(null); quiet = 600_000; await wait(10)
    fail = new AppError('mic_list_timeout', 'x'); await wait(290)
    fail = null; const before = looks
    while (looks === before) await wait(1)
    expect(stopped).toEqual([])
    await wait(150)
    expect(stopped).toEqual([])
    await wait(30)
    expect(stopped).toEqual(['call-ended'])
  })
  it('says why when it could not be recorded', async () => {
    startError = new AppError('speech_no_model', 'no')
    uses('zoom.exe'); await wait(25)
    asked[0]!.actions[0]!.run(); await wait(0)
    expect(last('failed')).toEqual({ code: 'speech_no_model', message: 'no' })
    uses(null); await wait(200); uses('zoom.exe'); await wait(25)
    await expect(answer('record', true)).rejects.toMatchObject({ code: 'speech_no_model' })
  })
})

it('a call and the real recorder end together', async () => {
  let users: MicUser[] = [{ app: 'zoom.exe', since: 1 }]
  const asked: Asked[] = [], why: string[] = []
  const desktop = defineModule({ id: 'desktop', setup(ctx) { ctx.provide('desktop', { show() {}, record: async () => { await ctx.use('recording').start(ctx.use('notes').create().id) } } as never) } })
  // the invented conversation never falls silent for as long as `silentMs`
  const make = (silentMs: number) => testHost([notes, recording, desktop, callsModule(() => ({ users: async () => ({ users, whole: true }), ask: (q) => { asked.push(q); return () => {} }, copy() {}, locale: () => 'pt-BR', bootedAt: () => 0, now: () => Date.now(), times: { everyMs: 5, slowMs: 50, sureMs: 10, awayMs: 30, silentMs } }))])
  for (const [silentMs, reason] of [[0, 'call-ended'], [60_000, 'user']] as const) {
    users = [{ app: 'zoom.exe', since: 1 }]; asked.length = why.length = 0
    const t = make(silentMs)
    try {
      await t.host.start()
      t.host.bus.on('recording.stopped', (e) => { why.push(e.reason) })
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      asked[0]!.actions[0]!.run()
      await vi.waitFor(async () => expect((await t.client(recordingContract).state()).state).toBe('recording'))
      // a file that was being imported meanwhile is done, which is not the end of this
      t.host.bus.emit('recording.stopped', { noteId: 'other', reason: 'import' })
      why.length = 0
      users = []
      if (reason === 'user') { await vi.waitFor(() => expect(asked).toHaveLength(2)); expect(why).toEqual([]); asked[1]!.actions[0]!.run() }
      await vi.waitFor(() => expect(why).toEqual([reason]))
    } finally { await t.dispose() }
  }
})
it('a note says when and why its recording ended by itself, and nothing when the person ended it', async () => {
  const t = testHost([notes, recording])
  try {
    await t.host.start()
    const rec = t.client(recordingContract), { id: noteId } = t.host.ctx('test').use('notes').create()
    expect(await rec.ended({ noteId })).toBeNull()
    for (const [reason, why] of [['call-ended', 'call-ended'], ['user', null], ['sleep', 'sleep'], ['trashed', null]] as const) {
      const from = Date.now()
      await rec.start({ noteId })
      expect(t.host.ctx('test').busy()).toBe('recording_active')
      await t.host.ctx('test').use('recording').stop(reason)
      const end = await rec.ended({ noteId })
      expect(end?.why ?? null).toBe(why)
      if (end) expect(end.at).toBeGreaterThanOrEqual(from)
    }
  } finally { await t.dispose() }
})
