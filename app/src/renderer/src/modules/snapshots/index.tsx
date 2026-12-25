import { useCallback, useEffect, useMemo, useState } from 'react'
import { Camera, RefreshCw } from 'lucide-react'
import { create } from 'zustand'
import { privacyContract } from '@shared/contracts/privacy'
import { recordingContract } from '@shared/contracts/recording'
import { snapshotsContract, type SnapshotSource } from '@shared/contracts/snapshots'
import { clock } from '@shared/transcript'
import { client, useEvent } from '../../core/api'
import { t, useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { matchPath, useRouter } from '../../core/router'
import { Button, Dialog, Empty, Spinner, toast, toastError } from '../../ui'
import { latest } from './latest'
import { strings } from './strings'

const snapshots = client(snapshotsContract), recording = client(recordingContract)
const useChoosing = create<{ noteId: string | null }>(() => ({ noteId: null }))
const openNote = (path: string): string | undefined => matchPath('/note/:id', path)?.id
const editor = (): HTMLElement | null => document.querySelector<HTMLElement>('.prose-note[contenteditable="true"]')

/** Hands the picture to the open editor the way a pasted one comes in, so it lands at the cursor and is stored like any other. */
async function put(noteId: string, source: SnapshotSource): Promise<void> {
  const { mime, data } = await snapshots.take({ id: source.id })
  const now = await recording.state()
  const name = `${t('snapshots.name')}${now.noteId === noteId ? ` ${clock(now.elapsedMs).replaceAll(':', '-')}` : ''}.${mime === 'image/png' ? 'png' : 'jpg'}`
  const box = editor()
  if (!box || openNote(useRouter.getState().path) !== noteId) { toast(t('snapshots.closed'), { tone: 'error' }); return }
  const carrier = new DataTransfer()
  carrier.items.add(new File([new Uint8Array(data)], name, { type: mime }))
  box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: carrier, bubbles: true, cancelable: true }))
}

function Choose() {
  const { t } = useT()
  const noteId = useChoosing((s) => s.noteId)
  const [sources, setSources] = useState<SnapshotSource[] | null>(null)
  const close = useCallback(() => useChoosing.setState({ noteId: null }), [])
  const asked = useMemo(() => latest(), [])
  const load = useCallback(() => { setSources(null); asked.ask(snapshots.sources(), setSources, (e) => { setSources([]); toastError(e) }) }, [asked])
  // the small pictures show everything the person has open: none stays, or arrives, after the choice
  useEffect(() => { if (noteId) load(); else { asked.drop(); setSources(null) } }, [noteId, load, asked])
  useEvent(privacyContract, 'lockChanged', (s) => { if (s.locked) close() })
  if (!noteId) return null
  const pick = async (s: SnapshotSource) => {
    // out of the way first; when it did not work, the person may choose again
    close()
    try { await put(noteId, s) } catch (e) { toastError(e); useChoosing.setState({ noteId }) }
  }
  return (
    <Dialog open width={720} onClose={close} title={t('snapshots.title')} description={t('snapshots.body')} footer={<><Button variant="ghost" icon={RefreshCw} disabled={!sources} onClick={load}>{t('snapshots.refresh')}</Button><Button onClick={close}>{t('common.cancel')}</Button></>}>
      <div className="max-h-[55vh] min-h-40 space-y-4 overflow-y-auto p-1" aria-busy={!sources}>
        {!sources ? <Spinner /> : !sources.length ? <Empty icon={Camera} title={t('snapshots.none')} body={t('snapshots.none.body')} /> : (['screen', 'window'] as const).map((kind) => {
          const some = sources.filter((s) => s.kind === kind)
          return some.length > 0 && (
            <section key={kind} aria-label={t(`snapshots.${kind}`)}>
              <h3 className="mb-1.5 text-[12px] font-medium text-ink-2">{t(`snapshots.${kind}`)}</h3>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-2">
                {some.map((s) => (
                  <button key={s.id} type="button" onClick={() => void pick(s)} className="min-w-0 rounded-xl border border-line bg-raised p-2 text-left hover:bg-fill">
                    <img src={s.preview} alt="" className="h-24 w-full rounded-md bg-fill object-contain" />
                    <span className="mt-1.5 block truncate text-[12px]" title={s.name}>{s.name}</span>
                  </button>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </Dialog>
  )
}

export default defineUi({
  id: 'snapshots',
  strings,
  noteActions: [{ id: 'snapshots.add', label: 'snapshots.add', icon: Camera, order: 25, run: (n) => useChoosing.setState({ noteId: n.id }) }],
  commands: [{ id: 'snapshots.add', label: 'snapshots.add', icon: Camera, when: (path) => !!openNote(path), run: () => { const id = openNote(useRouter.getState().path); if (id) useChoosing.setState({ noteId: id }) } }],
  slots: { overlay: { order: 20, component: Choose } },
})
