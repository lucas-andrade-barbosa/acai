import { useState } from 'react'
import { notesContract } from '@shared/contracts/notes'
import type { Folder } from '@shared/types'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, Row, Section, Select, Switch, toastError } from '../../ui'
import { exportAll, pickImport, restoreBackup, saveBackup, size, transfer, useTransfer } from './store'

const notes = client(notesContract)

/** Rows whose buttons drop under the text when the window is narrow. */
function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  // the kit's row never wraps; here the controls go under the label, and under each other, before they overflow
  return <div className="wrap-anywhere [&>div]:flex-wrap [&>div]:gap-y-2 [&>div>div:last-child]:max-w-full [&>div>div:last-child]:shrink [&>div>div:last-child]:flex-wrap"><Row label={label} {...(hint ? { hint } : {})}>{children}</Row></div>
}

export function TransferPage() {
  const busy = useTransfer((s) => s.running !== null)
  return <><Running /><Import busy={busy} /><Export busy={busy} /><Backup busy={busy} /></>
}

function Running() {
  const { t } = useT()
  const running = useTransfer((s) => s.running)
  const progress = useTransfer((s) => s.progress)
  const stoppable = useTransfer((s) => s.stoppable)
  if (!running) return null
  const percent = progress?.total ? Math.round((progress.done / progress.total) * 100) : 0
  return (
    <div role="status" className="sticky top-0 z-10 mb-5 rounded-xl border border-line bg-elevated p-3 text-[13px] shadow-pop">
      <div className="flex justify-between"><span className="font-medium">{t(`transfer.running.${running}`)}</span>{progress && <span className="text-ink-2">{t('transfer.progress', { done: progress.done, total: progress.total })}</span>}</div>
      <div role="progressbar" aria-label={t(`transfer.running.${running}`)} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="mt-2 h-1.5 overflow-hidden rounded-full bg-fill">
        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      {running === 'import' && stoppable && (
        <div className="mt-2 flex items-center justify-between gap-3 text-[12px] text-ink-2">
          <span>{t('transfer.granola.keepOpen')}</span>
          <Button size="sm" onClick={() => void transfer.granolaStop()}>{t('transfer.granola.stop')}</Button>
        </div>
      )}
    </div>
  )
}

function Result({ children, label }: { children: React.ReactNode; label: string }) {
  return <div role="region" aria-label={label} className="selectable px-4 py-3 text-[13px]">{children}</div>
}

function Import({ busy }: { busy: boolean }) {
  const { t } = useT()
  const result = useTransfer((s) => s.imported)
  return (
    <Section title={t('transfer.import')} description={t('transfer.import.about')}>
      <Line label={t('transfer.import.files')} hint={t('transfer.import.files.hint')}><Button disabled={busy} onClick={() => void pickImport('files')}>{t('transfer.chooseFiles')}</Button></Line>
      <Line label={t('transfer.import.folder')} hint={t('transfer.import.folder.hint')}><Button disabled={busy} onClick={() => void pickImport('folder')}>{t('transfer.chooseFolder')}</Button></Line>
      <Line label={t('transfer.granola')} hint={t('transfer.granola.hint')}><Button disabled={busy} onClick={() => useTransfer.setState({ granola: true })}>{t('transfer.granola.button')}</Button></Line>
      {result && (
        <Result label={t('transfer.import')}>
          <p className="font-medium text-success">{t('transfer.result.imported', { n: result.imported })}</p>
          {!!result.completed && <p className="mt-0.5 text-success">{t('transfer.granola.completed', { n: result.completed })}</p>}
          {result.noTranscript && (
            <div role="alert" className="mt-1 text-warning">
              <p>{t('transfer.granola.noTranscript', { n: result.noTranscript.length })}</p>
              <ul className="mt-1 max-h-32 overflow-y-auto pl-4 text-[12px] text-ink-2">{result.noTranscript.slice(0, 500).map((name, i) => <li key={i} className="wrap-anywhere">{name}</li>)}</ul>
            </div>
          )}
          {result.stopped && (
            <p role="alert" className="mt-1 text-warning">
              {result.stopped === 'user' ? t('transfer.granola.stopped') : `${t('transfer.granola.failedMidway')} ${t(`error.${result.stopped}`)}`} {t('transfer.granola.resume')}
            </p>
          )}
          {(['skipped', 'failed'] as const).map((kind) => result[kind].length > 0 && (
            <details key={kind} open={kind === 'failed'} className="mt-1">
              <summary className={kind === 'failed' ? 'text-danger' : 'text-ink-2'}>{t(`transfer.result.${kind}`, { n: result[kind].length })}</summary>
              <ul className="mt-1 max-h-48 overflow-y-auto pl-4 text-[12px] text-ink-2">{result[kind].slice(0, 500).map((x, i) => <li key={i} className="wrap-anywhere">{x.name}: {t(`transfer.reason.${x.reason}`)}</li>)}</ul>
            </details>
          ))}
        </Result>
      )}
    </Section>
  )
}

function folderOptions(folders: Folder[]): { value: string; label: string }[] {
  const path = (f: Folder, seen = 0): string => {
    const parent = seen < 20 && folders.find((x) => x.id === f.parentId)
    return parent ? `${path(parent, seen + 1)} / ${f.name}` : f.name
  }
  return folders.map((f) => ({ value: f.id, label: path(f) })).sort((a, b) => a.label.localeCompare(b.label))
}

function Export({ busy }: { busy: boolean }) {
  const { t } = useT()
  const [folder, setFolder] = useState('all')
  const [audio, setAudio] = useState(false)
  const folders = useQuery('transfer:folders', () => notes.folders())
  useEvent(notesContract, 'foldersChanged', folders.reload)
  const result = useTransfer((s) => s.exported)
  const options = [{ value: 'all', label: t('transfer.export.all') }, ...folderOptions(folders.data ?? [])]
  const chosen = options.some((o) => o.value === folder) ? folder : 'all'
  return (
    <Section title={t('transfer.export')} description={t('transfer.export.about')}>
      <Line label={t('transfer.export.audio')}><Switch label={t('transfer.export.audio')} checked={audio} onChange={setAudio} /></Line>
      <Line label={t('transfer.export.what')}>
        <Select className="max-w-56" label={t('transfer.export.what')} value={chosen} onChange={setFolder} options={options} />
        <Button disabled={busy} onClick={() => void exportAll(chosen === 'all' ? null : chosen, audio)}>{t('transfer.export.button')}</Button>
      </Line>
      {result && (
        <Result label={t('transfer.export')}>
          <p className="font-medium text-success">{t('transfer.export.done', { n: result.notes })}</p>
          <p className="mt-0.5 text-[12px] break-all text-ink-2">{result.path}</p>
          {result.missing > 0 && <p className="mt-0.5 text-[12px] text-warning">{t('transfer.export.missing', { n: result.missing })}</p>}
        </Result>
      )}
    </Section>
  )
}


function Backup({ busy }: { busy: boolean }) {
  const { t, lang } = useT()
  const [audio, setAudio] = useState(false)
  const saved = useTransfer((s) => s.saved)
  const restored = useTransfer((s) => s.restored)
  const [auto, setAuto] = useSetting<boolean>('transfer.autoBackup')
  const [dir] = useSetting<string>('transfer.autoBackupDir')
  const [every, setEvery] = useSetting<number>('transfer.autoBackupEveryDays')
  const [keep] = useSetting<number>('transfer.autoBackupKeep')
  const [last] = useSetting<number>('transfer.lastAutoBackupAt')
  const [error] = useSetting<'' | 'missing_folder' | 'failed'>('transfer.autoBackupError')
  const [safety] = useSetting<string>('transfer.safetyCopy')
  const copies = useQuery(`transfer:copies:${busy}`, () => transfer.safetyCopies())
  const chooseDir = async (): Promise<boolean> => {
    try { return !!(await transfer.chooseBackupDir()) } catch (e) { toastError(e); return false }
  }
  // turning it on without a folder asks for one first
  const toggle = async (on: boolean) => { if (!on || dir || (await chooseDir())) setAuto(on) }
  return (
    <Section title={t('transfer.backup')} description={t('transfer.backup.about')}>
      <Line label={t('transfer.backup.audio')}><Switch label={t('transfer.backup.audio')} checked={audio} onChange={setAudio} /></Line>
      <Line label={t('transfer.backup.now')}><Button disabled={busy} onClick={() => void saveBackup(audio)}>{t('transfer.backup.button')}</Button></Line>
      {saved && <Result label={t('transfer.backup')}><p className="font-medium text-success">{t('transfer.backup.done', { size: size(saved.bytes) })}</p><p className="mt-0.5 text-[12px] break-all text-ink-2">{saved.path}</p></Result>}
      <Line label={t('transfer.restore')} hint={t('transfer.restore.hint')}><Button variant="danger" disabled={busy} onClick={() => void restoreBackup()}>{t('transfer.restore.button')}</Button></Line>
      {restored && <Result label={t('transfer.restore')}><p className="font-medium text-success">{t('transfer.restore.done', { n: restored.notes })}</p><p className="mt-0.5 text-[12px] break-all text-ink-2">{t('transfer.restore.safety', { path: restored.safetyCopy })}</p></Result>}
      {safety && <Line label={t('transfer.restore.undo')} hint={t('transfer.restore.undo.hint')}><Button disabled={busy} onClick={() => void restoreBackup({ undo: true })}>{t('transfer.restore.undo.button')}</Button></Line>}
      {!!copies.data?.count && <p className="px-4 py-2.5 text-[12px] text-ink-2">{t('transfer.restore.copies', { n: copies.data.count, size: size(copies.data.bytes) })}</p>}
      <Line label={t('transfer.auto')} hint={t('transfer.auto.hint')}><Switch label={t('transfer.auto')} checked={auto} onChange={(on) => void toggle(on)} /></Line>
      {auto && <>
        <Line label={t('transfer.auto.folder')} hint={dir || t('transfer.auto.noFolder')}><Button onClick={() => void chooseDir()}>{t('transfer.chooseFolder')}</Button></Line>
        <Line label={t('transfer.auto.every')} hint={`${t('transfer.auto.keep', { n: keep })} ${last ? t('transfer.auto.last', { date: new Date(last).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) }) : t('transfer.auto.never')}`}>
          <Select label={t('transfer.auto.every')} value={every === 7 ? '7' : '1'} onChange={(v) => setEvery(Number(v))} options={[{ value: '1', label: t('transfer.auto.daily') }, { value: '7', label: t('transfer.auto.weekly') }]} />
        </Line>
        {error && <p role="alert" className="px-4 py-2.5 text-[12px] text-danger">{t(`transfer.auto.${error}`)}</p>}
      </>}
    </Section>
  )
}
