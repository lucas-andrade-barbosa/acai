import { describe, expect, it } from 'vitest'
import { appOfStream, linuxMicUsers, parsePactlJson, parsePactlText, parsePwDump, type Run } from '@main/modules/calls/mic-use-linux'
import { nameOf } from '@main/modules/calls/watch'

// cut from what PipeWire 1.0 and PulseAudio 16 answered about an invented sound card, with copies of `pacat` under other names
const PW_DUMP = JSON.stringify([
  {"id":44,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Audio/Sink","client.id":43,"object.serial":45}}},
  {"id":45,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Audio/Sink","client.id":38,"object.serial":52}}},
  {"id":51,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Audio/Source","client.id":50,"object.serial":59}}},
  {"id":52,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","stream.capture.sink":true,"client.id":50,"object.serial":60}}},
  {"id":58,"type":"PipeWire:Interface:Link","info":{"output-node-id":45,"input-node-id":52}},
  {"id":60,"type":"PipeWire:Interface:Client","info":{"props":{"application.name":"Chromium input","application.process.binary":"teams-for-linux","application.process.id":39,"object.serial":71,"pipewire.sec.label":"crun (unconfined)"}}},
  {"id":61,"type":"PipeWire:Interface:Client","info":{"props":{"application.name":"Firefox","application.process.binary":"firefox","application.process.id":38,"object.serial":72,"pipewire.sec.label":"crun (unconfined)"}}},
  {"id":62,"type":"PipeWire:Interface:Client","info":{"props":{"application.name":"ZOOM VoiceEngine","application.process.binary":"zoom","application.process.id":37,"object.serial":73,"pipewire.sec.label":"crun (unconfined)"}}},
  {"id":65,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"pw-record","client.id":63,"object.serial":76}}},
  {"id":66,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"Chromium input","application.process.binary":"teams-for-linux","application.process.id":39,"client.id":60,"object.serial":77}}},
  {"id":67,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"pw-record","stream.capture.sink":true,"client.id":64,"object.serial":78}}},
  {"id":69,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"ZOOM VoiceEngine","application.process.binary":"zoom","application.process.id":37,"client.id":62,"object.serial":80}}},
  {"id":70,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"Firefox","application.process.binary":"firefox","application.process.id":38,"client.id":61,"object.serial":81}}},
  {"id":80,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.name":"Meter","application.process.binary":"obs-meter","application.process.id":40,"stream.capture.sink":true,"client.id":68,"object.serial":91}}},
  {"id":93,"type":"PipeWire:Interface:Link","info":{"output-node-id":51,"input-node-id":65}},
  {"id":95,"type":"PipeWire:Interface:Node","info":{"state":"suspended","props":{"media.class":"Stream/Input/Audio","application.name":"Skype","application.process.binary":"python3.12","application.process.id":41,"client.id":75,"object.serial":106}}},
  {"id":96,"type":"PipeWire:Interface:Link","info":{"output-node-id":51,"input-node-id":66}},
  {"id":98,"type":"PipeWire:Interface:Link","info":{"output-node-id":51,"input-node-id":69}},
  {"id":100,"type":"PipeWire:Interface:Link","info":{"output-node-id":51,"input-node-id":70}},
  {"id":102,"type":"PipeWire:Interface:Link","info":{"output-node-id":44,"input-node-id":67}},
  {"id":112,"type":"PipeWire:Interface:Link","info":{"output-node-id":44,"input-node-id":80}},
  {"id":114,"type":"PipeWire:Interface:Link","info":{"output-node-id":51,"input-node-id":95}},
])

const PULSE_OUTPUTS = JSON.stringify([
  {"index":0,"source":2,"corked":false,"properties":{}},
  {"index":1,"source":3,"corked":false,"properties":{"application.name":"Firefox","application.process.id":"32","application.process.binary":"firefox"}},
  {"index":2,"source":1,"corked":false,"properties":{"application.name":"Meter","application.process.id":"34","application.process.binary":"obs-meter"}},
  {"index":3,"source":3,"corked":false,"properties":{"application.name":"Chromium input","application.process.id":"33","application.process.binary":"teams-for-linux"}},
  {"index":4,"source":3,"corked":false,"properties":{"application.name":"ZOOM VoiceEngine","application.process.id":"31","application.process.binary":"zoom"}},
  {"index":5,"source":3,"corked":true,"properties":{"application.name":"Skype","application.process.id":"35","application.process.binary":"python3.12"}},
])
const PULSE_SOURCES = JSON.stringify([
  {"index":1,"name":"speakers.monitor","monitor_of_sink":null,"properties":{"device.class":"monitor"}},
  {"index":2,"name":"hidden.monitor","monitor_of_sink":null,"properties":{"device.class":"monitor"}},
  {"index":3,"name":"fakemic","monitor_of_sink":null,"properties":{"device.class":"filter"}},
])

const OUTPUTS_TEXT = "Source Output #1\n\tDriver: protocol-native.c\n\tClient: 6\n\tSource: 3\n\tCorked: no\n\tMute: no\n\tSource Latency: 0 usec\n\tProperties:\n\t\tapplication.name = \"Firefox\"\n\t\tapplication.process.id = \"32\"\n\t\tapplication.process.binary = \"firefox\"\n\nSource Output #2\n\tDriver: protocol-native.c\n\tClient: 5\n\tSource: 1\n\tCorked: no\n\tMute: no\n\tSource Latency: 0 usec\n\tProperties:\n\t\tapplication.name = \"Meter\"\n\t\tapplication.process.id = \"34\"\n\t\tapplication.process.binary = \"obs-meter\"\n\nSource Output #5\n\tDriver: protocol-native.c\n\tClient: 9\n\tSource: 3\n\tCorked: yes\n\tMute: no\n\tSource Latency: 0 usec\n\tProperties:\n\t\tapplication.name = \"Skype\"\n\t\tapplication.process.id = \"35\"\n\t\tapplication.process.binary = \"python3.12\"\n"
const SOURCES_TEXT = "Source #1\n\tName: speakers.monitor\n\tDriver: module-null-sink.c\n\tMute: no\n\tMonitor of Sink: speakers\n\tProperties:\n\t\tdevice.class = \"monitor\"\n\nSource #3\n\tName: fakemic\n\tDriver: module-remap-source.c\n\tMute: no\n\tMonitor of Sink: n/a\n\tProperties:\n\t\tdevice.class = \"filter\"\n"

const ok = (out: string) => ({ code: null, out })
const missing = { code: 'ENOENT', out: '' }
/** answers by the command line; anything not listed is not installed */
const computer = (answers: Record<string, { code: number | string | null; out: string }>, asked: string[] = []): Run => async (command, args) => {
  const line = [command, ...args].join(' ')
  asked.push(line)
  return answers[line] ?? missing
}
const PULSE = { 'pactl -f json list source-outputs': ok(PULSE_OUTPUTS), 'pactl -f json list sources': ok(PULSE_SOURCES) }
const apps = async (run: Run): Promise<string[]> => (await linuxMicUsers(run)()).users.map((u) => u.app).sort()

describe('who records, according to PipeWire', () => {
  it('counts who records from a microphone, and neither a monitor nor a paused stream', () => {
    expect(parsePwDump(PW_DUMP)!.map((s) => s.app).sort()).toEqual(['firefox.exe', 'teams.exe', 'zoom.exe'])
  })
  it('counts several streams of one program once', async () => {
    const all = JSON.parse(PW_DUMP) as { id: number; info: { props: object } }[]
    const zoom = all.find((o) => o.id === 69)!
    const twice = [...all, { ...zoom, id: 200, info: { ...zoom.info, props: { ...zoom.info.props, 'object.serial': 300 } } }, { id: 201, type: 'PipeWire:Interface:Link', info: { 'output-node-id': 51, 'input-node-id': 200 } }]
    expect(await apps(computer({ 'pw-dump': ok(JSON.stringify(twice)) }))).toEqual(['firefox.exe', 'teams.exe', 'zoom.exe'])
  })
  it('knows nothing when PipeWire has no sound device, as when it only shares the screen', () => {
    expect(parsePwDump('[{"id":0,"type":"PipeWire:Interface:Core"},{"id":9,"type":"PipeWire:Interface:Node","info":{"props":{"media.class":"Video/Source"}}}]')).toBeNull()
  })
})

describe('who records, according to PulseAudio', () => {
  it('reads both forms of pactl', () => {
    expect(parsePactlJson(PULSE_OUTPUTS).map((e) => [e.index, e.source, e.corked])).toEqual([[0, 2, false], [1, 3, false], [2, 1, false], [3, 3, false], [4, 3, false], [5, 3, true]])
    expect(parsePactlJson(PULSE_SOURCES).map((e) => e.monitor)).toEqual([true, true, false])
    expect(parsePactlText(OUTPUTS_TEXT).map((e) => [e.index, e.source, e.corked, e.properties['application.process.binary']])).toEqual([[1, 3, false, 'firefox'], [2, 1, false, 'obs-meter'], [5, 3, true, 'python3.12']])
    expect(parsePactlText(SOURCES_TEXT).map((e) => [e.index, !!e.monitor])).toEqual([[1, true], [3, false]])
    expect(parsePactlText('')).toEqual([])
    expect(() => parsePactlText('Falha na conexão')).toThrow()
  })
  it('is asked when pw-dump is not there, or knows of no sound device', async () => {
    expect(await apps(computer(PULSE))).toEqual(['firefox.exe', 'teams.exe', 'zoom.exe'])
    expect(await apps(computer({ ...PULSE, 'pw-dump': ok('[]') }))).toEqual(['firefox.exe', 'teams.exe', 'zoom.exe'])
  })
  it('is asked in plain text when it has no JSON', async () => {
    const old = { code: 1, out: '' }
    expect(await apps(computer({ 'pactl -f json list source-outputs': old, 'pactl -f json list sources': old, 'pactl list source-outputs': ok(OUTPUTS_TEXT), 'pactl list sources': ok(SOURCES_TEXT) }))).toEqual(['firefox.exe'])
  })
  it('leaves a program on a monitor out, and does not ask for the sources when nobody that matters records', async () => {
    const asked: string[] = []
    const onMonitor = JSON.stringify([{ index: 7, source: 1, corked: false, properties: { 'application.process.binary': 'zoom' } }])
    expect(await apps(computer({ ...PULSE, 'pactl -f json list source-outputs': ok(onMonitor) }))).toEqual([])
    expect(await linuxMicUsers(computer(PULSE, asked))(() => false)).toEqual({ users: [], whole: true })
    expect(asked).toEqual(['pw-dump', 'pactl -f json list source-outputs'])
  })
})

describe('when nothing answers', () => {
  it('says so, and never that nobody records', async () => {
    const cases: [Run, string][] = [
      [computer({}), 'mic_list_failed'],
      [computer({ 'pw-dump': { code: 1, out: '' } }), 'mic_list_unreadable'],
      [computer({ 'pw-dump': ok('not json') }), 'mic_list_unreadable'],
      [computer({ 'pw-dump': ok('[]') }), 'mic_list_unreadable'],
      [computer({ 'pw-dump': { code: 'timeout', out: '' } }), 'mic_list_timeout'],
      [computer({ 'pactl -f json list source-outputs': { code: 'timeout', out: '' } }), 'mic_list_timeout'],
      [computer({ ...PULSE, 'pactl -f json list sources': { code: 1, out: '' }, 'pactl list sources': { code: 1, out: '' } }), 'mic_list_unreadable'],
    ]
    for (const [run, code] of cases) await expect(linuxMicUsers(run)()).rejects.toMatchObject({ code })
  })
})

describe('since when', () => {
  const stream = (serial: number, program = 'zoom') => ({ index: serial, source: 3, corked: false, properties: { 'application.process.binary': program, 'object.serial': String(serial) } })
  it('keeps the time a program was first seen, and forgets it once it stops', async () => {
    let now = 1000, out: object[] | null = [stream(1)]
    const look = linuxMicUsers(async (command, args) => command === 'pactl' && out ? ok(args.includes('sources') ? PULSE_SOURCES : JSON.stringify(out)) : missing, () => now)
    const since = async (): Promise<number | undefined> => { now += 3000; return (await look()).users[0]?.since }
    expect(await since()).toBe(4000)
    expect(await since()).toBe(4000)
    out = [stream(1), stream(2)]
    expect(await since()).toBe(4000)
    out = [stream(2)]
    expect(await since()).toBe(4000)
    // a look that failed forgets nothing
    out = null
    await expect(since()).rejects.toThrow()
    out = [stream(2)]
    expect(await since()).toBe(4000)
    // it let go and took it again between two looks
    out = [stream(3)]
    expect(await since()).toBe(22000)
    out = []
    expect(await since()).toBeUndefined()
    out = [stream(3)]
    expect(await since()).toBe(28000)
  })
})

describe('which program it is', () => {
  const binary = (name: string, title = '') => appOfStream({ 'application.process.binary': name, 'application.name': title })
  it('is told by the sandbox, the file or the name, in that order', () => {
    const known: [string | null, string][] = [
      [binary('zoom', 'ZOOM VoiceEngine'), 'Zoom'], [binary('teams-for-linux', 'Chromium input'), 'Microsoft Teams'], [binary('slack'), 'Slack'], [binary('Discord', 'WEBRTC VoiceEngine'), 'Discord'],
      [binary('CiscoCollabHost'), 'Webex'], [binary('telegram-desktop'), 'Telegram'], [binary('signal-desktop'), 'Signal'], [binary('skypeforlinux'), 'Skype'],
      [binary('chrome', 'Google Chrome input'), 'Chrome'], [binary('chromium-browser'), 'Chrome'], [binary('msedge'), 'Edge'], [binary('firefox-esr'), 'Firefox'], [binary('firefox (deleted)'), 'Firefox'],
      [binary('brave', 'Chromium input'), 'Brave'], [binary('opera'), 'Opera'], [binary('vivaldi-bin'), 'Vivaldi'], [binary('', 'Chromium input'), 'Chrome'], [binary('wine64-preloader', 'Zoom'), 'Zoom'],
      [appOfStream({ 'application.process.binary': 'electron', 'pipewire.access.portal.app_id': 'com.discordapp.Discord' }), 'Discord'],
      [appOfStream({ 'application.process.binary': 'chrome', 'pipewire.access.portal.app_id': 'com.microsoft.Edge' }), 'Edge'],
      [appOfStream({ 'application.process.binary': 'electron', 'pipewire.sec.label': 'snap.signal-desktop.signal-desktop (enforce)' }), 'Signal'],
    ]
    for (const [app, name] of known) expect(nameOf(app ?? '')).toBe(name)
  })
  it('leaves every other program out, this app and volume meters among them', () => {
    for (const name of ['acai', 'electron', 'obs', 'pavucontrol', 'gnome-control-center', 'code', 'pw-record']) expect(binary(name, 'Chromium input')).toBeNull()
    expect(appOfStream({})).toBeNull()
  })
})
