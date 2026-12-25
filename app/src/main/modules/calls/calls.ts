import { z } from 'zod'
import { AppError } from '@shared/contract'
import { BROWSERS, callsContract as contract, type CallApp, type CallCardView, type CallMeeting, type CallQuestion, type CardButton } from '@shared/contracts/calls'
import { noticeSetting, noticeText, noticeWith } from '@shared/told'
import { mainLang } from '../../core/lang'
import { defineModule, type Ctx, type MainModule, type Services } from '../../core/module'
import { activePause } from '@shared/pause'
import { isQuiet } from '../../core/quiet-hours'
import type { MicList } from './mic-use'
import { CallWatch, type WatchTimes } from './watch'

export interface CallPorts {
  users(): Promise<MicList>
  /** the system is too old to say who uses the microphone, so it is never asked */
  never?: boolean
  /** asks outside the window, without a sound if `silent`. `no` is also what closing it means. Returns how to take the question back. */
  ask(q: { title: string; body: string; silent: boolean; actions: { label: string; run(): void }[]; no(): void; open(): void }): () => void
  /** the small window over the other programs; missing where there can be none */
  card?: {
    /** makes the window and loads its page, unseen. False when that is not possible. */
    open(): boolean
    /** its page is drawn and this tall: shows it, or changes its height, without taking the keyboard */
    fits(height: number): void
    close(): void
    /** whether the pointer is over it */
    pointed(): boolean
  }
  /** a screen reader is in use, which says nothing of a window that never takes the keyboard */
  reader?(): boolean
  /** recording is turned off, so nothing can be recorded until the person turns it on */
  off?(): boolean
  /** nobody has touched the computer for minutes, so nobody is joining a call */
  resting?(): boolean
  copy(text: string): void | Promise<void>
  locale(): string
  bootedAt(): number
  now(): number
  times: {
    sureMs: number
    /** a program away for this long left the call that is being recorded */
    awayMs: number
    /** while nothing is recorded, a program away for this long and back is in another call. Shorter: a question too many is a click, one too few is a meeting without notes. */
    againMs?: number
    /** the same for a browser, unless the calendar has an online meeting now: people also dictate and search by voice there */
    browserMs?: number
    /** the same for a program in which people send each other voice messages, which are longer than a test of the microphone */
    messagesMs?: number
    everyMs: number
    /** how often it looks while a call goes on, which is only to notice its end */
    calmMs?: number
    /** how often it looks while nobody uses the computer */
    restMs?: number
    /** how rarely it looks, at most, while Windows does not answer */
    slowMs: number
    /** both sides are silent for this long once a call is over */
    silentMs: number
  }
}

/** The card goes away after this long without an answer; the question stays in the window. */
export const CARD_MS = 30_000
/** Once the pointer has left the card it stays for at least this long. */
export const LINGER_MS = 8000
/** A card that is not drawn by then does not come: a notification takes its place. */
export const DRAWN_MS = 6000
const TICK_MS = 500
/** A press sooner than this after the card is shown was meant for what is under it. The keyboard never reaches the card, so every press is the pointer's. */
export const GUARD_MS = 700
const MESSENGERS: readonly CallApp[] = ['WhatsApp', 'Telegram', 'Signal']

const SERVICES: [RegExp, CallMeeting['service'], CallApp | null][] = [
  [/(^|\.)meet\.google\.com$/, 'Google Meet', null], [/(^|\.)teams\.(microsoft\.(com|us)|live\.com|cloud\.microsoft)$/, 'Microsoft Teams', 'Microsoft Teams'], [/(^|\.)zoom(gov)?\.(us|com)$/, 'Zoom', 'Zoom'],
]
/** Which service the link of an event opens, if a call in `app` can be there: a browser reaches all of them. */
export function serviceOf(url: string | null, app: string): CallMeeting['service'] | null {
  if (!url || !URL.canParse(url)) return null
  const host = new URL(url).hostname, found = SERVICES.find(([re]) => re.test(host))
  return found && (BROWSERS.includes(app) || found[2] === app) ? found[1] : null
}

const words = {
  'pt-BR': {
    browser: (app: string) => `navegador (${app})`,
    record: { title: (app: string) => `Você está em uma chamada no ${app}?`, body: 'Quer gravar e transcrever esta conversa? Avise as outras pessoas.', yes: 'Gravar', copy: 'Gravar e copiar aviso', no: 'Não', never: (app: string) => `Não avisar para o ${app}` },
    over: { title: () => 'A chamada acabou?', body: 'A gravação continua até você parar.', yes: 'Parar', no: 'Continuar' },
    silent: { title: () => 'Ainda está gravando', body: (n: number) => `Ninguém fala há ${n} minutos. Sem resposta, a gravação para daqui a ${n} minutos.`, yes: 'Parar', no: 'Continuar' },
    still: { title: () => 'Ainda está gravando?', body: (n: number) => `O Açaí não ouve ninguém há pelo menos ${n} minutos. A gravação continua até você parar.`, yes: 'Parar', no: 'Continuar' },
  },
  en: {
    browser: (app: string) => `the browser (${app})`,
    record: { title: (app: string) => `Are you on a call in ${app}?`, body: 'Record and transcribe this conversation? Let the others know.', yes: 'Record', copy: 'Record and copy notice', no: 'No', never: (app: string) => `Don’t ask about ${app}` },
    over: { title: () => 'Is the call over?', body: 'The recording goes on until you stop it.', yes: 'Stop', no: 'Continue' },
    silent: { title: () => 'Still recording', body: (n: number) => `Nobody has spoken for ${n} minutes. Without an answer, the recording stops in ${n} minutes.`, yes: 'Stop', no: 'Continue' },
    still: { title: () => 'Still recording?', body: (n: number) => `Açaí has heard nobody for at least ${n} minutes. The recording goes on until you stop it.`, yes: 'Stop', no: 'Continue' },
  },
}

/** Whoever had turned recording off before calls were asked about without it has answered too. Only the person's own switch stores that `false`. */
const MIGRATIONS = [{ id: 'calls/1-while-off', sql: `
INSERT OR IGNORE INTO settings (key, value) SELECT 'calls.whileOff', 'false' FROM settings WHERE key = 'recording.enabled' AND value = 'false';` }]

export function callsModule(createPorts: (ctx: Ctx) => CallPorts): MainModule {
  let begin = (): void => {}
  let finish = (): void => {}
  return defineModule({
    id: 'calls',
    migrations: MIGRATIONS,
    settings: {
      /** whether the app looks at which programs use the microphone at all */
      'calls.watch': z.boolean().default(true),
      /** calls are also asked about while recording is turned off. Whoever turns recording off has answered that, and this goes off with it */
      'calls.whileOff': z.boolean().default(true),
      'calls.ask': z.boolean().default(true),
      'calls.stop': z.boolean().default(true),
      /** the question about a call also offers the notice for the others, to copy */
      'calls.notice': z.boolean().default(false),
      /** programs whose calls are never asked about, by name */
      'calls.silenced': z.array(z.string().max(80)).max(100).default([]),
    },
    setup(ctx) {
      const ports = createPorts(ctx), { times } = ports
      const maybe = <K extends keyof Services>(name: K): Services[K] | null => { try { return ctx.use(name) } catch { return null } }
      const recording = () => maybe('recording')?.state().state ?? null
      const locked = (): boolean => (maybe('privacy' as keyof Services) as { locked(): boolean } | null)?.locked() ?? false
      const wants = (what: 'ask' | 'stop'): boolean => ctx.settings.get<boolean>(`calls.${what}`)
      const silenced = (app: string): boolean => ctx.settings.get<string[]>('calls.silenced').includes(app)
      const off = (): boolean => (ports.off ? ports.off() : !ctx.fake && !ctx.settings.get<boolean>('recording.enabled'))
      // while recording is turned off there is no recording to end, only a question to ask
      const looks = (): boolean => !ports.never && ctx.settings.get<boolean>('calls.watch') && (off() ? wants('ask') && ctx.settings.get<boolean>('calls.whileOff') : wants('ask') || wants('stop'))
      const paused = (): boolean => activePause(ctx.settings.all()['notifications.pausedUntil'], ports.now()) !== null
      const quietHours = (): boolean => {
        const s = ctx.settings.all()
        return s['notifications.quiet'] === true && isQuiet(ports.now(), s['notifications.quietFrom'] as string, s['notifications.quietTo'] as string)
      }

      let question: CallQuestion | null = null
      let takeBack: (() => void) | null = null
      /** a question about the call in progress that made room for one about silence, and comes back after it */
      let under: CallQuestion | null = null
      /** the call that the recording in progress is of: it was started from its question, or the person said so */
      let own: string | null = null
      /** recording of this call is being started right now */
      let starting: string | null = null
      /** "Gravar" was pressed while the app was locked */
      let wish: string | null = null
      /** whether the recording in progress already asked if its call is over */
      let askedOver = false
      /** the person wants to go on although the program is away; that holds until it uses the microphone again */
      let goOn = false
      /** calls that began during a recording of something else, or while another one waits for the lock, and were never offered */
      const missed = new Set<string>()
      let blind = false
      let wasOn = ctx.settings.all()['recording.enabled'] === true
      /** the meeting that the open question to record is about */
      let meeting: CallMeeting | null = null
      let card: CallCardView | null = null
      let cardTimer: NodeJS.Timeout | undefined
      let guard: NodeJS.Timeout | undefined
      /** the card has been in sight for long enough to be what a press is meant for */
      let pressable = false
      /** how much longer the card stays */
      let left = 0
      /** the card went because the program let go of the microphone, and comes back for the rest of its time if that was only for a moment */
      let parted: { question: CallQuestion | null; ms: number } | null = null
      /** the meeting in the calendar when each program's call began */
      const began = new Map<string, string | null>()
      /** calls the person does not want recorded: that holds until the call is surely over */
      const refused = new Set<string>()
      /** what happens once the card is drawn */
      let drawn: (() => void) | null = null

      /** The meeting that goes on now, when its link says that a call in this program can be it. */
      const meetingIn = (app: string): (CallMeeting & { startsAt: number }) | null => {
        const now = ports.now()
        try {
          const e = maybe('calendar')?.current(now)
          // people come a few minutes early
          const service = e && e.startsAt - 10 * 60_000 <= now && e.endsAt > now ? serviceOf(e.joinUrl, app) : null
          return service ? { service, title: e!.title, startsAt: e!.startsAt } : null
        } catch { return null }
      }
      const meetingKey = (app: string): string | null => { const m = meetingIn(app); return m && JSON.stringify([m.service, m.title, m.startsAt]) }
      /** the question as it may be shown now: nothing of the calendar while the app is locked */
      const seen = (q: CallQuestion | null): CallQuestion | null => q?.kind !== 'record' ? q : { ...q, ...(meeting ? { meeting: locked() ? { ...meeting, title: '' } : meeting } : {}), ...(off() ? { setup: true as const } : {}) }
      const cardView = (): CallCardView | null => {
        if (card?.kind !== 'record') return card
        const q = seen({ kind: 'record', app: card.app })!
        return { kind: 'record', app: q.app, copies: ctx.settings.get<boolean>('calls.notice'), ...(q.meeting ? { meeting: q.meeting } : {}), ...(q.setup ? { setup: q.setup } : {}) }
      }
      const closeCard = (): void => {
        clearInterval(cardTimer)
        clearTimeout(guard)
        pressable = false
        drawn = null
        if (!card) return
        card = null
        ports.card?.close()
      }
      /** Shows the card for a while, and longer under the pointer. `instead` runs when it could not be shown. */
      const showCard = (view: CallCardView, ms: number, instead: () => void): void => {
        closeCard()
        parted = null
        if (!ports.card?.open()) return instead()
        card = view
        left = ms
        ctx.broadcast(contract, 'card', cardView())
        cardTimer = setTimeout(() => { closeCard(); instead() }, DRAWN_MS)
        drawn = () => {
          drawn = null
          clearTimeout(cardTimer)
          guard = setTimeout(() => { pressable = true }, GUARD_MS)
          cardTimer = setInterval(() => {
            left = ports.card!.pointed() ? Math.max(left, LINGER_MS) : left - TICK_MS
            if (left <= 0) closeCard()
          }, TICK_MS)
        }
      }
      /** Hanging up takes the card away at once; the question stays in the window until the call counts as over. */
      const follow = (): void => {
        if (card?.kind === 'record' && !watch.using(card.app)) {
          closeCard()
          parted = { question, ms: left }
        } else if (parted && question?.kind === 'record' && watch.using(question.app)) {
          const { question: was, ms } = parted
          parted = null
          if (question === was) showCard({ kind: 'record', app: question.app, copies: false }, ms, () => {})
        }
      }
      const redraw = (): void => {
        if (question?.kind === 'record') ctx.broadcast(contract, 'question', seen(question))
        if (card) ctx.broadcast(contract, 'card', cardView())
      }

      const show = (q: CallQuestion | null): void => {
        takeBack?.(); takeBack = null; wish = null
        if (!q && !question) return
        question = q
        const m = q?.kind === 'record' ? meetingIn(q.app) : null
        meeting = m && { service: m.service, title: m.title }
        ctx.broadcast(contract, 'question', seen(q))
      }
      const withdraw = (...kinds: CallQuestion['kind'][]): void => {
        if (under && kinds.includes(under.kind)) under = null
        if (question && (!kinds.length || kinds.includes(question.kind))) show(null)
      }
      const put = (q: { kind: 'record' | 'over' | 'silent' | 'still'; app: string }): void => {
        show(q)
        // what concerns a recording in progress is worth a notification at any hour, only not a sound; an offer to record can wait
        const silent = quietHours()
        if (q.kind === 'record' && (silent || paused())) return
        const all = ctx.settings.all(), lang = mainLang(all['app.language'], ports.locale()), texts = words[lang], w = texts[q.kind]
        const say = (yes: boolean) => () => { answer({ ...q, yes }).catch(failed) }
        // a click closes the notification, so there the notice goes with the yes, and only while the question is still open
        const copy = (): void => { if (question === q) recordAndCopy(q.app, lang) }
        const offers = q.kind === 'record' && ctx.settings.get<boolean>('calls.notice')
        // the service, and never the title: Windows may show a notification while the computer is locked, and keeps it in a list
        const where = q.kind !== 'record' ? q.app : meeting?.service ?? (BROWSERS.includes(q.app) ? texts.browser(q.app) : q.app)
        const notify = (silent: boolean) => ports.ask({ title: w.title(where), body: typeof w.body === 'string' ? w.body : w.body(all['recording.silence'] as number), silent, actions: [{ label: w.yes, run: say(true) }, ...(offers ? [{ label: texts.record.copy, run: copy }] : []), { label: w.no, run: say(false) }, ...(q.kind === 'record' ? [{ label: texts.record.never(q.app), run: () => silence(q.app) }] : [])], no: say(false), open: () => maybe('desktop')?.show() })
        if (q.kind !== 'record') { takeBack = notify(silent); return }
        let unask: (() => void) | null = null
        takeBack = () => { closeCard(); unask?.() }
        // whoever cannot see the card hears the notification
        if (ports.card && ports.reader?.()) unask = notify(true)
        showCard({ kind: 'record', app: q.app, copies: offers }, CARD_MS, () => { unask ??= notify(silent) })
      }
      const recordAndCopy = (app: string, lang: 'pt-BR' | 'en'): void => {
        // after the recording has started, so that the notice can carry its link to ask to stop; with recording turned off nothing starts yet
        void answer({ kind: 'record', app, yes: true }).catch(failed).then(() => (off() ? undefined : copyNotice(lang)))
      }
      const copyNotice = async (lang: 'pt-BR' | 'en'): Promise<void> => {
        const now = ctx.settings.all(), state = maybe('recording')?.state()
        const { text } = noticeText({ own: (now[noticeSetting(lang)] as string | undefined) ?? '', lang, sound: now['recording.keepSound'] === true || !!maybe('recording')?.keepsSound?.() })
        const noteId = state && state.state !== 'idle' ? state.noteId : null
        const link = noteId ? await maybe('stopLink')?.linkFor(noteId).catch(() => null) ?? null : null
        try { await ports.copy(noticeWith(text, link, lang)) } catch { return failed(new AppError('notice_not_copied', 'The notice was not copied.')) }
        if (!link && now['stoplink.inNotice'] === true) ctx.broadcast(contract, 'failed', { code: 'notice_without_link', message: 'The notice was copied without the link.' })
      }
      const offerMissed = (): void => {
        const app = [...missed].pop()
        missed.clear()
        if (app && looks() && wants('ask')) put({ kind: 'record', app })
      }
      // the error of a recording has a code of its own; its text may hold more than belongs in a log
      const failed = (e: Error & { code?: string }): void => {
        ctx.log.error('recording a call failed', { code: e.code ?? 'unknown' })
        maybe('desktop')?.show()
        ctx.broadcast(contract, 'failed', { code: e.code ?? '', message: e.message })
      }
      const take = (app: string): void => { own = app; askedOver = goOn = false; missed.delete(app) }

      const record = async (app: string): Promise<void> => {
        // the question stays open behind the lock, and the wish comes true once it is unlocked
        if (locked()) { wish = app; maybe('desktop')?.show(); return }
        // turning recording on is for the person to do, where it is explained; the question waits there
        if (off()) {
          takeBack?.(); takeBack = null
          maybe('desktop')?.show('/')
          ctx.broadcast(contract, 'setup', { app })
          return
        }
        show(null)
        starting = app
        try { await ctx.use('desktop').record() } finally { starting = null }
      }
      const answer = async (a: CallQuestion & { yes: boolean }): Promise<void> => {
        if (question?.kind !== a.kind || question.app !== a.app) return
        if (a.kind === 'record' && a.yes) return record(a.app)
        show(null)
        missed.delete(a.app)
        if (a.kind === 'mine' && a.yes) take(a.app)
        if (a.kind === 'record') { refused.add(a.app); return offerMissed() }
        if (a.kind === 'mine') return
        if (a.yes) return ctx.use('recording').stop('user')
        goOn = true
        if (a.kind === 'silent' || a.kind === 'still') ctx.use('recording').goOn()
      }

      /** the change of the setting takes an open question back */
      const silence = (app: string): void => { if (!silenced(app)) ctx.settings.set('calls.silenced', [...ctx.settings.get<string[]>('calls.silenced'), app]) }
      const pressed = (button: CardButton): void => {
        const now = card
        if (!now) return
        if (!pressable) return
        if (button === 'close') return closeCard()
        if (now.kind === 'silenced') {
          closeCard()
          if (button === 'undo') ctx.settings.set('calls.silenced', ctx.settings.get<string[]>('calls.silenced').filter((app) => app !== now.app))
          else if (button === 'settings') maybe('desktop')?.show('/settings/audio')
          return
        }
        const { app } = now, say = (yes: boolean) => answer({ kind: 'record', app, yes }).catch(failed)
        if (button === 'yes') void say(true)
        else if (button === 'copy') recordAndCopy(app, mainLang(ctx.settings.all()['app.language'], ports.locale()))
        else if (button === 'no') void say(false)
        else if (button === 'settings') { closeCard(); maybe('desktop')?.show('/settings/audio') }
        else if (button === 'never') {
          silence(app)
          // the way back, for whoever pressed it by mistake; another call may have been offered in its place
          if (!card) showCard({ kind: 'silenced', app }, LINGER_MS, () => {})
        }
      }

      const watch = new CallWatch({
        began(app) {
          began.set(app, meetingKey(app))
          ctx.bus.emit('call.detected', { app, title: null })
          const state = recording()
          if (state === null || app === own || silenced(app)) return
          // the person asked for another one to be recorded, as soon as the app is unlocked
          if (wish) { missed.add(app); return }
          if (state === 'idle') { if (wants('ask')) put({ kind: 'record', app }); return }
          missed.add(app)
          // only in the window: the person is in a conversation
          if (!own && !starting && wants('ask') && wants('stop')) show({ kind: 'mine', app })
        },
        ended(app) {
          ctx.bus.emit('call.ended', { app })
          missed.delete(app)
          refused.delete(app)
          if (under?.app === app) under = null
          if (question?.app === app) withdraw('record', 'mine')
          if (!question && recording() === 'idle') offerMissed()
        },
      }, ports.bootedAt(), {
        awayMs: times.awayMs,
        againMs: (app) => (recording() === 'idle' && !refused.has(app) ? times.againMs : undefined) ?? times.awayMs,
        // the calendar has another meeting now than when the call began. A call that is being recorded is ended by `judge` alone.
        another: (app) => { const now = app === own || app === starting ? null : meetingKey(app); return now !== null && now !== began.get(app) },
        sureMs: (app) => MESSENGERS.includes(app) ? times.messagesMs ?? times.sureMs : BROWSERS.includes(app) && !meetingIn(app) ? times.browserMs ?? times.sureMs : times.sureMs,
      }, ports.now)

      /** Ends the recording of a call that is over. When it is not sure it asks, and goes on: a longer recording is harmless, a lost one is not. */
      const judge = (whole: boolean): void => {
        const r = maybe('recording'), state = recording()
        if (!own || !r) return
        if (watch.using(own)) { goOn = false; withdraw('over'); return }
        if (goOn || !wants('stop') || !watch.left(own) || (state !== 'recording' && state !== 'paused')) return
        const quiet = r.quietMs()
        if (whole && quiet !== null && quiet >= times.silentMs) { withdraw('over'); void r.stop('call-ended') } else if (!askedOver && question?.kind !== 'silent' && question?.kind !== 'still') { askedOver = true; put({ kind: 'over', app: own }) }
      }

      ctx.bus.on('recording.started', () => {
        // the recording icon comes now, maybe to the same corner
        closeCard()
        if (starting) take(starting)
        if (question?.kind !== 'record') return
        const { app } = question
        // started by hand while the question was open: it may be this call or something else
        if (!starting && wants('stop')) show({ kind: 'mine', app })
        else show(null)
      })
      ctx.bus.on('recording.stopped', ({ reason }) => {
        // a file was written down; what is being recorded goes on
        if (reason === 'import') return
        own = null
        withdraw('mine', 'over', 'silent', 'still')
        if (reason !== 'quit') offerMissed()
      })
      ctx.bus.on('recording.silent', ({ asking, ends }) => {
        if (asking) {
          if (question?.kind === 'mine') under = question
          return put({ kind: ends ? 'silent' : 'still', app: '' })
        }
        withdraw('silent', 'still')
        const back = under
        under = null
        if (back && !question) show(back)
      })
      ctx.bus.on('privacy.lockChanged', ({ locked }) => {
        redraw()
        const app = wish
        if (locked || !app) return
        wish = null
        answer({ kind: 'record', app, yes: true }).catch(failed)
      })
      ctx.handle(contract, {
        state: () => ({ question: seen(question), blind, ...(ports.never ? { never: true as const } : {}) }), answer, silence: ({ app }) => silence(app), card: cardView,
        cardFits: ({ height }) => { if (card) { ports.card?.fits(height); drawn?.() } },
        cardPressed: ({ button }) => pressed(button),
      })

      let timer: NodeJS.Timeout | undefined, failures = 0, looking = false, stopped = false
      const told = new Set<string>()
      const tell = (code: string): void => { if (!told.has(code)) { told.add(code); ctx.log.error('looking for calls failed', { code }) } }
      const setBlind = (now: boolean): void => { if (blind !== now) { blind = now; ctx.broadcast(contract, 'blind', now) } }
      const look = async (): Promise<void> => {
        if (!(looking = looks())) return watch.miss()
        let list: MicList
        try { list = await ports.users(); failures = 0; setBlind(false) } catch (e) {
          failures++
          watch.miss()
          tell(e instanceof AppError ? e.code : 'unknown')
          return setBlind(true)
        }
        // it may have been turned off while Windows was answering
        if (stopped || !(looking = looks())) return
        if (!list.whole) tell('mic_list_partial')
        watch.look(list.users)
        // a program missing from half a list may still be in the call
        if (list.whole) follow()
        judge(list.whole)
      }
      const next = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => { const mine = timer; void look().catch(() => tell('unknown')).then(() => { if (!stopped && timer === mine) next() }) }, wait())
      }
      const wait = (): number => {
        const every = !looking ? times.everyMs : (watch.busy() ? times.calmMs : ports.resting?.() ? times.restMs : undefined) ?? times.everyMs, due = looking ? watch.dueIn() : null
        // a look at the very moment it can be sure, so that few looks are needed to be quick
        return failures || due === null ? Math.min(times.slowMs, every * 2 ** failures) : Math.min(every, Math.max(250, due))
      }
      ctx.bus.on('setting.changed', ({ key, value }) => {
        if (key === 'calls.silenced') {
          for (const app of missed) if (silenced(app)) missed.delete(app)
          // one may wait below a question about silence
          if (under && silenced(under.app)) under = null
          if (!question || !silenced(question.app)) return
          withdraw('record', 'mine')
          // another call may have been waiting behind this one
          if (!question && recording() === 'idle') offerMissed()
          return
        }
        if (key === 'calls.notice') return redraw()
        // the person had it on and does not want it any more: a call is no reason to ask again
        if (key === 'recording.enabled') {
          if (wasOn && !value) ctx.settings.set('calls.whileOff', false)
          wasOn = value === true
        }
        if (!['calls.ask', 'calls.stop', 'calls.watch', 'calls.whileOff', 'recording.enabled'].includes(key)) return
        if (!wants('ask')) withdraw('record', 'mine')
        if (!wants('stop')) withdraw('mine', 'over')
        if (!looks()) { looking = false; withdraw('record', 'mine', 'over'); setBlind(false) } else { if (failures) { failures = 0; next() } redraw() }
      })
      ctx.provide('calls', { talking: () => looking && !blind && watch.busy() })
      begin = () => {
        maybe('recording')?.holdWhile(() => looking && !blind && (watch.busy() || (own !== null && watch.goesOn(own))))
        next()
      }
      finish = () => { stopped = true; clearTimeout(timer); takeBack?.(); takeBack = null; closeCard() }
    },
    start() { begin() },
    stop() { finish() },
  })
}
