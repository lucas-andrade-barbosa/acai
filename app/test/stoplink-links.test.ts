import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { stopLinkContract } from '@shared/contracts/stoplink'
import { AppError } from '@shared/contract'
import { defineModule } from '@main/core/module'
import stopLinkModule from '@main/modules/stoplink'
import type { RecordingState } from '@main/services'
import { testHost } from './helpers'

/** A server and a recorder that answer when the test says, for what a real one cannot be made to do on time. */
function setup() {
  const state = { recording: 'idle' as RecordingState, asked: null as number | null, user: 'u1', made: 0, confirmed: 0, fails: '', cannotPause: false, release: () => {} }
  const asked: string[] = []
  const others = defineModule({
    id: 'others',
    setup(ctx) {
      ctx.provide('server', {
        url: () => 'https://server.test', user: () => ({ id: state.user }), onChange: () => () => {},
        request: async (method: string, path: string) => {
          if (state.fails) throw new AppError(state.fails, 'no')
          if (method === 'DELETE') return new Promise<void>((done) => { state.release = done })
          if (method === 'GET') return { askedAt: state.asked }
          if (path.endsWith('/received')) { state.confirmed++; return }
          return { token: String(++state.made).padStart(43, 't'), url: 'https://server.test/r/x' }
        },
      } as never)
      ctx.provide('recording', {
        state: () => ({ state: state.recording, noteId: 'note-1', startedAt: null }),
        // paused at once; the last words take as long as they take
        pause: () => { if (state.cannotPause) return Promise.reject(new Error('device')); state.recording = 'paused'; ctx.bus.emit('recording.paused', { noteId: 'note-1' }); return new Promise<void>(() => {}) },
      } as never)
      ctx.bus.on('stopLink.asked', ({ noteId }) => { asked.push(noteId) })
    },
  })
  const t = testHost([others, stopLinkModule])
  return { t, state, asked, api: t.client(stopLinkContract) }
}
let now: ReturnType<typeof setup>
// a test that closed the app already leaves only the folder to remove
afterEach(async () => { await now.t.dispose().catch(() => rmSync(now.t.dir, { recursive: true, force: true })) })
const later = () => new Promise((done) => setTimeout(done, 3500))

describe('the link, against answers that come late', () => {
  it('shows the request as soon as the recording is paused, without waiting for the last words', async () => {
    now = setup()
    await now.t.host.start()
    now.state.recording = 'recording'
    await now.api.make()
    now.state.asked = 5
    await later()
    expect((await now.api.state()).asked).toBe(true)
    expect(now.asked).toEqual(['note-1'])
    expect(now.state.confirmed).toBe(1)
    now.state.recording = 'idle'
  }, 20_000)

  it('says the server turned the question down, which is not the same as not answering', async () => {
    now = setup()
    await now.t.host.start()
    now.state.recording = 'recording'
    await now.api.make()
    now.state.fails = 'server_too_many_requests'
    await later()
    expect((await now.api.state()).unheard).toBe('refused')
    now.state.recording = 'idle'
  }, 20_000)

  it('says it could not pause and that the recording goes on, not that the server refused', async () => {
    now = setup()
    await now.t.host.start()
    now.state.recording = 'recording'
    await now.api.make()
    now.state.cannotPause = true
    now.state.asked = 5
    await later()
    expect((await now.api.state()).unheard).toBe('pause')
    expect(now.state.confirmed).toBe(0)
    // the next try works, and the warning goes
    now.state.cannotPause = false
    await later()
    expect(await now.api.state()).toMatchObject({ unheard: null, asked: true })
    now.state.recording = 'idle'
  }, 20_000)

  it.each([['the server lost the link', true], ['a new link took its place', false]])('forgets a waiting request when %s', async (_, lost) => {
    now = setup()
    await now.t.host.start()
    now.state.recording = 'starting'
    await now.api.make()
    now.state.asked = 5
    await later()
    if (lost) {
      now.state.fails = 'server_not_found'
      await later()
      now.state.fails = ''
    } else now.state.user = 'u2'
    now.state.asked = null
    await now.api.make()
    now.state.recording = 'paused'
    now.t.host.bus.emit('recording.paused', { noteId: 'note-1' })
    await new Promise((done) => setTimeout(done, 50))
    expect(now.asked).toEqual([])
    now.state.recording = 'idle'
  }, 20_000)

  it('writes nothing when the server answers after the app has closed', async () => {
    now = setup()
    await now.t.host.start()
    now.state.recording = 'recording'
    await now.api.make()
    await now.t.host.stop()
    // the database is closed: a write now would be an error nobody catches, which fails the run
    now.state.release()
    await new Promise((done) => setTimeout(done, 50))
    now.state.recording = 'idle'
  }, 20_000)
})
