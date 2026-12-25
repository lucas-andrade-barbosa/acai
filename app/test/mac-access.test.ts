import { describe, expect, it } from 'vitest'
import { allowsOneByOne, hearsComputer, macVersion, paneLink, type HelperRun } from '@main/lib/mac-access'
import { macMicUsers } from '@main/modules/calls/mac-use'
import { CallWatch, nameOf } from '@main/modules/calls/watch'

describe('the version of macOS', () => {
  it('is nothing on other systems', () => {
    expect(macVersion('win32', '10.0.26100')).toBeNull()
    expect([hearsComputer(null), allowsOneByOne(null)]).toEqual([false, false])
  })
  it('decides what can be heard and how typing is allowed', () => {
    const of = (v: string) => { const n = macVersion('darwin', v); return [hearsComputer(n), allowsOneByOne(n)] }
    expect(['13.7.1', '14.1', '14.2', '15.0', '26.4', '27.2', '27.3.1', '28.0'].map(of)).toEqual([[false, false], [false, false], [true, false], [true, false], [true, false], [true, false], [true, true], [true, true]])
  })
  it('leads to the page of the system settings that is meant', () => {
    expect(paneLink('microphone', [14, 2])).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
    expect([paneLink('sound', [15, 0]), paneLink('sound', [27, 3])].map((l) => l.split('?')[1])).toEqual(['Privacy_ScreenCapture', 'Privacy_AudioCapture'])
    expect([paneLink('control', [27, 3]), paneLink('automation', [15, 0])].map((l) => l.split('?')[1])).toEqual(['Privacy_Accessibility', 'Privacy_Automation'])
  })
})

describe('who uses the microphone on a Mac', () => {
  const answers = (list: { code: number | string | null; out: string }[]): HelperRun => async () => list.shift()!
  it('counts from when a program was first seen, and anew when it comes back', async () => {
    let now = 1000
    const on = 'com.google.Chrome.helper\ncom.example.Editor\ncom.google.Chrome.helper\n'
    const users = macMicUsers(answers([{ code: 0, out: on }, { code: 0, out: on }, { code: 0, out: '' }, { code: 0, out: on }]), (app) => nameOf(app) !== null, () => now)
    expect(await users()).toEqual({ users: [{ app: 'com.google.chrome.helper', since: 1000 }], whole: true })
    now = 4000
    expect((await users()).users[0]!.since).toBe(1000)
    expect((await users()).users).toEqual([])
    expect((await users()).users[0]!.since).toBe(4000)
  })
  it('fails with a code when the program is missing, is slow or macOS does not say', async () => {
    for (const [code, expected] of [['ENOENT', 'mic_list_failed'], ['timeout', 'mic_list_timeout'], [3, 'mic_list_unreadable']] as const) await expect(macMicUsers(answers([{ code, out: '' }]))()).rejects.toMatchObject({ code: expected })
  })
  it('knows the programs by their ids, whichever of their processes listens', () => {
    const names = (ids: string[]) => ids.map((id) => nameOf(id.toLowerCase()))
    expect(names(['us.zoom.xos', 'com.microsoft.teams2', 'com.microsoft.teams2.modulehost', 'com.tinyspeck.slackmacgap.helper', 'com.hnc.Discord', 'Cisco-Systems.Spark', 'net.whatsapp.WhatsApp', 'ru.keepcoder.Telegram', 'org.whispersystems.signal-desktop.helper'])).toEqual(['Zoom', 'Microsoft Teams', 'Microsoft Teams', 'Slack', 'Discord', 'Webex', 'WhatsApp', 'Telegram', 'Signal'])
    expect(names(['com.google.Chrome.helper', 'com.microsoft.edgemac.helper', 'org.mozilla.firefox', 'com.brave.Browser.helper', 'com.operasoftware.Opera', 'company.thebrowser.Browser.helper', 'com.apple.WebKit.GPU', 'com.apple.avconferenced'])).toEqual(['Chrome', 'Edge', 'Firefox', 'Brave', 'Opera', 'Arc', 'Safari', 'FaceTime'])
    expect(names(['com.apple.CoreSpeech', 'com.apple.VoiceMemos', 'com.google.chromeremotedesktop', 'com.apple.Safarish', 'com.github.Electron', 'us.zoomer'])).toEqual([null, null, null, null, null, null])
  })
  it('makes a call of it that begins and ends', async () => {
    let now = 100_000, out = 'us.zoom.xos\n'
    const events: string[] = []
    const users = macMicUsers(async () => ({ code: 0, out }), undefined, () => now)
    const watch = new CallWatch({ began: (a) => events.push(`+${a}`), ended: (a) => events.push(`-${a}`) }, 0, { sureMs: 4000, awayMs: 60_000 }, () => now)
    for (let i = 0; i < 3; i++) { watch.look((await users()).users); now += 3000 }
    out = ''
    for (let i = 0; i < 22; i++) { watch.look((await users()).users); now += 3000 }
    expect(events).toEqual(['+Zoom', '-Zoom'])
  })
})
