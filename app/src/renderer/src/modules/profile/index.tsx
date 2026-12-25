import { useEffect, useRef, useState } from 'react'
import { Plus, UserRound, X } from 'lucide-react'
import { aiContract } from '@shared/contracts/ai'
import { PROFILE_MAX, profileContract, type Colleague } from '@shared/contracts/profile'
import { transcribeContract } from '@shared/contracts/transcribe'
import { fitWords, WORD_TOKENS } from '@shared/words'
import { client, useEvent } from '../../core/api'
import { useT } from '../../core/i18n'
import { defineUi } from '../../core/module'
import { useQuery } from '../../core/query'
import { useSetting } from '../../core/settings'
import { Button, IconButton, Input, Section, Textarea } from '../../ui'
import { Suggest } from './suggest'

const profile = client(profileContract), ai = client(aiContract), speech = client(transcribeContract)

function Field({ field, long }: { field: 'name' | 'role' | 'company' | 'work'; long?: boolean }) {
  const { t } = useT()
  const [value, setValue] = useSetting<string>(`profile.${field}`)
  const props = { 'aria-label': t(`profile.${field}`), placeholder: t(`profile.${field}.example`), maxLength: PROFILE_MAX[field], value: value ?? '' }
  return (
    <div className="px-4 py-3">
      <p className="mb-1.5 text-[13px] font-medium">{t(`profile.${field}`)}</p>
      {long ? <Textarea {...props} rows={3} onChange={(e) => setValue(e.target.value)} /> : <Input {...props} onChange={(e) => setValue(e.target.value)} />}
    </div>
  )
}

/** One per line; what is being typed stays as typed, and the list saved from it has no blanks or repeats. */
function Words() {
  const { t } = useT()
  const [saved, save] = useSetting<string[]>('profile.words')
  const [typed, setTyped] = useState<string | null>(null)
  const [meanings, setMeanings] = useSetting<Record<string, string>>('profile.meanings')
  const words = saved ?? [], meant = meanings ?? {}
  /** what is kept is only of words on the list; not while one is being typed, or it would lose its meaning half way */
  const kept = (all: Record<string, string>) => Object.fromEntries(Object.entries(all).filter(([w, m]) => m && words.includes(w)))
  return (
    <div className="px-4 py-3">
      <p className="text-[13px] font-medium">{t('profile.words')}</p>
      <p className="mt-0.5 mb-2 text-[12px] text-ink-2">{t('profile.words.hint')}</p>
      <Textarea aria-label={t('profile.words')} rows={4} value={typed ?? (saved ?? []).join('\n')}
        onChange={(e) => {
          setTyped(e.target.value)
          save([...new Set(e.target.value.split('\n').map((w) => w.trim().slice(0, PROFILE_MAX.word)).filter(Boolean))].slice(0, PROFILE_MAX.words))
        }} onBlur={() => { if (Object.keys(meant).some((w) => !words.includes(w))) setMeanings(kept(meant)) }} />
      {words.length > 0 && <>
        <p id="profile-meanings" className="mt-3 text-[12px] text-ink-2">{t('profile.meanings.hint')}</p>
        <ul aria-labelledby="profile-meanings" className="mt-1.5 max-h-72 space-y-1.5 overflow-y-auto p-0.5">
          {words.map((w) => (
            <li key={w} className="grid grid-cols-[minmax(0,2fr)_minmax(0,5fr)] items-center gap-2">
              <span className="truncate text-[13px]" title={w}>{w}</span>
              <Input aria-label={t('profile.meaning.of', { word: w })} placeholder={t('profile.meaning.example')} maxLength={PROFILE_MAX.meaning} value={meant[w] ?? ''} onChange={(e) => setMeanings({ ...kept(meant), [w]: e.target.value })} />
            </li>
          ))}
        </ul>
      </>}
    </div>
  )
}

/** A line for each person. One without a name is only on the screen, until it has one. */
function People() {
  const { t } = useT()
  const [saved, save] = useSetting<Colleague[]>('profile.people')
  const [rows, setRows] = useState<(Colleague & { id: number })[]>(() => (saved ?? []).map((p, id) => ({ ...p, id })))
  const next = useRef(rows.length), list = useRef<HTMLUListElement>(null)
  const added = useRef(false)
  useEffect(() => { if (added.current) list.current?.querySelector<HTMLInputElement>('li:last-child input')?.focus(); added.current = false }, [rows.length])
  const change = (all: typeof rows) => { setRows(all); save(all.filter((p) => p.name.trim()).map(({ name, about }) => ({ name, about }))) }
  const set = (id: number, part: Partial<Colleague>) => change(rows.map((r) => (r.id === id ? { ...r, ...part } : r)))
  return (
    <div role="group" aria-label={t('profile.people')} className="px-4 py-3">
      <p className="text-[13px] font-medium">{t('profile.people')}</p>
      <p className="mt-0.5 mb-2 text-[12px] text-ink-2">{t('profile.people.hint')}</p>
      <ul ref={list} className="space-y-1.5">
        {rows.map((p) => (
          <li key={p.id} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
            <Input aria-label={t('profile.people.name')} placeholder={t('profile.people.name')} maxLength={PROFILE_MAX.person} value={p.name} onChange={(e) => set(p.id, { name: e.target.value })} />
            <Input aria-label={t('profile.people.about.of', { name: p.name || t('profile.people.nobody') })} placeholder={t('profile.people.about')} maxLength={PROFILE_MAX.about} value={p.about} onChange={(e) => set(p.id, { about: e.target.value })} />
            <IconButton icon={X} label={t('profile.people.remove', { name: p.name || t('profile.people.nobody') })} onClick={() => change(rows.filter((r) => r.id !== p.id))} />
          </li>
        ))}
      </ul>
      {rows.length < PROFILE_MAX.people && <Button size="sm" variant="ghost" icon={Plus} className="mt-1.5" onClick={() => { added.current = true; setRows([...rows, { id: next.current++, name: '', about: '' }]) }}>{t('profile.people.add')}</Button>}
    </div>
  )
}

/** What leaves the computer because of this page, word for word, and who gets it. */
function Sent() {
  const { t } = useT()
  // only to know when to read it again
  const [name] = useSetting<string>('profile.name'), [role] = useSetting<string>('profile.role'), [company] = useSetting<string>('profile.company')
  const [work] = useSetting<string>('profile.work'), [words] = useSetting<string[]>('profile.words')
  const [people] = useSetting<Colleague[]>('profile.people'), [meanings] = useSetting<Record<string, string>>('profile.meanings')
  const [mask] = useSetting<boolean>('privacy.maskSensitive')
  const q = useQuery(`profile.preview:${JSON.stringify([name, role, company, work, words, people, meanings, mask])}`, async () => ({ preview: await profile.preview(), ai: await ai.status(), speech: await speech.status() }))
  useEvent(aiContract, 'changed', q.reload)
  useEvent(transcribeContract, 'changed', q.reload)
  if (!q.data) return null
  const { preview, ai: status } = q.data
  const engine = q.data.speech.engine, heard = fitWords(preview.words, WORD_TOKENS[engine]), left = preview.words.length - heard.length
  /** `provider/model` as the person knows it */
  const named = (model: string): string => {
    const at = model.indexOf('/'), provider = status.providers.find((p) => p.id === model.slice(0, at))
    return provider ? `${provider.name} (${model.slice(at + 1)})` : t('profile.sent.none')
  }
  return (
    <Section title={t('profile.sent')} description={t('profile.sent.hint')}>
      <div className="space-y-2 px-4 py-3 text-[13px]">
        {preview.text
          ? <>
            <pre aria-label={t('profile.sent.text')} tabIndex={0} className="max-h-72 overflow-auto rounded-lg bg-fill p-3 font-sans text-[12px] whitespace-pre-wrap">{preview.text}</pre>
            <p>{t('profile.sent.ai', { service: named(status.smart) })}</p>
          </>
          : <p className="text-ink-2">{t('profile.sent.nothing')}</p>}
        {preview.words.length > 0 && <>
          <p>{t(`profile.sent.words.${engine}`)}</p>
          <p className="text-[12px] text-ink-2">{heard.join(', ')}</p>
          {left > 0 && <p role="status" className="text-[12px] text-danger">{t('profile.sent.words.left', { n: left })}</p>}
        </>}
      </div>
    </Section>
  )
}

function ProfilePage() {
  const { t } = useT()
  // the lists keep what is being typed, so they start over when a suggestion adds to it
  const [taken, setTaken] = useState(0)
  return (
    <>
      <Section title={t('profile.about')} description={t('profile.about.hint')}>
        <Suggest onTaken={() => setTaken((n) => n + 1)} />
        <Field field="name" /><Field field="role" /><Field field="company" /><Field field="work" long />
        <People key={`people ${taken}`} />
        <Words key={taken} />
      </Section>
      <Sent />
    </>
  )
}

export default defineUi({
  id: 'profile',
  settings: [{ id: 'profile', label: 'profile.page', icon: UserRound, order: 5, group: 'personal', component: ProfilePage, keywords: 'perfil nome cargo empresa sobre mim profile name role company about me' }],
  strings: {
    'pt-BR': {
      'profile.page': 'Seu perfil', 'profile.about': 'Quem você é', 'profile.about.hint': 'Tudo é opcional. A IA usa o que estiver aqui para escrever as notas e responder.',
      'profile.name': 'Seu nome', 'profile.name.example': 'Como chamam você', 'profile.role': 'Cargo', 'profile.role.example': 'O que você faz', 'profile.company': 'Empresa', 'profile.company.example': 'Onde você trabalha',
      'profile.work': 'No que você trabalha', 'profile.work.example': 'Projetos, clientes, assuntos do dia a dia',
      'profile.words': 'Palavras para escrever certo', 'profile.words.hint': 'Uma por linha: nomes, produtos, siglas. Também ajudam a transcrição.',
      'profile.meanings.hint': 'O que cada uma quer dizer, se ajudar a IA a entender.', 'profile.meaning.of': 'O que quer dizer: {word}', 'profile.meaning.example': 'O que é, em poucas palavras',
      'profile.people': 'Pessoas com quem você trabalha', 'profile.people.hint': 'O nome e quem é, para a IA entender de quem se fala.', 'profile.people.name': 'Nome', 'profile.people.about': 'Por exemplo: minha sócia', 'profile.people.about.of': 'Quem é: {name}', 'profile.people.remove': 'Tirar {name}', 'profile.people.nobody': 'pessoa sem nome', 'profile.people.add': 'Adicionar pessoa',
      'profile.suggest': 'Sugerir pelas suas anotações', 'profile.suggest.hint': 'A IA lê o que está em “Minhas notas” e propõe este perfil. Você muda e escolhe o que fica.', 'profile.suggest.open': 'Sugerir…',
      'profile.suggest.goesTo': 'O texto de “Minhas notas” em {n} vai para {name}, também o que você colou, importou ou trouxe da conversa. Títulos, transcrições e “Notas da IA” não vão. O serviço pode cobrar por isso.', 'profile.suggest.one': '1 nota', 'profile.suggest.many': '{n} notas, as mais recentes',
      'profile.suggest.which': 'Ver quais', 'profile.suggest.noService': 'Nenhum serviço de IA está conectado. Conecte um para pedir sugestões.', 'profile.suggest.connect': 'Conectar', 'profile.suggest.noNotes': 'Ainda não há nada escrito em “Minhas notas”.',
      'profile.suggest.send': 'Enviar e sugerir', 'profile.suggest.reading': 'Lendo suas anotações…', 'profile.suggest.stop': 'Parar',
      'profile.suggest.review': 'Mude o que quiser. Só o que estiver marcado vai para o seu perfil.', 'profile.suggest.take': 'Usar: {field}', 'profile.suggest.now': 'Hoje: {value}', 'profile.suggest.words': 'Uma por linha. Entram no fim da sua lista.', 'profile.suggest.meanings': 'O que as palavras querem dizer', 'profile.suggest.words.over': 'Sua lista vai até {max}. Tire {n} para usar estas palavras.',
      'profile.suggest.nothing': 'Suas anotações não dizem nada que já não esteja aqui.', 'profile.suggest.use': 'Usar o que está marcado', 'profile.suggest.done': 'Seu perfil foi atualizado.', 'error.profile_no_notes': 'Não há notas para ler.',
      'profile.sent': 'O que é enviado', 'profile.sent.hint': 'Exatamente este texto, junto do material de cada pedido. Fica no backup, e não vai em notas compartilhadas nem em exportações. Programas e assistentes conectados só leem esta página se você deixar, em "Assistentes" ou em "API local".',
      'profile.sent.text': 'Texto enviado à IA', 'profile.sent.nothing': 'Nada: a página está em branco.', 'profile.sent.ai': 'Vai para {service}, ao escrever notas e nas conversas. Uma conversa em que você escolhe outro modelo vai para o serviço dele.',
      'profile.sent.none': 'nenhum serviço ainda',
      'profile.sent.words.left': 'Palavras que não cabem neste serviço de transcrição e ficam de fora, do fim da lista: {n}.', 'profile.sent.words.local': 'Estas palavras ajudam a transcrição, que acontece neste computador:', 'profile.sent.words.openai': 'Só estas palavras vão para o servidor de transcrição que você configurou:', 'profile.sent.words.deepgram': 'Só estas palavras vão para a Deepgram, que faz a transcrição:',
    },
    en: {
      'profile.page': 'Your profile', 'profile.about': 'Who you are', 'profile.about.hint': 'All optional. The AI uses what is here to write notes and answer.',
      'profile.name': 'Your name', 'profile.name.example': 'What people call you', 'profile.role': 'Role', 'profile.role.example': 'What you do', 'profile.company': 'Company', 'profile.company.example': 'Where you work',
      'profile.work': 'What you work on', 'profile.work.example': 'Projects, clients, everyday subjects',
      'profile.words': 'Words to spell right', 'profile.words.hint': 'One per line: names, products, acronyms. They help the transcription too.',
      'profile.meanings.hint': 'What each one means, if it helps the AI understand.', 'profile.meaning.of': 'What it means: {word}', 'profile.meaning.example': 'What it is, in a few words',
      'profile.people': 'People you work with', 'profile.people.hint': 'The name and who they are, so the AI knows who is being talked about.', 'profile.people.name': 'Name', 'profile.people.about': 'For example: my partner', 'profile.people.about.of': 'Who they are: {name}', 'profile.people.remove': 'Remove {name}', 'profile.people.nobody': 'person without a name', 'profile.people.add': 'Add a person',
      'profile.suggest': 'Suggest from your notes', 'profile.suggest.hint': 'The AI reads what is in “My notes” and proposes this profile. You change it and choose what stays.', 'profile.suggest.open': 'Suggest…',
      'profile.suggest.goesTo': 'The text of “My notes” in {n} goes to {name}, with whatever you pasted, imported or brought from a chat. Titles, transcripts and “AI notes” do not. The service may charge for it.', 'profile.suggest.one': '1 note', 'profile.suggest.many': '{n} notes, the most recent',
      'profile.suggest.which': 'See which', 'profile.suggest.noService': 'No AI service is connected. Connect one to ask for suggestions.', 'profile.suggest.connect': 'Connect', 'profile.suggest.noNotes': 'There is nothing in “My notes” yet.',
      'profile.suggest.send': 'Send and suggest', 'profile.suggest.reading': 'Reading your notes…', 'profile.suggest.stop': 'Stop',
      'profile.suggest.review': 'Change what you like. Only what is ticked goes to your profile.', 'profile.suggest.take': 'Use: {field}', 'profile.suggest.now': 'Now: {value}', 'profile.suggest.words': 'One per line. They go at the end of your list.', 'profile.suggest.meanings': 'What words mean', 'profile.suggest.words.over': 'Your list holds {max}. Remove {n} to use these words.',
      'profile.suggest.nothing': 'Your notes say nothing that is not here already.', 'profile.suggest.use': 'Use what is ticked', 'profile.suggest.done': 'Your profile was updated.', 'error.profile_no_notes': 'There are no notes to read.',
      'profile.sent': 'What is sent', 'profile.sent.hint': 'Exactly this text, along with the material of each request. It is in backups, and not in shared notes or exports. Connected programs and assistants only read this page if you let them, under “Assistants” or “Local API”.',
      'profile.sent.text': 'Text sent to the AI', 'profile.sent.nothing': 'Nothing: the page is blank.', 'profile.sent.ai': 'Goes to {service} when notes are written and in chats. A chat where you pick another model goes to that model’s service.',
      'profile.sent.none': 'no service yet',
      'profile.sent.words.left': 'Words that do not fit this transcription service and are left out, from the end of the list: {n}.', 'profile.sent.words.local': 'These words help the transcription, which happens on this computer:', 'profile.sent.words.openai': 'Only these words go to the transcription server you set up:', 'profile.sent.words.deepgram': 'Only these words go to Deepgram, which transcribes:',
    },
  },
})
