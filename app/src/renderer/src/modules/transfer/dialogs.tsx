import { useState } from 'react'
import { CSV_FIELDS, transferContract, type CsvPreview } from '@shared/contracts/transfer'
import { useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { useQuery } from '../../core/query'
import { Button, Dialog, Select, Spinner, Switch, toast, toastError } from '../../ui'
import { GranolaDialog } from './granola'
import { closePreview, startImport, transfer, useTransfer, type CsvChoice } from './store'

/** Always mounted: progress arrives, and the dialogs open, wherever the person is. */
export function Overlay() {
  useEvent(transferContract, 'progress', (progress) => { if (useTransfer.getState().running === progress.op) useTransfer.setState({ progress }) })
  const granola = useTransfer((s) => s.granola)
  return <><ImportDialog />{granola && <GranolaDialog />}<RestoreScreen /></>
}

/** While a restore runs the window takes no input: what was typed meanwhile would be replaced. */
function RestoreScreen() {
  const { t } = useT()
  const restoring = useQuery('transfer:restoring', () => transfer.restoring())
  useEvent(transferContract, 'restoring', restoring.reload)
  const progress = useTransfer((s) => (s.progress?.op === 'restore' ? s.progress : null))
  return (
    <Dialog open={!!restoring.data} onClose={() => {}} title={t('transfer.restore.wait')} description={t('transfer.restore.wait.hint')} width={400}>
      <p role="status" className="flex items-center gap-2 text-[13px] text-ink-2"><Spinner />{progress && t('transfer.progress', { done: progress.done, total: progress.total })}</p>
    </Dialog>
  )
}

function ImportDialog() {
  const { t } = useT()
  const preview = useTransfer((s) => s.preview)
  const choices = useTransfer((s) => s.choices)
  if (!preview) return null
  const { counts } = preview
  const found = (['markdown', 'text', 'subtitles', 'acai'] as const).filter((k) => counts[k] > 0)
  const ready = found.length > 0 || preview.csv.some((c) => choices[c.key]?.include && Object.values(choices[c.key]!.mapping).some((v) => v !== null))
  return (
    <Dialog open onClose={closePreview} title={t('transfer.preview')} width={640}
      footer={<><Button variant="ghost" onClick={closePreview}>{t('common.cancel')}</Button><Button variant="primary" disabled={!ready} onClick={() => void startImport()}>{t('transfer.start')}</Button></>}>
      <div className="space-y-4 text-[13px]">
        {found.length > 0 && <ul>{found.map((k) => <li key={k}>{t(`transfer.count.${k}`, { n: counts[k] })}</li>)}</ul>}
        {!found.length && !preview.csv.length && <p>{t('transfer.nothing')}</p>}
        {counts.ignored > 0 && <p className="text-ink-2">{t('transfer.count.ignored', { n: counts.ignored })}</p>}
        {preview.failed.length > 0 && <ul className="text-danger">{preview.failed.map((f, i) => <li key={i} className="wrap-anywhere">{f.name}: {t(`transfer.reason.${f.reason}`)}</li>)}</ul>}
        {preview.csv.map((c) => <CsvCard key={c.key} csv={c} choice={choices[c.key]!} />)}
      </div>
    </Dialog>
  )
}

function CsvCard({ csv, choice }: { csv: CsvPreview; choice: CsvChoice }) {
  const { t } = useT()
  const change = (next: Partial<CsvChoice>) => useTransfer.setState((s) => ({ choices: { ...s.choices, [csv.key]: { ...choice, ...next } } }))
  const columns = [{ value: 'none', label: t('transfer.csv.none') }, ...csv.headers.map((h, i) => ({ value: String(i), label: h || `#${i + 1}` }))]
  const first = csv.sample[0] ?? []
  const mapped = CSV_FIELDS.filter((f) => choice.mapping[f] !== null)
  return (
    <section aria-label={csv.name} className="rounded-xl border border-line p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0"><p className="font-medium wrap-anywhere">{csv.name}</p><p className="text-[12px] text-ink-2">{t('transfer.csv.rows', { n: csv.rows })}</p></div>
        <Switch label={t('transfer.csv.include')} checked={choice.include} onChange={(include) => change({ include })} />
      </div>
      {choice.include && <>
        <p className="mt-3 text-[12px] font-medium text-ink-2">{t('transfer.csv.columns')}</p>
        <div className="mt-2 grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
          {CSV_FIELDS.map((f) => (
            <div key={f} className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 text-[12px]">{t(`transfer.field.${f}`)}</span>
              <Select className="w-44 shrink-0 overflow-hidden whitespace-nowrap" label={t(`transfer.field.${f}`)} options={columns} value={choice.mapping[f] === null ? 'none' : String(choice.mapping[f])}
                onChange={(v) => change({ mapping: { ...choice.mapping, [f]: v === 'none' ? null : Number(v) } })} />
            </div>
          ))}
          {csv.dateOrder && choice.mapping.date !== null && (
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 flex-1 text-[12px]">{t('transfer.csv.dates')}</span>
              <Select className="w-44 shrink-0" label={t('transfer.csv.dates')} value={choice.dateOrder} onChange={(dateOrder) => change({ dateOrder })} options={[{ value: 'dmy', label: t('transfer.csv.dmy') }, { value: 'mdy', label: t('transfer.csv.mdy') }]} />
            </div>
          )}
        </div>
        <p className="mt-3 text-[12px] font-medium text-ink-2">{t('transfer.csv.sample')}</p>
        {mapped.length ? (
          <dl className="selectable mt-1 space-y-0.5 rounded-lg bg-fill p-2 text-[12px]">
            {mapped.map((f) => <div key={f} className="flex gap-2"><dt className="w-32 shrink-0 text-ink-2">{t(`transfer.field.${f}`)}</dt><dd className="min-w-0 flex-1 truncate">{first[choice.mapping[f]!] ?? ''}</dd></div>)}
          </dl>
        ) : <p className="mt-1 text-[12px] text-ink-3">{t('transfer.csv.empty')}</p>}
      </>}
    </section>
  )
}

