/** Transcripts as files: WebVTT, SubRip and "Name: what they said" text. Times are milliseconds. */
export interface Line { startMs: number; endMs: number; speaker: string | null; text: string }

const CLOCK = /(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?/
const clockMs = (s: string): number | null => {
  const m = CLOCK.exec(s)
  if (!m) return null
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number((m[4] ?? '').padEnd(3, '0'))
}
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'", lrm: '', rlm: '' }
const clean = (s: string): string => s
  .replace(/<\/?(?:c|i|b|u|v|ruby|rt|lang|font)(?:[.\s][^>]*)?>|<\d{1,2}:[\d:.]+>|\{\\[^}]*\}/gi, '')
  .replace(/&(\w+);/g, (all, name: string) => ENTITIES[name.toLowerCase()] ?? all)
  .replace(/\s+/g, ' ').trim()

/** "Ana Souza: …" names its speaker; a sentence with a colon does not. */
export function splitSpeaker(text: string): { speaker: string | null; text: string } {
  const m = /^([^:]{1,60}):\s+(?=\S)/.exec(text)
  const name = m?.[1]!.trim() ?? ''
  if (!m || !/^\p{L}[\p{L}\p{M}\p{N} .'’()_-]*$/u.test(name) || name.split(/\s+/).length > 6 || /\.\s/.test(name) && name.length > 30) return { speaker: null, text }
  return { speaker: name, text: text.slice(m[0].length) }
}

/** The cues of a WebVTT or SubRip file. */
export function parseCues(input: string): Line[] {
  const out: Line[] = []
  for (const block of input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim())
    if (/^(NOTE|STYLE|REGION)\b/.test(lines[0] ?? '')) continue
    const at = lines.findIndex((l) => l.includes('-->'))
    if (at < 0) continue
    const [from = '', to = ''] = lines[at]!.split('-->')
    const startMs = clockMs(from), endMs = clockMs(to)
    if (startMs === null || endMs === null) continue
    const body = lines.slice(at + 1).join('\n')
    // one cue can hold several voices: <v Ana>oi <v Rui>olá
    const pieces = body.split(/<v(?:\.[^\s>]*)*[ \t]+([^>]*)>/)
    const voices: [string | null, string][] = [[null, pieces[0]!]]
    for (let i = 1; i < pieces.length; i += 2) voices.push([clean(pieces[i]!) || null, pieces[i + 1] ?? ''])
    for (const [voice, raw] of voices) {
      const text = clean(raw.replace(/^\s*-\s+/, ''))
      if (!text) continue
      const named = voice ? { speaker: voice, text } : splitSpeaker(text)
      out.push({ startMs, endMs: Math.max(startMs, endMs), speaker: named.speaker, text: named.text })
    }
  }
  return out
}

/** A transcript pasted into a spreadsheet cell: one line per turn, with times and names when it has them. */
export function parseTranscriptText(input: string): Line[] {
  if (input.includes('-->')) return parseCues(input)
  const rows: { at: number | null; speaker: string | null; text: string }[] = []
  for (const raw of input.split('\n')) {
    let line = raw.trim()
    if (!line) continue
    let at: number | null = null
    const lead = /^[[(]?((?:\d{1,3}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?)[\])]?\s*[-\u2013|]?\s*/.exec(line)
    if (lead) { at = clockMs(lead[1]!); line = line.slice(lead[0].length) }
    // "Ana (00:12): …"
    const inName = /^([^:([]{1,60}?)\s*[[(]((?:\d{1,3}:)?\d{1,2}:\d{2})[\])]\s*:?\s*/.exec(line)
    if (inName && at === null) { at = clockMs(inName[2]!); line = `${inName[1]!}: ${line.slice(inName[0].length)}` }
    const named = splitSpeaker(line)
    if (named.text) rows.push({ at, speaker: named.speaker, text: named.text })
  }
  if (!rows.some((r) => r.at !== null)) return rows.map((r, i) => ({ startMs: i, endMs: i, speaker: r.speaker, text: r.text }))
  let last = 0
  const starts = rows.map((r) => (last = r.at ?? last))
  return rows.map((r, i) => ({ startMs: starts[i]!, endMs: Math.max(starts[i]!, starts[i + 1] ?? starts[i]!), speaker: r.speaker, text: r.text }))
}

/** Lines without real times (from a plain transcript) are numbered 0, 1, 2… milliseconds. */
export const isTimed = (lines: Pick<Line, 'startMs' | 'endMs'>[]): boolean => lines.some((l) => l.startMs >= 1000 || l.endMs >= 1000)

export function clock(ms: number, millis = ''): string {
  const s = Math.floor(ms / 1000)
  const two = (n: number): string => String(n).padStart(2, '0')
  const base = `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`
  return millis ? `${base}${millis}${String(Math.floor(ms % 1000)).padStart(3, '0')}` : base
}

/** Every cue needs to end after it starts, which a plain transcript cannot promise. */
function cueTimes(lines: Line[]): [number, number][] {
  return lines.map((l, i) => {
    const next = lines[i + 1]?.startMs
    return [l.startMs, l.endMs > l.startMs ? l.endMs : next !== undefined && next > l.startMs ? next : l.startMs + 1000]
  })
}
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim()
export function toVtt(lines: Line[]): string {
  const esc = (s: string): string => oneLine(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const times = cueTimes(lines)
  return `WEBVTT\n\n${lines.map((l, i) => `${clock(times[i]![0], '.')} --> ${clock(times[i]![1], '.')}\n${l.speaker ? `<v ${esc(l.speaker)}>` : ''}${esc(l.text)}\n`).join('\n')}`
}
export function toSrt(lines: Line[]): string {
  const times = cueTimes(lines)
  return lines.map((l, i) => `${i + 1}\n${clock(times[i]![0], ',')} --> ${clock(times[i]![1], ',')}\n${l.speaker ? `${oneLine(l.speaker)}: ` : ''}${oneLine(l.text)}\n`).join('\n')
}
