import { useEffect, useState } from 'react'
import { CheckCircle2, Sparkles } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { aiContract, type AiTest, type ProviderInfo } from '@shared/contracts/ai'
import { client } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { go, useRouter } from '../../core/router'
import { defineUi, type Connectable, type ConnectionGroup } from '../../core/module'
import { useSetting } from '../../core/settings'
import { windowIn } from '../../core/fits'
import { useSavedOnLeave } from '../notes/saved-on-leave'
import { Button, confirm, Dialog, Field, Input, Row, Section, Spinner, toast, toastError } from '../../ui'
import { ModelPicker, providerName, useAiStatus } from '../../ui/ModelPicker'
import { useWeakKeys, WeakKeys } from '../privacy/weak-keys'
import { SignIn } from './sign-in'
import strings from './strings'

const ai = client(aiContract)
const app = client(appContract)
/** what to know before connecting each one */
const NOTES: Partial<Record<ProviderInfo['id'], string>> = {
  anthropic: 'ai.note.anthropic', gemini: 'ai.note.gemini', chatgpt: 'ai.note.chatgpt', openrouter: 'ai.note.openrouter', meta: 'ai.note.meta',
  deepseek: 'ai.note.deepseek', xai: 'ai.note.key', qwen: 'ai.note.key', kimi: 'ai.note.kimi', mistral: 'ai.note.mistral',
}
const openPage = (url: string) => { app.openExternal({ url }).catch(toastError) }

function AiSettings() {
  const { t } = useT()
  const { status } = useAiStatus()
  const [open, setOpen] = useState<ProviderInfo['id'] | null>(null)
  const [all, setAll] = useState(false)
  const [copilot, setCopilot] = useState(false)
  if (!status) return <Spinner />
  const editing = status.providers.find((p) => p.id === open)
  const local = [status.smart, status.fast].some((m) => /^(ollama|custom)\//.test(m))
  return (
    <>
      <p className="-mt-3 mb-6 text-[13px] text-ink-2">{t('ai.intro')}</p>
      {status.fake && <p role="note" className="mb-6 rounded-xl bg-tint px-4 py-2.5 text-[13px]">{t('ai.demo')}</p>}
      <Section title={t('ai.providers')}>
        {status.providers.filter((p) => all || p.featured || p.configured).map((p) => (
          <Row key={p.id} label={providerName(p.id, t, p.name)} tag={p.recommended ? t('ai.recommended') : undefined} hint={t(p.configured ? 'ai.connected' : 'ai.notConnected')}>
            {p.configured && <CheckCircle2 size={16} className="text-success" aria-hidden />}
            <Button size="sm" aria-label={`${t(p.configured ? 'ai.manage' : 'ai.connect')} ${providerName(p.id, t, p.name)}`} onClick={() => setOpen(p.id)}>{t(p.configured ? 'ai.manage' : 'ai.connect')}</Button>
          </Row>
        ))}
        {/* asked for by name, and there is no way to connect it: better said than left out */}
        {all && <Row label="Microsoft Copilot" hint={t('ai.copilot.hint')}><Button size="sm" variant="ghost" aria-label={`${t('ai.copilot.why')} Microsoft Copilot`} onClick={() => setCopilot(true)}>{t('ai.copilot.why')}</Button></Row>}
        <div className="p-3"><Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{t(all ? 'ai.fewer' : 'ai.others')}</Button></div>
      </Section>
      {status.providers.some((p) => p.configured) && (
        <Section title={t('ai.models')} description={t('ai.models.hint')}>
          {(['smart', 'fast'] as const).map((tier) => (
            <Row key={tier} label={t(`ai.${tier}`)} hint={t(`ai.${tier}.hint`)}><ModelPicker label={t(`ai.${tier}`)} value={status[tier]} onChange={(model) => { ai.setModel({ tier, model }).catch(toastError) }} /></Row>
          ))}
          {local && <Row label={t('ai.window')} hint={t('ai.window.hint')}><WindowField /></Row>}
        </Section>
      )}
      <Copilot open={copilot} onClose={() => setCopilot(false)} />
      {editing && <Connect key={editing.id} provider={editing} inUse={[status.smart, status.fast].some((m) => m.startsWith(`${editing.id}/`))} onClose={() => setOpen(null)} />}
    </>
  )
}

/** Why the one people ask for by name cannot be connected. */
function Copilot({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useT()
  return (
    <Dialog open={open} onClose={onClose} title="Microsoft Copilot" footer={<Button variant="primary" onClick={onClose}>{t('common.close')}</Button>}>
      <div className="space-y-3 text-[13px] text-ink-2">
        <p>{t('ai.copilot.no')}</p>
        <p>{t('ai.copilot.github')}</p>
        <p>{t('ai.copilot.instead')}</p>
      </div>
    </Dialog>
  )
}

/** other names people know each one by */
const WORDS: Partial<Record<ProviderInfo['id'], string>> = { chatgpt: 'openai gpt', anthropic: 'anthropic', gemini: 'google', xai: 'xai', meta: 'meta llama' }

/** The recommended ones, and then, for people who have an account and no key, those that connect with it. */
const rank = (p: ProviderInfo): number => (p.recommended ? 0 : p.key === 'account' || p.program ? 1 : p.signIn ? 2 : 3)

/** The services on the Connections page: the list and dialogs of the settings page, account ones first. */
function useConnections(): ReturnType<ConnectionGroup['useConnections']> {
  const { t } = useT()
  const { status, error } = useAiStatus()
  const [open, setOpen] = useState<ProviderInfo['id'] | null>(null)
  const [copilot, setCopilot] = useState(false)
  const editing = status?.providers.find((p) => p.id === open)
  // what the dialog asks too: whether the provider's own program is on this computer
  const program = useQuery('ai:program', () => ai.program({ provider: 'anthropic' }))
  /** how each one connects, from what the settings dialog offers for it */
  const how = (p: ProviderInfo): string => {
    if (p.key === 'account' || p.signIn) return t('ai.conn.account')
    if (p.program) return t(program.data?.installed === false ? 'ai.conn.program.missing' : 'ai.conn.program', { name: p.program.name })
    return t(p.url !== null ? 'ai.conn.server' : 'ai.conn.key')
  }
  const items = status && [
    ...[...status.providers].sort((a, b) => rank(a) - rank(b)).map((p): Connectable => ({
      id: p.id, name: providerName(p.id, t, p.name), words: `ia ai inteligência artificial intelligence modelo model ${WORDS[p.id] ?? ''}`,
      description: how(p),
      connected: p.configured ? t('ai.connected') : null,
      ...(p.recommended ? { tag: t('ai.recommended') } : {}),
      other: !p.featured && !p.configured,
      button: t(p.configured ? 'ai.manage' : 'ai.connect'),
      open: () => setOpen(p.id),
    })),
    { id: 'copilot', name: 'Microsoft Copilot', words: 'ia ai', description: t('ai.copilot.hint'), connected: null, other: true, button: t('ai.copilot.why'), open: () => setCopilot(true) },
  ]
  return {
    items,
    failed: !items && !!error,
    dialog: <>
      <Copilot open={copilot} onClose={() => setCopilot(false)} />
      {editing && <Connect key={editing.id} provider={editing} inUse={[status!.smart, status!.fast].some((m) => m.startsWith(`${editing.id}/`))} onClose={() => setOpen(null)} />}
    </>,
  }
}

/** How many tokens a local model takes. Quitting while in it keeps only a number in range. */
function WindowField() {
  const { t } = useT()
  const [memory, setMemory] = useSetting<number>('ai.localWindow')
  const field = useSavedOnLeave<number>('setting:ai.localWindow', setMemory)
  return <Input type="number" min={2000} max={1000000} step={1000} aria-label={t('ai.window')} defaultValue={memory} className="!w-28"
    onChange={(e) => { const n = windowIn(e.target.value); field.hold(n === memory ? undefined : n) }}
    onBlur={(e) => { const n = windowIn(e.target.value); if (n === undefined) e.target.value = String(memory); else field.keep(n === memory ? undefined : n) }} />
}

function Connect({ provider: p, inUse, onClose }: { provider: ProviderInfo; inUse: boolean; onClose: () => void }) {
  const { t } = useT()
  const name = providerName(p.id, t, p.name)
  const [key, setKey] = useState('')
  const [url, setUrl] = useState(p.url ?? '')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<AiTest | null>(null)
  const [signing, setSigning] = useState(false)
  const account = p.key === 'account'
  const weak = useWeakKeys()
  const inSettings = useRouter((s) => s.path.startsWith('/settings/ai'))
  const canSave = !busy && !signing && (p.url === null || !!url.trim()) && (p.key !== 'required' || !!key.trim() || p.hasKey || !!p.program?.on) && (!account || p.configured)
  // closing the window gives up on a sign-in that is still waiting for the browser
  useEffect(() => () => { void ai.cancelSignIn().catch(() => undefined) }, [])
  const save = async () => {
    setBusy(true); setResult(null)
    try {
      if ((p.id === 'ollama' || p.id === 'custom') && (url.trim() !== p.url || !p.configured)) await ai.setUrl({ provider: p.id, url: url.trim() })
      if (key.trim()) await ai.setKey({ provider: p.id, key: key.trim() })
      setKey('')
      setResult(await ai.test({ provider: p.id }))
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const disconnect = async () => {
    if (!await confirm({ title: t('ai.disconnect.title', { name }), body: [t(account ? 'ai.disconnect.account' : p.program?.on ? 'ai.disconnect.program' : p.hasKey ? 'ai.disconnect.body' : 'ai.disconnect.server'), ...(inUse ? [t('ai.disconnect.inUse')] : [])].join(' '), confirm: t('ai.disconnect'), danger: true })) return
    // telling the service can take a moment, and a sign-in started meanwhile would be given up on as the window closes
    setBusy(true)
    try {
      const { stillAllowed } = await ai.removeKey({ provider: p.id })
      if (stillAllowed) toast(t('ai.disconnect.stillAllowed'), { stays: true })
      onClose()
    } catch (e) { toastError(e); setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={name} footer={<>
      {p.configured && <Button variant="danger" className="mr-auto" disabled={busy} onClick={() => void disconnect()}>{t('ai.disconnect')}</Button>}
      <Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>
      {(!account || p.configured) && <Button variant={account ? 'soft' : 'primary'} disabled={!canSave} onClick={() => void save()}>{busy ? t('ai.testing') : t(key || !p.configured ? 'ai.saveTest' : 'ai.test')}</Button>}
    </>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (canSave) void save() }}>
        {NOTES[p.id] && <p className="text-[13px] text-ink-2">{t(NOTES[p.id]!, { name })}</p>}
        {p.id === 'anthropic' && inSettings && <Button size="sm" onClick={() => go('/settings/assistants')}>{t('ai.assistants.open')}</Button>}
        {p.program && <OwnProgram program={p.program} result={result} onConnected={async () => setResult(await ai.test({ provider: p.id }))} />}
        {p.signIn && <SignIn provider={p} name={name} busy={busy} signing={signing} onSigning={(on) => { setSigning(on); if (on) setResult(null) }} onConnected={async () => setResult(await ai.test({ provider: p.id }))} onOther={onClose} openPage={openPage} />}
        {p.url !== null && <Field label={t('ai.url')} hint={t(p.id === 'ollama' ? 'ai.url.ollama' : 'ai.url.hint')}><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" spellCheck={false} /></Field>}
        {p.key !== 'none' && !account && <Field label={t('ai.key')} hint={t(p.hasKey ? 'ai.key.saved' : p.key === 'optional' ? 'ai.key.optional' : weak ? 'ai.key.hint.weak' : 'ai.key.hint')}><Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></Field>}
        {(p.key !== 'none' || account) && <WeakKeys />}
        {p.keyUrl && <Button size="sm" variant="ghost" onClick={() => openPage(p.keyUrl!)}>{t('ai.key.get')}</Button>}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
        <div aria-live="polite">
          {busy && <Spinner />}
          {result && (result.ok
            ? <p className="flex items-center gap-2 text-[13px] text-success"><CheckCircle2 size={15} aria-hidden />{t('ai.test.ok', { model: result.model, s: (result.ms / 1000).toFixed(1) })}</p>
            : <div className="text-[13px] text-danger"><p>{t(`error.${result.code ?? 'internal'}`)}</p>{result.message && <p className="selectable mt-1 text-[12px] break-words text-ink-2">{result.message}</p>}</div>)}
        </div>
      </form>
    </Dialog>
  )
}

/** The plan the person already pays for, used through the provider's own program on this computer. */
function OwnProgram({ program, result, onConnected }: { program: NonNullable<ProviderInfo['program']>; result: AiTest | null; onConnected: () => Promise<void> }) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const state = useQuery('ai:program', () => ai.program({ provider: 'anthropic' }))
  const now = state.data
  const places = now?.elsewhere ?? []
  // a test question can be what finds that something changed: look again, so that the button to confirm shows
  const { reload } = state
  useEffect(() => { if (result?.code === 'ai_confirm') reload() }, [result, reload])
  // something turned up since the person said yes: nothing is sent until they say so again
  const changed = program.on && places.some((place) => !program.accepted.includes(place))
  const connect = async () => {
    setBusy(true)
    try { await ai.connectProgram({ provider: 'anthropic', accepted: places }); await onConnected() } catch (e) { toastError(e) } finally { reload(); setBusy(false) }
  }
  // the sign-in is the one of Claude Code itself, so changing it here changes it there: said before, never after
  const another = async () => {
    if (!await confirm({ title: t('ai.program.another.title'), body: t('ai.program.another.body'), confirm: t('ai.program.another.go') })) return
    ai.loginProgram({ provider: 'anthropic' }).then(() => toast(t('ai.program.another.next'), { stays: true }), toastError)
  }
  return <div className="space-y-2 rounded-xl border border-line p-3">
    <p className="text-[13px] font-medium">{t('ai.program.title')}</p>
    <p className="text-[12px] text-ink-2">{t('ai.program.about')}</p>
    <p className="text-[12px] text-ink-2">{t('ai.program.privacy')}</p>
    {places.map((place) => <p key={place} role="note" className="text-[13px] text-danger">{t(`ai.program.elsewhere.${place}`)}</p>)}
    {program.on && !changed ? <p className="flex items-center gap-2 text-[13px]"><CheckCircle2 size={15} className="text-success" aria-hidden />{t(places.includes('key') || program.accepted.includes('key') ? 'ai.program.using.key' : 'ai.program.using')}</p>
      : !now || busy ? <Spinner />
      : changed ? <Button size="sm" variant="primary" onClick={() => void connect()}>{t('ai.program.confirm')}</Button>
      : <div className="flex flex-wrap items-center gap-2">
        {!now.installed ? <>
          <span className="text-[13px]">{t('ai.program.missing')}</span>
          <Button size="sm" onClick={() => openPage(program.installUrl)}>{t('ai.program.install')}</Button>
        </> : !now.signedIn
          ? <Button size="sm" variant="primary" onClick={() => void ai.loginProgram({ provider: 'anthropic' }).catch(toastError)}>{t('ai.program.login')}</Button>
          : <Button size="sm" variant="primary" onClick={() => void connect()}>{t(places.length ? 'ai.program.anyway' : 'ai.program.use')}</Button>}
        {(!now.installed || !now.signedIn) && <Button size="sm" variant="ghost" onClick={state.reload}>{t('ai.program.again')}</Button>}
      </div>}
    {/* a key or a cloud answers whoever is signed in, so there changing accounts would change nothing */}
    {now?.installed && now.signedIn && !busy && !places.length && !program.accepted.length && <Button size="sm" variant="ghost" onClick={() => void another()}>{t('ai.signIn.another')}</Button>}
  </div>
}

export default defineUi({
  id: 'ai',
  connections: { id: 'ai', order: 20, label: 'ai.title', chip: 'ai.chip', more: ['ai.others', 'ai.fewer'], useConnections },
  settings: [{ id: 'ai', label: 'ai.title', icon: Sparkles, order: 10, group: 'app', component: AiSettings, keywords: 'chave key modelo model chatgpt claude gemini grok deepseek muse meta qwen kimi mistral' }],
  strings,
})
