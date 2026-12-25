import { useState, type FormEvent } from 'react'
import { appContract } from '@shared/contracts/app'
import { ERASE_WORD, type LeftOpen } from '@shared/contracts/privacy'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { Button, Field, Input, Spinner, toast } from '../../ui'
import { errorText, privacy } from './shared'

const app = client(appContract)

/** Links that may still open once everything here is gone, and the choice that leaves. */
export function StillOpen({ left, busy, error, onWait, onGoOn }: { left: LeftOpen; busy: boolean; error: string | null; onWait: () => void; onGoOn: () => void }) {
  const { t } = useT()
  const copy = async () => { await app.copy({ text: left.links.map((l) => l.url).filter(Boolean).join('\n') }); toast(t('common.copied')) }
  return (
    <div className="space-y-3 text-left text-[13px]">
      <p role="alert" className="font-medium text-danger">{t('privacy.erase.left', { n: left.count })}</p>
      <p className="text-ink-2">{t('privacy.erase.left.body')}</p>
      {left.links.length ? (
        <ul className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-line px-3 py-2">{left.links.map((l, i) => (
          <li key={i}><p className="font-medium break-words">{l.title || t('common.untitled')}</p><p className="selectable text-[12px] break-all text-ink-2">{l.url || t('privacy.erase.left.noAddress')}</p><p className="text-[12px] break-all text-ink-3">{t('privacy.erase.left.account', { account: l.account, server: l.server })}</p></li>
        ))}</ul>
      ) : <p className="text-ink-2">{t('privacy.erase.left.locked')}</p>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {left.links.some((l) => l.url) && <Button className="mr-auto" onClick={() => void copy().catch((e) => toast(errorText(e), { tone: 'error' }))}>{t('privacy.erase.left.copy')}</Button>}
        <Button variant="ghost" onClick={onWait} disabled={busy}>{t('privacy.erase.left.wait')}</Button>
        <Button variant="danger" onClick={onGoOn} disabled={busy}>{t('privacy.erase.left.goOn')}</Button>
      </div>
    </div>
  )
}

/** The typed confirmation for deleting everything. Used in a dialog and, inline, on the lock screen. */
export function EraseForm({ onCancel, cancelLabel }: { onCancel: () => void; cancelLabel: string }) {
  const { t, lang } = useT()
  const word = ERASE_WORD[lang]
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [left, setLeft] = useState<LeftOpen | null>(null)
  const ready = typed.trim().toUpperCase() === word && !busy
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (ready) await erase(false)
  }
  const erase = async (anyway: boolean) => {
    setBusy(true)
    setError(null)
    // on success the app starts again, so there is nothing to do here
    try {
      const open = await privacy.eraseAll({ confirmation: typed, anyway })
      if (open) { setLeft(open); setBusy(false) }
    } catch (x) { setError(errorText(x)); setBusy(false) }
  }
  if (left) return <StillOpen left={left} busy={busy} error={error} onWait={onCancel} onGoOn={() => void erase(true)} />
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4 text-left">
      <Field label={t('privacy.erase.type', { word })} error={error}><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} disabled={busy} /></Field>
      {/* a slow disk makes this take many seconds, and nothing else on the screen moves meanwhile */}
      {busy && <p role="status" className="flex items-center gap-2 text-[13px] text-ink-2"><Spinner size={13} />{t('privacy.erase.busy')}</p>}
      <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onCancel} disabled={busy}>{cancelLabel}</Button><Button type="submit" variant="danger" disabled={!ready}>{t('privacy.erase.confirm')}</Button></div>
    </form>
  )
}
