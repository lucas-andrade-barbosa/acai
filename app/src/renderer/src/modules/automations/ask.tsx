/** Many notes filed or tagged at once: they wait until the person says whether all of them go. */
import { useState } from 'react'
import { automationsContract, type Asking } from '@shared/contracts/automations'
import { connectorsContract } from '@shared/contracts/connectors'
import { notesContract } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, toastError } from '../../ui'
import { useLockState } from '../privacy/shared'

const automations = client(automationsContract)

export function useAsking() {
  const query = useQuery('automations.asking', () => automations.asking())
  useEvent(automationsContract, 'changed', query.reload)
  // a waiting note can be trashed, cancelled or taken out of the folder or tag
  useEvent(connectorsContract, 'changed', query.reload)
  useEvent(notesContract, 'changed', query.reload)
  return query.data ?? []
}

export function Answers({ asking }: { asking: Asking }) {
  const { t } = useT()
  const [busy, setBusy] = useState(false)
  const answer = (send: boolean) => { setBusy(true); automations.answer({ id: asking.id, send, runs: asking.runs }).catch(toastError).finally(() => setBusy(false)) }
  return (
    <>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => answer(false)}>{t('automations.ask.no')}</Button>
      <Button size="sm" variant="primary" disabled={busy} onClick={() => answer(true)}>{t('automations.ask.yes', { n: asking.count })}</Button>
    </>
  )
}

/** Closing it answers nothing: the notes go on waiting in the Automations tab. */
export function AskHost() {
  const { t } = useT()
  // a dialog would take the focus from the password field
  const lock = useLockState()
  const asking = useAsking()
  // how many there were when it was closed: fewer does not ask again, more does
  const [later, setLater] = useState<Record<string, number>>({})
  const next = asking.find((a) => a.count > (later[a.id] ?? 0))
  if (!next || !lock || lock.locked) return null
  return (
    <Dialog open onClose={() => setLater({ ...later, [next.id]: next.count })} title={t('automations.ask', { n: next.count })} description={t('automations.ask.body', { name: next.name, n: next.count })} footer={<Answers asking={next} />} />
  )
}
