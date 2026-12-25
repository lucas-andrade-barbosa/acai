import { useState, type FormEvent } from 'react'
import { shareContract, type LooseLink, type ServerStatus } from '@shared/contracts/share'
import { useEvent } from '../../core/api'
import { useQuery } from '../../core/query'
import { useT } from '../../core/i18n'
import { Button, confirm, Field, Input, Row, Section, Spinner, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'
import { setServer, share, useServer } from './state'

/** Runs a server call with the buttons held, and applies the state it answers with. */
function useAction(): [boolean, (run: () => Promise<ServerStatus | void>) => void] {
  const [busy, setBusy] = useState(false)
  return [busy, (run) => {
    setBusy(true)
    run().then((status) => { if (status) setServer(status) }).catch(toastError).finally(() => setBusy(false))
  }]
}
const submit = (run: () => void) => (e: FormEvent): void => { e.preventDefault(); run() }

function Connect() {
  const { t } = useT()
  const [url, setUrl] = useState('')
  const [busy, act] = useAction()
  return (
    <Section title={t('share.server')} description={t('share.server.about')}>
      <form className="space-y-3 p-4" onSubmit={submit(() => act(() => share.connect({ url })))}>
        <Field label={t('share.server.url')}><Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" spellCheck={false} /></Field>
        <Button type="submit" variant="primary" disabled={busy || !url.trim()}>{t('share.server.connect')}</Button>
      </form>
    </Section>
  )
}

function SignIn({ server }: { server: ServerStatus }) {
  const { t } = useT()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [link, setLink] = useState('')
  const [name, setName] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [busy, act] = useAction()
  const invitation = link.includes('/invite')
  return (
    <>
      <WeakKeys className="mb-4" />
      <Section title={t('share.signIn')}>
        <form className="space-y-3 p-4" onSubmit={submit(() => act(() => share.signIn({ email, password })))}>
          <Field label={t('share.email')}><Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label={t('share.password')}><Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={busy || !email || !password}>{t('share.signIn')}</Button>
            {server.email && <Button disabled={busy || !email} onClick={() => act(async () => { await share.magicLink({ email }); toast(t('share.magic.sent'), { ms: 8000 }) })}>{t('share.magic')}</Button>}
          </div>
        </form>
      </Section>
      <Section title={t('share.useLink')} description={t('share.useLink.about')}>
        <form className="space-y-3 p-4" onSubmit={submit(() => act(() => share.useLink({ link, ...(name ? { name } : {}), ...(newPassword ? { password: newPassword } : {}) })))}>
          <Field label={t('share.useLink.field')}><Input value={link} onChange={(e) => setLink(e.target.value)} spellCheck={false} /></Field>
          {invitation && <>
            <Field label={t('share.useLink.name')} hint={t('share.useLink.name.hint')}><Input autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label={t('share.password')} hint={t('share.useLink.password.hint')}><Input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} /></Field>
          </>}
          <Button type="submit" disabled={busy || link.trim().length < 10}>{t('share.useLink.submit')}</Button>
        </form>
      </Section>
    </>
  )
}

/** Links that were asked to stop and are still open: shown wherever the account stands. */
function Waiting() {
  const { t } = useT()
  const q = useQuery('share:waiting', () => share.waiting())
  useEvent(shareContract, 'shareChanged', q.reload)
  useEvent(shareContract, 'changed', q.reload)
  if (!q.data) return null
  return <p role="status" className="mb-4 text-[13px] text-danger">{t('share.waiting', { n: q.data })}</p>
}

/** Links with no note on this computer to show them: made on another one, or before this copy of the data. */
function Loose() {
  const { t } = useT()
  const q = useQuery('share:loose', () => share.loose())
  useEvent(shareContract, 'shareChanged', q.reload)
  useEvent(shareContract, 'changed', q.reload)
  const stop = async (link: LooseLink): Promise<void> => {
    if (await confirm({ title: t('share.stop.title'), body: t('share.stop.body'), confirm: t('share.stop'), danger: true })) await share.stopLink({ id: link.id }).catch(toastError)
  }
  if (!q.data?.length) return null
  return (
    <Section title={t('share.loose')} description={t('share.loose.about')}>
      {q.data.map((link) => (
        <Row key={link.id} label={link.title || t('common.untitled')} hint={`${t(`share.who.${link.visibility}`)} · ${link.account}`}>
          {link.pendingRemoval ? <span className="text-[12px] text-ink-2">{t('share.chip.removing')}</span> : <Button variant="danger" onClick={() => void stop(link)}>{t('share.stop')}</Button>}
        </Row>
      ))}
    </Section>
  )
}

export function ServerSettings() {
  const { t } = useT()
  const server = useServer()
  const [busy, act] = useAction()
  if (!server) return <Spinner />
  if (!server.url) return <><Waiting /><Connect /><Loose /></>
  return (
    <>
      <Waiting />
      <Section title={t('share.server')}>
        {/* not a Row: an address has no spaces to wrap at */}
        <div className="flex min-h-13 flex-wrap items-center justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0 flex-1 basis-40">
            <p className="selectable text-[13px] font-medium break-all">{server.url}</p>
            {!server.reachable && <p role="status" className="mt-0.5 text-[12px] text-danger">{t('error.server_offline')}</p>}
          </div>
          <Button disabled={busy} onClick={() => act(() => share.disconnect())}>{t('share.server.disconnect')}</Button>
        </div>
      </Section>
      {!server.user ? <SignIn server={server} /> : (
        <Section title={t('share.account')}>
          <Row label={server.user.name} hint={server.user.email}><Button disabled={busy} onClick={() => act(() => share.signOut())}>{t('share.signOut')}</Button></Row>
          {server.workspaces.map((w) => <Row key={w.id} label={w.name} hint={t(`share.role.${w.role}`)} />)}
          {!server.workspaces.length && <Row label={t('share.noWorkspace')} />}
        </Section>
      )}
      <Loose />
      <p className="text-[12px] text-ink-2">{t('share.signOut.note')}</p>
    </>
  )
}
