import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notesContract, type NoteDetail } from '@shared/contracts/notes'
import { shareContract } from '@shared/contracts/share'
import { AppError } from '@shared/contract'
import { sharedFoldersContract, type SharedFolder } from '@shared/contracts/shared-folders'
import { docText, markdownToDoc } from '@shared/doc'
import { lineHref } from '@shared/sources'
import type { Doc } from '@shared/types'
import { join } from 'node:path'
import { privacyContract } from '@shared/contracts/privacy'
import notesModule from '@main/modules/notes'
import { privacyModule } from '@main/modules/privacy/privacy'
import { transferModule } from '@main/modules/transfer'
import { createBackup, restoreBackup } from '@main/modules/transfer/backup'
import shareModule from '@main/modules/share'
import { sharedFoldersModule } from '@main/modules/shared-folders/module'
import { calendarContract, FILING_GRACE } from '@shared/contracts/calendar'
import { calendarModule } from '@main/modules/calendar'
import { cleanDoc } from '@main/modules/shared-folders/content'
import { testHost } from './helpers'
import { between } from './between'
import { accept, localServer, type LocalServer } from './server'

const PASSWORD = 'test-password-only'

/** One person's app, in their system's language. */
function profile(locale = 'pt-BR', more: Parameters<typeof testHost>[0] = []) {
  const ports = {
    pickFolder: async () => null, openFolder: async () => undefined, clearWebData: async () => undefined, relaunch: () => undefined,
    idleSeconds: () => 0, onScreenLock: () => () => undefined, now: () => Date.now(),
  }
  const t = testHost([notesModule, shareModule, sharedFoldersModule(() => locale), privacyModule(() => ports), transferModule({ open: async () => [], save: async () => null }), ...more])
  const notes = t.client(notesContract), sharedFolders = t.client(sharedFoldersContract), share = t.client(shareContract)
  const sync = async () => expect(await sharedFolders.sync()).toMatchObject({ error: null })
  /** every live note, by title, with its text */
  const all = async (): Promise<Record<string, string>> => {
    const out: Record<string, string> = {}
    for (const n of await notes.list({ limit: 100 })) out[n.title] = docText((await notes.get({ id: n.id })).userDoc)
    return out
  }
  const byTitle = async (title: string): Promise<NoteDetail> => {
    const found = (await notes.list({ limit: 100 })).find((n) => n.title === title)
    if (!found) throw new Error(`no note called ${title}`)
    return notes.get({ id: found.id })
  }
  const write = async (title: string, text: string) => notes.setUserDoc({ id: (await byTitle(title)).id, doc: markdownToDoc(text) })
  const add = async (title: string, text: string, folderId?: string) => {
    const n = await notes.create({ title, ...(folderId ? { folderId } : {}) })
    await notes.setUserDoc({ id: n.id, doc: markdownToDoc(text) })
    return n.id
  }
  return { t, notes, sharedFolders, share, sync, all, byTitle, write, add }
}
type Profile = ReturnType<typeof profile>

/** Ana's calendar has one weekly meeting; `today` says which week it is for her. */
const MEETING = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', 'BEGIN:VEVENT', 'UID:a', 'DTSTAMP:20260101T000000Z', 'SUMMARY:Semanal',
  'DTSTART:20260302T130000Z', 'DURATION:PT30M', 'RRULE:FREQ=WEEKLY;COUNT=6', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
let today = 0
let server: LocalServer
let ana: Profile, bia: Profile
let workspaceId: string
let anaToken: string

beforeEach(async () => {
  server = await localServer()
  const ownerLink = server.workspace('Equipe', 'ana@example.com')
  today = Date.parse('2026-03-02T12:00:00Z')
  ana = profile('en-US', [calendarModule({ now: () => today, http: async () => new Response(MEETING) })])
  bia = profile()
  await ana.share.connect({ url: server.url })
  workspaceId = (await ana.share.useLink({ link: ownerLink, name: 'Ana', password: PASSWORD })).workspaces[0]!.id
  anaToken = JSON.parse(ana.t.host.secrets.get('share.token')!).token as string
  const invite = await server.api('POST', `/api/v1/workspaces/${workspaceId}/invites`, anaToken, { email: 'bia@example.com', role: 'member' })
  await accept(server, invite.link, 'Bia')
  await bia.share.connect({ url: server.url })
  await bia.share.signIn({ email: 'bia@example.com', password: PASSWORD })
  // two people and a server take a while on a busy computer
}, 30_000)
afterEach(async () => { await ana.t.dispose(); await bia.t.dispose(); await server.close() })

/** Ana shares a folder holding one note with Bia, and both are up to date. */
async function sharedFolder(role: 'editor' | 'viewer' = 'editor'): Promise<{ folder: SharedFolder; mine: string; theirs: string }> {
  const mine = (await ana.notes.saveFolder({ name: 'Produto' })).id
  await ana.add('Plano', 'primeira versão', mine)
  const folder = await ana.sharedFolders.share({ folderId: mine, workspaceId, visibility: 'members', people: [{ email: 'bia@example.com', role }] })
  await bia.sync()
  return { folder, mine, theirs: (await bia.sharedFolders.folders())[0]!.folderId }
}

describe('a note filed by itself in a shared folder', () => {
  afterEach(() => { vi.useRealTimers() })

  /** Ana filed last week's meeting in the folder she shares with Bia, and this week's note has just gone there too. */
  async function secondWeek() {
    const calendar = ana.t.client(calendarContract)
    await calendar.addLink({ url: 'https://exemplo.com.br/agenda.ics' })
    const meeting = async () => (await calendar.openNote({ eventId: (await calendar.upcoming({ days: 1 }))[0]!.id })).noteId
    const folderId = (await ana.notes.saveFolder({ name: 'Produto' })).id
    await ana.notes.addToFolder({ ids: [await meeting()], folderId })
    await ana.sharedFolders.share({ folderId, workspaceId, visibility: 'members', people: [{ email: 'bia@example.com', role: 'editor' }] })
    await bia.sync()
    today = Date.parse('2026-03-09T12:00:00Z')
    const noteId = await meeting()
    expect((await ana.notes.get({ id: noteId })).folderIds).toEqual([folderId])
    const shared = async () => { await ana.sync(); await bia.sync(); return (await bia.notes.list({ limit: 100 })).length }
    return { calendar, folderId, noteId, shared }
  }

  it('is not sent while the notice can still undo it', async () => {
    const { calendar, folderId, noteId, shared } = await secondWeek()
    expect(await shared()).toBe(1)
    expect(await calendar.undoFiling({ noteId, folderIds: [folderId] })).toMatchObject({ removed: [folderId], shared: [] })
    expect(await shared()).toBe(1)
  })

  it('is sent after that, and undoing then says so and takes it out at once', async () => {
    const { calendar, folderId, noteId, shared } = await secondWeek()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + FILING_GRACE + 1000 })
    expect(await shared()).toBe(2)
    expect(await calendar.undoFiling({ noteId, folderIds: [folderId] })).toMatchObject({ removed: [folderId], shared: [folderId] })
    // the pass that undoing asked for: nothing here asks for one
    await expect.poll(async () => { await bia.sync(); return (await bia.notes.list({ limit: 100 })).length }, { timeout: 10_000 }).toBe(1)
  })
})

describe('a shared folder', () => {
  it('sends the rest when the server turns one note down, and says so', async () => {
    const { mine } = await sharedFolder()
    const huge = 'a'.repeat(1_100_000)
    await ana.add('Enorme', huge, mine)
    await ana.write('Plano', 'segunda versão')
    expect((await ana.sharedFolders.sync()).error).toBe('server_invalid_input')
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'segunda versão' })
    await ana.write('Plano', huge)
    await ana.add('Ata', 'curta', mine)
    expect((await ana.sharedFolders.sync()).error).toBe('server_invalid_input')
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'segunda versão', Ata: 'curta' })
  })

  it('brings its notes to the other person and carries changes both ways', async () => {
    const { folder, mine, theirs } = await sharedFolder()
    expect(await bia.sharedFolders.folders()).toMatchObject([{ id: folder.id, name: 'Produto', role: 'editor', owner: 'Ana' }])
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
    expect((await bia.byTitle('Plano')).folderIds).toEqual([theirs])

    await bia.write('Plano', 'segunda versão')
    await bia.add('Ideias', 'da Bia', theirs)
    await bia.sync()
    await ana.sync()
    expect(await ana.all()).toEqual({ Plano: 'segunda versão', Ideias: 'da Bia' })
    expect((await ana.byTitle('Ideias')).folderIds).toEqual([mine])
    // nothing bounces back and forth
    await bia.sync()
    await ana.sync()
    expect(await bia.all()).toEqual({ Plano: 'segunda versão', Ideias: 'da Bia' })
  })

  it('keeps both versions when two people changed a note without seeing each other', async () => {
    await sharedFolder()
    await server.stop()
    await ana.write('Plano', 'o que a Ana escreveu')
    await bia.write('Plano', 'o que a Bia escreveu')
    expect(await bia.sharedFolders.sync()).toMatchObject({ error: 'server_offline' })
    await server.start()

    await ana.sync()
    await bia.sync()
    await ana.sync()
    const expected = { Plano: 'o que a Ana escreveu', 'Plano (minha versão)': 'o que a Bia escreveu' }
    expect(await bia.all()).toEqual(expected)
    expect(await ana.all()).toEqual(expected)

    // the copy is named in the language of the computer that made it
    await ana.write('Plano', 'agora a Ana perde')
    await bia.write('Plano', 'agora a Bia chega primeiro')
    await bia.sync()
    await ana.sync()
    expect(await ana.all()).toEqual({ ...expected, Plano: 'agora a Bia chega primeiro', 'Plano (my version)': 'agora a Ana perde' })
  })

  it('takes a removed note away from the others, unless they cannot remove it', async () => {
    const { mine, theirs } = await sharedFolder()
    await bia.add('Ideias', 'da Bia', theirs)
    await bia.sync()
    await ana.sync()

    // Bia did not write Plano: taking it out only hides it from her
    await bia.notes.removeFromFolder({ ids: [(await bia.byTitle('Plano')).id], folderId: theirs })
    await bia.sync()
    await ana.sync()
    await bia.sync()
    expect(Object.keys(await ana.all()).sort()).toEqual(['Ideias', 'Plano'])
    expect((await bia.byTitle('Plano')).folderIds).toEqual([])

    // Ana owns the folder: what she removes is removed for everyone, and Bia keeps what she wrote
    await ana.notes.removeFromFolder({ ids: [(await ana.byTitle('Ideias')).id], folderId: mine })
    await ana.sync()
    await bia.sync()
    expect((await bia.byTitle('Ideias')).folderIds).toEqual([])
  })

  it('brings back a note someone changed after it was taken out', async () => {
    const { mine, theirs } = await sharedFolder()
    await ana.notes.removeFromFolder({ ids: [(await ana.byTitle('Plano')).id], folderId: mine })
    await bia.write('Plano', 'ainda em uso')
    await bia.sync()
    await ana.sync()
    expect((await ana.notes.list({ folderId: mine }))).toHaveLength(1)
    expect((await bia.byTitle('Plano')).folderIds).toEqual([theirs])
  })

  it('removes the copies when access ends, and keeps what the person wrote', async () => {
    const { folder, theirs } = await sharedFolder()
    await bia.add('Ideias', 'da Bia', theirs)
    await bia.sync()
    await ana.sharedFolders.update({ id: folder.id, visibility: 'members', people: [] })
    await bia.sync()
    expect(await bia.all()).toEqual({ Ideias: 'da Bia' })
    expect(await bia.sharedFolders.folders()).toEqual([])
    expect(await bia.notes.list({ trashed: true })).toEqual([])
    // the folder still holds her own note, so it stays
    expect((await bia.notes.folders()).map((f) => f.name)).toEqual(['Produto'])
  })

  it('removes the copies when the person is removed from the workspace, keeping unsent edits', async () => {
    await sharedFolder()
    const other = await ana.add('Segunda', 'da Ana', (await ana.sharedFolders.folders())[0]!.folderId)
    expect(other).toBeTruthy()
    await ana.sync()
    await bia.sync()
    await bia.write('Segunda', 'anotação que não subiu')
    const biaId = (await ana.share.members({ workspaceId })).find((m) => m.email === 'bia@example.com')!.id
    await server.api('DELETE', `/api/v1/workspaces/${workspaceId}/members/${biaId}`, anaToken)
    await bia.sync()
    expect(await bia.all()).toEqual({ Segunda: 'anotação que não subiu' })
  })

  it('does not let a viewer change what others see', async () => {
    const { theirs } = await sharedFolder('viewer')
    await bia.write('Plano', 'mexi aqui')
    await bia.add('Só minha', 'rascunho', theirs)
    await bia.sync()
    await ana.sync()
    expect(await ana.all()).toEqual({ Plano: 'primeira versão' })

    await ana.write('Plano', 'revisto pela Ana')
    await ana.sync()
    await bia.sync()
    const notes = await bia.all()
    expect(notes.Plano).toBe('revisto pela Ana')
    expect(Object.values(notes)).toContain('mexi aqui')
    await ana.sync()
    expect(Object.keys(await ana.all())).toEqual(['Plano'])
  })

  it('survives the local folder being deleted, and stops without deleting anything', async () => {
    const { folder, mine } = await sharedFolder()
    await ana.notes.deleteFolder({ id: mine })
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
    const again = (await ana.sharedFolders.folders())[0]!
    expect((await ana.byTitle('Plano')).folderIds).toEqual([again.folderId])

    await ana.sharedFolders.stop({ id: folder.id })
    await bia.sync()
    expect(await bia.all()).toEqual({})
    expect(await ana.all()).toEqual({ Plano: 'primeira versão' })
    expect((await bia.notes.folders())).toEqual([])
  })
})

describe('comments', () => {
  it('are read and written from either app, and mentions lead to the note', async () => {
    await sharedFolder()
    const anas = (await ana.byTitle('Plano')).id, bias = (await bia.byTitle('Plano')).id
    await ana.sharedFolders.addComment({ to: { noteId: anas }, body: 'o que acha, @Bia?' , id: randomUUID() })
    expect(await bia.sharedFolders.comments({ noteId: bias })).toMatchObject({ shared: true, comments: [{ author: 'Ana', body: 'o que acha, @Bia?', mine: false }] })
    expect(await bia.sharedFolders.mentions()).toMatchObject([{ author: 'Ana', title: 'Plano', noteId: bias, read: false }])
    const id = (await bia.sharedFolders.comments({ noteId: bias })).comments[0]!.id
    await bia.sharedFolders.resolveComment({ to: { noteId: bias }, id, resolved: true })
    expect((await ana.sharedFolders.comments({ noteId: anas })).comments[0]).toMatchObject({ resolved: true, canDelete: true })
  })

  it('work on a shared link, from the note and from "shared with me"', async () => {
    const note = await ana.add('Ata', 'texto')
    expect(await ana.sharedFolders.comments({ noteId: note })).toEqual({ shared: false, comments: [] })
    await ana.share.save({ noteId: note, workspaceId, visibility: 'workspace' })
    await ana.sharedFolders.addComment({ to: { noteId: note }, body: 'primeiro' , id: randomUUID() })
    const [item] = await bia.share.sharedWithMe()
    expect((await bia.sharedFolders.addComment({ to: { shareId: item!.id }, body: 'segundo' , id: randomUUID() })).comments.map((c) => c.body)).toEqual(['primeiro', 'segundo'])
  })
})

describe('a document from someone else', () => {
  it('loses links that could run or open something else', () => {
    const link = (href: string) => ({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }, { type: 'bold' }] })
    const doc = {
      type: 'doc', content: [
        { type: 'paragraph', content: ['javascript:alert(1)', 'file:///etc/passwd', ' JavaScript:x', 'https://example.org', 'mailto:a@example.com'].map(link) },
        { type: 'image', attrs: { src: 'https://tracker.example/pixel.gif' } },
        { type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } },
        { type: 'image', attrs: { src: 'acai-file://attachment/1' } },
      ],
    } as Doc
    const clean = cleanDoc(doc)
    expect(clean.content![0]!.content!.map((n) => n.marks!.map((m) => m.type))).toEqual([['bold'], ['bold'], ['bold'], ['link', 'bold'], ['link', 'bold']])
    expect(clean.content!.slice(1)).toEqual([{ type: 'image', attrs: { src: 'data:image/png;base64,AAAA' } }, { type: 'image', attrs: { src: 'acai-file://attachment/1' } }])
  })
})

describe('what a shared folder sends', () => {
  const summary = (noteId: string, text: string): Doc => ({ type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'text', text: `${text} ` }, { type: 'text', text: '02:13', marks: [{ type: 'link', attrs: { href: lineHref(noteId, 'segment-1') } }] },
  ] }] })
  const aiOf = async (who: Profile, title: string) => JSON.stringify((await who.byTitle(title)).aiDoc)

  it('keeps links to the transcript at home, and keeps them when someone else edits', async () => {
    await sharedFolder()
    const id = (await ana.byTitle('Plano')).id
    await ana.notes.setAiDoc({ id, doc: summary(id, 'Resumo') })
    await ana.sync()
    await bia.sync()
    expect(await aiOf(bia, 'Plano')).toContain('Resumo')
    expect(await aiOf(bia, 'Plano')).not.toMatch(/acai:|segment-1|02:13/)
    await bia.write('Plano', 'revisto pela Bia')
    await bia.sync()
    await ana.sync()
    expect(await ana.all()).toEqual({ Plano: 'revisto pela Bia' })
    expect(await aiOf(ana, 'Plano')).toContain('segment-1')
  })

  it('keeps the file names of pictures at home, and the pictures when someone else edits', async () => {
    await sharedFolder()
    const id = (await ana.byTitle('Plano')).id
    await ana.notes.setUserDoc({ id, doc: { type: 'doc', content: [
      { type: 'image', attrs: { src: 'acai-file://attachment/abc', alt: 'demissao-joao.png' } },
      { type: 'paragraph', content: [{ type: 'text', text: 'planilha', marks: [{ type: 'link', attrs: { href: 'file:///C:/Users/ana/salarios.xlsx' } }] }] },
    ] } })
    await ana.sync()
    await bia.sync()
    const theirs = (await bia.byTitle('Plano')).userDoc!
    expect(JSON.stringify(theirs)).not.toMatch(/demissao|salarios|"file:/)
    await bia.notes.setUserDoc({ id: (await bia.byTitle('Plano')).id, doc: { ...theirs, content: [...theirs.content!, { type: 'paragraph', content: [{ type: 'text', text: 'da Bia' }] }] } as Doc })
    await bia.sync()
    await ana.sync()
    const back = JSON.stringify((await ana.byTitle('Plano')).userDoc)
    for (const kept of ['acai-file://attachment/abc', 'demissao-joao.png', 'da Bia']) expect(back).toContain(kept)
  })

  it('takes a withdrawn summary out of the other copies', async () => {
    await sharedFolder()
    const id = (await ana.byTitle('Plano')).id
    await ana.notes.setAiDoc({ id, doc: summary(id, 'Resumo') })
    await ana.sync()
    await bia.sync()
    ana.t.host.db.run('UPDATE notes SET ai_doc = NULL WHERE id = :id', { id })
    await ana.sync()
    await bia.sync()
    expect((await bia.byTitle('Plano')).aiDoc).toBeNull()
  })

  it('does not publish a note twice when the answer is lost, and can still take it out', async () => {
    await sharedFolder()
    const proxy = await between(() => server.url)
    // another address is another server to the app, so the folder is mirrored again
    await ana.share.connect({ url: proxy.url })
    await ana.share.signIn({ email: 'ana@example.com', password: PASSWORD })
    await ana.sync()
    const mine = (await ana.sharedFolders.folders()).find((f) => !f.away)!.folderId
    const ata = await ana.add('Ata', 'da Ana', mine)
    proxy.lose = /^PUT /
    expect((await ana.sharedFolders.sync()).error).toBe('server_offline')
    proxy.lose = null
    await ana.sync()
    await bia.sync()
    expect((await ana.notes.list({ folderId: mine, limit: 100 })).map((n) => n.title).sort()).toEqual(['Ata', 'Plano'])
    expect(await bia.all()).toEqual({ Plano: 'primeira versão', Ata: 'da Ana' })
    await ana.notes.trash({ ids: [ata] })
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
    await proxy.close()
  })
})

describe('a shared folder after a backup is restored', () => {
  const text = async (who: Profile, id: string) => docText((await who.notes.get({ id })).userDoc)
  const copy = () => join(ana.t.dir, 'copia.zip')
  const backup = () => createBackup(ana.t.host.ctx('test'), copy(), { audio: false })
  const restore = async () => { await restoreBackup(ana.t.host.ctx('test'), copy()); ana.t.host.bus.emit('library.restored', {}) }
  const mineOnly = async () => (await ana.sharedFolders.folders())[0]!

  it('takes the newer text from the folder and sends none of the old', async () => {
    const { mine } = await sharedFolder()
    await backup()
    await ana.write('Plano', 'versão nova')
    await ana.notes.saveFolder({ id: mine, name: 'Produto 2' })
    await ana.sync()
    await bia.sync()
    await restore()
    await ana.sync()
    await bia.sync()
    expect([await ana.all(), await bia.all()]).toEqual([{ Plano: 'versão nova' }, { Plano: 'versão nova' }])
    expect([(await mineOnly()).name, (await bia.sharedFolders.folders())[0]!.name, (await mineOnly()).held]).toEqual(['Produto 2', 'Produto 2', []])
  })

  it('holds the notes the server never confirmed until they are edited or sent', async () => {
    const mine = (await ana.notes.saveFolder({ name: 'Produto' })).id
    const plano = await ana.add('Plano', 'texto velho', mine), ata = await ana.add('Ata', 'ata velha', mine)
    // the backup is from before the folder was shared
    await backup()
    await ana.write('Plano', 'texto novo')
    await ana.write('Ata', 'ata nova')
    await ana.sharedFolders.share({ folderId: mine, workspaceId, visibility: 'members', people: [{ email: 'bia@example.com', role: 'editor' }] })
    await ana.sync()
    await restore()
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'texto novo', Ata: 'ata nova' })
    expect((await bia.notes.list({ limit: 100 }))).toHaveLength(2)
    expect((await mineOnly()).held.sort()).toEqual([plano, ata].sort())
    expect(await text(ana, plano)).toBe('texto velho')
    // an edit is the person speaking
    await ana.notes.setUserDoc({ id: plano, doc: markdownToDoc('escrito agora') })
    await ana.sync()
    expect((await mineOnly()).held).toEqual([ata])
    await ana.sharedFolders.sendHeld({ id: (await mineOnly()).id })
    expect((await mineOnly()).held).toEqual([])
    await bia.sync()
    const all = await Promise.all((await bia.notes.list({ limit: 100 })).map((n) => text(bia, n.id)))
    expect(all.sort()).toEqual(['ata nova', 'ata velha', 'escrito agora', 'texto novo'])
  })

  it('holds what other parts of the app write in a note that was in step', async () => {
    const { mine } = await sharedFolder()
    const id = (await ana.byTitle('Plano')).id
    await backup()
    await restore()
    await ana.sync()
    expect(await mineOnly()).toMatchObject({ folderId: mine, held: [] })
    ana.t.host.ctx('test').use('notes').update(id, { aiDoc: markdownToDoc('resumo que ninguém pediu') })
    await ana.sync()
    await bia.sync()
    expect((await bia.byTitle('Plano')).aiDoc).toBeNull()
    expect((await mineOnly()).held).toEqual([id])
    // what the others write still arrives, and the text nobody sent stays beside it, out of the folder
    await bia.write('Plano', 'da Bia')
    await bia.sync()
    await ana.sync()
    expect(await text(ana, id)).toBe('da Bia')
    await bia.sync()
    expect(Object.keys(await bia.all())).toEqual(['Plano'])
    await ana.notes.setUserDoc({ id, doc: markdownToDoc('da Ana') })
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'da Ana' })
  })

  it('does not send a note whose first request had not arrived', async () => {
    const { mine } = await sharedFolder()
    const real = ana.t.host.ctx('test').use('server'), request = real.request.bind(real)
    real.request = (async (method: string, at: string, ...rest: []) => {
      if (method === 'PUT') throw new AppError('server_offline', 'offline')
      return request(method, at, ...rest)
    }) as typeof real.request
    const id = await ana.add('Nova', 'nunca saiu', mine)
    expect(await ana.sharedFolders.sync()).toMatchObject({ error: 'server_offline' })
    await backup()
    await restore()
    real.request = request as typeof real.request
    await ana.sync()
    await bia.sync()
    expect(Object.keys(await bia.all())).toEqual(['Plano'])
    expect((await mineOnly()).held).toEqual([id])
    await ana.sharedFolders.sendHeld({ id: (await mineOnly()).id })
    await bia.sync()
    expect(await bia.all()).toMatchObject({ Nova: 'nunca saiu' })
  })

  it('keeps an old edit that never went out to itself', async () => {
    await sharedFolder()
    const id = (await ana.byTitle('Plano')).id
    await ana.notes.setUserDoc({ id, doc: markdownToDoc('rascunho velho') })
    await backup()
    await ana.notes.setUserDoc({ id, doc: markdownToDoc('versão final') })
    await ana.sync()
    await restore()
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'versão final' })
    expect(await ana.all()).toEqual({ Plano: 'versão final', 'Plano (my version)': 'rascunho velho' })
  })

  it('does not forget a stop that waits', async () => {
    const { folder } = await sharedFolder()
    await backup()
    const real = ana.t.host.ctx('test').use('server'), request = real.request
    real.request = async () => { throw new AppError('server_offline', 'offline') }
    await ana.sharedFolders.stop({ id: folder.id })
    await restore()
    expect(await mineOnly()).toMatchObject({ pending: 'stop' })
    real.request = request
    await ana.sync()
    expect(await ana.sharedFolders.folders()).toEqual([])
    await bia.sync()
    expect(await bia.all()).toEqual({})
  })
})

describe('when an answer is lost or a request never arrives', () => {
  type Proxy = Awaited<ReturnType<typeof between>>
  let proxy: Proxy
  let local: string
  const BIA = [{ email: 'bia@example.com', role: 'editor' as const }]

  /** Ana talks to the server through something that can lose what is said, and has a folder with one note. */
  beforeEach(async () => {
    proxy = await between(() => server.url)
    await ana.share.connect({ url: proxy.url })
    await ana.share.signIn({ email: 'ana@example.com', password: PASSWORD })
    local = (await ana.notes.saveFolder({ name: 'Produto' })).id
    await ana.add('Plano', 'primeira versão', local)
  })
  afterEach(() => proxy.close())

  const create = () => ana.sharedFolders.share({ folderId: local, workspaceId, visibility: 'members', people: BIA })
  const only = async (who: Profile = ana) => {
    const list = (await who.sharedFolders.folders()).filter((f) => !f.away)
    expect(list).toHaveLength(1)
    return list[0]!
  }
  const onServer = async () => server.api<{ id: string; visibility: string; people: { email: string }[] }[]>('GET', '/api/v1/folders', anaToken)
  const localFolders = async () => (await ana.notes.folders()).map((f) => f.name)
  /** the sync that is expected to fail part of the way */
  const fail = () => ana.sharedFolders.sync()

  it('makes one folder when the answer to creating it is lost', async () => {
    proxy.lose = /^PUT \/api\/v1\/workspaces/
    expect(await create()).toMatchObject({ pending: 'create', people: BIA })
    expect(await onServer()).toHaveLength(1)
    proxy.lose = null
    await ana.sync()
    expect(await only()).toMatchObject({ pending: null, folderId: local, id: (await onServer())[0]!.id })
    expect(await onServer()).toHaveLength(1)
    expect(await localFolders()).toEqual(['Produto'])
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
  })

  it('creates the folder later when the request never arrived', async () => {
    proxy.refuse = /^PUT \/api\/v1\/workspaces/
    expect(await create()).toMatchObject({ pending: 'create' })
    expect(await onServer()).toEqual([])
    expect((await fail()).error).toBe('server_offline')
    await expect(create()).rejects.toMatchObject({ code: 'folder_already_shared' })
    proxy.refuse = null
    await ana.sync()
    expect(await only()).toMatchObject({ pending: null })
    expect(await onServer()).toHaveLength(1)
  })

  it('writes nothing down when the server turns the folder down', async () => {
    const stranger = ana.sharedFolders.share({ folderId: local, workspaceId, visibility: 'members', people: [{ email: 'eve@example.com', role: 'editor' }] })
    await expect(stranger).rejects.toMatchObject({ code: 'server_not_a_member' })
    expect(await ana.sharedFolders.folders()).toEqual([])
    expect(await localFolders()).toEqual(['Produto'])
  })

  it('stops a folder whose creation was never confirmed, and it does not come back', async () => {
    proxy.lose = /^PUT \/api\/v1\/workspaces/
    const made = await create()
    proxy.lose = null
    await ana.sharedFolders.stop({ id: made.id })
    expect(await ana.sharedFolders.folders()).toEqual([])
    await ana.sync()
    expect(await onServer()).toEqual([])
    expect(await localFolders()).toEqual(['Produto'])
  })

  it('keeps saying a folder is shared until stopping is confirmed, and keeps trying', async () => {
    const made = await create()
    await bia.sync()
    proxy.refuse = /^DELETE /
    await ana.sharedFolders.stop({ id: made.id })
    expect(await only()).toMatchObject({ pending: 'stop' })
    await expect(ana.sharedFolders.update({ id: made.id, visibility: 'workspace', people: [] })).rejects.toMatchObject({ code: 'server_folder_stopped' })
    await ana.add('Depois', 'não vai', local)
    await fail()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
    proxy.refuse = null
    await ana.sync()
    expect(await ana.sharedFolders.folders()).toEqual([])
    expect(await onServer()).toEqual([])
    await bia.sync()
    expect(await bia.all()).toEqual({})
  })

  it('shows the more open access until a change is confirmed, and sends nothing new meanwhile', async () => {
    const made = await create()
    // taking someone out, and the request never arrives
    proxy.refuse = /^PUT \/api\/v1\/workspaces/
    expect(await ana.sharedFolders.update({ id: made.id, visibility: 'members', people: [] })).toMatchObject({ pending: 'change', people: BIA, wanted: { people: [] } })
    await ana.add('Sigiloso', 'só depois', local)
    await fail()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão' })
    proxy.refuse = null
    await ana.sync()
    expect(await only()).toMatchObject({ pending: null, people: [], wanted: null })
    await bia.sync()
    expect(await bia.all()).toEqual({})
    // letting someone in, and the answer is lost: the server has them, so the screen must too
    proxy.lose = /^PUT \/api\/v1\/workspaces/
    const open = await ana.sharedFolders.update({ id: made.id, visibility: 'workspace', people: [] })
    expect(open).toMatchObject({ pending: 'change', visibility: 'workspace' })
    proxy.lose = null
    await ana.sync()
    expect(await only()).toMatchObject({ pending: null, visibility: 'workspace' })
    // and narrowing from there shows the workspace until it is confirmed
    proxy.refuse = /^PUT \/api\/v1\/workspaces/
    expect(await ana.sharedFolders.update({ id: made.id, visibility: 'members', people: BIA })).toMatchObject({ visibility: 'workspace', people: [] })
  })

  it('turns down a change for someone who is not there and keeps what was confirmed', async () => {
    const made = await create()
    await expect(ana.sharedFolders.update({ id: made.id, visibility: 'members', people: [{ email: 'eve@example.com', role: 'viewer' }] })).rejects.toMatchObject({ code: 'server_not_a_member' })
    expect(await only()).toMatchObject({ pending: null, people: BIA })
  })

  it('publishes a note once, under one id, however its first request fared', async () => {
    await create()
    proxy.refuse = /^PUT \/api\/v1\/folders/
    await ana.add('Ata', 'da Ana', local)
    await fail()
    await fail()
    proxy.refuse = null
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão', Ata: 'da Ana' })
    expect((await ana.notes.list({ folderId: local, limit: 100 })).map((n) => n.title).sort()).toEqual(['Ata', 'Plano'])
  })

  it('does not let a note taken out before it arrived appear', async () => {
    const made = await create()
    proxy.refuse = /^PUT \/api\/v1\/folders/
    const ata = await ana.add('Ata', 'não era para ir', local)
    await fail()
    await ana.notes.removeFromFolder({ ids: [ata], folderId: local })
    expect((await only()).leaving).toEqual([ata])
    proxy.refuse = null
    await ana.sync()
    expect((await only()).leaving).toEqual([])
    const states = await server.api<{ deleted: boolean }[]>('GET', `/api/v1/folders/${made.id}/notes`, anaToken)
    expect(states.filter((n) => !n.deleted)).toHaveLength(1)
  })

  it('sends again a note that was put back after being taken out before it arrived', async () => {
    await create()
    proxy.refuse = /^PUT \/api\/v1\/folders/
    const ata = await ana.add('Ata', 'voltou', local)
    await fail()
    await ana.notes.removeFromFolder({ ids: [ata], folderId: local })
    proxy.refuse = null
    proxy.lose = /^DELETE /
    await fail()
    proxy.lose = null
    await ana.notes.addToFolder({ ids: [ata], folderId: local })
    await ana.sync()
    await ana.sync()
    await bia.sync()
    expect(await bia.all()).toEqual({ Plano: 'primeira versão', Ata: 'voltou' })
    expect((await ana.byTitle('Ata')).folderIds).toEqual([local])
  })

  it('says a note taken out is still there until the server confirms, and keeps the owner’s copy', async () => {
    await create()
    await bia.sync()
    await bia.add('Da Bia', 'texto dela', (await bia.sharedFolders.folders())[0]!.folderId)
    await bia.sync()
    await ana.sync()
    const theirs = (await ana.byTitle('Da Bia')).id
    proxy.lose = /^DELETE /
    await ana.notes.removeFromFolder({ ids: [theirs], folderId: local })
    expect((await only()).leaving).toEqual([theirs])
    await fail()
    proxy.lose = null
    await ana.sync()
    expect((await only()).leaving).toEqual([])
    expect((await ana.byTitle('Da Bia')).folderIds).toEqual([])
  })

  it('keeps showing the most open of several changes that got no answer', async () => {
    const made = await create()
    // the server has this one, and nobody here heard
    proxy.lose = /^PUT \/api\/v1\/workspaces/
    await ana.sharedFolders.update({ id: made.id, visibility: 'workspace', people: [] })
    proxy.lose = null
    proxy.refuse = /^PUT \/api\/v1\/workspaces/
    expect(await ana.sharedFolders.update({ id: made.id, visibility: 'members', people: [] })).toMatchObject({ pending: 'change', visibility: 'workspace' })
    expect((await onServer())[0]!.visibility).toBe('workspace')
    // a refusal of the last one says nothing about the one before
    proxy.refuse = null
    proxy.hold = null
    await expect(ana.sharedFolders.update({ id: made.id, visibility: 'members', people: [{ email: 'eve@example.com', role: 'viewer' }] })).rejects.toMatchObject({ code: 'server_not_a_member' })
    expect(await only()).toMatchObject({ visibility: 'workspace', pending: 'change' })
    await ana.sync()
    expect(await only()).toMatchObject({ pending: null, visibility: (await onServer())[0]!.visibility as 'members', people: BIA })
  })

  it('stops a folder whose first request may have arrived when a later one is refused', async () => {
    proxy.lose = /^PUT \/api\/v1\/workspaces/
    const made = await create()
    proxy.lose = null
    proxy.refuse = /^DELETE /
    await expect(ana.sharedFolders.update({ id: made.id, visibility: 'members', people: [{ email: 'eve@example.com', role: 'viewer' }] })).rejects.toMatchObject({ code: 'server_not_a_member' })
    expect(await onServer()).toHaveLength(1)
    expect(await only()).toMatchObject({ id: made.id, pending: 'stop' })
    proxy.refuse = null
    await ana.sync()
    expect([await onServer(), await ana.sharedFolders.folders()]).toEqual([[], []])
  })

  it('does not take "not found" for stopped while the person is still in the workspace', async () => {
    const made = await create()
    const real = ana.t.host.ctx('test').use('server'), request = real.request.bind(real)
    real.request = (async (method: string, at: string, ...rest: []) => {
      if (method === 'DELETE') throw new AppError('server_not_found', 'gone')
      return request(method, at, ...rest)
    }) as typeof real.request
    await ana.sharedFolders.stop({ id: made.id })
    expect(await only()).toMatchObject({ pending: 'stop' })
    expect(await onServer()).toHaveLength(1)
    real.request = request as typeof real.request
    await ana.sync()
    expect([await onServer(), await ana.sharedFolders.folders()]).toEqual([[], []])
  })

  it('keeps a stop asked for while signed out, names the folder beside another account’s, and sends it later', async () => {
    const made = await create()
    await ana.share.signOut()
    await ana.share.signIn({ email: 'bia@example.com', password: PASSWORD })
    await ana.sharedFolders.share({ folderId: local, workspaceId, visibility: 'members', people: [] })
    expect((await ana.sharedFolders.folders()).filter((f) => f.folderId === local).map((f) => f.away).sort()).toEqual([false, true])
    await ana.sharedFolders.stop({ id: made.id })
    expect((await ana.sharedFolders.folders()).find((f) => f.id === made.id)).toMatchObject({ away: true, pending: 'stop' })
    expect(await onServer()).toHaveLength(1)
    await ana.share.signIn({ email: 'ana@example.com', password: PASSWORD })
    await ana.sync()
    expect((await onServer()).map((f) => f.id)).not.toContain(made.id)
  })

  it('counts a stop that waits when everything is to be deleted, and leaves a folder that is shared', async () => {
    const made = await create()
    const erase = (anyway = false) => ana.t.client(privacyContract).eraseAll({ confirmation: 'APAGAR', anyway })
    proxy.refuse = /^DELETE /
    await ana.sharedFolders.stop({ id: made.id })
    expect(await erase()).toMatchObject({ count: 1, links: [{ title: 'Produto', url: `${proxy.url}/folders/${made.id}` }] })
    expect(await ana.all()).toEqual({ Plano: 'primeira versão' })
    proxy.refuse = null
    await ana.sync()
    await create()
    expect(await erase()).toBeNull()
    expect(await onServer()).toHaveLength(1)
  })

  it('still shows what is shared after signing out', async () => {
    const made = await create()
    await ana.share.signOut()
    expect(await ana.sharedFolders.folders()).toMatchObject([{ id: made.id, away: true }])
    await ana.share.signIn({ email: 'ana@example.com', password: PASSWORD })
    expect(await ana.sharedFolders.folders()).toMatchObject([{ id: made.id, away: false }])
  })

  it('posts a comment once when its answer is lost and it is sent again', async () => {
    await create()
    const noteId = (await ana.byTitle('Plano')).id
    const id = randomUUID()
    proxy.lose = /^POST .*\/comments/
    await expect(ana.sharedFolders.addComment({ to: { noteId }, body: 'vi', id })).rejects.toMatchObject({ code: 'server_offline' })
    proxy.lose = null
    expect((await ana.sharedFolders.addComment({ to: { noteId }, body: 'vi', id })).comments).toHaveLength(1)
  })
})
