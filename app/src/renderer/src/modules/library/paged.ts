import { useCallback, useEffect, useRef, useState } from 'react'
import { notesContract } from '@shared/contracts/notes'
import type { NoteSummary } from '@shared/types'
import { client, subscribe } from '../../core/api'

const notes = client(notesContract)
export interface NoteFilter { folderId?: string; tagId?: string; personId?: string; companyId?: string; trashed?: boolean }
interface Loaded { rows: NoteSummary[]; done: boolean }
const PAGE = 60, MOST = 200
/** what each list showed last, so going back to it is instant and lands on the same place */
const kept = new Map<string, Loaded & { scroll: number }>()
export const keepScroll = (key: string, scroll: number): void => { const k = kept.get(key); if (k) k.scroll = scroll }
export const keptScroll = (key: string): number => kept.get(key)?.scroll ?? 0

async function read(filter: NoteFilter, count: number, after?: NoteSummary): Promise<Loaded> {
  const rows: NoteSummary[] = []
  let last = after
  for (;;) {
    const limit = Math.min(MOST, count - rows.length)
    const page = await notes.list({ ...filter, limit, ...(last ? { before: last.createdAt, beforeId: last.id } : {}) })
    rows.push(...page)
    last = page.at(-1)
    if (page.length < limit) return { rows, done: true }
    if (rows.length >= count) return { rows, done: false }
  }
}

/** Calls `reload` shortly after anything that can change which notes a list holds, until the function returned is called. */
export function followNotes(reload: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  // notes being written change many times a second
  const soon = () => { timer ??= setTimeout(() => { timer = undefined; reload() }, 120) }
  // a folder deleted or moved changes what its parents list, though no note changed
  const off = [subscribe(notesContract, 'changed', soon), subscribe(notesContract, 'foldersChanged', soon)]
  return () => { clearTimeout(timer); off.forEach((f) => f()) }
}

/** A list of notes that grows as it is scrolled and follows changes made anywhere in the app. */
export function usePagedNotes(filter: NoteFilter): { key: string; rows: NoteSummary[] | null; done: boolean; error: Error | null; more: () => void } {
  const key = JSON.stringify(filter)
  const [state, setState] = useState<{ key: string; data: Loaded | null; error: Error | null }>(() => ({ key, data: kept.get(key) ?? null, error: null }))
  const now = state.key === key ? state : { key, data: kept.get(key) ?? null, error: null }
  const latest = useRef(0), growing = useRef(false)
  const size = useRef(0)
  useEffect(() => { size.current = now.data?.rows.length ?? 0 })
  const put = useCallback((data: Loaded) => { kept.set(key, { ...data, scroll: keptScroll(key) }); setState({ key, data, error: null }) }, [key])
  const reload = useCallback(() => {
    const run = ++latest.current
    growing.current = false
    read(JSON.parse(key) as NoteFilter, Math.max(PAGE, size.current)).then((data) => { if (run === latest.current) put(data) }, (error: Error) => { if (run === latest.current) setState({ key, data: null, error }) })
  }, [key, put])
  useEffect(() => { reload(); return () => { latest.current++ } }, [reload])
  useEffect(() => followNotes(reload), [reload])
  const more = useCallback(() => {
    const data = kept.get(key)
    if (!data || data.done || growing.current) return
    growing.current = true
    const run = latest.current
    read(JSON.parse(key) as NoteFilter, PAGE, data.rows.at(-1)).then((next) => { if (run === latest.current) put({ rows: [...data.rows, ...next.rows], done: next.done }) }).catch(() => {}).finally(() => { if (run === latest.current) growing.current = false })
  }, [key, put])
  return { key, rows: now.data?.rows ?? null, done: now.data?.done ?? false, error: now.error, more }
}
