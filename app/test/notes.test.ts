import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { markdownToDoc } from '@shared/doc'
import notesModule from '@main/modules/notes'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
beforeEach(() => { t = testHost([notesModule]) })
afterEach(() => t.dispose())
const api = () => t.client(notesContract)

describe('notes', () => {
  it('creates, lists newest first and pages', async () => {
    const service = t.host.ctx('test').use('notes')
    for (const n of [1, 2, 3]) service.create({ title: `n${n}`, createdAt: n * 1000 })
    const first = await api().list({ limit: 2 })
    expect(first.map((n) => n.title)).toEqual(['n3', 'n2'])
    expect((await api().list({ before: first.at(-1)!.createdAt })).map((n) => n.title)).toEqual(['n1'])
  })
  it('search follows edits and ignores accents', async () => {
    const n = await api().create({ title: 'Reunião' })
    const find = (q: string) => t.host.db.all('SELECT rowid FROM notes_fts WHERE notes_fts MATCH :q', { q }).length
    await api().setUserDoc({ id: n.id, doc: markdownToDoc('Orçamento **aprovado**') })
    expect([find('reuniao'), find('orcamento'), find('aprovado')]).toEqual([1, 1, 1])
    await api().setUserDoc({ id: n.id, doc: markdownToDoc('Outra coisa') })
    expect(find('orcamento')).toBe(0)
  })
  it('only destroys what is in the trash', async () => {
    const n = await api().create({})
    await api().destroy({ ids: [n.id] })
    expect(await api().list({})).toHaveLength(1)
    await api().trash({ ids: [n.id] })
    expect(await api().list({})).toHaveLength(0)
    await api().restore({ ids: [n.id] })
    await api().trash({ ids: [n.id] })
    await api().destroy({ ids: [n.id] })
    await expect(api().get({ id: n.id })).rejects.toMatchObject({ code: 'note_not_found' })
  })
  it('sweeps trash older than thirty days', async () => {
    const n = await api().create({})
    await api().trash({ ids: [n.id] })
    const service = t.host.ctx('test').use('notes')
    expect(service.emptyOldTrash()).toBe(0)
    t.host.db.run('UPDATE notes SET trashed_at = :at', { at: Date.now() - 31 * 86_400_000 })
    expect(service.emptyOldTrash()).toBe(1)
  })
})

describe('folders, tags and people', () => {
  it('a folder shows notes of its subfolders and cannot contain itself', async () => {
    const top = await api().saveFolder({ name: 'Clientes' })
    const sub = await api().saveFolder({ name: 'Acme', parentId: top.id })
    const n = await api().create({ folderId: sub.id })
    expect((await api().list({ folderId: top.id })).map((x) => x.id)).toEqual([n.id])
    await expect(api().saveFolder({ id: top.id, name: 'Clientes', parentId: sub.id })).rejects.toMatchObject({ code: 'folder_cycle' })
    await api().deleteFolder({ id: top.id })
    expect((await api().get({ id: n.id })).folderIds).toEqual([])
  })
  it('announces a tag only the first time it is added', async () => {
    const added: string[] = []
    t.host.bus.on('note.tagAdded', (e) => { added.push(e.tagId) })
    const n = await api().create({})
    const tag = await api().saveTag({ name: 'Vendas' })
    expect((await api().saveTag({ name: 'vendas' })).id).toBe(tag.id)
    await api().setTags({ id: n.id, tagIds: [tag.id] })
    await api().setTags({ id: n.id, tagIds: [tag.id] })
    expect(added).toEqual([tag.id])
  })
  it('one person per email, with a company only for work addresses', async () => {
    const a = await api().create({}), b = await api().create({})
    const [ana] = await api().setPeople({ id: a.id, people: [{ name: '', email: 'Ana@Acme.com' }, { name: 'Rui', email: 'rui@gmail.com' }] })
    const [again] = await api().setPeople({ id: b.id, people: [{ name: 'Ana Souza', email: 'ana@acme.com' }] })
    expect(again).toMatchObject({ id: ana!.id, name: 'Ana Souza' })
    expect(t.host.db.all<{ name: string }>('SELECT name FROM companies')).toEqual([{ name: 'Acme' }])
  })
})

describe('favourites, tagging and emptying the trash', () => {
  it('lists the newest favourite first and hides the trashed ones', async () => {
    const a = await api().create({ title: 'a' }), b = await api().create({ title: 'b' })
    await api().setFavorite({ ids: [a.id], on: true }); await api().setFavorite({ ids: [b.id, a.id], on: true })
    expect((await api().favorites()).map((n) => n.title)).toEqual(['b', 'a'])
    await api().trash({ ids: [b.id] }); await api().setFavorite({ ids: [a.id], on: false })
    expect(await api().favorites()).toEqual([])
  })
  it('tags several notes, announcing only the new ones', async () => {
    const added: string[] = []
    t.host.bus.on('note.tagAdded', (e) => { added.push(e.id) })
    const a = await api().create({}), b = await api().create({}), tag = await api().saveTag({ name: 'x' })
    await api().tagNotes({ ids: [a.id], tagId: tag.id, on: true }); await api().tagNotes({ ids: [a.id, b.id], tagId: tag.id, on: true })
    expect(added).toEqual([a.id, b.id])
    await api().tagNotes({ ids: [a.id], tagId: tag.id, on: false })
    expect((await api().summaries({ ids: [a.id, b.id] })).map((n) => n.tagIds.length)).toEqual([0, 1])
  })
  it('says which notes were new to a folder, so undoing leaves the others', async () => {
    const f = await api().saveFolder({ name: 'f' }), a = await api().create({ folderId: f.id }), b = await api().create({})
    expect(await api().addToFolder({ ids: [a.id, b.id], folderId: f.id })).toEqual({ added: [b.id] })
  })
  it('empties the trash and nothing else', async () => {
    const a = await api().create({}); await api().create({})
    await api().trash({ ids: [a.id] })
    expect(await api().emptyTrash()).toBe(1)
    expect(await api().list({})).toHaveLength(1)
    expect(await api().list({ trashed: true })).toHaveLength(0)
  })
})

describe('what the screens are told', () => {
  it('announces favourites when one goes to the trash and when it comes back', async () => {
    const n = await api().create({ title: 'a' })
    await api().setFavorite({ ids: [n.id], on: true })
    for (const call of [() => api().trash({ ids: [n.id] }), () => api().restore({ ids: [n.id] })]) {
      t.sent.length = 0
      await call()
      expect(t.sent.map((s) => s.channel)).toContain('notes:favoritesChanged')
    }
  })
  it('takes out of a folder only the notes that are in the folder itself, and says which', async () => {
    const parent = await api().saveFolder({ name: 'Mãe' }), child = await api().saveFolder({ name: 'Filha', parentId: parent.id })
    const here = await api().create({ folderId: parent.id }), below = await api().create({ folderId: child.id })
    expect(await api().removeFromFolder({ ids: [here.id, below.id], folderId: parent.id })).toEqual({ removed: [here.id] })
    expect((await api().list({ folderId: parent.id })).map((n) => n.id)).toEqual([below.id])
  })

})

it('refuses a document made from an older one, and says which revision is stored', () => {
  const doc = (text: string) => ({ type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const notes = () => t.host.ctx('test').use('notes')
  const n = notes().create({ title: 'x' })
  expect(notes().revisions(n.id)).toEqual({ userDoc: 0, aiDoc: 0 })
  expect(notes().store(n.id, 'userDoc', doc('a'), 'w1', 0)).toBe(1)
  expect(() => notes().store(n.id, 'userDoc', doc('b'), 'w2', 0)).toThrowError(expect.objectContaining({ code: 'stale_doc' }))
  expect(notes().get(n.id).userText).toBe('a')
  expect(notes().store(n.id, 'aiDoc', doc('c'), 'w2', 0)).toBe(1) // each document counts on its own
  notes().update(n.id, { userDoc: doc('from the API') })
  expect(notes().store(n.id, 'userDoc', doc('d'), 'w1', 2)).toBe(3)
  expect(notes().store(n.id, 'userDoc', doc('e'))).toBe(4) // without a revision it always stores
})
