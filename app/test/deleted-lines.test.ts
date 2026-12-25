/** What the chat made from lines of a transcript once the person deletes them, with the minute in which that can be undone. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatContract, type MessageMeta } from '@shared/contracts/chat'
import { notesContract } from '@shared/contracts/notes'
import { privacyContract } from '@shared/contracts/privacy'
import { docToMarkdown, markdownToDoc } from '@shared/doc'
import type { ChatScope } from '@shared/types'
import { defineModule } from '@main/core/module'
import aiModule from '@main/modules/ai'
import chatModule from '@main/modules/chat'
import enhanceModule from '@main/modules/enhance'
import libraryModule from '@main/modules/library'
import notesModule from '@main/modules/notes'
import { privacyModule, type PrivacyPorts } from '@main/modules/privacy/privacy'
import { purge } from '@main/modules/privacy/retention'
import { FakeRecogniser, FakeSource } from '@main/modules/recording/fake'
import { Recorder } from '@main/modules/recording/recorder'
import { RECORDING_MIGRATIONS, RecordingStore } from '@main/modules/recording/store'
import { fakeAiServer, type Reply } from './fakes/ai-server'
import { testHost } from './helpers'

const PORTS: PrivacyPorts = { pickFolder: async () => null, openFolder: async () => {}, clearWebData: async () => {}, relaunch: () => {}, idleSeconds: () => 0, onScreenLock: () => () => {}, now: () => Date.now() }
let t: ReturnType<typeof testHost>, r: Recorder
let server: Awaited<ReturnType<typeof fakeAiServer>> | null = null
beforeEach(async () => {
  const nothing = () => undefined
  const recording = defineModule({
    id: 'recording', migrations: RECORDING_MIGRATIONS,
    setup(ctx) {
      r = new Recorder({ store: new RecordingStore(ctx.db), bus: ctx.bus, log: ctx.log, notes: () => ctx.use('notes'), person: (n: number) => `P ${n}`, source: () => new FakeSource(true), recogniser: () => new FakeRecogniser(),
        tell: { changed: nothing, levels: nothing, line: nothing, removed: nothing, droppedOn: nothing, amended: () => nothing, restored: nothing, lost: nothing, ended: nothing } } as never)
      ctx.provide('recording', r)
    },
  })
  const language = defineModule({ id: 'app', settings: { 'app.language': z.string().default('pt-BR') }, setup() {} })
  t = testHost([notesModule, libraryModule, aiModule, recording, chatModule, enhanceModule, language, privacyModule(() => PORTS)])
  await t.host.start()
})
afterEach(async () => { vi.useRealTimers(); await t.dispose(); await server?.close(); server = null })

const chat = () => t.client(chatContract), notes = () => t.client(notesContract)
// two people, so that each line is one of its own for the model
const say = (noteId: string, id: string, text: string, speaker = 'Marina') => t.host.db.run("INSERT INTO segments (id, note_id, source, speaker, start_ms, end_ms, text) VALUES (:id, :noteId, 'system', :speaker, :at, :at + 3000, :text)", { id, noteId, text, speaker, at: speaker === 'Rui' ? 60_000 : 12_000 })
async function note(own?: string) {
  const { id } = await notes().create({ title: 'Escola' })
  await notes().setAiDoc({ id, doc: markdownToDoc('- Marina manda a lista') })
  if (own) await notes().setUserDoc({ id, doc: markdownToDoc(own) })
  say(id, `${id}-1`, 'O piloto custa nove mil reais.'); say(id, `${id}-2`, 'Começa em março.', 'Rui')
  return id
}
async function connect(...script: Reply[]) {
  await server?.close()
  server = await fakeAiServer(script)
  t.host.settings.set('ai.urls', { custom: server.url }); t.host.settings.set('ai.smart', 'custom/big'); t.host.settings.set('ai.fast', 'custom/small'); t.host.settings.set('ai.localWindow', 100_000)
}
async function ask(noteId: string, threadId?: string) {
  const scope: ChatScope = { kind: 'note', noteId }
  const x = await chat().send(threadId ? { text: 'E?', threadId } : { text: 'Quanto?', scope })
  await vi.waitFor(async () => expect((await chat().get({ id: x.threadId })).busy).toBe(false), { timeout: 8000 })
  return { threadId: x.threadId, answer: (await chat().get({ id: x.threadId })).messages.at(-1)! }
}
const change = (markdown: string, text = 'ai'): Reply => ({ calls: [{ name: 'propose_change', input: { note: 1, text, markdown } }] })
const PRICE = change('- Marina manda a lista\n- Custa 9.000 [[1.1]]')
const TWO: Reply = { text: '- Custa 9.000 [[1.1]]\n- Em março [[1.2]]' }
const first = async (threadId: string) => (await chat().get({ id: threadId })).messages.find((m) => m.role === 'assistant')!
const stored = () => JSON.stringify([t.host.db.all('SELECT content, meta FROM chat_messages'), t.host.db.all('SELECT doc FROM chat_changes')])
const proposals = async (messageId: string) => (await chat().changes({ messageId })).length
/** Deletes lines; `over` lets the minute pass. */
function remove(noteId: string, ...ids: string[]) {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const { undo } = r.remove(noteId, ids)
  const pass = () => { vi.advanceTimersByTime(60_000); vi.useRealTimers() }
  return { undo: () => { vi.useRealTimers(); r.undoRemove(undo) }, over: pass, wait: () => { vi.useRealTimers() } }
}

it('while the deletion can be undone the text is hidden, not sent to the model, and comes back with the line', async () => {
  const id = await note()
  await connect(PRICE, TWO, { text: 'Outra.' })
  const { threadId, answer } = await ask(id)
  const other = await notes().create({ title: 'Outra' })
  const gone = remove(id, `${id}-1`)
  gone.wait()
  expect(await first(threadId)).toMatchObject({ content: expect.stringMatching(/^- Em março/), meta: { removed: true } })
  expect(await proposals(answer.id)).toBe(0)
  await ask(id, threadId)
  expect(JSON.stringify(server!.seen.at(-1)!.body.messages)).not.toContain('Custa 9.000')
  await chat().send({ text: 'Oi', scope: { kind: 'note', noteId: other.id } })
  expect(stored().match(/Custa 9\.000/g)).toHaveLength(2)
  gone.undo()
  expect((await first(threadId)).content).toContain('Custa 9.000')
  expect((await first(threadId)).meta).not.toHaveProperty('removed')
  expect(await proposals(answer.id)).toBe(1)
})
it('tells the window when lines are deleted and when they come back, and not for every other line', async () => {
  const id = await note(), told = () => t.sent.filter((m) => m.channel === 'chat:threadsChanged').length, before = told()
  const gone = remove(id, `${id}-1`)
  expect(told()).toBe(before + 1)
  t.host.bus.emit('note.updated', { id, fields: ['transcript'] })
  expect(told()).toBe(before + 1)
  gone.undo()
  expect(told()).toBe(before + 2)
})
it('once it cannot be undone any more, the next opening or start takes it out for good', async () => {
  const id = await note()
  await connect(PRICE, TWO)
  const { threadId, answer } = await ask(id)
  remove(id, `${id}-1`).over()
  expect(stored()).toContain('Custa 9.000')
  await chat().get({ id: threadId })
  expect(stored()).not.toContain('Custa 9.000')
  expect(await proposals(answer.id)).toBe(0)

  const second = await note()
  await connect(PRICE, TWO)
  await ask(second)
  remove(second, `${second}-1`).over()
  chatModule.start!(t.host.ctx('chat'))
  expect(stored()).not.toContain('Custa 9.000')
})
it('opening one conversation leaves the proposals of the others alone', async () => {
  const id = await note(), other = await note()
  await connect(PRICE, { text: 'Pronto.' }, { text: 'Oi.' })
  await ask(id)
  const { threadId } = await ask(other)
  remove(id, `${id}-1`).over()
  await chat().get({ id: threadId })
  expect(t.host.db.all('SELECT id FROM chat_changes')).toHaveLength(1)
})
it('a conversation left open puts nothing from a deleted or redacted line in the note', async () => {
  const id = await note()
  await connect(PRICE, TWO)
  const { answer } = await ask(id), [c] = await chat().changes({ messageId: answer.id })
  const doc = async () => { const n = await notes().get({ id }); return docToMarkdown(n.aiDoc) + docToMarkdown(n.userDoc) }
  const gone = remove(id, `${id}-1`)
  gone.wait()
  await expect(chat().acceptChange({ id: c!.id })).rejects.toMatchObject({ code: 'chat_source_lost' })
  await expect(chat().acceptChange({ id: c!.id, text: '- Custa 9.000' })).rejects.toMatchObject({ code: 'chat_source_lost' })
  await chat().insert({ messageId: answer.id, noteId: id })
  expect(await doc()).toContain('Em março')
  expect(await doc()).not.toContain('9.000')
  t.host.db.run('UPDATE segments SET redacted = 1')
  await expect(chat().insert({ messageId: answer.id, noteId: id })).rejects.toMatchObject({ code: 'chat_source_lost' })

})
it('nor does it once the minute is over', async () => {
  const id = await note()
  await connect(TWO)
  const { answer } = await ask(id)
  remove(id, `${id}-1`).over()
  await chat().insert({ messageId: answer.id, noteId: id })
  expect(docToMarkdown((await notes().get({ id })).userDoc)).toMatch(/^- Em março/)
})
it('a transcript that reached its age says when, so an old answer stays and a newer one goes by its lines', async () => {
  const id = await note()
  await connect(PRICE, TWO, { text: '- De novo [[1.1]]\n- E mais [[1.2]]' })
  const { threadId, answer } = await ask(id)
  const later = Date.now() + 40 * 86_400_000
  await purge({ db: t.host.db, audioDir: '', attachmentsDir: '', recordingNote: () => null, now: () => later, expiring: () => {} }, 'transcripts', '1m')
  expect(t.host.db.all('SELECT id FROM segments')).toEqual([])
  say(id, 'n1', 'Voltamos a falar.'); say(id, 'n2', 'Até quinta.', 'Rui')
  expect((await first(threadId)).content).toContain('Custa 9.000')
  expect(await proposals(answer.id)).toBe(1)
  // the clock of the test did not move, so the mark is put where it would be
  t.host.db.run("UPDATE notes SET meta = json_set(meta, '$.transcriptExpiredAt', :at)", { at: answer.createdAt + 1 })
  await new Promise((done) => setTimeout(done, 5))
  await ask(id, threadId)
  remove(id, 'n1').over()
  const all = (await chat().get({ id: threadId })).messages.filter((m) => m.role === 'assistant').map((m) => m.content.replace(/ ?\[\d\]\([^)]*\)/g, ''))
  expect(all).toEqual(['- Custa 9.000\n- Em março', '- E mais'])
  // redacted still counts whatever its age
  say(id, `${id}-2`, '')
  t.host.db.run('UPDATE segments SET redacted = 1 WHERE id = :id', { id: `${id}-2` })
  expect((await first(threadId)).content).not.toContain('Em março')
})
it('what was prepared is hidden for the minute too', async () => {
  const id = await note()
  await connect({ calls: [{ name: 'prepare_event', input: { title: 'Preço', start: '2027-03-04T10:00', description: 'Os 9.000 [[1.1]]' } }] }, { text: 'Pronto.' })
  const { threadId } = await ask(id), prepared = async () => ((await first(threadId)).meta as MessageMeta).prepared?.length ?? 0
  expect(await prepared()).toBe(1)
  const gone = remove(id, `${id}-1`)
  gone.wait()
  expect(await prepared()).toBe(0)
  gone.undo()
  expect(await prepared()).toBe(1)
})
it('a broken link the person has in a note stops nothing', async () => {
  const id = await note('- veja [isto](acai:/note/%E0%A4%A?panel=transcript&line=%E0%A4%A)')
  await connect(change('- veja isto\n- outra coisa', 'own'), { text: 'Pronto.' })
  const { threadId, answer } = await ask(id)
  expect((answer.meta as MessageMeta).error).toBeUndefined()
  expect(t.host.db.get<{ base: string }>('SELECT base FROM chat_changes')!.base).toContain('%E0%A4%A')
  chatModule.start!(t.host.ctx('chat'))
  expect((await chat().get({ id: threadId })).messages).toHaveLength(2)
})
it('an answer still being written when its line is deleted ends without it, and gets it back with the undo', async () => {
  const id = await note()
  await connect({ ...(TWO as { text: string }), slowMs: 60 })
  const { threadId } = await chat().send({ text: 'Quanto?', scope: { kind: 'note', noteId: id } })
  await vi.waitFor(() => expect(JSON.stringify(t.sent.filter((m) => m.channel === 'chat:message').at(-1))).toContain('Custa'), { timeout: 8000, interval: 5 })
  expect((await chat().get({ id: threadId })).busy).toBe(true)
  const gone = remove(id, `${id}-1`)
  gone.wait()
  await vi.waitFor(async () => expect((await chat().get({ id: threadId })).busy).toBe(false), { timeout: 8000 })
  // the window reads the conversation again on this one, so it has to be the last it hears
  expect(t.sent.at(-1)!.channel).toBe('chat:threadsChanged')
  expect(await first(threadId)).toMatchObject({ content: expect.stringMatching(/^- Em março/), meta: { removed: true } })
  gone.undo()
  expect((await first(threadId)).content).toContain('Custa 9.000')
})
it.each(['deleted', 'deleted a moment ago', 'redacted'])('what came from a line that was %s does not outlive the transcript', async (how) => {
  const id = await note(), other = await note()
  await connect(PRICE, TWO, PRICE, TWO)
  const { threadId, answer } = await ask(id), kept = await ask(other)
  t.host.db.run('UPDATE notes SET created_at = :at, started_at = NULL, ended_at = NULL', { at: Date.now() - 40 * 86_400_000 })
  if (how === 'redacted') t.host.db.run("UPDATE segments SET redacted = 1, text = '' WHERE id = :id", { id: `${id}-1` })
  else { const gone = remove(id, `${id}-1`); if (how === 'deleted') gone.over(); else gone.wait() }
  // nobody opens the conversation in between
  expect(await t.client(privacyContract).setRetention({ kind: 'transcripts', period: '1m' })).toMatchObject({ notes: 2 })
  expect(t.host.db.all('SELECT id FROM segments')).toEqual([])
  expect(await first(threadId)).toMatchObject({ content: expect.stringMatching(/^- Em março/), meta: { removed: true } })
  expect(await proposals(answer.id)).toBe(0)
  // the other note lost its lines only to their age
  expect((await first(kept.threadId)).content).toContain('Custa 9.000')
  expect(await proposals(kept.answer.id)).toBe(1)
  expect(stored().match(/Custa 9\.000/g)).toHaveLength(2)
})
