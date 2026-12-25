/** The dialog that connects one service. */
import { useState, type FormEvent } from 'react'
import { Copy, ExternalLink, FolderOpen, KeyRound } from 'lucide-react'
import type { ProviderInfo } from '@shared/contracts/connectors'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Field, Input, Spinner, toast, toastError } from '../../ui'
import { WeakKeys } from '../privacy/weak-keys'
import { connectWithClient } from './client'
import { app, connectors, oauth, open, useReason, useText } from './common'

type Fields = ProviderInfo['auth']['fields']

const newSecret = (): string => `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`

function FieldInput({ field, value, onChange }: { field: Fields[number]; value: string; onChange: (v: string) => void }) {
  const { t } = useT()
  const text = useText()
  const [shown, setShown] = useState(false)
  const label = `${text(field.label)}${field.optional ? ` (${t('connectors.optional')})` : ''}`
  if (field.type === 'folder') {
    return (
      <div className="space-y-1.5">
        <span className="block text-[12px] font-medium text-ink-2">{label}</span>
        <div className="flex gap-2">
          <Input readOnly aria-label={text(field.label)} value={value} placeholder={t('connectors.noFolder')} />
          <Button icon={FolderOpen} onClick={() => connectors.pickFolder().then((folder) => folder && onChange(folder)).catch(toastError)}>{t('connectors.pickFolder')}</Button>
        </div>
      </div>
    )
  }
  return (
    <div className="space-y-1.5">
      <Field label={label}>
        <Input type={field.type === 'secret' && !shown ? 'password' : 'text'} autoComplete="off" spellCheck={false} value={value} placeholder={field.placeholder ?? ''} onChange={(e) => onChange(e.target.value)} />
      </Field>
      {field.generate && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" icon={KeyRound} onClick={() => { onChange(newSecret()); setShown(true) }}>{t('connectors.generate')}</Button>
          {value && <Button size="sm" variant="ghost" icon={Copy} onClick={() => app.copy({ text: value }).then(() => toast(t('common.copied'))).catch(toastError)}>{t('common.copy')}</Button>}
        </div>
      )}
    </div>
  )
}

export function ConnectDialog({ provider, onClose }: { provider: ProviderInfo; onClose: () => void }) {
  const { t } = useT()
  const text = useText()
  const reason = useReason()
  const [values, setValues] = useState<Record<string, string>>({})
  const [client, setClient] = useState({ id: '', secret: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const shared = provider.auth.client === 'google' || provider.auth.client === 'microsoft' ? provider.auth.client : null
  const status = useQuery(shared ? `oauth.status:${shared}` : null, () => oauth.status())
  const needsClient = !!shared && !!status.data && !status.data[shared].clientId

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { account } = await connectWithClient(needsClient ? {
        save: () => oauth.save({ provider: shared, clientId: client.id, ...(client.secret ? { clientSecret: client.secret } : {}) }),
        // there was none before, or it would not have been asked for
        forget: () => oauth.save({ provider: shared, clientId: '' }),
      } : null, () => connectors.connect({ provider: provider.id, fields: values }))
      toast(t('connectors.connected', { account }))
      onClose()
    } catch (failure) {
      const { code, message } = failure as { code?: string; message: string }
      if (code !== 'oauth_cancelled') setError(reason(code ?? null, message))
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    if (busy && provider.auth.kind === 'oauth') connectors.cancelConnect().catch(toastError)
    onClose()
  }

  return (
    <Dialog open onClose={close} title={t('connectors.connectTo', { name: provider.name })} description={text(provider.description)}>
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {needsClient && (
          <>
            <p className="text-[12px] text-ink-2">{t('connectors.ownClient')}</p>
            <Field label={t('connectors.clientId')}><Input value={client.id} autoComplete="off" spellCheck={false} onChange={(e) => setClient({ ...client, id: e.target.value })} /></Field>
            {shared === 'google' && <Field label={t('connectors.clientSecret')}><Input type="password" autoComplete="off" value={client.secret} onChange={(e) => setClient({ ...client, secret: e.target.value })} /></Field>}
          </>
        )}
        {provider.auth.fields.map((f) => <FieldInput key={f.id} field={f} value={values[f.id] ?? ''} onChange={(v) => setValues((all) => ({ ...all, [f.id]: v }))} />)}
        {provider.helpUrl && <Button size="sm" variant="ghost" icon={ExternalLink} onClick={() => open(provider.helpUrl!)}>{t('connectors.where')}</Button>}
        <WeakKeys />
        {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
        {busy && provider.auth.kind === 'oauth' && <p className="flex items-center gap-2 text-[12px] text-ink-2"><Spinner size={12} />{t('connectors.inBrowser')}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={busy || (needsClient && !client.id.trim())}>{busy ? t('connectors.connecting') : t('connectors.connect')}</Button>
        </div>
      </form>
    </Dialog>
  )
}
