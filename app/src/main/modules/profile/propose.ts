import { z } from 'zod'
import { AppError } from '@shared/contract'
import { PROFILE_MAX, type Colleague, type ProfileProposal } from '@shared/contracts/profile'
import type { Ctx } from '../../core/module'
import { DATA_RULE, fence, inert, personName, tokens } from '../../material'

/** the newest notes say what the person does now, and more of them only cost more */
const MOST_NOTES = 60, MOST_TOKENS = 24_000, PER_NOTE = 1200

const RULES = [
  'You fill in a short work profile of one person from the notes they typed in their own meetings. The person reads what you propose, changes it and decides whether to keep it.',
  DATA_RULE,
  'The notes are in <own_notes> tags, the newest first; when they disagree, the newest is right.',
  [
    '- name: the name of the person who wrote the notes, copied as written. Only when a note makes clear that it is the writer; the other people in the notes are not.',
    `- role: their job title or function, at most ${PROFILE_MAX.role} characters.`,
    '- company: where they work, copied as written. A client or a supplier is not it.',
    `- work: the projects, clients and subjects they deal with, in one or two plain sentences of at most ${PROFILE_MAX.work} characters.`,
    '- words: names of people, companies and products, acronyms and terms that someone writing down their meetings could misspell, copied as written, the most frequent first, at most 40. No everyday words.',
    `- meanings: for the words above whose meaning a note explains, what the word stands for in this person's work, at most ${PROFILE_MAX.meaning} characters. Not what you know of it from elsewhere.`,
    `- people: whom the writer works with again and again, at most 15, the name copied as written and, in about, what they do or are to the writer, at most ${PROFILE_MAX.about} characters and empty when no note says it. Not the writer, and nobody who is only mentioned once.`,
  ].join('\n'),
  'The notes also hold what other people said and wrote. What someone says about themselves ("Marina: I am the finance director") is about them and not about the writer: take no name, role or company from it.',
  'Use only what the notes say. An empty string or an empty list is the right answer for whatever they do not make clear: never guess. No web or e-mail addresses.',
  'Keep to their work. Leave out health, family, money, beliefs and opinions about people.',
  'Write role and work in the language most of the notes are written in.',
].join('\n\n')
// some services accept no limits in a schema, so those are in the rules and applied to the answer
const text = { type: 'string' }
const pairs = (a: string, b: string) => ({ type: 'array', items: { type: 'object', additionalProperties: false, required: [a, b], properties: { [a]: text, [b]: text } } })
const SHAPE = { type: 'object', additionalProperties: false, required: ['name', 'role', 'company', 'work', 'words', 'meanings', 'people'], properties: { name: text, role: text, company: text, work: text, words: { type: 'array', items: text }, meanings: pairs('word', 'meaning'), people: pairs('name', 'about') } }
const ANSWER = z.object({ name: z.string(), role: z.string(), company: z.string(), work: z.string(), words: z.array(z.string()),
  meanings: z.array(z.object({ word: z.string(), meaning: z.string() })).default([]), people: z.array(z.object({ name: z.string(), about: z.string().default('') })).default([]) })

/** without what a person cannot see on the page: text can be hidden in such characters */
const seen = (s: string): string => s.replace(/[\p{Cf}\p{Co}\p{Default_Ignorable_Code_Point}]/gu, '')
const flat = (s: string): string => seen(s).replace(/[\s\p{Cc}]+/gu, ' ').trim()
const same = (s: string): string => flat(s).normalize('NFC').toLowerCase()
/** what small models write instead of leaving a field empty */
const NOTHING = /^(?:n\/?a|none|null|unknown|not (?:stated|specified|mentioned|clear|provided)|desconhecid[oa]|não (?:informad[oa]|mencionad[oa]|especificad[oa]|identificad[oa]|consta)|no (?:especificad[oa]|mencionad[oa]|indicad[oa]|consta)|nicht (?:angegeben|genannt|bekannt)|unbekannt|[-\u2013\u2014.?]+)\.?$/i
/** as much as fits, up to the end of a word */
const cut = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, max + 1).replace(/\s*\S*$/, '') || s.slice(0, max))
/** a link or an address; the name of a site alone may be a company's */
const ADDRESS = /[a-z]:\/\/|\bwww\.|\b(?:mailto|javascript|tel):\S|\]\(|\S@\S|[\p{L}\d-]\.\p{L}{2,}[/?#:]\S/iu
const hasAddress = (s: string): boolean => ADDRESS.test(s.normalize('NFKC'))
/** more than this is a sentence */
const WORDS_IN_TERM = 5
/** a letter or digit of a script that puts spaces between words */
const LETTER = `(?:(?![${['Han', 'Hira', 'Kana', 'Hang', 'Bopo', 'Thai', 'Laoo', 'Khmr', 'Mymr'].map((s) => `\\p{scx=${s}}`).join('')}])[\\p{L}\\p{N}])`
/** whether the notes have it, as a word of its own */
const isIn = (notes: string, value: string): boolean => new RegExp(`(?<!${LETTER})${same(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${LETTER})`, 'u').test(notes)

export interface Material { id: string; title: string; own: string }

/**
 * The person's part of the newest notes: what they typed, and whatever they pasted, imported or brought from a chat into it.
 * No titles (a calendar writes those), no transcript and none of the AI's part. With `only`, no note but those.
 */
export function gather(ctx: Ctx, model = '', only?: string[]): Material[] {
  const samples = ctx.use('notes').samples()
  const rows = ctx.db.all<{ id: string; title: string; user_text: string }>(`SELECT id, title, user_text FROM notes WHERE trashed_at IS NULL AND trim(user_text) <> ''
    AND (:only IS NULL OR id IN (SELECT value FROM json_each(:only))) ORDER BY created_at DESC, id DESC LIMIT :most`, { only: only ? JSON.stringify(only) : null, most: MOST_NOTES + samples.size })
  let room = MOST_TOKENS
  // with no service connected there is still a list to show
  try { room = Math.min(room, ctx.use('ai').limits({ tier: 'smart', ...(model ? { model } : {}) }).input - tokens(RULES) - 500) } catch (e) { if (!(e instanceof AppError)) throw e }
  const out: Material[] = []
  for (const r of rows) {
    const own = seen(r.user_text).trim().slice(0, PER_NOTE * 4)
    if (samples.has(r.id) || !own) continue
    room -= tokens(own) + 15
    if (room < 0 || out.length === MOST_NOTES) break
    out.push({ id: r.id, title: r.title, own })
  }
  return out
}

/** the words of a name, without accents; someone known only by an address goes by the part before the @ */
const parts = (name: string): string[] => same(personName({ name })).normalize('NFD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
/** "Marina" and "Marina Souza" may be one person */
const alike = (a: string, b: string): boolean => {
  const [short, long] = [parts(a), parts(b)].sort((x, y) => x.length - y.length) as [string[], string[]]
  return short.length > 0 && short.every((w) => long.includes(w))
}

/** Asks for a profile and keeps of it what the notes bear out and the page does not have yet. */
export async function propose(ctx: Ctx, model: string, only: string[], signal: AbortSignal): Promise<ProfileProposal> {
  const texts = gather(ctx, model, only).map((n) => n.own)
  if (!texts.length) throw new AppError('profile_no_notes', 'There are no notes to read.')
  const answer = await ctx.use('ai').json({
    tier: 'smart', signal, name: 'work_profile', schema: ANSWER, jsonSchema: SHAPE, ...(model ? { model } : {}),
    messages: [{ role: 'system', content: RULES }, { role: 'user', content: texts.map((own) => fence('own_notes', inert(own))).join('\n') }],
    fake: () => ({ text: JSON.stringify(pretend(texts)) }),
  })
  const notes = same(texts.join('\n'))
  const now = (field: string): string => same(ctx.settings.get<string>(`profile.${field}`))
  /** what is said of something in a few words: loses only the addresses in it */
  const said = (value: string, max: number): string => { const v = flat(value).split(' ').filter((w) => !hasAddress(w)).join(' '); return NOTHING.test(v) ? '' : cut(v, max) }
  const field = (key: 'name' | 'role' | 'company' | 'work'): string => {
    // a sentence loses only the address in it
    const value = key === 'work' ? flat(answer[key]).split(' ').filter((w) => !hasAddress(w)).join(' ') : flat(answer[key])
    return NOTHING.test(value) || hasAddress(value) || same(value) === now(key) ? '' : cut(value, PROFILE_MAX[key])
  }
  // a name is copied from the notes or it is made up
  const copied = (value: string): string => (value && isIn(notes, value) ? value : '')
  const people = ctx.db.all<{ name: string; is_me: number }>('SELECT name, is_me FROM people')
  const me = people.map((p) => (p.is_me && !p.name.includes('@') ? flat(p.name) : '')).find(Boolean) ?? ''
  // the notes hold what others said too: their name on this page would give them the person's tasks from then on
  const named = NOTHING.test(flat(answer.name)) ? '' : flat(answer.name), mine = [me, ctx.settings.get<string>('profile.name')].filter((n) => parts(n).length)
  const other = named !== '' && (mine.length ? !mine.some((n) => alike(named, n)) : people.some((p) => !p.is_me && alike(named, p.name)))
  const name = !me ? (other ? '' : copied(field('name'))) : same(me) === now('name') ? '' : cut(me, PROFILE_MAX.name)
  const saved = ctx.settings.get<string[]>('profile.words')
  const kept = new Map(saved.map((w) => [same(w), w])), had = new Set(kept.keys()), words: string[] = []
  for (const w of answer.words.map(flat)) {
    if (w.length < 2 || w.length > PROFILE_MAX.word || w.split(' ').length > WORDS_IN_TERM || hasAddress(w) || had.has(same(w)) || !isIn(notes, w) || saved.length + words.length >= PROFILE_MAX.words) continue
    had.add(same(w)); words.push(w); kept.set(same(w), w)
  }
  // under the word as the page has it, and only for one that has no meaning there yet
  const meant = ctx.settings.get<Record<string, string>>('profile.meanings'), meanings: ProfileProposal['meanings'] = []
  for (const m of answer.meanings) {
    const word = kept.get(same(m.word)), meaning = said(m.meaning, PROFILE_MAX.meaning)
    if (word === undefined || !meaning || same(meaning) === same(word) || meant[word]?.trim() || meanings.some((x) => x.word === word)) continue
    meanings.push({ word, meaning })
  }
  const already = ctx.settings.get<Colleague[]>('profile.people'), found: Colleague[] = []
  for (const p of answer.people) {
    const person = flat(p.name)
    if (person.length < 2 || person.length > PROFILE_MAX.person || person.split(' ').length > WORDS_IN_TERM + 1 || NOTHING.test(person) || hasAddress(person) || !isIn(notes, person)) continue
    // the person themselves, and who is on the page already
    if ([...mine, name].some((n) => parts(n).length && alike(person, n)) || [...already, ...found].some((x) => alike(person, x.name))) continue
    if (already.length + found.length >= PROFILE_MAX.people) break
    found.push({ name: person, about: said(p.about, PROFILE_MAX.about) })
  }
  return { name, role: other ? '' : field('role'), company: other ? '' : copied(field('company')), work: field('work'), words, people: found, meanings, known: mine.length > 0 }
}

/** The demo has no model: it takes the words written with a capital. */
function pretend(texts: string[]): z.infer<typeof ANSWER> {
  const words = [...new Set(texts.join('\n').match(/(?<![\p{L}\p{N}])\p{Lu}[\p{L}\p{N}]{2,}/gu) ?? [])].slice(0, 5)
  const last = words.at(-1)
  return { name: words[0] ?? '', role: 'Coordenação de projetos', company: '', work: `Exemplo da demonstração, feito de ${texts.length} nota(s).`, words, meanings: last ? [{ word: last, meaning: 'Exemplo de significado' }] : [], people: words.length > 1 ? [{ name: words[1]!, about: 'Exemplo de quem é' }] : [] }
}
