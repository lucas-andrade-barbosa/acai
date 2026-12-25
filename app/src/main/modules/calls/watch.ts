import type { CallApp } from '@shared/contracts/calls'
import type { MicUser } from './mic-use'

/** Programs people talk to each other with. A browser may be in a call on any site. */
const APPS: [RegExp, CallApp][] = [
  [/^zoom(rooms)?\.exe$|^zoomvideo/, 'Zoom'], [/^(ms-)?teams(2)?\.exe$|^msteams_|^microsoftteams_/, 'Microsoft Teams'], [/^slack\.exe$|slack(desktop)?_/, 'Slack'], [/^discord(ptb|canary)?\.exe$/, 'Discord'],
  [/^(webex|ciscocollabhost|atmgr|webexmta)\.exe$/, 'Webex'], [/^whatsapp(\.root)?\.exe$|whatsappdesktop/, 'WhatsApp'], [/^telegram\.exe$|telegram/, 'Telegram'], [/^skype\.exe$|skypeapp/, 'Skype'], [/^signal\.exe$/, 'Signal'],
  [/^(g2mlauncher|gotomeeting|goto)\.exe$/, 'GoTo'], [/^ringcentral\.exe$/, 'RingCentral'],
  [/^chrome\.exe$/, 'Chrome'], [/^msedge\.exe$/, 'Edge'], [/^firefox\.exe$|^mozilla\.firefox/, 'Firefox'], [/^brave\.exe$/, 'Brave'], [/^opera(_gx)?\.exe$/, 'Opera'], [/^vivaldi\.exe$/, 'Vivaldi'], [/^arc\.exe$|^thebrowsercompany\.arc_/, 'Arc'],
]
/** The same by bundle id, in lower case. Many use the microphone from a second process of theirs, whose id only begins with that of the program. */
const MAC_APPS: [RegExp, CallApp][] = ([
  ['us.zoom', 'Zoom'], ['com.microsoft.teams', 'Microsoft Teams'], ['com.microsoft.teams2', 'Microsoft Teams'], ['com.tinyspeck.slackmacgap', 'Slack'], ['com.hnc.discord', 'Discord'], ['com.hnc.discordptb', 'Discord'], ['com.hnc.discordcanary', 'Discord'],
  ['cisco-systems.spark', 'Webex'], ['com.webex.meetingmanager', 'Webex'], ['com.cisco.webexmeetingsapp', 'Webex'], ['net.whatsapp.whatsapp', 'WhatsApp'], ['ru.keepcoder.telegram', 'Telegram'], ['org.telegram.desktop', 'Telegram'], ['com.tdesktop.telegram', 'Telegram'],
  ['com.skype.skype', 'Skype'], ['org.whispersystems.signal-desktop', 'Signal'], ['com.logmein.goto', 'GoTo'], ['com.logmein.gotomeeting', 'GoTo'], ['com.ringcentral', 'RingCentral'],
  ['com.google.chrome', 'Chrome'], ['com.microsoft.edgemac', 'Edge'], ['org.mozilla.firefox', 'Firefox'], ['org.mozilla.plugincontainer', 'Firefox'], ['com.brave.browser', 'Brave'], ['com.operasoftware.opera', 'Opera'], ['com.operasoftware.operagx', 'Opera'], ['com.vivaldi.vivaldi', 'Vivaldi'], ['company.thebrowser.browser', 'Arc'],
  // the pages of Safari are heard by a process of the system
  ['com.apple.safari', 'Safari'], ['com.apple.webkit.gpu', 'Safari'], ['com.apple.facetime', 'FaceTime'], ['com.apple.avconferenced', 'FaceTime'],
] as const).map(([id, app]) => [new RegExp(`^${id.replaceAll('.', '\\.')}(\\.|$)`), app])
export const nameOf = (app: string): CallApp | null => [...APPS, ...MAC_APPS].find(([re]) => re.test(app))?.[1] ?? null

export interface WatchTimes {
  /** a call uses the microphone for longer than this; a voice message or a test of the microphone lets go of it sooner */
  sureMs: number | ((app: CallApp) => number)
  /** a program away for this long left the call; muting or reconnecting lets go of the microphone for a while too */
  awayMs: number
  /** the same, as far as it is known now, for the next use of the microphone to be another call. Never longer than `awayMs`. */
  againMs?(app: CallApp): number
  /** a program in a call takes the microphone back: whether that is known to be for another call */
  another?(app: CallApp): boolean
}
interface Use { name: CallApp; since: number; /** when this stretch was first seen */ from: number; /** when it was first seen without the microphone */ leftAt: number | null; call: boolean }

/** Turns "who uses the microphone" into calls that begin and end. */
export class CallWatch {
  private uses = new Map<string, Use>()
  private lookedAt: number | null = null
  private missed = false
  /** `bootedAt`: a program that crashed before the computer was restarted seems to use the microphone for ever */
  constructor(private on: { began(app: string): void; ended(app: string): void }, private bootedAt: number, private times: WatchTimes, private now: () => number) {}
  /** the call goes on, as far as anyone can tell: its program may be away for a moment */
  goesOn(app: string): boolean { const u = this.uses.get(app); return !!u && (u.call || u.leftAt === null) }
  /** how long until a program that has the microphone counts as in a call; null when there is none to wait for */
  dueIn(): number | null {
    const now = this.now(), waits = [...this.uses.values()].filter((u) => !u.call && u.leftAt === null).map((u) => this.sure(u.name) - Math.max(now - u.since, now - u.from))
    return waits.length ? Math.max(0, Math.min(...waits)) : null
  }
  private sure(app: CallApp): number { const { sureMs } = this.times; return typeof sureMs === 'number' ? sureMs : sureMs(app) }
  /** any call at all goes on */
  busy(): boolean { return [...this.uses.values()].some((u) => u.call) }
  using(app: string): boolean { return this.uses.get(app)?.leftAt === null }
  /** the program let go of the microphone and stayed away for longer than a mute or a reconnection */
  left(app: string, ms = this.times.awayMs): boolean { const at = this.uses.get(app)?.leftAt ?? null; return at !== null && this.now() - at >= ms }

  /** Nobody could see who uses the microphone. The time until the next look does not count as away: the program may have been back. */
  miss(): void { this.missed = true }

  look(users: MicUser[]): void {
    const now = this.now(), using = new Map<CallApp, number>()
    if (this.missed && this.lookedAt !== null) for (const u of this.uses.values()) if (u.leftAt !== null) u.leftAt += Math.max(0, now - this.lookedAt)
    this.missed = false
    this.lookedAt = now
    for (const u of users) {
      const app = u.since >= this.bootedAt ? nameOf(u.app) : null
      if (app) using.set(app, Math.min(u.since, using.get(app) ?? Infinity))
    }
    for (const [app, since] of using) {
      let u = this.uses.get(app)
      if (!u) this.uses.set(app, u = { name: app, since, from: now, leftAt: null, call: false })
      // it let go and took it again, maybe between two looks
      if (u.since !== since || u.leftAt !== null) {
        if (u.call && this.times.another?.(app)) { u.call = false; this.on.ended(app) }
        u.since = since; u.from = now; u.leftAt = null
      }
      // the clock of the computer may have been set back since then
      if (!u.call && Math.max(now - since, now - u.from) >= this.sure(app)) { u.call = true; this.on.began(app) }
    }
    for (const [app, u] of this.uses) {
      if (using.has(u.name)) continue
      u.leftAt ??= now
      if (u.call && this.left(app, this.times.againMs?.(u.name))) { u.call = false; this.on.ended(app) }
    }
  }
}
