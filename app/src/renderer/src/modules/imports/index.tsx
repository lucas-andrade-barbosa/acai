import { FileAudio, FileUp, RotateCcw, Send, X } from 'lucide-react'
import { importsContract, type ImportJob } from '@shared/contracts/imports'
import { notesContract } from '@shared/contracts/notes'
import { transcribeContract } from '@shared/contracts/transcribe'
import { client, useEvent } from '../../core/api'
import { t, useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { go } from '../../core/router'
import { Button, confirm, IconButton, toast, toastError } from '../../ui'
import { strings } from './strings'

const imports = client(importsContract)
/** Says who will get the sound, before anything leaves this computer. Answers with whom the person was told of, or false when they do not want it. */
async function agreed(): Promise<{ told: string | null } | false> {
  const { sendsTo } = await client(transcribeContract).status()
  if (!sendsTo) return { told: null }
  return await confirm({ title: t('imports.send.title'), body: t('imports.send.body', { to: sendsTo }), confirm: t('imports.send.ok') }) && { told: sendsTo }
}
/** Asks for files and opens the note when it is only one. */
const choose = (): void => { void (async () => {
  const yes = await agreed()
  if (!yes) return
  const ids = await imports.choose(yes)
  if (ids.length === 1) go(`/note/${ids[0]}`)
  else if (ids.length) go('/')
})().catch(toastError) }
const retry = (noteId: string): void => { void (async () => { const yes = await agreed(); if (yes) await imports.retry({ noteId, ...yes }) })().catch(toastError) }

function useJobs(): ImportJob[] {
  const q = useQuery('imports', () => imports.list())
  useEvent(importsContract, 'changed', q.reload)
  // a note that comes back from the trash brings its file
  useEvent(notesContract, 'changed', q.reload)
  return q.data ?? []
}
function Job({ job }: { job: ImportJob }) {
  const { t } = useT()
  const percent = Math.round(job.done * 100)
  const known = job.code ? t(`error.${job.code}`) : '', why = known === `error.${job.code}` ? t('error.import_failed') : known
  const stopped = job.state === 'failed' || job.state === 'gaps', settled = job.code === 'import_stopped' || job.state === 'gaps'
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line px-3 py-2.5">
      <FileAudio size={16} className="shrink-0 text-ink-3" aria-hidden />
      <div className="min-w-0 flex-1">
        <button type="button" className="block max-w-full truncate text-left text-[13px] font-medium hover:underline" onClick={() => go(`/note/${job.noteId}`)}>{job.name}</button>
        <p className="mt-0.5 text-[12px] text-ink-2" role={stopped ? 'alert' : undefined}>{stopped ? (job.state === 'failed' && job.kept ? t('imports.keeps', { why }) : why) : job.state === 'writing' ? (job.code ? t('imports.wait', { why }) : t('imports.writing', { percent })) : t(`imports.${job.state}`)}</p>
        {job.state === 'writing' && <div role="progressbar" aria-label={job.name} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1 overflow-hidden rounded-full bg-fill"><div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} /></div>}
      </div>
      {stopped && <Button size="sm" icon={job.code === 'import_ask' ? Send : RotateCcw} onClick={() => retry(job.noteId)}>{t(job.code === 'import_ask' ? 'imports.send.ok' : 'common.retry')}</Button>}
      <IconButton icon={X} size={14} label={t(settled ? 'imports.forget' : 'imports.cancel', { name: job.name })} onClick={() => { imports.cancel({ noteId: job.noteId }).catch(toastError) }} />
    </div>
  )
}
/** The files on their way, and a way in for more. */
function Imports() {
  const { t } = useT()
  const jobs = useJobs()
  return (
    <section aria-label={t('imports.title')} className="mb-4 space-y-2">
      <Button size="sm" icon={FileUp} onClick={choose}>{t('imports.choose')}</Button>
      {jobs.map((j) => <Job key={j.noteId} job={j} />)}
    </section>
  )
}

/** Tells what a restore stopped, on whatever page that was. */
function Interrupted() {
  useEvent(importsContract, 'interrupted', ({ names }) => toast(t('imports.interrupted', { names: names.join(', ') }), { tone: 'error' }))
  return null
}

export default defineUi({
  id: 'imports',
  strings,
  commands: [{ id: 'imports.choose', label: 'imports.choose', icon: FileUp, run: choose }],
  slots: { home: { order: 40, component: Imports }, overlay: { order: 40, component: Interrupted } },
})
