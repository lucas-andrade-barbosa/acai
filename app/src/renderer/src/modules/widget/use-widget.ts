import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { widgetContract, type WidgetView } from '@shared/contracts/widget'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'

export const widget = client(widgetContract)

export interface Levels { mic: number; system: number; elapsedMs: number }
export const quiet: Levels = { mic: 0, system: 0, elapsedMs: 0 }

/**
 * The recording feature sends the levels and the recorded time to every window. Listened to by name, so the bar
 * works (with a still meter) where that feature is missing.
 */
function useLevels(noteId: string | null): Levels {
  const [levels, setLevels] = useState(quiet)
  useEffect(() => {
    setLevels(quiet)
    void window.acai.invoke('recording.state', undefined).then((r) => {
      const state = r as { ok: boolean; value?: { elapsedMs?: number } }
      if (state.ok) setLevels((l) => ({ ...l, elapsedMs: state.value?.elapsedMs ?? l.elapsedMs }))
    })
    return window.acai.on('recording:levels', (l) => setLevels(l as Levels))
  }, [noteId])
  return levels
}

/** What the bar and the panel share: how the recording is, its buttons, and the line for a quick note. */
export function useWidget() {
  const { t } = useT()
  const [view, setView] = useState<WidgetView | null>(null)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [saved, setSaved] = useState(false)
  const levels = useLevels(view?.noteId ?? null)
  const load = useCallback(() => void widget.view().then(setView), [])
  // before anything is drawn: around the rounded corners, what is behind the window is seen
  useLayoutEffect(() => { document.body.style.background = 'transparent' }, [])
  useEffect(load, [load])
  useEvent(widgetContract, 'changed', setView)
  // main decides, since the shortcut opens the line too
  const writing = !!view?.writing, locked = !!view?.locked
  const draft = useRef('')
  draft.current = view?.draft ?? ''
  // while the app is locked the line is empty here; main keeps what was typed, and it is back when the app is unlocked
  useLayoutEffect(() => { setText(writing && !locked ? draft.current : '') }, [writing, locked])
  useEffect(() => {
    if (!error) return
    const timer = setTimeout(() => setError(''), 5000)
    return () => clearTimeout(timer)
  }, [error])
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(false), 1500)
    return () => clearTimeout(timer)
  }, [saved])

  const type = (next: string) => { setText(next); void widget.draft({ text: next, atMs: levels.elapsedMs }) }
  const write = (on: boolean) => { if (!on && !locked) type(''); void widget.typing({ on }) }
  // the bar has no place for the app's notices, so what failed is said over its buttons
  const fail = (e: unknown) => {
    const key = `error.${(e as { code?: string }).code}`
    setError(t(key) === key ? t('widget.failed') : t(key))
  }
  const keep = () => {
    if (!text.trim()) return write(false)
    widget.note({ text, atMs: levels.elapsedMs }).then(() => setSaved(true), fail)
  }
  const run = (what: () => Promise<void>) => () => void what().catch(fail)
  return { view, levels, error, text, saved, writing, locked, type, write, keep, run }
}
export type Widget = ReturnType<typeof useWidget>
