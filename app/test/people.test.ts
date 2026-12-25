import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { peopleContract } from '@shared/contracts/people'
import { logTo } from '@main/core/log'
import notesModule from '@main/modules/notes'
import peopleModule from '@main/modules/people'
import { firstRows } from '@app/modules/people/rows'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
beforeEach(() => { t = testHost([notesModule, peopleModule]) })
afterEach(() => t.dispose())
const notes = () => t.client(notesContract)
const people = () => t.client(peopleContract)
const service = () => t.host.ctx('test').use('people')
const meet = async (title: string, ...who: [string, string | null][]) => {
  const note = await notes().create({ title })
  const refs = await notes().setPeople({ id: note.id, people: who.map(([name, email]) => ({ name, email })) })
  return { note, refs }
}
const names = async (query: string) => (await people().list({ query, sort: 'name' })).items.map((p) => p.name)

describe('lists', () => {
  it('searches name, email and company ignoring accents and case', async () => {
    await meet('a', ['João Conceição', 'jc@orbita.test'], ['Márcia', null], ['Bruno', 'bruno@gmail.com'])
    expect(await names('joao CONCEI')).toEqual(['João Conceição'])
    expect(await names('marcia')).toEqual(['Márcia'])
    expect(await names('gmail')).toEqual(['Bruno'])
    expect(await names('órbita')).toEqual(['João Conceição'])
    expect(await names('ninguém')).toEqual([])
  })
  it('counts notes and dates the last meeting without the trash, and pages', async () => {
    const one = await meet('um', ['Ana', 'ana@orbita.test'], ['Bia', 'bia@orbita.test'])
    const two = await meet('dois', ['Ana', 'ana@orbita.test'])
    await people().create({ name: 'Caio' })
    t.host.db.run('UPDATE notes SET started_at = 1000 WHERE id = :id', { id: one.note.id })
    t.host.db.run('UPDATE notes SET started_at = 2000 WHERE id = :id', { id: two.note.id })
    let { items, total } = await people().list({})
    expect(total).toBe(3)
    expect(items.map((p) => [p.name, p.notes, p.lastMeeting])).toEqual([['Ana', 2, 2000], ['Bia', 1, 1000], ['Caio', 0, null]])
    expect((await people().list({ offset: 1, limit: 1 })).items.map((p) => p.name)).toEqual(['Bia'])
    expect((await people().companies({})).items).toMatchObject([{ name: 'Orbita', people: 2, notes: 2, lastMeeting: 2000 }])
    await notes().trash({ ids: [two.note.id] })
    items = (await people().list({})).items
    expect(items[0]).toMatchObject({ name: 'Ana', notes: 1, lastMeeting: 1000 })
    expect((await people().companies({})).items[0]).toMatchObject({ notes: 1, lastMeeting: 1000 })
  })
})

describe('editing', () => {
  it('creates, changes and deletes, keeping emails unique', async () => {
    const a = await people().create({ name: ' Ana Lima ', email: 'Ana@Orbita.test', company: 'Órbita', linkedin: 'linkedin.com/in/ana-exemplo' })
    expect(a).toMatchObject({ name: 'Ana Lima', email: 'ana@orbita.test', companyName: 'Órbita', linkedin: 'https://linkedin.com/in/ana-exemplo' })
    const b = await people().create({ name: 'Bia', company: 'orbita' })
    expect(b.companyId).toBe(a.companyId)
    await expect(people().save({ id: b.id, email: 'ana@orbita.test' })).rejects.toMatchObject({ code: 'email_taken' })
    await expect(people().save({ id: b.id, linkedin: 'javascript:alert(1)' })).rejects.toMatchObject({ code: 'person_bad_link' })
    expect(await people().save({ id: a.id, jobTitle: 'Diretora' })).toMatchObject({ name: 'Ana Lima', jobTitle: 'Diretora', companyName: 'Órbita' })
    expect(await people().save({ id: a.id, company: null })).toMatchObject({ companyId: null })
    await people().delete({ id: a.id })
    await expect(people().get({ id: a.id })).rejects.toMatchObject({ code: 'person_not_found' })
  })
  it('keeps exactly one "me", also when attendance names another', async () => {
    const { refs: [a, b] } = await meet('a', ['Ana', 'ana@orbita.test'], ['Bia', 'bia@orbita.test'])
    await people().setMe({ id: a!.id })
    await people().setMe({ id: b!.id })
    expect(service().me()).toMatchObject({ id: b!.id, isMe: true })
    t.host.ctx('test').use('notes').person({ name: 'Ana', email: 'ana@orbita.test', isMe: true })
    t.host.ctx('test').use('notes').person({ name: 'Outra', email: 'outra@orbita.test', isMe: true })
    expect(t.host.db.all('SELECT id FROM people WHERE is_me = 1')).toEqual([{ id: b!.id }])
    await people().setMe({ id: b!.id, me: false })
    expect(service().me()).toBeNull()
  })
  it('offers the person service', async () => {
    const { refs: [a] } = await meet('a', ['Ana', 'ana@orbita.test'])
    await meet('b', ['Mariana', 'mariana@orbita.test'])
    expect(service().get(a!.id)).toMatchObject({ name: 'Ana', about: '' })
    expect(service().get('x')).toBeNull()
    expect(service().find('ana').map((p) => p.name)).toEqual(['Ana', 'Mariana'])
    expect(service().find('  ')).toEqual([])
  })
})

describe('merging people', () => {
  it('moves attendance, tasks and empty fields, and keeps the other emails and "me"', async () => {
    const shared = await meet('os dois', ['Ana', 'ana@orbita.test'], ['Ana Lima', 'ana@pessoal.test'])
    const own = await meet('só o antigo', ['Ana Lima', 'ana@pessoal.test'])
    const [keep, gone] = shared.refs
    await people().save({ id: gone!.id, jobTitle: 'Diretora', about: 'Gosta de café', linkedin: 'https://linkedin.com/in/ana-exemplo' })
    await people().save({ id: keep!.id, about: 'Fica' })
    await people().setMe({ id: gone!.id })
    t.host.db.run('INSERT INTO tasks (id, title, owner_id, created_at, updated_at) VALUES (\'t1\', \'x\', :owner, 0, 0)', { owner: gone!.id })
    t.sent.length = 0
    const merged = await people().merge({ keep: keep!.id, remove: [gone!.id] })
    expect(merged).toMatchObject({ name: 'Ana', email: 'ana@orbita.test', jobTitle: 'Diretora', about: 'Fica\n\nGosta de café', linkedin: 'https://linkedin.com/in/ana-exemplo', isMe: true, notes: 2, otherEmails: ['ana@pessoal.test'] })
    expect((await notes().get({ id: shared.note.id })).people.map((p) => p.id)).toEqual([keep!.id])
    expect((await notes().get({ id: own.note.id })).people.map((p) => p.id)).toEqual([keep!.id])
    expect(t.host.db.get('SELECT owner_id FROM tasks')).toEqual({ owner_id: keep!.id })
    expect(service().find('pessoal.test').map((p) => p.id)).toEqual([keep!.id])
    expect(t.sent.map((s) => s.channel)).toEqual(['people:changed', 'notes:changed'])
    await expect(people().create({ name: 'x', email: 'ana@pessoal.test' })).rejects.toMatchObject({ code: 'email_taken' })
    expect(await people().save({ id: keep!.id, email: 'ana@pessoal.test' })).toMatchObject({ email: 'ana@pessoal.test', otherEmails: ['ana@orbita.test'] })
  })
  it('takes the email, company and name the kept record lacks, from several at once', async () => {
    const kept = await people().create({ name: 'Bruno' })
    const { refs: [a, b] } = await meet('a', ['bruno@orbita.test', 'bruno@orbita.test'], ['Bruno S', 'bs@pessoal.test'])
    const merged = await people().merge({ keep: kept.id, remove: [a!.id, b!.id] })
    expect(merged).toMatchObject({ name: 'Bruno', email: 'bruno@orbita.test', companyName: 'Orbita', otherEmails: ['bs@pessoal.test'], notes: 1 })
    expect((await people().list({})).total).toBe(1)
  })
  it('refuses to merge someone into themselves and changes nothing when one is missing', async () => {
    const a = await people().create({ name: 'Ana' }), b = await people().create({ name: 'Bia' })
    await expect(people().merge({ keep: a.id, remove: [a.id] })).rejects.toMatchObject({ code: 'merge_self' })
    await expect(people().merge({ keep: a.id, remove: [b.id, 'x'] })).rejects.toMatchObject({ code: 'person_not_found' })
    expect((await people().list({})).total).toBe(2)
  })
})

describe('duplicates', () => {
  it('suggests the same name ignoring accents, and remembers "keep separate"', async () => {
    const { refs: [a, b] } = await meet('a', ['João Souza', 'joao@orbita.test'], ['joao  souza', null], ['Maria', null])
    const groups = async () => (await people().duplicates()).map((g) => g.map((p) => p.id).sort())
    expect(await groups()).toEqual([[a!.id, b!.id].sort()])
    await people().keepSeparate({ ids: [a!.id, b!.id] })
    expect(await groups()).toEqual([])
    // a third namesake is offered against one of them, never re-joining the two kept apart
    const c = await people().create({ name: 'Joao Souza' })
    const [group, ...rest] = await groups()
    expect(rest).toEqual([])
    expect(group).toHaveLength(2)
    expect(group).toContain(c.id)
  })
  it('keeps the separation after one of the two absorbs someone else', async () => {
    const a = await people().create({ name: 'Ana' }), b = await people().create({ name: 'Ana' }), c = await people().create({ name: 'Ana' })
    await people().keepSeparate({ ids: [a.id, b.id] })
    await people().merge({ keep: c.id, remove: [a.id] })
    expect(await people().duplicates()).toEqual([])
  })
  it('stays quick with 2,000 people', async () => {
    t.host.db.tx(() => {
      for (let i = 0; i < 2000; i++) t.host.db.run('INSERT INTO people (id, name, email, created_at) VALUES (:id, :name, :email, 0)', { id: `p${i}`, name: `Pessoa ${i % 1900}`, email: `p${i}@x.test` })
    })
    const from = performance.now()
    expect((await people().duplicates()).length).toBe(100)
    expect((await people().list({ query: 'pessoa 19' })).items.length).toBeGreaterThan(0)
    expect(performance.now() - from).toBeLessThan(2000)
  })
})

describe('companies', () => {
  it('searches, saves and deletes; the people stay', async () => {
    const c = await people().createCompany({ name: 'Órbita', domain: 'https://www.Orbita.test/sobre' })
    expect(c.domain).toBe('orbita.test')
    await expect(people().createCompany({ name: 'Outra', domain: 'orbita.test' })).rejects.toMatchObject({ code: 'domain_taken' })
    const p = await people().create({ name: 'Ana', email: 'ana@orbita.test' })
    expect(p.companyId).toBe(c.id)
    expect((await people().companies({ query: 'orbita' })).total).toBe(1)
    expect(await people().saveCompany({ id: c.id, about: 'Cliente' })).toMatchObject({ name: 'Órbita', about: 'Cliente', people: 1 })
    await people().deleteCompany({ id: c.id })
    expect((await people().get({ id: p.id })).companyId).toBeNull()
  })
  it('merges people and notes, without counting a shared note twice', async () => {
    await meet('os dois', ['Ana', 'ana@orbita.test'], ['Bia', 'bia@orbita-labs.test'])
    const [a, b] = (await people().companies({ sort: 'name' })).items
    await people().saveCompany({ id: b!.id, about: 'do laboratório' })
    const merged = await people().mergeCompanies({ keep: a!.id, remove: [b!.id] })
    expect(merged).toMatchObject({ people: 2, notes: 1, about: 'do laboratório', domain: 'orbita.test' })
    expect((await people().companies({})).total).toBe(1)
    expect((await people().create({ name: 'Caio', email: 'caio@orbita-labs.test' })).companyId).toBe(a!.id)
  })
})

it('knows merged people and companies by their old addresses when they come back', async () => {
  const { refs: [ana, old] } = await meet('a', ['Ana', 'ana@orbita.test'], ['Ana', 'ana@antiga.test'])
  await people().merge({ keep: ana!.id, remove: [old!.id] })
  const [orbita, antiga] = ['Orbita', 'Antiga'].map((name) => t.host.db.get<{ id: string }>('SELECT id FROM companies WHERE name = :name', { name })!)
  await people().mergeCompanies({ keep: orbita!.id, remove: [antiga!.id] })
  const { refs } = await meet('b', ['Ana Lima', 'ANA@antiga.test'], ['Rui', 'rui@antiga.test'])
  expect(refs[0]!.id).toBe(ana!.id)
  expect(await people().get({ id: refs[1]!.id })).toMatchObject({ companyId: orbita!.id })
  expect((await people().list({})).total).toBe(2)
  expect((await people().companies({})).total).toBe(1)
})

describe('two people with the same name and no email', () => {
  it('the one chosen is the one added, also after "keep separate"', async () => {
    const a = await people().create({ name: 'Ana' }), b = await people().create({ name: 'Ana' })
    await people().keepSeparate({ ids: [a.id, b.id] })
    const { id } = await notes().create({ title: 'x' })
    for (const p of [a, b]) expect((await notes().setPeople({ id, people: [{ id: p.id, name: p.name, email: null }] })).map((r) => r.id)).toEqual([p.id])
  })
  it('both stay on a note when someone else is added', async () => {
    const a = await people().create({ name: 'Ana' }), b = await people().create({ name: 'Ana' })
    const { id } = await notes().create({ title: 'x' })
    const send = async (...more: { id?: string; name: string; email: string | null }[]) => {
      const now = (await notes().get({ id })).people.map((p) => ({ id: p.id, name: p.name, email: p.email }))
      return notes().setPeople({ id, people: [...now, ...more] })
    }
    await send({ id: a.id, name: 'Ana', email: null }, { id: b.id, name: 'Ana', email: null })
    expect((await send({ name: 'Caio', email: null })).map((p) => p.id)).toEqual(expect.arrayContaining([a.id, b.id]))
    expect((await notes().get({ id })).people).toHaveLength(3)
  })
  it('someone merged away meanwhile is still found by email', async () => {
    const { note, refs: [a, b] } = await meet('x', ['Ana', 'ana@orbita.test'], ['Ana L', 'ana@pessoal.test'])
    await people().merge({ keep: a!.id, remove: [b!.id] })
    expect((await notes().setPeople({ id: note.id, people: [{ id: b!.id, name: 'Ana L', email: 'ana@pessoal.test' }] })).map((p) => p.id)).toEqual([a!.id])
  })
})

describe('merging keeps what was written', () => {
  it('about people, once each, and it can still be edited when long', async () => {
    const long = 'a'.repeat(20_000)
    const [a, b, c, d] = await Promise.all([long, 'Alérgica a amendoim', '', 'Alérgica a amendoim '].map((about) => people().create({ name: 'Ana', about })))
    const { about } = await people().merge({ keep: a!.id, remove: [b!.id, c!.id, d!.id] })
    expect(about).toBe(`${long}\n\nAlérgica a amendoim`)
    expect((await people().save({ id: a!.id, about: `${about}.` })).about).toBe(`${about}.`)
  })
  it('about companies', async () => {
    const a = await people().createCompany({ name: 'A', about: 'Fica' }), b = await people().createCompany({ name: 'B', about: 'Contrato vence em maio' })
    expect((await people().mergeCompanies({ keep: a.id, remove: [b.id] })).about).toBe('Fica\n\nContrato vence em maio')
  })
})

it('chats about a merged person or company go on about the one that stays', async () => {
  const [a, b] = await Promise.all(['Ana', 'Ana L'].map((name) => people().create({ name })))
  const [c, d] = await Promise.all(['A', 'B'].map((name) => people().createCompany({ name })))
  for (const [id, scope] of [['p', { kind: 'person', personId: b!.id }], ['c', { kind: 'company', companyId: d!.id }], ['all', { kind: 'all' }]] as const)
    t.host.db.run('INSERT INTO chat_threads (id, scope, created_at, updated_at) VALUES (:id, :scope, 0, 0)', { id, scope: JSON.stringify(scope) })
  await people().merge({ keep: a!.id, remove: [b!.id] })
  await people().mergeCompanies({ keep: c!.id, remove: [d!.id] })
  expect(t.host.db.all<{ scope: string }>('SELECT scope FROM chat_threads ORDER BY id').map((r) => JSON.parse(r.scope) as unknown)).toEqual([{ kind: 'all' }, { kind: 'company', companyId: c!.id }, { kind: 'person', personId: a!.id }])
})

describe('"me"', () => {
  it('two own addresses are one person once their records are merged', async () => {
    const service = t.host.ctx('test').use('notes')
    const work = service.person({ name: 'Eu', email: 'eu@trabalho.test', isMe: true }), home = service.person({ name: 'Eu', email: 'eu@casa.test', isMe: true })
    expect([work.isMe, home.isMe]).toEqual([true, false])
    // whichever of the two stays
    await people().merge({ keep: home.id, remove: [work.id] })
    for (const email of ['eu@trabalho.test', 'eu@casa.test']) expect(service.person({ name: 'Eu', email, isMe: true })).toMatchObject({ id: home.id, isMe: true })
  })
  it('a mark made by hand moves with a merge, and only the person takes it off', async () => {
    const unmark = () => t.host.db.run('UPDATE people SET is_me = 0')
    const a = await people().create({ name: 'Ana' }), b = await people().create({ name: 'Ana' }), c = await people().create({ name: 'Caio' })
    await people().setMe({ id: a.id })
    await people().merge({ keep: b.id, remove: [a.id] })
    unmark()
    expect(service().me()?.id).toBe(b.id)
    await people().setMe({ id: c.id, me: false })
    unmark()
    expect(service().me()?.id).toBe(b.id)
    await people().setMe({ id: c.id })
    expect(service().me()?.id).toBe(c.id)
    await people().setMe({ id: c.id, me: false })
    expect(service().me()).toBeNull()
  })
  it('a library with several keeps the oldest, and the log says how many lost the mark without naming anyone', async () => {
    const old = testHost([notesModule])
    const log = join(old.dir, 'app.log')
    for (const [id, at] of [['b', 2], ['a', 1], ['c', 3]] as const) old.host.db.run('INSERT INTO people (id, name, email, is_me, created_at) VALUES (:id, :name, :email, 1, :at)', { id, name: `Zulmira ${id}`, email: `${id}@orbita.test`, at })
    old.host.db.migrate(peopleModule.migrations!)
    logTo(log)
    peopleModule.setup(old.host.ctx('people'))
    expect(old.host.db.all('SELECT id FROM people WHERE is_me = 1')).toEqual([{ id: 'a' }])
    const text = readFileSync(log, 'utf8')
    expect(text).toContain('{"unmarked":2}')
    expect(text).not.toMatch(/Zulmira|orbita/)
    await old.dispose()
  })
})

describe('people only in notes in the trash', () => {
  it('are left out of the lists, the counts and the duplicates until the note comes back', async () => {
    const { note } = await meet('x', ['Zeca', 'zeca@orbita.test'])
    await people().create({ name: 'Zeca' })
    await meet('y', ['Bia', 'bia@orbita.test'])
    const seen = async () => [(await names('')).length, (await people().duplicates()).length, (await people().companies({})).items[0]!.people, service().find('zeca@orbita.test').length]
    expect(await seen()).toEqual([3, 1, 2, 1])
    await notes().trash({ ids: [note.id] })
    expect(await seen()).toEqual([2, 0, 1, 0])
    // still offered when choosing who attended, so nobody is created twice
    expect((await people().list({ query: 'zeca@', trashed: true })).total).toBe(1)
    await expect(people().create({ name: 'Zeca', email: 'zeca@orbita.test' })).rejects.toMatchObject({ code: 'email_in_trash' })
    await notes().restore({ ids: [note.id] })
    expect(await seen()).toEqual([3, 1, 2, 1])
  })
  it('stay listed when they are "me"', async () => {
    const { note, refs: [me] } = await meet('x', ['Eu', 'eu@orbita.test'])
    await people().setMe({ id: me!.id })
    await notes().trash({ ids: [note.id] })
    expect(await names('')).toEqual(['Eu'])
  })
})

describe('companies from email addresses', () => {
  it('are not mail providers, and leave out the mail server', async () => {
    const domains = ['gmail.com', 'hotmail.com', 'hotmail.com.br', 'outlook.com.br', 'live.com.br', 'yahoo.co.uk', 'ymail.com', 'gmx.com', 'uol.com.br', 'ig.com.br', 'globo.com', 'r7.com', 'zipmail.com.br', 'mail.ru', 'mail.com', 'mail.uol.com.br',
      'mail.acme.com.br', 'acme.com.br', 'vendas.acme.com.br', 'mail.com.br', 'liveagora.com', 'mail.exemplo.test']
    await meet('x', ...domains.map((d): [string, string] => [d, `a@${d}`]))
    const found = (await people().companies({ sort: 'name' })).items.map((c) => [c.name, c.domain, c.people])
    expect(found).toEqual([['Acme', 'acme.com.br', 2], ['Exemplo', 'exemplo.test', 1], ['Liveagora', 'liveagora.com', 1], ['Mail', 'mail.com.br', 1], ['Vendas', 'vendas.acme.com.br', 1]])
  })
  it('one given a mail server\'s whole name is still found', async () => {
    const c = await people().createCompany({ name: 'Órbita', domain: 'mail.orbita.test' })
    const { refs: [a] } = await meet('x', ['Ana', 'ana@mail.orbita.test'])
    expect((await people().get({ id: a!.id })).companyId).toBe(c.id)
  })
  it('take in someone added by hand without a company', async () => {
    const c = await people().createCompany({ name: 'Órbita', domain: 'orbita.test' })
    // what the form sends when its company field is empty
    const add = (email: string) => people().create({ name: 'Ana', email, jobTitle: null, company: null, linkedin: null })
    expect((await add('ana@orbita.test')).companyId).toBe(c.id)
    expect((await add('ana@mail.orbita.test')).companyId).toBe(c.id)
    expect((await add('ana@gmail.com')).companyId).toBeNull()
  })
})

it('lists more than 5,000 people to the end', async () => {
  t.host.db.tx(() => { for (let i = 0; i < 5100; i++) t.host.db.run('INSERT INTO people (id, name, created_at) VALUES (:id, :id, 0)', { id: `p${i}` }) })
  await expect(people().list({ limit: 5160 })).rejects.toMatchObject({ code: 'invalid_input' })
  const { items, total } = await firstRows(5160, (page) => people().list({ sort: 'name', ...page }))
  expect(total).toBe(5100)
  expect(new Set(items.map((p) => p.id)).size).toBe(5100)
  expect((await firstRows(60, (page) => people().list(page))).items).toHaveLength(60)
})
