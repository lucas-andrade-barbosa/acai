import { afterEach, describe, expect, it } from 'vitest'
import { transferContract } from '@shared/contracts/transfer'
import notesModule from '@main/modules/notes'
import { transferModule } from '@main/modules/transfer'
import { demoGranola, DEMO_NOTES } from '@main/modules/transfer/granola-demo'
import type { Http } from '@main/lib/http'
import { testHost } from './helpers'

const KEY = 'grn_test_key_0001'
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
const [aurora, retro] = DEMO_NOTES as [typeof DEMO_NOTES[number], typeof DEMO_NOTES[number]]

/** The stand-in, recording every call; `answer` may take one over. */
function service(answer?: (url: URL) => Response | undefined) {
  const calls: { url: URL; init: RequestInit }[] = []
  const http: Http = async (url, init = {}) => {
    calls.push({ url: new URL(url), init })
    return answer?.(new URL(url)) ?? demoGranola(url, init)
  }
  return { calls, http }
}

const apps: { dispose(): Promise<void> }[] = []
afterEach(async () => { for (const a of apps.splice(0)) await a.dispose() })
function app(remote = service(), pause: (ms: number) => Promise<void> = async () => {}) {
  const waits: number[] = []
  const host = testHost([notesModule, transferModule({ open: async () => [], save: async () => null }, { http: remote.http, wait: async (ms) => { waits.push(ms); await pause(ms) } })])
  apps.push(host)
  const notes = host.host.ctx('test').use('notes')
  const all = () => notes.list({ limit: 200 }).map((n) => notes.get(n.id))
  return { ...host, remote, waits, notes, all, api: host.client(transferContract) }
}

describe('the key', () => {
  it('is kept only once it has worked, encrypted, and can be forgotten', async () => {
    const t = app()
    await expect(t.api.granolaList({})).rejects.toMatchObject({ code: 'granola_no_key' })
    await expect(t.api.granolaList({ key: 'wrong' })).rejects.toMatchObject({ code: 'granola_bad_key' })
    expect(await t.api.granolaStatus()).toEqual({ saved: false })
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaStatus()).toEqual({ saved: true })
    const stored = t.host.db.all<{ value: Uint8Array }>(`SELECT value FROM secrets`)
    expect(stored).toHaveLength(1)
    expect(Buffer.from(stored[0]!.value).toString()).not.toContain(KEY)
    expect((await t.api.granolaList({})).notes).toHaveLength(2)
    await t.api.granolaForget()
    expect(await t.api.granolaStatus()).toEqual({ saved: false })
  })

  it('goes only to the public API, in the header, and a redirect is not followed', async () => {
    const t = app()
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: [aurora.id], lang: 'pt-BR' })
    for (const { url, init } of t.remote.calls) {
      expect(url.origin).toBe('https://public-api.granola.ai')
      expect(url.href).not.toContain(KEY)
      expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${KEY}`)
      expect(init.redirect).toBe('manual')
    }
    const moved = app(service(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } })))
    await expect(moved.api.granolaList({ key: KEY })).rejects.toMatchObject({ code: 'granola_unreachable' })
  })

  it('is refused before any call when a header could not carry it', async () => {
    const t = app()
    await expect(t.api.granolaList({ key: 'grn_ção' })).rejects.toMatchObject({ code: 'granola_bad_key' })
    expect(t.remote.calls).toHaveLength(0)
  })
})

describe('listing', () => {
  it('follows the cursor to the last page', async () => {
    const row = (n: number) => ({ id: `not_Page0000000${n}00`.slice(0, 18), title: `N${n}`, owner: null, created_at: '2026-01-01T00:00:00Z' })
    const t = app(service((url) => (url.pathname === '/v1/notes' ? json(url.searchParams.get('cursor') ? { notes: [row(2)], hasMore: false, cursor: null } : { notes: [row(1)], hasMore: true, cursor: 'next' }) : undefined)))
    const list = await t.api.granolaList({ key: KEY })
    expect(list.notes.map((n) => n.title)).toEqual(['N1', 'N2'])
    expect(list.truncated).toBe(false)
  })

  it('waits and asks again when told to slow down, and gives up in the end', async () => {
    let refusals = 2
    const t = app(service(() => (refusals-- > 0 ? json({ code: 'RATE_LIMITED' }, 429) : undefined)))
    await t.api.granolaList({ key: KEY })
    expect(t.waits).toEqual(expect.arrayContaining([5_000, 15_000]))
    const never = app(service(() => json({ code: 'RATE_LIMITED' }, 429)))
    await expect(never.api.granolaList({ key: KEY })).rejects.toMatchObject({ code: 'granola_busy' })
    expect(never.remote.calls).toHaveLength(4)
  })

  it('says when a note with the same title and day is already here', async () => {
    const t = app()
    t.notes.create({ title: 'retrospectiva de março', createdAt: Date.parse(retro.created_at) + 3_600_000 })
    t.notes.create({ title: aurora.title, createdAt: Date.parse(aurora.created_at) - 3 * 86_400_000 })
    const list = await t.api.granolaList({ key: KEY })
    expect(list.notes.map((n) => [n.similar, n.imported])).toEqual([[false, false], [true, false]])
  })
})

describe('importing', () => {
  it('brings summary, own notes, transcript, people and folders', async () => {
    const t = app()
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'pt-BR' })).toEqual({ imported: 2, skipped: [], failed: [] })
    const note = t.all().find((n) => n.title === aurora.title)!
    expect(note).toMatchObject({ source: 'import', createdAt: Date.parse('2026-03-10T13:00:00Z') })
    expect(JSON.stringify(note.userDoc)).toContain('Marina prefere quinta.')
    expect(JSON.stringify(note.aiDoc)).toContain('Começar em abril')
    expect(note.people.map((p) => p.email).sort()).toEqual(['marina@cliente.com.br', 'rui@cliente.com.br', 'voce@empresa-demo.com.br'])
    const folder = t.notes.folders().find((f) => f.id === note.folderIds[0])!
    expect([t.notes.folders().find((f) => f.id === folder.parentId)!.name, folder.name]).toEqual(['Clientes', 'Aurora'])
    expect(t.host.db.all('SELECT speaker, start_ms, end_ms, text FROM segments WHERE note_id = :id ORDER BY start_ms', { id: note.id })).toEqual([
      { speaker: 'Eu', start_ms: 0, end_ms: 3000, text: 'Podemos começar em abril?' },
      { speaker: 'Marina Alves', start_ms: 4000, end_ms: 5000, text: 'Podemos.' },
    ])
    expect(JSON.stringify(t.all().find((n) => n.title === retro.title)!.aiDoc)).toContain('Menos reuniões')
  })

  it('brings nothing twice, even after the note was renamed or sent to the trash', async () => {
    const t = app()
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })
    const [first, second] = t.all()
    t.notes.update(first!.id, { title: 'Outro nome' })
    t.notes.trash([second!.id])
    expect((await t.api.granolaList({})).notes.map((n) => n.imported)).toEqual([true, true])
    const calls = t.remote.calls.length
    const again = await t.api.granolaImport({ ids: [aurora.id, retro.id, aurora.id], lang: 'en' })
    expect(again.imported).toBe(0)
    expect(again.skipped.map((s) => s.reason)).toEqual(['exists', 'exists'])
    // what is here is not even read again
    expect(t.remote.calls).toHaveLength(calls)
  })

  it('reads a long transcript page by page', async () => {
    const t = app(service((url) => {
      if (url.pathname === `/v1/notes/${aurora.id}` && url.searchParams.has('include')) return json({ code: 'TRANSCRIPT_TOO_LARGE' }, 413)
      if (url.pathname === `/v1/notes/${aurora.id}`) return json({ ...aurora, transcript: null })
      if (url.pathname.endsWith('/transcript')) {
        const second = url.searchParams.has('cursor')
        return json({ transcript: [aurora.transcript![second ? 1 : 0]], hasMore: !second, cursor: second ? null : 'p2' })
      }
      return undefined
    }))
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })
    expect(t.host.db.all('SELECT text FROM segments')).toHaveLength(2)
  })

  it('goes on past a note it cannot have, naming it', async () => {
    const t = app(service((url) => (url.pathname === `/v1/notes/${aurora.id}` ? json({ code: 'NOTE_NOT_FOUND' }, 404) : undefined)))
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })).toEqual({ imported: 1, skipped: [], failed: [{ name: aurora.title, reason: 'remote' }] })
  })

  it('ends early when the service stops answering, keeping what came', async () => {
    let down = false
    const t = app(service((url) => (down && url.pathname !== `/v1/notes/${aurora.id}` && url.pathname !== '/v1/folders' ? json({}, 500) : undefined)))
    await t.api.granolaList({ key: KEY })
    down = true
    expect(await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })).toEqual({ imported: 1, skipped: [], failed: [], stopped: 'granola_unreachable' })
    // with nothing brought, the reason is the whole answer
    await expect(t.api.granolaImport({ ids: [retro.id], lang: 'en' })).rejects.toMatchObject({ code: 'granola_unreachable' })
  })

  it('goes on past a note the service always fails on, and names it', async () => {
    const t = app(service((url) => (url.pathname === `/v1/notes/${aurora.id}` ? json({}, 500) : undefined)))
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })).toEqual({ imported: 1, skipped: [], failed: [{ name: aurora.title, reason: 'remote' }] })
  })

  it('goes on past a note whose transcript pages are refused', async () => {
    const t = app(service((url) => {
      if (url.pathname === `/v1/notes/${aurora.id}` && url.searchParams.has('include')) return json({}, 413)
      if (url.pathname === `/v1/notes/${aurora.id}/transcript`) return json({ code: 'FORBIDDEN' }, 403)
      return undefined
    }))
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })).toEqual({ imported: 1, skipped: [], failed: [{ name: aurora.title, reason: 'remote' }] })
  })

  it('stops at once, even in a pause the service asked for', async () => {
    let busy = false
    let paused = (): void => {}
    const waiting = new Promise<void>((resolve) => { paused = resolve })
    const remote = service((url) => (busy && url.pathname === `/v1/notes/${retro.id}` ? json({ code: 'RATE_LIMITED' }, 429) : undefined))
    const t = app(remote, (ms) => (ms < 5_000 ? Promise.resolve() : new Promise<void>(() => paused())))
    await t.api.granolaList({ key: KEY })
    busy = true
    const running = t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })
    await waiting
    await t.api.granolaStop()
    expect(await running).toEqual({ imported: 1, skipped: [], failed: [], stopped: 'user' })
  })
})

describe('who said it', () => {
  const lines = async (note: object, others: object[] = []) => {
    const all = [...others, note] as (typeof aurora)[]
    const t = app(service((url) => { const found = all.find((n) => url.pathname === `/v1/notes/${n.id}`); return found ? json(found) : undefined }))
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: all.map((n) => n.id), lang: 'pt-BR' })
    const id = t.all().find((n) => n.title === (note as typeof aurora).title)!.id
    return t.host.db.all<{ speaker: string | null }>('SELECT speaker FROM segments WHERE note_id = :id ORDER BY start_ms', { id }).map((r) => r.speaker)
  }
  const said = (speaker: object, at: number) => ({ speaker, text: 'Oi.', start_time: `2026-03-10T13:00:0${at}Z`, end_time: `2026-03-10T13:00:0${at}Z` })
  const colleague = { name: 'Rui Prado', email: 'rui@empresa-demo.com.br' }

  it('does not take the microphone for the person: a phone marks every line so', async () => {
    const phone = { ...aurora, transcript: [said({ source: 'microphone', diarization_label: 'Speaker A' }, 1), said({ source: 'microphone' }, 2), said({ source: 'microphone', name: 'Marina Alves' }, 3)] }
    expect(await lines(phone)).toEqual(['Speaker A', null, 'Marina Alves'])
  })

  it('calls a colleague’s own lines by their name in a note shared with the person', async () => {
    const shared = { ...aurora, owner: colleague, private_notes_markdown: null, private_notes_text: null, transcript: [said({ attribution: 'me' }, 1)] }
    expect(await lines(shared)).toEqual(['Rui Prado'])
  })

  it('does not take an empty text for the person’s own notes, there or in the next note of the same colleague', async () => {
    const empty = { ...aurora, owner: colleague, private_notes_markdown: '', private_notes_text: ' ', transcript: [said({ attribution: 'me' }, 1)] }
    expect(await lines(empty)).toEqual(['Rui Prado'])
    expect(await lines({ ...retro, owner: colleague, transcript: [said({ attribution: 'me' }, 1)] }, [empty])).toEqual(['Rui Prado'])
  })

  it('knows a note without own notes is theirs by another of the same owner', async () => {
    const bare = { ...retro, transcript: [said({ attribution: 'me' }, 1)] }
    expect(await lines(bare, [aurora])).toEqual(['Eu'])
  })
})

describe('a note thrown away while its transcript is being fetched', () => {
  /** Both came without transcripts; on the next run `meanwhile` happens to the first as it is being read. */
  const later = async (meanwhile: (t: ReturnType<typeof app>, id: string) => void) => {
    let second = false
    const t: ReturnType<typeof app> = app(service((url) => {
      const found = [aurora, retro].find((n) => url.pathname === `/v1/notes/${n.id}`)
      if (!found) return undefined
      if (!second) return json({ ...found, transcript: null })
      if (found === aurora) meanwhile(t, t.all().find((n) => n.title === aurora.title)!.id)
      return json({ ...found, transcript: [{ speaker: {}, text: 'Oi.', start_time: '2026-03-10T13:00:01Z', end_time: '2026-03-10T13:00:01Z' }] })
    }))
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' })
    second = true
    return { t, result: await t.api.granolaImport({ ids: [aurora.id, retro.id], lang: 'en' }) }
  }
  const gone = { imported: 0, completed: 1, skipped: [{ name: aurora.title, reason: 'gone' }], failed: [] }

  it('is left out when deleted for good, and the others go on', async () => {
    const { result } = await later((t, id) => { t.notes.trash([id]); t.notes.destroy([id]) })
    expect(result).toEqual(gone)
  })

  it('gets no transcript in the trash', async () => {
    const { t, result } = await later((w, id) => w.notes.trash([id]))
    expect(result).toEqual(gone)
    expect(t.host.db.all('SELECT 1 FROM segments')).toHaveLength(1)
  })

  it('tells an open transcript to read the lines again', async () => {
    const { t } = await later(() => {})
    expect(t.sent.filter((e) => e.channel.endsWith('linesRestored'))).toHaveLength(2)
  })
})

describe('when transcripts are closed to the API', () => {
  it('says so, and a later run completes the same note', async () => {
    let closed = true
    const t = app(service((url) => (closed && url.pathname === `/v1/notes/${aurora.id}` ? json({ ...aurora, transcript: null }) : undefined)))
    const segments = () => t.host.db.all('SELECT 1 FROM segments').length
    await t.api.granolaList({ key: KEY })
    expect(await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })).toEqual({ imported: 1, skipped: [], failed: [], noTranscript: [aurora.title] })
    expect((await t.api.granolaList({})).notes[0]).toMatchObject({ imported: true, incomplete: true })
    // still closed: said again, nothing doubled
    expect(await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })).toEqual({ imported: 0, skipped: [], failed: [], noTranscript: [aurora.title] })
    closed = false
    expect(await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })).toEqual({ imported: 0, skipped: [], failed: [], completed: 1 })
    expect([t.all().length, segments()]).toEqual([1, 2])
    expect((await t.api.granolaList({})).notes[0]).toMatchObject({ imported: true, incomplete: false })
    expect((await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })).skipped).toHaveLength(1)
  })

  it('does not offer a note in the trash', async () => {
    const t = app(service((url) => (url.pathname === `/v1/notes/${aurora.id}` ? json({ ...aurora, transcript: null }) : undefined)))
    await t.api.granolaList({ key: KEY })
    await t.api.granolaImport({ ids: [aurora.id], lang: 'en' })
    t.notes.trash([t.all()[0]!.id])
    expect((await t.api.granolaList({})).notes[0]).toMatchObject({ imported: true, incomplete: false })
  })
})

describe('more notes than one list holds', () => {
  it('can be asked for by the time of the oldest', async () => {
    let page = 0
    const t = app(service((url) => (url.pathname === '/v1/notes' && !url.searchParams.has('created_before')
      ? json({ notes: [{ id: `not_Many${String(page).padStart(10, '0')}`, title: 'x', owner: null, created_at: '2026-01-01T00:00:00Z' }], hasMore: true, cursor: `c${page++}` }) : undefined)))
    expect((await t.api.granolaList({ key: KEY })).truncated).toBe(true)
    const older = await t.api.granolaList({ before: '2025-12-31T00:00:00.000Z' })
    expect(t.remote.calls.at(-1)!.url.searchParams.get('created_before')).toBe('2025-12-31T00:00:00.000Z')
    expect(older.truncated).toBe(false)
  })
})
