import { useEffect, useState } from 'react'
import { CalendarDays, CalendarPlus, Clock, ListChecks, Pencil, RefreshCw, Trash2, Video, X } from 'lucide-react'
import { appContract } from '@shared/contracts/app'
import { accessEnded, calendarContract, COMING_DAYS, type CalendarAccount, type CalendarEventView } from '@shared/contracts/calendar'
import type { NoteDetail } from '@shared/contracts/notes'
import { client, useEvent } from '../../core/api'
import { useT, type Lang } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery, type Query } from '../../core/query'
import { go } from '../../core/router'
import { useSetting } from '../../core/settings'
import { Button, Chip, confirm, cx, IconButton, Input, Popover, Row, Section, Spinner, Switch, toastError, toast } from '../../ui'
import { dayLabel } from './when'
import { Advanced, ByAddress, SignInSection } from './connect'
import { calendarConnections } from './connections'
import { Expired, NextMeeting, useSignInStatus } from './sign-in'
import { isService } from './sign-in-state'
import { EditEventHost } from './edit-event'
import { editEvent } from './edit-state'
import { CopyNotice } from './notice'
import { NewEventHost, Unconfirmed, useWritable } from './new-event'
import { newEvent } from './new-event-state'
import { FreeTimesHost } from './free-times'
import { openFreeTimes } from './free-times-state'

const calendar = client(calendarContract)
const app = client(appContract)

/** Reloads when the calendar changes, and every minute, so what has ended leaves the list. */
function useCalendar<T>(key: string, load: () => Promise<T>): Query<T> {
  const q = useQuery(key, load)
  useEvent(calendarContract, 'changed', q.reload)
  const { reload } = q
  useEffect(() => { const timer = setInterval(reload, 60_000); return () => clearInterval(timer) }, [reload])
  return q
}

const time = (at: number, lang: Lang): string => new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })
const range = (e: CalendarEventView, lang: Lang, allDay: string): string => (e.allDay ? allDay : `${time(e.startsAt, lang)} - ${time(e.endsAt, lang)}`)
async function openNote(eventId: string): Promise<void> {
  try { go(`/note/${(await calendar.openNote({ eventId })).noteId}`) } catch (e) { toastError(e) }
}
async function join(e: CalendarEventView): Promise<void> {
  try { await app.openExternal({ url: e.joinUrl! }) } catch (error) { toastError(error) }
  await openNote(e.id)
}

function EventRow({ event }: { event: CalendarEventView }) {
  const { t, lang } = useT()
  const minutes = Math.ceil((event.startsAt - Date.now()) / 60_000)
  const soon = !event.allDay && (minutes <= 0 ? t('calendar.now') : minutes <= 15 ? t('calendar.in', { n: minutes }) : null)
  const others = event.attendees.filter((a) => !a.self).map((a) => a.name ?? a.email)
  return (
    <li className="flex items-center gap-2">
      <button type="button" onClick={() => void openNote(event.id)} className="flex min-h-12 min-w-0 flex-1 items-stretch gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-fill">
        <span aria-hidden className="w-1 shrink-0 rounded-full bg-accent" style={event.color ? { background: event.color } : undefined} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{event.title || t('common.untitled')}</span>
          <span className="block truncate text-[12px] text-ink-3">
            {range(event, lang, t('calendar.allDay'))}
            {others.length > 0 && ` · ${others.slice(0, 3).join(', ')}${others.length > 3 ? ` +${others.length - 3}` : ''}`}
          </span>
        </span>
        {soon && <span className="self-center rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">{soon}</span>}
      </button>
      {(others.length > 0 || event.seriesId) && <IconButton icon={ListChecks} label={t('around.prepareNamed', { title: event.title || t('common.untitled') })} onClick={() => go(`/prepare/${encodeURIComponent(event.id)}`)} />}
      {event.mine && <IconButton icon={Pencil} label={t('calendar.edit.named', { title: event.title || t('common.untitled') })} onClick={() => editEvent(event.id)} />}
      {event.joinUrl && <Button size="sm" variant={soon ? 'primary' : 'soft'} icon={Video} aria-label={t('calendar.joinNamed', { title: event.title })} onClick={() => void join(event)}>{t('calendar.join')}</Button>}
    </li>
  )
}

function ComingUp() {
  const { t, lang } = useT()
  const accounts = useCalendar('calendar.accounts', () => calendar.accounts())
  const events = useCalendar('calendar.upcoming', () => calendar.upcoming({ days: COMING_DAYS, limit: 40 }))
  const writable = useWritable()
  const [all, setAll] = useState(false)
  const [hint, setHint] = useSetting<boolean>('calendar.homeHint')
  if (!accounts.data || !events.data) return null
  if (!accounts.data.length) {
    return hint === false ? null : (
      <div className="mb-6 flex items-center gap-3 rounded-xl border border-line bg-raised px-4 py-3">
        <CalendarDays size={18} className="shrink-0 text-ink-3" aria-hidden />
        <p className="min-w-0 flex-1 text-[13px] text-ink-2">{t('calendar.hint')}</p>
        <Button size="sm" onClick={() => go('/settings/calendar')}>{t('calendar.connectOne')}</Button>
        <IconButton icon={X} label={t('calendar.hint.dismiss')} onClick={() => setHint(false)} />
      </div>
    )
  }
  const shown = all ? events.data : events.data.slice(0, 4)
  const days = new Map<string, CalendarEventView[]>()
  // a meeting that started on an earlier day and is still going on belongs to today
  for (const e of shown) { const label = dayLabel(Math.max(e.startsAt, Date.now()), lang, t); days.set(label, [...(days.get(label) ?? []), e]) }
  return (
    <section aria-label={t('calendar.comingUp')} className="mb-7">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-[13px] font-semibold text-ink-2">{t('calendar.comingUp')}</h2>
        <div className="flex gap-1">
          {(!!writable?.length || accounts.data.some((a) => isService(a.kind))) && <IconButton icon={CalendarPlus} label={t('calendar.new')} onClick={() => newEvent()} />}
          <IconButton icon={Clock} label={t('calendar.free')} onClick={() => openFreeTimes()} />
          <IconButton icon={CalendarDays} label={t('calendar.settings')} onClick={() => go('/settings/calendar')} />
        </div>
      </div>
      {accounts.data.filter((a) => accessEnded(a.error) && isService(a.kind)).map((a) => <div key={a.id} className="mb-2 rounded-xl border border-line bg-raised"><Expired account={a} /></div>)}
      {!events.data.length ? <p className="rounded-xl border border-line px-4 py-3 text-[13px] text-ink-2">{t('calendar.nothing')}</p> : [...days].map(([day, list]) => (
        <div key={day} className="mb-2">
          <p className="px-2 py-1 text-[11px] font-medium text-ink-3 first-letter:uppercase">{day}</p>
          <ul>{list.map((e) => <EventRow key={e.id} event={e} />)}</ul>
        </div>
      ))}
      {events.data.length > 4 && <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? t('calendar.less') : t('calendar.more', { n: events.data.length - 4 })}</Button>}
    </section>
  )
}

/** A calendar read from an address or a file does not say who is reading it; the person can. */
function OwnAddress({ account }: { account: CalendarAccount }) {
  const { t } = useT()
  const [address, setAddress] = useState(account.ownAddress ?? '')
  const changed = address.trim().toLowerCase() !== (account.ownAddress ?? '')
  return (
    <form className="flex flex-wrap items-center gap-2 px-4 py-2 pl-8" onSubmit={(e) => { e.preventDefault(); calendar.setOwnAddress({ accountId: account.id, address }).catch(toastError) }}>
      <Input className="min-w-40 flex-1" type="email" aria-label={t('calendar.mineNamed', { name: account.name })} placeholder={t('calendar.mine')} value={address} onChange={(e) => setAddress(e.target.value)} />
      {changed && <Button size="sm" type="submit">{t('calendar.mine.save')}</Button>}
      <p className="w-full text-[12px] text-ink-3">{t('calendar.mine.hint')}</p>
    </form>
  )
}

function AccountCard({ account }: { account: CalendarAccount }) {
  const { t, lang } = useT()
  const remove = async () => {
    if (await confirm({ title: t('calendar.remove.title'), body: t('calendar.remove.body', { name: account.name }), confirm: t('calendar.remove'), danger: true })) calendar.remove({ id: account.id }).catch(toastError)
  }
  const expired = accessEnded(account.error) && isService(account.kind)
  const status = expired ? '' : account.error ? t(`error.${account.error}`) : account.lastSyncAt ? t('calendar.syncedAt', { time: time(account.lastSyncAt, lang) }) : ''
  return (
    <>
      <Row label={account.name} hint={`${t(`calendar.kind.${account.kind}`)}${account.canWrite ? ` · ${t('calendar.canWrite')}` : ''}${status ? ` · ${status}` : ''}`}>
        <IconButton icon={Trash2} label={t('calendar.removeNamed', { name: account.name })} onClick={() => void remove()} />
      </Row>
      <Expired account={account} />
      {account.calendars.map((c) => (
        <div key={c.id} className="flex items-center justify-between gap-4 px-4 py-2 pl-8">
          <span className="flex min-w-0 items-center gap-2 text-[13px]"><span aria-hidden className="size-2.5 shrink-0 rounded-full bg-accent" style={c.color ? { background: c.color } : undefined} /><span className="truncate">{c.name}</span></span>
          <Switch label={t('calendar.showNamed', { name: c.name })} checked={c.visible} onChange={(visible) => calendar.setCalendarVisible({ accountId: account.id, calendarId: c.id, visible }).catch(toastError)} />
        </div>
      ))}
      {(account.kind === 'ics' || account.kind === 'file') && <OwnAddress account={account} />}
    </>
  )
}

function CalendarSettings() {
  const { t } = useT()
  const accounts = useCalendar('calendar.settings.accounts', () => calendar.accounts())
  const status = useSignInStatus()
  const [busy, setBusy] = useState(false)
  const [alone, setAlone] = useSetting<boolean>('calendar.showWithoutPeople')
  const [record, setRecord] = useSetting<boolean>('calendar.linkRecordings')
  const [series, setSeries] = useSetting<boolean>('calendar.fileSeries')
  const [notice, setNotice] = useSetting<boolean>('calendar.notice')

  const refresh = async () => { setBusy(true); try { await calendar.sync() } catch (e) { toastError(e) } finally { setBusy(false) } }
  return (
    <>
      {accounts.loading || !status.data ? <Spinner /> : accounts.data?.length ? (
        <>
          <Section title={t('calendar.accounts')}>
            {accounts.data.map((a) => <AccountCard key={a.id} account={a} />)}
            <NextMeeting />
            <div className="px-4 py-2"><Button size="sm" variant="ghost" icon={RefreshCw} disabled={busy} className={cx(busy && '[&>svg]:animate-spin')} onClick={() => void refresh()}>{t('calendar.sync')}</Button></div>
          </Section>
          <SignInSection status={status.data} first={false} />
        </>
      ) : <SignInSection status={status.data} first />}
      {status.data && <ByAddress status={status.data} />}
      <Section title={t('calendar.options')}>
        <Row label={t('calendar.alone')} hint={t('calendar.alone.hint')}><Switch label={t('calendar.alone')} checked={alone} onChange={setAlone} /></Row>
        <Row label={t('calendar.linkRecordings')} hint={t('calendar.linkRecordings.hint')}><Switch label={t('calendar.linkRecordings')} checked={record} onChange={setRecord} /></Row>
        <Row label={t('calendar.fileSeries')} hint={t('calendar.fileSeries.hint')}><Switch label={t('calendar.fileSeries')} checked={series} onChange={setSeries} /></Row>
        <Row label={t('calendar.notice')} hint={t('calendar.notice.hint')}><Switch label={t('calendar.notice')} checked={!!notice} onChange={setNotice} /></Row>
      </Section>
      {status.data && <Advanced status={status.data} onSaved={status.reload} />}
    </>
  )
}

/** Says that a repeating meeting's note was filed by itself, and takes it back on request. */
function FiledNotice() {
  const { t, lang } = useT()
  useEvent(calendarContract, 'filed', ({ noteId, title, folders }) => {
    const names = (ids: string[]) => new Intl.ListFormat(lang).format(folders.filter((f) => ids.includes(f.id)).map((f) => f.name))
    const all = folders.map((f) => f.id)
    const undo = async () => {
      const { removed, sent, shared } = await calendar.undoFiling({ noteId, folderIds: all })
      if (!removed.length) { toast(t('calendar.filed.nothing')); return }
      const said = sent.length ? t('calendar.filed.sent', { folders: names(removed), rules: new Intl.ListFormat(lang).format(sent) }) : t('calendar.filed.undone', { folders: names(removed) })
      toast(shared.length ? `${said} ${t('calendar.filed.shared', { folders: names(shared) })}` : said, { stays: !!(sent.length || shared.length) })
    }
    toast(t(folders.length > 1 ? 'calendar.filed.many' : 'calendar.filed.one', { title: title || t('common.untitled'), folders: names(all) }), { stays: true, action: { label: t('common.undo'), run: () => { undo().catch(toastError) } } })
  })
  return null
}

/** Under a note's title: the event it belongs to, or a way to pick one. */
function EventChip({ note }: { note: NoteDetail }) {
  const { t, lang } = useT()
  const [open, setOpen] = useState(false)
  const event = useCalendar(`calendar.event:${note.eventId ?? ''}`, async () => (note.eventId ? calendar.event({ id: note.eventId }) : null))
  const accounts = useCalendar('calendar.chip.accounts', () => calendar.accounts())
  const choices = useCalendar(`calendar.suggestions:${note.id}:${open}`, async () => (open ? calendar.suggestions({ noteId: note.id }) : []))
  const link = (eventId: string | null) => { setOpen(false); calendar.link({ noteId: note.id, eventId }).catch(toastError) }
  const found = event.data
  if (!found && !accounts.data?.length) return null
  return (
    <Popover open={open} onOpenChange={setOpen} className="w-80" trigger={<Chip icon={CalendarDays}>{found ? `${dayLabel(found.startsAt, lang, t)}, ${range(found, lang, t('calendar.allDay'))}` : t('calendar.linkEvent')}</Chip>}>
      {found && (
        <div className="mb-2 space-y-2 border-b border-line pb-3">
          <p className="font-medium">{found.title || t('common.untitled')}</p>
          <p className="text-[12px] text-ink-2">{dayLabel(found.startsAt, lang, t)}, {range(found, lang, t('calendar.allDay'))}{found.status === 'cancelled' && ` · ${t('calendar.cancelled')}`}</p>
          {found.location && <p className="selectable text-[12px] break-words text-ink-2">{found.location}</p>}
          <div className="flex gap-2">
            {found.joinUrl && <Button size="sm" icon={Video} onClick={() => void app.openExternal({ url: found.joinUrl! }).catch(toastError)}>{t('calendar.join')}</Button>}
            <Button size="sm" variant="soft" icon={ListChecks} onClick={() => { setOpen(false); go(`/prepare/${encodeURIComponent(found.id)}`) }}>{t('around.prepare')}</Button>
            {found.mine && <Button size="sm" icon={Pencil} onClick={() => { setOpen(false); editEvent(found.id) }}>{t('calendar.edit')}</Button>}
            <Button size="sm" variant="ghost" onClick={() => link(null)}>{t('calendar.unlink')}</Button>
          </div>
          {!found.mine && found.status !== 'cancelled' && found.endsAt > Date.now() && <CopyNotice />}
        </div>
      )}
      <p className="px-1 pb-1 text-[11px] font-medium text-ink-3">{found ? t('calendar.other') : t('calendar.choose')}</p>
      {!choices.data?.filter((e) => e.id !== note.eventId).length ? <p className="px-1 py-1 text-[12px] text-ink-2">{t('calendar.noChoices')}</p> : (
        <ul className="max-h-64 overflow-y-auto">
          {choices.data.filter((e) => e.id !== note.eventId).map((e) => (
            <li key={e.id}><button type="button" onClick={() => link(e.id)} className="block w-full rounded-lg px-1.5 py-1 text-left hover:bg-fill"><span className="block truncate text-[13px]">{e.title || t('common.untitled')}</span><span className="block text-[11px] text-ink-3">{dayLabel(e.startsAt, lang, t)}, {range(e, lang, t('calendar.allDay'))}</span></button></li>
          ))}
        </ul>
      )}
    </Popover>
  )
}

export default defineUi({
  id: 'calendar',
  connections: calendarConnections,
  settings: [{ id: 'calendar', label: 'calendar.settings', icon: CalendarDays, order: 20, group: 'personal', component: CalendarSettings, keywords: 'agenda calendário calendar' }],
  commands: [{ id: 'calendar.new', label: 'calendar.new', icon: CalendarPlus, run: () => newEvent() }, { id: 'calendar.free', label: 'calendar.free', icon: Clock, keywords: 'disponibilidade availability horários', run: () => openFreeTimes() }],
  // in the note's language
  noteActions: [{ id: 'calendar.free', label: 'calendar.free', icon: Clock, order: 45, run: (note) => openFreeTimes(note.summaryLanguage) }],
  slots: { home: { order: 10, component: () => <><Unconfirmed /><ComingUp /></> }, noteHeader: { order: 10, component: EventChip }, overlay: { order: 25, component: () => <><NewEventHost /><EditEventHost /><FreeTimesHost /><FiledNotice /></> } },
  strings: {
    'pt-BR': {
      'calendar.settings': 'Calendário', 'calendar.conn.error': 'Com problema na leitura: {name}', 'calendar.guide.unread': 'A agenda foi adicionada, mas ainda não deu para ler os compromissos. O Açaí tenta de novo sozinho.', 'calendar.guide.missing': 'Não aparece para mim', 'calendar.guide.ways': 'O que dá para fazer:', 'calendar.guide.signIn': 'Entre com a sua conta {of}. É o jeito mais simples e não precisa do endereço.', 'calendar.guide.public': 'Não torne sua agenda pública para resolver isso: qualquer pessoa poderia ver seus compromissos.', 'calendar.guide.copyMessage': 'Copiar mensagem', 'calendar.guide.messageCopied': 'Mensagem copiada.', 'calendar.guide.restart': 'Começar de novo com outra conta', 'calendar.guide.google.hidden': 'A conta Google da sua empresa esconde esse endereço. Você não fez nada de errado.', 'calendar.guide.google.ask': 'Peça a quem cuida do Google na empresa. Envie esta mensagem:', 'calendar.guide.google.message': 'Olá! Quero conectar minha agenda do trabalho ao Açaí, um programa de notas que só lê a agenda, e nas configurações dela não aparece o “Endereço secreto no formato iCal”. Pelo que encontrei, ele aparece quando, no Admin console (admin.google.com), em Apps > Google Workspace > Agenda > Configurações de compartilhamento > opções de compartilhamento externo para agendas principais, está marcado “Compartilhar todas as informações sem que usuários externos possam alterar agendas” (ou uma opção mais aberta). Pode avaliar se dá para liberar para a minha conta? Pode levar até 24 horas para aparecer. Obrigado!', 'calendar.guide.google.personal': 'Use uma conta Google pessoal, se os compromissos que você quer ver estiverem nela.', 'calendar.guide.google.export': 'Traga um arquivo: na mesma página, em “Configurações da agenda”, clique em “Exportar agenda” e escolha o arquivo aqui. Ele não se atualiza sozinho.', 'calendar.guide.microsoft.hidden': 'A conta da sua empresa não deixa publicar a agenda. Você não fez nada de errado.', 'calendar.guide.microsoft.ask': 'Peça a quem cuida do Microsoft 365 na empresa. Envie esta mensagem:', 'calendar.guide.microsoft.message': 'Olá! Quero conectar minha agenda do trabalho ao Açaí, um programa de notas que só lê a agenda, e no Outlook não aparece a opção “Publicar um calendário”. Segundo a Microsoft, ela depende da política de compartilhamento da minha caixa incluir o domínio “Anonymous”. No Exchange admin center: Organization > Individual Sharing > abrir a política da minha caixa > “Sharing with a specific domain”: Anonymous > escolher o nível da agenda > Save. Pode avaliar se dá para liberar para a minha conta? Obrigado!', 'calendar.guide.microsoft.personal': 'Use uma conta pessoal (Outlook.com), se os compromissos que você quer ver estiverem nela.', 'calendar.guide.microsoft.export': 'Traga um arquivo: no Outlook clássico para Windows, abra o Calendário, vá em Arquivo > Salvar Calendário e escolha o arquivo aqui. Ele não se atualiza sozinho.', 'calendar.guide.hint': 'Passo a passo, com desenhos. O Açaí só lê a sua agenda.', 'calendar.guide.start': 'Conectar {name} passo a passo', 'calendar.guide.step': 'Passo {n} de {of}', 'calendar.guide.next': 'Próximo', 'calendar.guide.back': 'Voltar', 'calendar.guide.finish': 'Concluir', 'calendar.guide.connect': 'Conectar', 'calendar.guide.yourName': 'o seu nome', 'calendar.guide.google.title': 'Conectar o Google Agenda', 'calendar.guide.google.1': 'Abra as configurações do Google Agenda.', 'calendar.guide.google.open': 'Abrir o Google Agenda', 'calendar.guide.google.account': 'Confira, no canto de cima da página, se é a conta Google certa.', 'calendar.guide.google.2': 'Na lista da esquerda, desça até “Configurações das minhas agendas” e clique no seu nome.', 'calendar.guide.google.3': 'Logo abaixo do seu nome, clique em “Integrar agenda”.', 'calendar.guide.google.4': 'Em “Endereço secreto no formato iCal”, clique no ícone de copiar. Não é o endereço público, que fica acima dele.', 'calendar.guide.google.secret': 'Quem tem esse endereço vê sua agenda: não passe para ninguém.', 'calendar.guide.google.only': 'Se na página só aparecer o endereço público, sua empresa escondeu o secreto: clique em “Não aparece para mim”.', 'calendar.guide.google.draw.title': 'Configurações', 'calendar.guide.google.draw.general': 'Geral', 'calendar.guide.google.draw.mine': 'Configurações das minhas agendas', 'calendar.guide.google.draw.calendarSettings': 'Configurações da agenda', 'calendar.guide.google.draw.integrate': 'Integrar agenda', 'calendar.guide.google.draw.public': 'Endereço público no formato iCal', 'calendar.guide.google.draw.secret': 'Endereço secreto no formato iCal', 'calendar.guide.microsoft.title': 'Conectar o Outlook', 'calendar.guide.microsoft.1': 'Abra o calendário do Outlook no navegador.', 'calendar.guide.microsoft.work': 'Abrir: conta do trabalho', 'calendar.guide.microsoft.home': 'Abrir: conta pessoal', 'calendar.guide.microsoft.account': 'Confira se é a conta certa.', 'calendar.guide.microsoft.2': 'Clique na engrenagem (Configurações), depois em “Calendário” e em “Calendários compartilhados”.', 'calendar.guide.microsoft.3': 'Em “Publicar um calendário”, escolha sua agenda e “Pode exibir todos os detalhes”. Depois clique em “Publicar”.', 'calendar.guide.microsoft.4': 'Clique no link ICS (não no HTML) e escolha “Copiar link”.', 'calendar.guide.microsoft.secret': 'Quem tem esse link vê sua agenda: não passe para ninguém. Se não der para publicar, sua empresa pode não permitir.', 'calendar.guide.microsoft.draw.title': 'Calendário', 'calendar.guide.microsoft.draw.settings': 'Configurações', 'calendar.guide.microsoft.draw.calendar': 'Calendário', 'calendar.guide.microsoft.draw.shared': 'Calendários compartilhados', 'calendar.guide.microsoft.draw.publishTitle': 'Publicar um calendário', 'calendar.guide.microsoft.draw.choose': 'Selecione um calendário', 'calendar.guide.microsoft.draw.all': 'Pode exibir todos os detalhes', 'calendar.guide.microsoft.draw.publish': 'Publicar', 'calendar.guide.microsoft.draw.copy': 'Copiar link', 'calendar.guide.waiting': 'Depois de copiar, volte para o Açaí: ele pega o endereço sozinho.', 'calendar.guide.copied': 'Já copiei', 'calendar.guide.paste': 'Ou cole o endereço aqui', 'calendar.guide.page': 'O que foi copiado é o endereço de uma página, e não o da agenda. Volte e copie o que termina em .ics.', 'calendar.guide.found': 'Encontramos o endereço da sua agenda', 'calendar.guide.testing': 'Testando o endereço…', 'calendar.guide.nextEvent': 'Próximo compromisso: {title}. {when}.', 'calendar.guide.noEvent': 'Nenhum compromisso nos próximos 60 dias.', 'calendar.guide.again': 'Tentar de novo', 'calendar.guide.fail.public': 'Esse é o endereço público, e sua agenda não é pública. O certo é o “Endereço secreto no formato iCal”, logo abaixo dele. Se não há nada abaixo, clique em “Não aparece para mim”.', 'calendar.guide.fail.page': 'Esse é o endereço de uma página, e não o da agenda. Copie o que termina em .ics.', 'calendar.guide.fail.denied': 'A agenda recusou o acesso. Sua empresa pode não permitir, ou o endereço foi trocado: copie de novo.', 'calendar.guide.fail.offline': 'Sem internet. Confira a conexão e tente de novo.', 'calendar.guide.fail.noAnswer': 'A agenda não respondeu. Confira a internet e tente de novo.', 'calendar.guide.fail.other': 'Não deu para ler essa agenda. Copie o endereço de novo.', 'calendar.conn.group': 'Agenda', 'calendar.conn.google': 'Google Agenda', 'calendar.conn.microsoft': 'Outlook / Microsoft 365', 'calendar.conn.link': 'Agenda por link ou arquivo', 'calendar.conn.signIn.hint': 'Entre com a sua conta. O Açaí avisa antes das reuniões e dá nome às notas.', 'calendar.conn.address.hint': 'Conecte pelo endereço da agenda, em poucos passos. O Açaí só lê.', 'calendar.conn.link.hint': 'Para qualquer agenda que tenha um endereço (link) ou um arquivo .ics, como a do iCloud.', 'calendar.conn.connect': 'Conectar', 'calendar.conn.manage': 'Gerenciar', 'calendar.conn.ended': 'Precisa entrar de novo: {name}', 'calendar.free': 'Horários livres', 'calendar.free.hint': 'Calculados neste computador, pelos calendários que você mostra. Só os horários são copiados.', 'calendar.free.hours': 'Horário de trabalho', 'calendar.free.days': 'Dias de trabalho', 'calendar.free.from': 'Das', 'calendar.free.to': 'Até', 'calendar.free.badHours': 'Precisa ser depois do começo.', 'calendar.free.length': 'Duração', 'calendar.free.gap': 'Menor intervalo', 'calendar.free.minutes': '{n} min', 'calendar.free.zone': 'Fuso horário', 'calendar.free.zone.this': 'O deste computador', 'calendar.free.noCalendar': 'Nenhum calendário conectado e visível, então não dá para saber quando você está livre.', 'calendar.free.stale': 'Ainda não lido ou sem atualizar: {names}. Um horário daqui pode não estar livre.', 'calendar.free.none': 'Nenhum horário livre nas próximas duas semanas com essas opções.', 'calendar.free.tentative': '(talvez)', 'calendar.free.language': 'Idioma do texto', 'calendar.free.guestZone': 'Fuso da outra pessoa', 'calendar.free.guestZone.none': 'Não mostrar', 'calendar.free.preview': 'Texto que será copiado', 'calendar.comingUp': 'A seguir', 'calendar.today': 'Hoje', 'calendar.tomorrow': 'Amanhã', 'calendar.allDay': 'Dia inteiro',
      'calendar.now': 'Agora', 'calendar.in': 'Em {n} min', 'calendar.join': 'Entrar', 'calendar.joinNamed': 'Entrar em {title}', 'calendar.more': 'Ver mais {n}', 'calendar.less': 'Ver menos',
      'calendar.nothing': 'Nada marcado para os próximos dias. Se faltar algo, confira quais calendários estão visíveis.',
      'calendar.new': 'Novo evento', 'calendar.new.calendar': 'Calendário', 'calendar.new.title': 'Título', 'calendar.new.start': 'Começa', 'calendar.new.end': 'Termina',
      'calendar.new.guests': 'Convidados', 'calendar.new.guests.hint': 'E-mails separados por vírgula.', 'calendar.new.location': 'Local', 'calendar.new.description': 'Descrição',
      'calendar.new.badTimes': 'Precisa terminar depois de começar, em até duas semanas.', 'calendar.new.badGuests': 'Não dá para convidar {list}. Escreva só o endereço completo, como nome@empresa.com.br, sem acentos.',
      'calendar.new.invites': 'Será criado em {name}. Convites serão enviados por e-mail para: {list}.', 'calendar.new.noInvites': 'Será criado em {name}. Ninguém é convidado.',
      'calendar.new.cannot': 'Esta cópia do Açaí só lê agendas, então não dá para criar eventos por aqui. Crie na sua própria agenda.', 'calendar.new.create': 'Criar evento', 'calendar.new.createInvite': 'Criar e enviar convites', 'calendar.new.done': 'Evento criado.', 'calendar.new.open': 'Abrir na agenda',
      'calendar.new.zone': 'Horários no fuso deste computador: {zone}.', 'calendar.new.again': 'Tentar de novo', 'calendar.new.sending': 'Criando…', 'calendar.new.choose': 'Escolha a agenda',
      'calendar.new.skipped': 'Esse horário não existe nesse dia: o relógio pula para o horário de verão. Fica às {time}.',
      'calendar.new.missing': 'O evento não apareceu na agenda. Você pode tentar de novo.',
      'calendar.new.unseen.hidden': 'Essa agenda está escondida no Açaí, então ele não aparece aqui.', 'calendar.new.unseen.past': 'Ele já terminou, então não aparece em A seguir.',
      'calendar.new.unseen.later': 'Ele aparece em A seguir quando faltarem {n} dias.', 'calendar.new.unseen.alone': 'Os compromissos sem participantes estão escondidos no Açaí, então ele não aparece aqui.',
      'calendar.unconfirmed': 'Eventos sem confirmação', 'calendar.unconfirmed.dismiss': 'Dispensar', 'calendar.unconfirmed.dismissNamed': 'Dispensar o aviso sobre {title}',
      'calendar.unconfirmed.unknown': '“{title}” ({day}): o serviço não confirmou se o evento foi criado em {name}. O Açaí confere quando atualizar a agenda. Antes de fazer outro, olhe lá.',
      'calendar.unconfirmed.found': '“{title}” ({day}) foi criado em {name}.', 'calendar.unconfirmed.missing': '“{title}” ({day}) não está em {name}. Se ainda quiser o evento, crie de novo.',
      'error.calendar_write_denied': 'A permissão para criar eventos não foi dada. Nada mudou: o que já estava conectado continua como antes.', 'error.calendar_read_denied': 'O acesso à agenda não foi dado. Nada mudou.',
      'calendar.new.unsure': 'O serviço não confirmou: o evento pode já existir. Olhe na agenda antes de tentar de novo. Daqui vai o mesmo evento, com a mesma identificação, mas o serviço não garante que perceba a repetição.',
      'calendar.new.connect': 'Para criar eventos, conecte sua agenda entrando com a sua conta.',
      'calendar.new.noCalendar': 'Para criar eventos, o Açaí precisa da sua permissão. Até agora ele só lê a sua agenda.',
      'calendar.canWrite': 'pode criar eventos',
      'error.calendar_read_only': 'Essa agenda não permite criar eventos.', 'error.calendar_uncertain': 'O serviço não confirmou o evento.', 'error.calendar_sending': 'Um evento está sendo enviado para a agenda. Espere terminar e tente de novo.', 'error.calendar_refused': 'O serviço recusou o evento.',
      'calendar.edit': 'Editar evento', 'calendar.edit.named': 'Editar {title}', 'calendar.edit.in': 'Em {name}.', 'calendar.edit.next': 'Ver mudanças', 'calendar.edit.review': 'O que vai mudar', 'calendar.edit.back': 'Voltar',
      'calendar.edit.when': 'Quando', 'calendar.edit.empty': '(vazio)', 'calendar.edit.added': 'Entram: {list}.', 'calendar.edit.removed': 'Saem: {list}.',
      'calendar.edit.save': 'Salvar mudanças', 'calendar.edit.saveTell': 'Salvar e avisar', 'calendar.edit.saving': 'Salvando…', 'calendar.edit.done': 'Evento atualizado.',
      'calendar.edit.delete': 'Excluir evento', 'calendar.edit.deleteTell': 'Excluir e avisar', 'calendar.edit.deleting': 'Excluindo…', 'calendar.edit.deleted': 'Evento excluído.',
      'calendar.edit.delete.title': 'Excluir evento?', 'calendar.edit.delete.body': '“{title}” sai da agenda. O Açaí não desfaz isso. Suas notas ficam.',
      'calendar.edit.tell': 'Avisar os convidados por e-mail', 'calendar.edit.tell.must': 'Avisar os convidados',
      'calendar.edit.tell.on': 'O Google manda e-mail aos convidados.', 'calendar.edit.tell.off': 'O Açaí pede ao Google que não mande e-mail. Quem já foi convidado pode ver a mudança na própria agenda; quem não usa o Google pode ficar com os dados antigos.',
      'calendar.edit.tell.offDelete': 'O Açaí pede ao Google que não mande e-mail. Quem não usa o Google pode continuar com o evento na agenda e aparecer.',
      'calendar.edit.tell.offAdded': 'O Açaí pede ao Google que não mande e-mail: quem entra agora não recebe convite. Quem já foi convidado pode ver a mudança na própria agenda.',
      'calendar.edit.tell.outlook': 'O Outlook não deixa mudar um evento com convidados sem avisar. Ligue para continuar, ou faça a mudança no Outlook.',
      'calendar.edit.online': 'Esta reunião online guarda o link na descrição: mude a descrição no Outlook.', 'calendar.edit.plain': 'A descrição é salva como texto simples.',
      'calendar.edit.changed': 'O evento mudou na agenda. Este é o estado atual, com o que você alterou. Confira antes de salvar.',
      'calendar.edit.lost': 'A agenda não confirmou. Este é o estado atual do evento: confira o que já mudou antes de tentar de novo.',
      'calendar.edit.changed.unread': 'O evento mudou na agenda e nada foi salvo. Leia de novo para continuar: o que você alterou fica aqui.',
      'calendar.edit.lost.unread': 'A agenda não confirmou: pode ser que já tenha sido feito. Leia de novo antes de tentar outra vez. O que você alterou fica aqui.',
      'calendar.edit.again': 'Ler de novo', 'calendar.edit.twice': 'A tentativa anterior não foi confirmada e ainda pode chegar. Se você tentar de novo, os convidados podem ser avisados duas vezes.',
      'error.calendar_not_ours': 'Só dá para alterar aqui eventos criados pelo Açaí e que ainda são seus.', 'error.calendar_gone': 'Este evento não está mais na agenda.',
      'error.calendar_changed': 'O evento mudou na agenda. Abra de novo.', 'error.calendar_busy': 'Este evento já está sendo alterado.',
      'error.calendar_edit_uncertain': 'A agenda não confirmou a mudança.', 'error.calendar_must_tell': 'O Outlook sempre avisa os convidados. Permita o aviso, ou faça a mudança no Outlook.',
      'error.calendar_online': 'A descrição de uma reunião online só muda no Outlook.',
      'calendar.hint': 'Conecte sua agenda para ver as próximas reuniões aqui.', 'calendar.connectOne': 'Conectar agenda', 'calendar.hint.dismiss': 'Dispensar o convite',
      'calendar.accounts': 'Agendas conectadas', 'calendar.add': 'Adicionar agenda',
      'calendar.add.hint': 'As agendas são lidas direto do seu computador. Nada passa por um servidor do Açaí.',
      'calendar.link': 'Endereço privado da agenda (iCal)', 'calendar.link.placeholder': 'Cole o endereço .ics da sua agenda', 'calendar.addLink': 'Adicionar',
      'calendar.file': 'Arquivo de agenda', 'calendar.file.hint': 'Um arquivo .ics exportado. Ele não se atualiza sozinho.', 'calendar.chooseFile': 'Escolher arquivo',
      'calendar.signIn': 'Entrar com {name}',
      'calendar.add.first': 'Conecte sua agenda', 'calendar.otherWay': 'Outro jeito: pelo endereço da agenda',
      'calendar.signin.hint': 'O navegador abre a página do próprio serviço para você entrar. O Açaí só lê a sua agenda e nunca vê a sua senha.',
      'calendar.signin.write': 'O navegador abre a página do próprio serviço. Ela pede sua permissão para o Açaí ver, criar e mudar eventos. Ele só cria ou muda o que você mandar.',
      'calendar.warns': 'O Google ainda não conferiu o Açaí e mostra um aviso antes: para continuar, clique em “Avançado” e depois em “Acessar Açaí”.',
      'calendar.of.google': 'do Google', 'calendar.of.microsoft': 'da Microsoft', 'calendar.waiting': 'Termine de entrar na página {of}', 'calendar.waiting.hint': 'Ela abriu no seu navegador. Quando terminar, volte aqui: a agenda aparece sozinha. Se a página foi fechada, abra de novo.', 'calendar.waiting.again': 'Abrir a página de novo', 'calendar.again': 'Tentar de novo',
      'calendar.failed.oauth_denied': 'Nada foi conectado: a permissão não foi dada na página {of}. Se a conta é da empresa, talvez o administrador precise liberar.',
      'calendar.failed.oauth_timeout': 'Nada foi conectado: a página foi fechada, ou passou tempo demais.', 'calendar.failed.oauth_no_browser': 'Não foi possível abrir o navegador. Abra-o você e tente de novo.',
      'calendar.failed.oauth_unreachable': 'O serviço {of} não respondeu. Confira a internet e tente de novo.', 'calendar.failed.oauth_no_client': 'Esta cópia do Açaí não tem o botão para entrar com {name}. Remova a agenda e conecte pelo endereço dela.',
      'calendar.failed.calendar_read_denied': 'Nada foi conectado: faltou permitir a agenda. Na página {of}, marque todas as caixas antes de continuar.',
      'calendar.failed.calendar_write_denied': 'Nada mudou: faltou permitir a criação de eventos. Na página {of}, marque todas as caixas antes de continuar.',
      'calendar.failed.other': 'Não foi possível terminar de entrar com {name}. Nada mudou.',
      'calendar.signedIn': 'Agenda conectada: {name}', 'calendar.signedIn.other': 'Você entrou com {name}. A agenda {wanted} continua esperando você entrar com a conta dela.',
      'calendar.expired': 'O acesso à agenda {name} venceu, e ela parou de atualizar.', 'calendar.expired.named': 'Acesso vencido: {name}',
      'calendar.next.label': 'Próxima reunião', 'calendar.next': 'Próxima reunião: {title} · {when}', 'calendar.next.none': 'Nada marcado para os próximos dias.',
      'calendar.remind': 'O Açaí avisa {n} min antes de cada reunião.', 'calendar.remind.start': 'O Açaí avisa quando cada reunião começa.', 'calendar.remind.off': 'Os avisos antes das reuniões estão desligados.', 'calendar.remind.turnOn': 'Ligar avisos',
      'calendar.continue': 'Continuar com {name}',
      
      
      'calendar.byLink': 'Conectar pelo endereço da agenda', 'calendar.byLink.hint': 'Você copia um endereço na sua agenda e cola aqui. O Açaí só lê, não muda nada nela.',
      
      
      
      
      
      
      
      
      'calendar.advanced': 'Avançado', 'calendar.advanced.hint': 'Só para quem registrou um aplicativo próprio no Google ou na Microsoft. Ele passa a ser usado nas próximas entradas, no lugar do que veio com o Açaí. As agendas conectadas com o que veio no Açaí continuam como estão.',
      'calendar.client.saved': 'Salvo. Vale para a próxima vez que você entrar.', 'calendar.client.removed': 'Removido.', 'calendar.client.remove': 'Parar de usar', 'calendar.client.remove.title': 'Parar de usar o seu aplicativo?',
      'calendar.client.remove.body': 'O que você conectou com ele ({name}) deixa de funcionar até você entrar de novo: agendas e, se houver, documentos e rascunhos de e-mail.',
      'calendar.clientId': 'ID do cliente (client ID)', 'calendar.clientSecret': 'Chave secreta do cliente', 'calendar.tenant': 'ID ou domínio da organização (só se o app for exclusivo dela)',
      'calendar.link.plain': 'Este endereço não é criptografado (http): quem estiver na mesma rede pode ver sua agenda. Prefira um endereço https.', 'calendar.saveClient': 'Salvar',
      'calendar.client.google': 'Informe o ID e a chave de um cliente OAuth do tipo “App para computador” criado no Google Cloud. O passo a passo está em docs/connectors/google.md.',
      'calendar.client.microsoft': 'Informe o ID de um aplicativo registrado no Microsoft Entra como cliente público. O passo a passo está em docs/connectors/microsoft.md.',
      'calendar.kind.ics': 'Endereço iCal', 'calendar.kind.file': 'Arquivo .ics', 'calendar.kind.google': 'Google Agenda', 'calendar.kind.microsoft': 'Microsoft 365',
      'calendar.syncedAt': 'Atualizada às {time}', 'calendar.sync': 'Atualizar agora', 'calendar.showNamed': 'Mostrar {name}',
      'calendar.remove': 'Remover', 'calendar.removeNamed': 'Remover {name}', 'calendar.remove.title': 'Remover agenda?', 'calendar.remove.body': '“{name}” e seus eventos saem do Açaí. Suas notas ficam.',
      'calendar.mine': 'Seu e-mail nesta agenda', 'calendar.mineNamed': 'Seu e-mail na agenda {name}', 'calendar.mine.save': 'Salvar',
      'calendar.mine.hint': 'Preencha se a agenda for sua: reuniões que você recusou deixam de aparecer.', 'error.calendar_bad_address': 'Isso não é um endereço de e-mail.',
      'calendar.notice': 'Começar eventos novos com o aviso aos participantes', 'calendar.notice.hint': 'O texto de Privacidade já aparece na descrição dos eventos que você cria pelo Açaí. Você pode mudar ou tirar antes de criar.',
      'calendar.notice.add': 'Incluir aviso aos participantes', 'calendar.notice.update': 'Atualizar o aviso', 'calendar.notice.old': 'O aviso na descrição não é igual ao de hoje.', 'calendar.notice.remove': 'Tirar o aviso da descrição', 'calendar.notice.long': 'O aviso não cabe: a descrição já está quase no limite.',
      'calendar.notice.copy': 'Copiar aviso aos participantes', 'calendar.notice.copy.hint': 'O Açaí não muda a descrição deste evento. Cole o aviso na agenda ou no convite.',
      'calendar.options': 'Opções', 'calendar.alone': 'Mostrar compromissos sem participantes', 'calendar.alone.hint': 'Inclui eventos que são só seus e não têm link de chamada.',
      'calendar.fileSeries': 'Guardar reuniões que se repetem na mesma pasta', 'calendar.fileSeries.hint': 'A nota vai sozinha para a pasta onde ficou a nota da vez anterior. Um aviso deixa desfazer.', 'calendar.filed.one': '“{title}” foi para a pasta {folders}, como da última vez.', 'calendar.filed.many': '“{title}” foi para as pastas {folders}, como da última vez.', 'calendar.filed.undone': 'Desfeito: a nota saiu de {folders}.', 'calendar.filed.sent': 'A nota saiu de {folders}, mas já tinha sido enviada pela automação {rules}. Esse envio não dá para desfazer por aqui.', 'calendar.filed.shared': 'Ela já tinha ido para a pasta compartilhada {folders}, e quem tem acesso pode ter visto. O Açaí está retirando de lá; sem internet, isso acontece quando a conexão voltar.', 'calendar.filed.nothing': 'Não havia o que desfazer: a nota já tinha saído da pasta.', 'calendar.linkRecordings': 'Ligar gravações ao evento do momento', 'calendar.linkRecordings.hint': 'Vale para o evento em andamento ou que começa em até 15 minutos. A nota recebe o título e os participantes dele. Dá para trocar ou tirar o evento embaixo do título da nota.',
      'calendar.linkEvent': 'Vincular evento', 'calendar.unlink': 'Desvincular', 'calendar.other': 'Trocar por outro evento', 'calendar.choose': 'Eventos próximos desta nota', 'calendar.noChoices': 'Nenhum evento perto deste horário.', 'calendar.cancelled': 'Cancelado',
      'error.calendar_not_ics': 'Isso não é uma agenda no formato iCal.', 'error.calendar_bad_link': 'Esse endereço de agenda não é válido.', 'error.calendar_unreachable': 'Não foi possível acessar a agenda agora.',
      'error.calendar_too_slow': 'Essa agenda é grande ou complexa demais para ser lida.', 'error.calendar_bad_redirect': 'O endereço da agenda redireciona para um lugar não permitido.',
      'error.calendar_forbidden': 'A conta não permite ler esta agenda.', 'error.calendar_not_found': 'Essa agenda já foi removida.', 'error.event_not_found': 'Este evento não está mais na agenda.',
      'error.auth_expired': 'A autorização expirou. Conecte de novo.', 'error.oauth_failed': 'Não foi possível concluir o acesso.', 'error.oauth_denied': 'O acesso não foi autorizado.',
      'error.oauth_timeout': 'O acesso demorou demais. Tente de novo.', 'error.oauth_no_client': 'Esta cópia do Açaí não tem a entrada por esse serviço.', 'error.oauth_port': 'A porta usada para o acesso está ocupada.',
    },
    en: {
      'calendar.settings': 'Calendar', 'calendar.conn.error': 'Could not be read: {name}', 'calendar.guide.unread': 'The calendar was added, but its events could not be read yet. Açaí tries again by itself.', 'calendar.guide.missing': 'I do not see it', 'calendar.guide.ways': 'What you can do:', 'calendar.guide.signIn': 'Sign in with your {name} account. It is the simplest way and needs no address.', 'calendar.guide.public': 'Do not make your calendar public to get around this: anyone could see your events.', 'calendar.guide.copyMessage': 'Copy message', 'calendar.guide.messageCopied': 'Message copied.', 'calendar.guide.restart': 'Start again with another account', 'calendar.guide.google.hidden': 'Your company’s Google account hides this address. You did nothing wrong.', 'calendar.guide.google.ask': 'Ask whoever runs Google at your company. Send them this message:', 'calendar.guide.google.message': 'Hello! I want to connect my work calendar to Açaí, a note-taking program that only reads the calendar, and its settings do not show the “Secret address in iCal format”. From what I found, it appears when, in the Admin console (admin.google.com), under Apps > Google Workspace > Calendar > Sharing settings > External sharing options for primary calendars, “Share all information, but outsiders cannot change calendars” (or a more open option) is selected. Could you check whether this can be allowed for my account? It can take up to 24 hours to show. Thank you!', 'calendar.guide.google.personal': 'Use a personal Google account, if the events you want to see are in it.', 'calendar.guide.google.export': 'Bring a file: on the same page, under “Calendar settings”, click “Export calendar” and choose the file here. It does not update by itself.', 'calendar.guide.microsoft.hidden': 'Your company’s account does not allow publishing the calendar. You did nothing wrong.', 'calendar.guide.microsoft.ask': 'Ask whoever runs Microsoft 365 at your company. Send them this message:', 'calendar.guide.microsoft.message': 'Hello! I want to connect my work calendar to Açaí, a note-taking program that only reads the calendar, and Outlook does not show “Publish a calendar”. According to Microsoft, it depends on the sharing policy of my mailbox including the “Anonymous” domain. In the Exchange admin center: Organization > Individual Sharing > open my mailbox’s policy > “Sharing with a specific domain”: Anonymous > choose the calendar level > Save. Could you check whether this can be allowed for my account? Thank you!', 'calendar.guide.microsoft.personal': 'Use a personal account (Outlook.com), if the events you want to see are in it.', 'calendar.guide.microsoft.export': 'Bring a file: in classic Outlook for Windows, open the Calendar, go to File > Save Calendar and choose the file here. It does not update by itself.', 'calendar.guide.hint': 'Step by step, with drawings. Açaí only reads your calendar.', 'calendar.guide.start': 'Connect {name} step by step', 'calendar.guide.step': 'Step {n} of {of}', 'calendar.guide.next': 'Next', 'calendar.guide.back': 'Back', 'calendar.guide.finish': 'Done', 'calendar.guide.connect': 'Connect', 'calendar.guide.yourName': 'your name', 'calendar.guide.google.title': 'Connect Google Calendar', 'calendar.guide.google.1': 'Open the Google Calendar settings.', 'calendar.guide.google.open': 'Open Google Calendar', 'calendar.guide.google.account': 'Check, at the top corner of the page, that it is the right Google account.', 'calendar.guide.google.2': 'In the list on the left, scroll down to “Settings for my calendars” and click your name.', 'calendar.guide.google.3': 'Just below your name, click “Integrate calendar”.', 'calendar.guide.google.4': 'At “Secret address in iCal format”, click the copy icon. It is not the public address, which is above it.', 'calendar.guide.google.secret': 'Whoever has this address sees your calendar: do not give it to anyone.', 'calendar.guide.google.only': 'If the page shows only the public address, your company hid the secret one: click “I do not see it”.', 'calendar.guide.google.draw.title': 'Settings', 'calendar.guide.google.draw.general': 'General', 'calendar.guide.google.draw.mine': 'Settings for my calendars', 'calendar.guide.google.draw.calendarSettings': 'Calendar settings', 'calendar.guide.google.draw.integrate': 'Integrate calendar', 'calendar.guide.google.draw.public': 'Public address in iCal format', 'calendar.guide.google.draw.secret': 'Secret address in iCal format', 'calendar.guide.microsoft.title': 'Connect Outlook', 'calendar.guide.microsoft.1': 'Open the Outlook calendar in your browser.', 'calendar.guide.microsoft.work': 'Open: work account', 'calendar.guide.microsoft.home': 'Open: personal account', 'calendar.guide.microsoft.account': 'Check that it is the right account.', 'calendar.guide.microsoft.2': 'Click the gear (Settings), then “Calendar” and “Shared calendars”.', 'calendar.guide.microsoft.3': 'Under “Publish a calendar”, choose your calendar and “Can view all details”. Then click “Publish”.', 'calendar.guide.microsoft.4': 'Click the ICS link (not the HTML one) and choose “Copy link”.', 'calendar.guide.microsoft.secret': 'Whoever has this link sees your calendar: do not give it to anyone. If you cannot publish, your company may not allow it.', 'calendar.guide.microsoft.draw.title': 'Calendar', 'calendar.guide.microsoft.draw.settings': 'Settings', 'calendar.guide.microsoft.draw.calendar': 'Calendar', 'calendar.guide.microsoft.draw.shared': 'Shared calendars', 'calendar.guide.microsoft.draw.publishTitle': 'Publish a calendar', 'calendar.guide.microsoft.draw.choose': 'Select a calendar', 'calendar.guide.microsoft.draw.all': 'Can view all details', 'calendar.guide.microsoft.draw.publish': 'Publish', 'calendar.guide.microsoft.draw.copy': 'Copy link', 'calendar.guide.waiting': 'After copying, come back to Açaí: it picks the address up by itself.', 'calendar.guide.copied': 'I have copied it', 'calendar.guide.paste': 'Or paste the address here', 'calendar.guide.page': 'What was copied is the address of a page, not of the calendar. Go back and copy the one that ends in .ics.', 'calendar.guide.found': 'We found your calendar’s address', 'calendar.guide.testing': 'Testing the address…', 'calendar.guide.nextEvent': 'Next event: {title}. {when}.', 'calendar.guide.noEvent': 'No events in the next 60 days.', 'calendar.guide.again': 'Try again', 'calendar.guide.fail.public': 'That is the public address, and your calendar is not public. The right one is the “Secret address in iCal format”, just below it. If there is nothing below it, click “I do not see it”.', 'calendar.guide.fail.page': 'That is the address of a page, not of the calendar. Copy the one that ends in .ics.', 'calendar.guide.fail.denied': 'The calendar refused access. Your company may not allow it, or the address was changed: copy it again.', 'calendar.guide.fail.offline': 'No internet. Check your connection and try again.', 'calendar.guide.fail.noAnswer': 'The calendar did not answer. Check the internet and try again.', 'calendar.guide.fail.other': 'This calendar could not be read. Copy the address again.', 'calendar.conn.group': 'Calendar', 'calendar.conn.google': 'Google Calendar', 'calendar.conn.microsoft': 'Outlook / Microsoft 365', 'calendar.conn.link': 'Calendar by link or file', 'calendar.conn.signIn.hint': 'Sign in with your account. Açaí reminds you before meetings and names the notes.', 'calendar.conn.address.hint': 'Connect by the calendar’s address, in a few steps. Açaí only reads.', 'calendar.conn.link.hint': 'For any calendar that has an address (link) or an .ics file, such as iCloud.', 'calendar.conn.connect': 'Connect', 'calendar.conn.manage': 'Manage', 'calendar.conn.ended': 'Sign in again: {name}', 'calendar.free': 'Free times', 'calendar.free.hint': 'Worked out on this computer, from the calendars you show. Only times are copied.', 'calendar.free.hours': 'Working hours', 'calendar.free.days': 'Working days', 'calendar.free.from': 'From', 'calendar.free.to': 'To', 'calendar.free.badHours': 'Has to be after the start.', 'calendar.free.length': 'Length', 'calendar.free.gap': 'Shortest gap', 'calendar.free.minutes': '{n} min', 'calendar.free.zone': 'Time zone', 'calendar.free.zone.this': 'This computer’s', 'calendar.free.noCalendar': 'No calendar is connected and shown, so there is no telling when you are free.', 'calendar.free.stale': 'Not read yet or not updated: {names}. A time here may not be free.', 'calendar.free.none': 'No free time in the next two weeks with these choices.', 'calendar.free.tentative': '(maybe)', 'calendar.free.language': 'Language of the text', 'calendar.free.guestZone': 'The other person’s time zone', 'calendar.free.guestZone.none': 'Do not show', 'calendar.free.preview': 'Text to be copied', 'calendar.comingUp': 'Coming up', 'calendar.today': 'Today', 'calendar.tomorrow': 'Tomorrow', 'calendar.allDay': 'All day',
      'calendar.now': 'Now', 'calendar.in': 'In {n} min', 'calendar.join': 'Join', 'calendar.joinNamed': 'Join {title}', 'calendar.more': 'Show {n} more', 'calendar.less': 'Show less',
      'calendar.nothing': 'Nothing scheduled for the next few days. If something is missing, check which calendars are shown.',
      'calendar.new': 'New event', 'calendar.new.calendar': 'Calendar', 'calendar.new.title': 'Title', 'calendar.new.start': 'Starts', 'calendar.new.end': 'Ends',
      'calendar.new.guests': 'Guests', 'calendar.new.guests.hint': 'E-mail addresses, separated by commas.', 'calendar.new.location': 'Location', 'calendar.new.description': 'Description',
      'calendar.new.badTimes': 'It has to end after it starts, within two weeks.', 'calendar.new.badGuests': '{list} cannot be invited. Type only the full address, like name@company.com, without accents.',
      'calendar.new.invites': 'It will be created in {name}. Invitations will be e-mailed to: {list}.', 'calendar.new.noInvites': 'It will be created in {name}. Nobody is invited.',
      'calendar.new.cannot': 'This copy of Açaí only reads calendars, so events cannot be created here. Create them in your own calendar.', 'calendar.new.create': 'Create event', 'calendar.new.createInvite': 'Create and send invitations', 'calendar.new.done': 'Event created.', 'calendar.new.open': 'Open in the calendar',
      'calendar.new.zone': 'Times are in this computer’s time zone: {zone}.', 'calendar.new.again': 'Try again', 'calendar.new.sending': 'Creating…', 'calendar.new.choose': 'Choose a calendar',
      'calendar.new.skipped': 'This time does not exist on that day: the clock jumps ahead for summer time. It becomes {time}.',
      'calendar.new.missing': 'The event did not show up in the calendar. You can try again.',
      'calendar.new.unseen.hidden': 'This calendar is hidden in Açaí, so it does not show here.', 'calendar.new.unseen.past': 'It has already ended, so it does not show in Coming up.',
      'calendar.new.unseen.later': 'It shows in Coming up when it is {n} days away.', 'calendar.new.unseen.alone': 'Events without participants are hidden in Açaí, so it does not show here.',
      'calendar.unconfirmed': 'Unconfirmed events', 'calendar.unconfirmed.dismiss': 'Dismiss', 'calendar.unconfirmed.dismissNamed': 'Dismiss the notice about {title}',
      'calendar.unconfirmed.unknown': '“{title}” ({day}): the service did not confirm whether the event was created in {name}. Açaí checks when it updates the calendar. Before making another, look there.',
      'calendar.unconfirmed.found': '“{title}” ({day}) was created in {name}.', 'calendar.unconfirmed.missing': '“{title}” ({day}) is not in {name}. If you still want the event, create it again.',
      'error.calendar_write_denied': 'Permission to create events was not given. Nothing changed: what was connected stays as it was.', 'error.calendar_read_denied': 'Access to the calendar was not given. Nothing changed.',
      'calendar.new.unsure': 'The service did not confirm: the event may already exist. Look in your calendar before trying again. From here the same event goes again, with the same identifier, but the service does not guarantee that it notices the repetition.',
      'calendar.new.connect': 'To create events, connect your calendar by signing in to your account.',
      'calendar.new.noCalendar': 'To create events, Açaí needs your permission. So far it only reads your calendar.',
      'calendar.canWrite': 'can create events',
      'error.calendar_read_only': 'This calendar does not allow creating events.', 'error.calendar_uncertain': 'The service did not confirm the event.', 'error.calendar_sending': 'An event is being sent to the calendar. Wait for it to finish and try again.', 'error.calendar_refused': 'The service refused the event.',
      'calendar.edit': 'Edit event', 'calendar.edit.named': 'Edit {title}', 'calendar.edit.in': 'In {name}.', 'calendar.edit.next': 'Review changes', 'calendar.edit.review': 'What will change', 'calendar.edit.back': 'Back',
      'calendar.edit.when': 'When', 'calendar.edit.empty': '(empty)', 'calendar.edit.added': 'Added: {list}.', 'calendar.edit.removed': 'Removed: {list}.',
      'calendar.edit.save': 'Save changes', 'calendar.edit.saveTell': 'Save and tell guests', 'calendar.edit.saving': 'Saving…', 'calendar.edit.done': 'Event updated.',
      'calendar.edit.delete': 'Delete event', 'calendar.edit.deleteTell': 'Delete and tell guests', 'calendar.edit.deleting': 'Deleting…', 'calendar.edit.deleted': 'Event deleted.',
      'calendar.edit.delete.title': 'Delete event?', 'calendar.edit.delete.body': '“{title}” leaves the calendar. Açaí cannot undo this. Your notes stay.',
      'calendar.edit.tell': 'E-mail the guests about it', 'calendar.edit.tell.must': 'Tell the guests',
      'calendar.edit.tell.on': 'Google e-mails the guests.', 'calendar.edit.tell.off': 'Açaí asks Google to send no e-mail. Those already invited may see the change in their own calendar; those who do not use Google may keep the old details.',
      'calendar.edit.tell.offDelete': 'Açaí asks Google to send no e-mail. Those who do not use Google may still have the event in their calendar and show up.',
      'calendar.edit.tell.offAdded': 'Açaí asks Google to send no e-mail: those added now get no invitation. Those already invited may see the change in their own calendar.',
      'calendar.edit.tell.outlook': 'Outlook does not let an event with guests change without telling them. Turn this on to continue, or make the change in Outlook.',
      'calendar.edit.online': 'This online meeting keeps its link in the description: change the description in Outlook.', 'calendar.edit.plain': 'The description is saved as plain text.',
      'calendar.edit.changed': 'The event changed in the calendar. This is how it is now, with what you changed. Check before saving.',
      'calendar.edit.lost': 'The calendar did not confirm. This is how the event is now: check what already changed before trying again.',
      'calendar.edit.changed.unread': 'The event changed in the calendar and nothing was saved. Read it again to continue: what you changed stays here.',
      'calendar.edit.lost.unread': 'The calendar did not confirm: it may already be done. Read it again before trying once more. What you changed stays here.',
      'calendar.edit.again': 'Read again', 'calendar.edit.twice': 'The earlier try was not confirmed and may still arrive. If you try again, the guests may be told twice.',
      'error.calendar_not_ours': 'Only events that Açaí created and that are still yours can be changed here.', 'error.calendar_gone': 'This event is no longer in the calendar.',
      'error.calendar_changed': 'The event changed in the calendar. Open it again.', 'error.calendar_busy': 'This event is being changed already.',
      'error.calendar_edit_uncertain': 'The calendar did not confirm the change.', 'error.calendar_must_tell': 'Outlook always tells the guests. Allow it, or make the change in Outlook.',
      'error.calendar_online': 'The description of an online meeting can only be changed in Outlook.',
      'calendar.hint': 'Connect your calendar to see your next meetings here.', 'calendar.connectOne': 'Connect calendar', 'calendar.hint.dismiss': 'Dismiss this invitation',
      'calendar.accounts': 'Connected calendars', 'calendar.add': 'Add a calendar',
      'calendar.add.hint': 'Calendars are read straight from your computer. Nothing goes through an Açaí server.',
      'calendar.link': 'Private calendar address (iCal)', 'calendar.link.placeholder': 'Paste your calendar’s .ics address', 'calendar.addLink': 'Add',
      'calendar.file': 'Calendar file', 'calendar.file.hint': 'An exported .ics file. It does not update by itself.', 'calendar.chooseFile': 'Choose file',
      'calendar.signIn': 'Sign in with {name}',
      'calendar.add.first': 'Connect your calendar', 'calendar.otherWay': 'Another way: by the calendar’s address',
      'calendar.signin.hint': 'Your browser opens the service’s own page for you to sign in. Açaí only reads your calendar and never sees your password.',
      'calendar.signin.write': 'Your browser opens the service’s own page. It asks you to let Açaí see, create and change events. Açaí only creates or changes what you tell it to.',
      'calendar.warns': 'Google has not reviewed Açaí yet and shows a warning first: to go on, click “Advanced” and then “Go to Açaí”.',
      'calendar.of.google': 'of Google', 'calendar.of.microsoft': 'of Microsoft', 'calendar.waiting': 'Finish signing in on the {name} page', 'calendar.waiting.hint': 'It opened in your browser. When you are done, come back here: the calendar shows up by itself. If the page was closed, open it again.', 'calendar.waiting.again': 'Open the page again', 'calendar.again': 'Try again',
      'calendar.failed.oauth_denied': 'Nothing was connected: permission was not given on the {name} page. If it is a company account, the administrator may have to allow it.',
      'calendar.failed.oauth_timeout': 'Nothing was connected: the page was closed, or it took too long.', 'calendar.failed.oauth_no_browser': 'The browser could not be opened. Open it yourself and try again.',
      'calendar.failed.oauth_unreachable': '{name} could not be reached. Check the internet and try again.', 'calendar.failed.oauth_no_client': 'This copy of Açaí has no sign-in with {name}. Remove the calendar and connect it by its address.',
      'calendar.failed.calendar_read_denied': 'Nothing was connected: the calendar was not allowed. On the {name} page, tick every box before going on.',
      'calendar.failed.calendar_write_denied': 'Nothing changed: creating events was not allowed. On the {name} page, tick every box before going on.',
      'calendar.failed.other': 'Signing in with {name} could not be finished. Nothing changed.',
      'calendar.signedIn': 'Calendar connected: {name}', 'calendar.signedIn.other': 'You signed in with {name}. The calendar {wanted} still waits for you to sign in with its account.',
      'calendar.expired': 'Access to the calendar {name} ended, and it stopped updating.', 'calendar.expired.named': 'Access ended: {name}',
      'calendar.next.label': 'Next meeting', 'calendar.next': 'Next meeting: {title} · {when}', 'calendar.next.none': 'Nothing scheduled for the next few days.',
      'calendar.remind': 'Açaí reminds you {n} min before each meeting.', 'calendar.remind.start': 'Açaí tells you when each meeting starts.', 'calendar.remind.off': 'Reminders before meetings are off.', 'calendar.remind.turnOn': 'Turn on reminders',
      'calendar.continue': 'Continue with {name}',
      
      
      'calendar.byLink': 'Connect by the calendar’s address', 'calendar.byLink.hint': 'You copy an address from your calendar and paste it here. Açaí only reads, and changes nothing in it.',
      
      
      
      
      
      
      
      
      'calendar.advanced': 'Advanced', 'calendar.advanced.hint': 'Only for those who registered an app of their own with Google or Microsoft. It is used from the next sign-in on, instead of the one that came with Açaí. Calendars connected with the one that came with Açaí stay as they are.',
      'calendar.client.saved': 'Saved. It is used the next time you sign in.', 'calendar.client.removed': 'Removed.', 'calendar.client.remove': 'Stop using it', 'calendar.client.remove.title': 'Stop using your own app?',
      'calendar.client.remove.body': 'What you connected to {name} with it stops working until you sign in again: calendars and, if there are any, documents and e-mail drafts.',
      'calendar.clientId': 'Client ID', 'calendar.clientSecret': 'Client secret', 'calendar.tenant': 'Organization ID or domain (only for a single-organization app)',
      'calendar.link.plain': 'This address is not encrypted (http): anyone on the same network can see your calendar. Prefer an https address.', 'calendar.saveClient': 'Save',
      'calendar.client.google': 'Enter the ID and secret of a “Desktop app” OAuth client created in Google Cloud. The steps are in docs/connectors/google.md.',
      'calendar.client.microsoft': 'Enter the ID of an app registered in Microsoft Entra as a public client. The steps are in docs/connectors/microsoft.md.',
      'calendar.kind.ics': 'iCal address', 'calendar.kind.file': '.ics file', 'calendar.kind.google': 'Google Calendar', 'calendar.kind.microsoft': 'Microsoft 365',
      'calendar.syncedAt': 'Updated at {time}', 'calendar.sync': 'Update now', 'calendar.showNamed': 'Show {name}',
      'calendar.remove': 'Remove', 'calendar.removeNamed': 'Remove {name}', 'calendar.remove.title': 'Remove calendar?', 'calendar.remove.body': '“{name}” and its events leave Açaí. Your notes stay.',
      'calendar.mine': 'Your e-mail in this calendar', 'calendar.mineNamed': 'Your e-mail in {name}', 'calendar.mine.save': 'Save',
      'calendar.mine.hint': 'Fill this in if the calendar is yours, so meetings you declined no longer show.', 'error.calendar_bad_address': 'This is not an e-mail address.',
      'calendar.notice': 'Start new events with the notice for participants', 'calendar.notice.hint': 'The text from Privacy is already in the description of the events you create in Açaí. You can change or remove it before creating.',
      'calendar.notice.add': 'Add notice for participants', 'calendar.notice.update': 'Update the notice', 'calendar.notice.old': 'The notice in the description is not the same as today’s.', 'calendar.notice.remove': 'Remove the notice from the description', 'calendar.notice.long': 'The notice does not fit: the description is almost at its limit.',
      'calendar.notice.copy': 'Copy notice for participants', 'calendar.notice.copy.hint': 'Açaí does not change the description of this event. Paste the notice in the calendar or the invitation.',
      'calendar.options': 'Options', 'calendar.alone': 'Show events without participants', 'calendar.alone.hint': 'Includes events that are only yours and have no call link.',
      'calendar.fileSeries': 'Keep repeating meetings in the same folder', 'calendar.fileSeries.hint': 'The note goes by itself to the folder the note of the time before is in. A notice lets you undo it.', 'calendar.filed.one': '“{title}” went to the folder {folders}, as last time.', 'calendar.filed.many': '“{title}” went to the folders {folders}, as last time.', 'calendar.filed.undone': 'Undone: the note left {folders}.', 'calendar.filed.sent': 'The note left {folders}, but the automation {rules} had already sent it. That send cannot be undone from here.', 'calendar.filed.shared': 'It had already gone to the shared folder {folders}, and people with access may have seen it. Açaí is taking it out of there; with no internet, that happens once the connection is back.', 'calendar.filed.nothing': 'There was nothing to undo: the note had already left the folder.', 'calendar.linkRecordings': 'Link recordings to the current event', 'calendar.linkRecordings.hint': 'For the event that is on or starts within 15 minutes. The note takes its title and people. You can change or remove the event under the note’s title.',
      'calendar.linkEvent': 'Link event', 'calendar.unlink': 'Unlink', 'calendar.other': 'Change to another event', 'calendar.choose': 'Events near this note', 'calendar.noChoices': 'No event near this time.', 'calendar.cancelled': 'Cancelled',
      'error.calendar_not_ics': 'This is not an iCal calendar.', 'error.calendar_bad_link': 'This calendar address is not valid.', 'error.calendar_unreachable': 'The calendar cannot be reached right now.',
      'error.calendar_too_slow': 'This calendar is too large or complex to read.', 'error.calendar_bad_redirect': 'The calendar address redirects somewhere it should not.',
      'error.calendar_forbidden': 'The account does not allow reading this calendar.', 'error.calendar_not_found': 'This calendar was already removed.', 'error.event_not_found': 'This event is no longer in the calendar.',
      'error.auth_expired': 'Access has expired. Connect again.', 'error.oauth_failed': 'Sign-in could not be completed.', 'error.oauth_denied': 'Access was not granted.',
      'error.oauth_timeout': 'Sign-in took too long. Try again.', 'error.oauth_no_client': 'This copy of Açaí has no sign-in for that service.', 'error.oauth_port': 'The port used for sign-in is busy.',
    },
  },
})
