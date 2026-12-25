import { useState } from 'react'
import { Copy, RotateCcw, ShieldCheck } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { RETENTION, RETENTION_DAYS, type Retention, type RetentionKind } from '@shared/contracts/privacy'
import { noticeSetting, noticeText } from '@shared/told'
import { client } from '../../core/api'
import { useT, type Lang } from '../../core/i18n'
import { useSetting } from '../../core/settings'
import { Button, confirm, Section, Select, Switch, Textarea, toast, toastError } from '../../ui'
import { Line } from './line'
import { useSoundKept } from './notice'
import { formatBytes, privacy } from './shared'
import { WeakKeys } from './weak-keys'

const app = client(appContract)

function Rule({ kind, setting }: { kind: RetentionKind; setting: string }) {
  const { t, lang } = useT()
  const [current] = useSetting<Retention>(setting)
  const [audioRule] = useSetting<Retention>('privacy.audioRetention')
  const [keep] = useSetting<boolean>('recording.keepSound')
  const change = async (period: Retention) => {
    try {
      let expected = 0, sound = 0, audioToo = false
      // a shorter rule deletes things: say how much first
      if (RETENTION_DAYS[period] < RETENTION_DAYS[current]) {
        const { count, notes, bytes } = await privacy.retentionImpact({ kind, period })
        const body = !count ? t('privacy.retention.ask.nothing')
          : kind === 'audio' ? t('privacy.retention.ask.audio', { n: count, size: formatBytes(bytes, lang) }) : t('privacy.retention.ask.transcripts', { n: notes, lines: count })
        // the words go, but the sound still says them: the same question can end both
        const heard = kind === 'transcripts' && RETENTION_DAYS[period] < RETENTION_DAYS[audioRule] ? await privacy.retentionImpact({ kind: 'audio', period }) : null
        const also = heard && (heard.count || keep) ? { label: heard.count ? t('privacy.retention.also.now', { n: heard.count, size: formatBytes(heard.bytes, lang) }) : t('privacy.retention.also'), set: (on: boolean) => { audioToo = on; sound = on ? heard.count : 0 } } : null
        const yes = await confirm({ title: t(count ? 'privacy.retention.ask' : 'privacy.retention.ask.none'), body, confirm: t(count ? 'privacy.retention.confirm' : 'common.save'), danger: count > 0 || !!heard?.count, ...(also ? { also } : {}) })
        if (!yes) return
        expected = count
      }
      // a recording in progress or a file in use leaves the rest for a later run
      const done = [(await privacy.setRetention({ kind, period })).count < expected, audioToo && (await privacy.setRetention({ kind: 'audio', period })).count < sound]
      if (done.some(Boolean)) toast(t('privacy.retention.later'))
    } catch (e) { toastError(e) }
  }
  const label = t(`privacy.retention.${kind}`)
  return (
    <Line label={label} hint={t(`privacy.retention.${kind}.hint`)}>
      <Select label={label} value={current} onChange={(v) => void change(v)} className="w-40" options={RETENTION.map((v) => ({ value: v, label: t(`privacy.period.${v}`) }))} />
    </Line>
  )
}

/** The person's own text, or the default while they have none. Saved as it is typed. */
function Notice({ language, sound }: { language: Lang; sound: boolean }) {
  const { t } = useT()
  const [own, setOwn] = useSetting<string>(noticeSetting(language))
  const standard = noticeText({ own: '', lang: language, sound }).text
  const [text, setText] = useState(own || standard)
  const change = (next: string) => { setText(next); setOwn(next.trim() && next !== standard ? next : '') }
  return (
    <div className="space-y-3 p-4">
      <Textarea aria-label={t('privacy.consent.text')} lang={language} value={text} maxLength={2000} rows={5} onChange={(e) => change(e.target.value)} onBlur={() => { if (!text.trim()) setText(standard) }} />
      {sound && text.trim() && text !== standard && <p role="note" className="text-[12px] text-ink-2">{t('privacy.consent.own')}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" icon={RotateCcw} disabled={text === standard} onClick={() => change(standard)}>{t('privacy.consent.reset')}</Button>
        <Button variant="primary" icon={Copy} onClick={() => void app.copy({ text }).then(() => toast(t('common.copied')), toastError)}>{t('common.copy')}</Button>
      </div>
    </div>
  )
}

export function PrivacyPage() {
  const { t, lang } = useT()
  const [language, setLanguage] = useState<Lang>(lang)
  const keep = useSoundKept()
  const [mask, setMask] = useSetting<boolean>('privacy.maskSensitive')
  const [redact, setRedact] = useSetting<boolean>('privacy.redactTranscripts')
  return (
    <>
      <Section title={t('privacy.telemetry')}>
        <div className="flex gap-3 p-4 text-[13px]"><ShieldCheck size={18} className="mt-0.5 shrink-0 text-success" aria-hidden /><p>{t('privacy.telemetry.body')}</p></div>
        <WeakKeys className="p-4" />
        <div className="p-4">
          <p className="text-[13px] font-medium">{t('privacy.leaves')}</p>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12px] text-ink-2">{(['ai', 'speech', 'calendar', 'integrations', 'whatsapp', 'mail', 'server', 'assistants', 'granola', 'downloads', 'updates'] as const).map((k) => <li key={k}>{t(`privacy.leaves.${k}`)}</li>)}</ul>
        </div>
      </Section>

      <Section title={t('privacy.leaves.mask')}>
        <Line label={t('privacy.leaves.mask.label')} hint={t('privacy.leaves.mask.hint')}>
          <Switch label={t('privacy.leaves.mask.label')} checked={!!mask} onChange={setMask} />
        </Line>
      </Section>

      <Section title={t('privacy.redact.section')}>
        <Line label={t('privacy.redact.new')} hint={t('privacy.redact.new.hint')}>
          <Switch label={t('privacy.redact.new')} checked={!!redact} onChange={setRedact} />
        </Line>
      </Section>

      <Section title={t('privacy.retention')} description={t('privacy.retention.hint')}>
        <Rule kind="transcripts" setting="privacy.transcriptRetention" />
        <Rule kind="audio" setting="privacy.audioRetention" />
      </Section>

      <Section title={t('privacy.consent')} description={t('privacy.consent.hint')}>
        <Line label={t('privacy.consent.language')}>
          <Select label={t('privacy.consent.language')} value={language} onChange={setLanguage} options={[{ value: 'pt-BR', label: 'Português (Brasil)' }, { value: 'en', label: 'English' }]} />
        </Line>
        <Notice key={`${language} ${keep}`} language={language} sound={keep} />
      </Section>
    </>
  )
}
