import { useEffect, useRef, useState } from 'react'
import type { RemoteList } from '@shared/contracts/transfer'
import { useT } from '../../core/i18n'
import { Button, Dialog, Field, Input, Spinner } from '../../ui'
import { useWeakKeys, WeakKeys } from '../privacy/weak-keys'
import { importGranola, transfer, useTransfer } from './store'

/** Lists what the person's key can read; only what is ticked comes. */
export function GranolaDialog() {
  const { t, lang } = useT()
  const [key, setKey] = useState('')
  const [saved, setSaved] = useState(false)
  const weak = useWeakKeys()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [list, setList] = useState<RemoteList | null>(null)
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const open = useRef(true)
  const close = () => useTransfer.setState({ granola: false })

  /** what starts ticked: what is new, and what still lacks its transcript */
  const wanted = (n: RemoteList['notes'][number]): boolean => (n.imported ? n.incomplete : !n.similar)
  /** Adds what is older than the oldest listed: one list does not hold everything. */
  const older = async () => {
    setLoading(true)
    setError(null)
    try {
      // a second past it, since whether that very time is included is not said; what comes again is left out
      const oldest = Math.min(...list!.notes.filter((n) => n.createdAt > 0).map((n) => n.createdAt))
      const found = await transfer.granolaList({ before: new Date(oldest + 1000).toISOString() })
      if (!open.current) return
      const have = new Set(list!.notes.map((n) => n.id))
      const added = found.notes.filter((n) => !have.has(n.id))
      setList({ notes: [...list!.notes, ...added], truncated: found.truncated && added.length > 0 })
      setChosen((now) => new Set([...now, ...added.filter(wanted).map((n) => n.id)]))
    } catch (e) {
      if (!open.current) return
      const code = (e as { code?: string }).code
      setError(code ? t(`error.${code}`) : (e as Error).message)
    }
    setLoading(false)
  }
  const load = async (given?: string) => {
    setLoading(true)
    setError(null)
    try {
      const found = await transfer.granolaList(given ? { key: given } : {})
      if (!open.current) return
      setList(found)
      setSaved(true)
      setKey('')
      setChosen(new Set(found.notes.filter(wanted).map((n) => n.id)))
    } catch (e) {
      if (!open.current) return
      const code = (e as { code?: string }).code
      setError(code ? t(`error.${code}`) : (e as Error).message)
    }
    setLoading(false)
  }
  useEffect(() => {
    open.current = true
    void transfer.granolaStatus().then(({ saved }) => {
      if (!open.current) return
      setSaved(saved)
      if (saved) void load()
      else setLoading(false)
    })
    return () => { open.current = false }
  }, [])

  const forget = async () => {
    await transfer.granolaForget()
    setSaved(false)
    setList(null)
    setError(null)
  }
  const shown = list?.notes.filter((n) => (n.title || t('transfer.granola.untitled')).toLowerCase().includes(search.trim().toLowerCase())) ?? []
  const free = shown.filter((n) => !n.imported || n.incomplete)
  const tick = (ids: string[], on: boolean) => setChosen((now) => {
    const next = new Set(now)
    for (const id of ids) on ? next.add(id) : next.delete(id)
    return next
  })

  return (
    <Dialog open onClose={close} title={t('transfer.granola.title')} description={t('transfer.granola.about')} width={560}
      footer={<>
        {saved && <Button variant="ghost" className="mr-auto" disabled={loading} onClick={() => void forget()}>{t('transfer.granola.forget')}</Button>}
        <Button variant="ghost" onClick={close}>{t('common.cancel')}</Button>
        {list && <Button variant="primary" disabled={!chosen.size} onClick={() => void importGranola([...chosen])}>{t('transfer.granola.import', { n: chosen.size })}</Button>}
      </>}>
      <div className="space-y-3 text-[13px]">
        {error && <p role="alert" className="text-danger">{error}</p>}
        {loading && <p className="flex items-center gap-2 text-ink-2"><Spinner />{t('transfer.granola.loading')}</p>}
        {!loading && !list && (
          <form onSubmit={(e) => { e.preventDefault(); if (key.trim()) void load(key.trim()); else if (saved) void load() }} className="space-y-3">
            <Field label={t('transfer.granola.key')} hint={t(weak ? 'transfer.granola.key.hint.weak' : 'transfer.granola.key.hint')}><Input type="password" autoComplete="off" maxLength={400} value={key} onChange={(e) => setKey(e.target.value)} /></Field>
            <WeakKeys />
            <Button type="submit" variant="primary" disabled={!key.trim() && !saved}>{t('transfer.granola.list')}</Button>
          </form>
        )}
        {list && !list.notes.length && <p>{t('transfer.granola.empty')}</p>}
        {!!list?.notes.length && <>
          <Input aria-label={t('transfer.granola.search')} placeholder={t('transfer.granola.search')} value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => tick(free.map((n) => n.id), true)}>{t('transfer.granola.all')}</Button>
            <Button size="sm" onClick={() => tick(free.map((n) => n.id), false)}>{t('transfer.granola.none')}</Button>
          </div>
          {!shown.length && <p className="text-ink-2">{t('transfer.granola.nomatch')}</p>}
          <ul className="max-h-[38vh] divide-y divide-line overflow-y-auto rounded-xl border border-line">
            {shown.map((n) => (
              <li key={n.id}>
                <label className="flex items-start gap-3 px-3 py-2">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-(--accent)" disabled={n.imported && !n.incomplete} checked={(!n.imported || n.incomplete) && chosen.has(n.id)} onChange={(e) => tick([n.id], e.target.checked)} />
                  <span className="min-w-0 flex-1">
                    <span className={n.imported && !n.incomplete ? 'block wrap-anywhere text-ink-3' : 'block wrap-anywhere'}>{n.title || t('transfer.granola.untitled')}</span>
                    <span className="block text-[12px] wrap-anywhere text-ink-2">
                      {n.createdAt > 0 && new Date(n.createdAt).toLocaleDateString(lang, { dateStyle: 'medium' })}{n.owner && ` · ${n.owner}`}
                      {(n.imported || n.similar) && <span className="text-warning"> · {t(n.incomplete ? 'transfer.granola.incomplete' : n.imported ? 'transfer.granola.here' : 'transfer.granola.similar')}</span>}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {list.truncated && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="min-w-0 flex-1 text-[12px] text-ink-2">{t('transfer.granola.truncated')}</p>
              <Button size="sm" disabled={loading} onClick={() => void older()}>{t('transfer.granola.older')}</Button>
            </div>
          )}
        </>}
      </div>
    </Dialog>
  )
}
