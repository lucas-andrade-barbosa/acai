import { useCallback, useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { appContract } from '@shared/contracts/app'
import { captureContract } from '@shared/contracts/capture'
import { recordingContract, type Levels, type RecordingSnapshot } from '@shared/contracts/recording'
import type { Segment } from '@shared/types'
import { transcriptText } from '@shared/transcript'
import { client, subscribe, useEvent } from '../../core/api'
import { t } from '../../core/i18n'
import { isMac } from '../../core/platform'
import { go } from '../../core/router'
import { getSetting } from '../../core/settings'
import { confirm, toast, toastError } from '../../ui'

export const recording = client(recordingContract)
const idle: RecordingSnapshot = { state: 'idle', noteId: null, startedAt: null, elapsedMs: 0, problem: null, keeping: null, interrupted: [], writing: [] }
/** What is being recorded right now, the same everywhere in the window. */
export const useRecording = create<RecordingSnapshot & { levels: Levels; /** the note whose people should still be told that they are recorded */ tell: string | null }>(() => ({ ...idle, tell: null, levels: { mic: 0, system: 0, elapsedMs: 0 } }))

/** What is wrong, in words; a code nobody wrote a text for still says something useful. */
export function problemText(code: string): string {
  const key = `rec.problem.${code}`, text = t(key)
  return text === key ? t('rec.problem.other') : text
}

const capture = client(captureContract)
/** What opens the page of macOS where the person can put a problem right, or null when it is not about a permission. */
export function settingsFor(code: string): (() => void) | null {
  if (!isMac()) return null
  if (code === 'mic_denied') return () => { capture.openPrivacySettings().catch(toastError) }
  return code === 'system_denied' || code === 'system_silent' ? () => { capture.openSoundSettings().catch(toastError) } : null
}

/** Nothing is wrong, the words only come later. */
export const isWait = (code: string): boolean => code === 'speech_coming'

let told: string | null = null, toldSound = false
/** Once for each recording, not again after a pause; and once more when the sound itself begins to be kept, which people have to know. */
function reminder(s: RecordingSnapshot): { tell?: string | null } {
  if (s.state === 'idle') { told = null; toldSound = false; return { tell: null } }
  if (s.state !== 'recording' || (told === s.noteId && (toldSound || !s.keeping))) return {}
  told = s.noteId
  toldSound ||= !!s.keeping
  return { tell: getSetting<boolean>('recording.remind') ? s.noteId : null }
}

/** Mounted once: keeps the store in step with the main process. */
export function useRecordingEvents(): void {
  useEffect(() => {
    const off = [
      subscribe(recordingContract, 'changed', (s) => useRecording.setState({ ...s, ...reminder(s), ...(s.state === 'recording' ? {} : { levels: { mic: 0, system: 0, elapsedMs: s.elapsedMs } }) })),
      subscribe(recordingContract, 'levels', (levels) => useRecording.setState({ levels, elapsedMs: levels.elapsedMs })),
    ]
    off.push(subscribe(recordingContract, 'wordsLost', () => toast(t('rec.wordsLost'), { tone: 'error' })))
    off.push(subscribe(recordingContract, 'soundNotKept', ({ full }) => toast(t(full ? 'sound.full' : 'sound.notKept'), { tone: 'error', ms: 30_000 })))
    off.push(subscribe(recordingContract, 'soundEnded', ({ code }) => {
      const why = t(`error.${code}`)
      toast(`${t('rec.soundEnded')} ${why === `error.${code}` ? '' : why}`.trim(), { tone: 'error', ms: 30_000 })
    }))
    recording.state().then((s) => useRecording.setState(s), toastError)
    return () => { for (const f of off) f() }
  }, [])
}

/** Starts recording a note. When another note is being recorded, asks before stopping it. */
export async function startRecording(noteId: string): Promise<void> {
  try {
    const now = await recording.state()
    if (now.noteId && now.noteId !== noteId) {
      if (!(await confirm({ title: t('rec.busy.title'), body: t('rec.busy.body'), confirm: t('rec.busy.confirm') }))) return
      await recording.stop()
    }
    const started = await recording.start({ noteId })
    if (started.noteId !== noteId) go(`/note/${started.noteId}`)
  } catch (e) { startFailed(e) }
}
/** Says why nothing is being recorded, and leads to where that can be changed. */
export function startFailed(e: unknown): void {
  const code = (e as { code?: string }).code ?? ''
  // nobody to write it down yet: lead to where that is chosen
  if (code.startsWith('speech_')) toast(t(`error.${code}`), { tone: 'error', action: { label: t('speech.setup'), run: () => go('/settings/speech') } })
  // lead to where it is turned on
  else if (code === 'capture_off') toast(t('error.capture_off'), { tone: 'error', action: { label: t('audio.setup'), run: () => go('/settings/audio') } })
  // macOS has to be told, or asked again
  else if (isMac() && (code === 'mic_denied' || code === 'mic_asking')) {
    const open = settingsFor(code)
    toast(problemText(code), { tone: 'error', ms: 30_000, ...(open ? { action: { label: t('audio.mac.open'), run: open } } : {}) })
  } else toastError(e)
}
export const order = (what: 'pause' | 'resume' | 'stop'): void => { recording[what]().catch(toastError) }

interface Known { lines: Map<string, Segment>; gone: Set<string>; loaded: boolean; frame: number }
/** The lines of a note, kept current while it is recorded. News is gathered and shown at most once per frame. */
export function useTranscript(noteId: string): { lines: Segment[]; loading: boolean } {
  const [state, set] = useState<{ noteId: string; lines: Segment[]; loading: boolean }>({ noteId, lines: [], loading: true })
  const all = useRef<Known>({ lines: new Map(), gone: new Set(), loaded: false, frame: 0 })
  const show = useCallback(() => {
    const now = all.current
    if (!now.loaded || now.frame) return
    now.frame = requestAnimationFrame(() => { now.frame = 0; if (all.current === now) set({ noteId, lines: [...now.lines.values()], loading: false }) })
  }, [noteId])
  const load = useCallback(() => {
    cancelAnimationFrame(all.current.frame)
    const fresh: Known = all.current = { lines: new Map(), gone: new Set(), loaded: false, frame: 0 }
    recording.transcript({ noteId }).then((saved) => {
      if (all.current !== fresh) return
      // what arrived while the list was loading is newer than the list
      const news = fresh.lines
      fresh.lines = new Map(saved.map((l) => [l.id, l]))
      for (const [id, l] of news) fresh.lines.set(id, l)
      for (const id of fresh.gone) fresh.lines.delete(id)
      fresh.loaded = true
      set({ noteId, lines: [...fresh.lines.values()], loading: false })
    }, toastError)
  }, [noteId])
  useEffect(() => { load(); return () => cancelAnimationFrame(all.current.frame) }, [load])
  useEvent(recordingContract, 'line', (l) => { if (l.noteId === noteId) { all.current.lines.set(l.id, l); all.current.gone.delete(l.id); show() } })
  useEvent(recordingContract, 'linesRemoved', (e) => {
    if (e.noteId !== noteId) return
    for (const id of e.ids) { all.current.lines.delete(id); all.current.gone.add(id) }
    show()
  })
  useEvent(recordingContract, 'linesRestored', (e) => { if (e.noteId === noteId) load() })
  return state.noteId === noteId ? state : { lines: [], loading: true }
}

/** Whether the voices of this note can still be heard, also in what is being recorded now. */
async function hasSound(noteId: string): Promise<boolean> {
  const now = await recording.state()
  return (now.noteId === noteId && !!now.keeping) || (await recording.sound({ noteId })).length > 0
}
/** Deleted words are still said in the sound, so whoever deletes them hears about that and can delete the sound with them. */
async function askSound(noteId: string, title: string, body?: string): Promise<{ yes: boolean; sound: boolean }> {
  const heard = await hasSound(noteId)
  if (!heard && !body) return { yes: true, sound: false }
  let sound = false
  const yes = await confirm({ title, body: [body, heard ? t('sound.still') : ''].filter(Boolean).join(' '), confirm: t('common.delete'), danger: true, ...(heard ? { also: { label: t('sound.also'), set: (on: boolean) => { sound = on } } } : {}) })
  return { yes, sound: yes && sound }
}
async function takeOut(noteId: string, sound: boolean, ids?: string[]): Promise<void> {
  try {
    if (sound) await recording.removeSound({ noteId })
    const { removed, undo } = await recording.removeLines({ noteId, ...(ids ? { ids } : {}) })
    if (removed) toast(t('transcript.deleted', { n: removed }), { action: { label: t('common.undo'), run: () => { recording.undoRemove({ undo }).catch(toastError) } }, ms: 10_000 })
  } catch (e) { toastError(e) }
}
/** False when the person thought better of it. */
export async function removeLines(noteId: string, ids: string[]): Promise<boolean> {
  try {
    const { yes, sound } = await askSound(noteId, t('transcript.delete.title', { n: ids.length }))
    if (yes) await takeOut(noteId, sound, ids)
    return yes
  } catch (e) { toastError(e); return false }
}
export async function removeAll(noteId: string): Promise<void> {
  try {
    const { yes, sound } = await askSound(noteId, t('transcript.deleteAll.title'), t('transcript.deleteAll.body'))
    if (yes) await takeOut(noteId, sound)
  } catch (e) { toastError(e) }
}
export async function removeSound(noteId: string): Promise<void> {
  try {
    const now = await recording.state(), running = now.noteId === noteId && !!now.keeping
    if (await confirm({ title: t('sound.delete.title'), body: t(running ? 'sound.delete.running' : 'sound.delete.body'), confirm: t('common.delete'), danger: true })) await recording.removeSound({ noteId })
  } catch (e) { toastError(e) }
}
/** Turned off in the middle of a recording: nothing more is kept, and the person says what happens to what was kept so far. */
export async function keepSound(on: boolean, set: (on: boolean) => void): Promise<void> {
  const { keeping, noteId } = useRecording.getState()
  set(on)
  if (on || !keeping || !noteId) return
  try {
    if (await confirm({ title: t('sound.off.title'), body: t('sound.off.body'), confirm: t('sound.off.delete'), cancel: t('sound.off.keep'), danger: true })) await recording.removeSound({ noteId, ids: [keeping] })
  } catch (e) { toastError(e) }
}
/** Brings back what was hidden for repeating the other side: these lines, or all. */
export const showHidden = (noteId: string, ids?: string[]): void => { recording.showHidden({ noteId, ...(ids ? { ids } : {}) }).catch(toastError) }
const app = client(appContract)
export async function copyText(text: string): Promise<void> { try { await app.copy({ text }); toast(t('common.copied')) } catch (e) { toastError(e) } }
export async function copyLines(lines: Segment[]): Promise<void> {
  try { await app.copy({ text: transcriptText(lines, { me: t('common.me'), them: t('transcript.them') }) }); toast(t('common.copied')) } catch (e) { toastError(e) }
}
