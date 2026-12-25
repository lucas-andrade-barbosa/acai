import { createHash, randomUUID } from 'node:crypto'
import type { Note } from '@shared/types'
import { AppError } from '@shared/contract'
import type { LooseLink, NoteShare, OtherLink, ShareSource, Visibility } from '@shared/contracts/share'
import { forOthers } from '@shared/sources'
import type { Share, ShareContent, SharedNote, TranscriptLine } from '../../../../../server/src/protocol'
import { fromJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { reachOf, takesAway, wider, widest, type Reach, type State } from './access'
import type { ServerConnection } from './connection'
import * as shapes from './shapes'

/**
 * One link. What the person wants is written here before anything is sent, and is the only thing that decides what
 * to send. What the server holds is known only from an answer that matches the last request.
 */
interface Row {
  /** made here, before the first request */
  share_id: string
  note_id: string; server: string; user_id: string; account: string; workspace_id: string; url: string; title: string
  // wanted
  visibility: Visibility; transcript: number; source: ShareSource | null; expires_at: number | null; people: string
  /** 1: stop asked for, for good. 2: to be stopped once the link that takes its place exists. */
  revoke: number
  /** the wanted access has not been confirmed yet; `wish` counts the times it was changed */
  pending: number; wish: number
  /** A request went out and its outcome is not known: it may still arrive. The wish it carried, or -1 for text alone; 0 when none is out. */
  loose: number
  /** State the server confirmed, and the most it may be showing now, as JSON; empty when the server never had it */
  known: string; reach: string
  /** the revision on the server, the last one sent, and the mark sent with it */
  base: number; revision: number; mark: string
  /** what the page has, and what it has once the request on its way arrives: one print of each part */
  hash: string; sent_hash: string
  /** marks of the requests without an answer: any of them may be what the server has */
  outs: string
  /** found on the server rather than made here */
  found: number
  /**
   * Why the page may be newer, when it is not that a backup was restored here. 1: it came from another computer. 2: it did, and an edit made
   * here before that was known took its place. 3: the server itself was put back, and what happened to the page since is not known.
   */
  elsewhere: number
  /**
   * The parts (the first three bits below) in which the page may be newer than the note, which was put back from a backup or whose link
   * another computer changed: they go there only when `given` says so. It stays so even while both say the same, since what is written
   * here next may not be the person's.
   */
  older: number
  /** The parts, of the same bits, that a program outside the app changed here. They stay here like those of `older`, until the note says again what the page has, or what it said before the program. */
  program: number
  /** What those parts said before the program, one print of each as in `hash`, and which of them the person had asked to go: an undo brings that back. */
  kept: string; waited: number
  /** What the person did here that has still to reach the page (the bits below), and what of it the request on its way carries. */
  given: number; carried: number
  /** The parts personal data was taken out of here, and AGAIN once they went to the page a second time because the server was put back. */
  cleaned: number
  /** The print of the transcript the page and this computer last had alike. */
  agreed: string
  /**
   * Why the page lost its transcript: 1, lines were taken out here and others on another computer; 2, another computer took it off; 3, the
   * server was put back to a copy that showed what was gone. 4: that copy lost only the lines taken out here.
   */
  off: number
}
/** Edited the text the link shows, its title, or the transcript, which may also have been asked for. Each is a part of the page of its own. */
const EDIT = 1, TITLE = 2, LINES = 4, ALL = EDIT | TITLE | LINES
/** In `cleaned`, beside the parts. */
const AGAIN = 8
/** Pressed "send the text from here"; chose the other notes; asked for the link itself. */
const SEND = 8, PART = 16, LINK = 32
/** The note's text is left out when the chosen notes no longer exist. */
type Content = Omit<ShareContent, 'doc'> & { doc?: ShareContent['doc'] }
interface SaveInput { /** the text goes too, over whatever the page shows */ text?: boolean | undefined; noteId: string; workspaceId: string; visibility: Visibility; transcript: boolean; source?: ShareSource | undefined; expiresInDays: number | 'keep' | null; people: string[] }

const DAY = 86_400_000
/** The server lists this many at a time. */
const PAGE = 1000
/** Answers that mean the request changed nothing. After any other failure the server may have done what was asked. */
const REFUSED = new Set(['server_forbidden', 'server_not_found', 'server_not_a_member', 'server_public_links_off', 'server_transcripts_off', 'server_too_large', 'server_quota_full',
  'server_invalid_input', 'server_share_expired', 'server_share_ended', 'server_share_id_taken', 'server_share_exists', 'server_share_changed', 'server_old', 'share_no_summary'])
/** The request changed nothing, and may be made again later. */
const LATER = new Set(['server_sign_in', 'server_too_many_requests'])
const codeOf = (e: unknown): string => (e instanceof AppError ? e.code : '')
const sha = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex')

const wanted = (r: Row): State => ({ visibility: r.visibility, transcript: !!r.transcript, source: r.source, expiresAt: r.expires_at, people: fromJson<string[]>(r.people, []) })
const known = (r: Row): State | null => fromJson<State | null>(r.known || null, null)
const othersRead = (s: State | null): boolean => !!s && (s.visibility !== 'private' || s.people.length > 0)
const asColumns = (s: State) => ({ visibility: s.visibility, transcript: Number(s.transcript), source: s.source, expires_at: s.expiresAt, people: JSON.stringify(s.people) })
const stateOf = (share: Share, source: ShareSource | null): State => ({ visibility: share.visibility, transcript: share.hasTranscript, source, expiresAt: share.expiresAt, people: share.people })
/** A short print of each part of the page, in the order of the bits. Kept as one string, which has to fit in the mark. */
const SIZE = 21, UNKNOWN = '0'.repeat(SIZE)
const print = (value: unknown): string => sha(value).slice(0, SIZE)
const NO_LINES = print(null)
/** Without the text, its part is empty: there is nothing to compare or to send. */
const printsOf = (c: Content): string[] => [c.doc ? print([c.doc, c.meetingAt, c.timeZone]) : '', print(c.title), print(c.transcript)]
const split = (prints: string): string[] => [0, 1, 2].map((i) => (prints.length === 3 * SIZE ? prints.slice(i * SIZE, (i + 1) * SIZE) : UNKNOWN))
/** The parts for which `test` holds, as bits. */
const those = (test: (i: number) => boolean): number => [0, 1, 2].reduce((bits, i) => (test(i) ? bits | 1 << i : bits), 0)
/** The parts in which what is here is not what the page has. */
const apart = (here: string[], page: string[]): number => those((i) => !!here[i] && here[i] !== page[i])
/** What the app that made a change leaves with it: which notes it shows, the request, and what the page has after it. The server takes 100 characters. */
const markOf = (source: ShareSource | null, fields: unknown, prints: string): string => `${source ?? 'none'}:${sha(fields).slice(0, 24)}:${prints}`
const sourceIn = (mark: string): ShareSource | null => (/^(ai|mine):/.exec(mark)?.[1] as ShareSource | undefined) ?? null
/** What the page has, as far as the app that changed it last said. */
const pageOf = (share: Share): string[] => {
  const [text, title, lines] = split(/^[a-z]+:[0-9a-f]+:([0-9a-f]+)$/.exec(share.hash)?.[1] ?? '')
  return [text!, title!, share.hasTranscript ? lines! : NO_LINES]
}
/** What may be open now: everything on its way counts, and so does what is still to be sent. */
const reach = (r: Row): Reach => {
  const now = fromJson<Reach | null>(r.reach || null, null)
  return !now ? reachOf(wanted(r)) : r.pending ? widest(now, reachOf(wanted(r))) : now
}
const never = (r: Row): boolean => !r.known && !r.loose
const bits = (r: Row): number => r.given | r.carried
/** The parts that go over whatever the page shows, given these bits. A link never made has no page to spoil. */
const allowed = (r: Row, given: number): number => (given & SEND || (!r.known && given & LINK) ? ALL : (given & ALL) | (given & PART ? EDIT : 0))
/** The parts that stay here: the page may be newer in them, or a program changed them, and the person has not asked for the ones here to go. */
const staying = (r: Row): number => (r.older | r.program) & ~allowed(r, bits(r))
/** What is left of these bits once a program changed those parts: what the person asked for was another text. The other parts still go. */
const without = (r: Row, given: number, parts: number): number =>
  !parts ? given : ((given & SEND || (!r.known && given & LINK) ? (given & ~SEND) | ALL : given) & ~parts) & ~(parts & EDIT ? PART : 0) & ~(r.known ? 0 : LINK)
/** What is left of them once other notes are chosen: an edit, or "send the text", was about the ones chosen before. */
const onlyRest = (given: number): number => (given & SEND ? (given & ~SEND) | ALL : given) & ~(EDIT | PART)

/** The transcript was edited here, and on the page it is no longer the one that edit started from. */
const crossed = (r: Row): boolean => !!(r.older & LINES && bits(r) & LINES) && !(bits(r) & SEND) && !!r.transcript && !!known(r)?.transcript && split(r.hash)[2] !== r.agreed

/** The notes this person has shared, and keeping each shared copy in step with its note. */
export class ShareLinks {
  private queue: Promise<unknown> = Promise.resolve()
  private closed = false
  /** the notes whose link the person is saving at this moment */
  private saving = new Set<string>()
  /** `refused`: something asked for earlier was turned down, with nobody waiting for the answer. */
  constructor(private ctx: Ctx, private server: ServerConnection, private changed: (noteId: string) => void, private refused: (code: string) => void = () => undefined) {}

  /** The app is closing: what is still on its way is sorted out the next time it opens. */
  stop(): void { this.closed = true }

  /** One request at a time, so none can overtake another. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async request<T>(...args: Parameters<ServerConnection['request']>): Promise<T> {
    this.open()
    try { return await this.server.request(...args) as T } finally { this.open() }
  }
  /** Throws once the app is closing: the database is gone by the time an answer comes. */
  private open(): void { if (this.closed) throw new AppError('closing', 'The app is closing.') }

  private me(): { server: string; userId: string } | null {
    const user = this.server.user(), server = this.server.url()
    return user && server ? { server, userId: user.id } : null
  }
  private all(noteId: string): Row[] {
    return this.ctx.db.all<Row>('SELECT * FROM share_links WHERE note_id = :noteId ORDER BY revoke, known = \'\', rowid', { noteId })
  }
  /** The note's links on the server in use, by the person signed in. A live one comes first. */
  private mine(noteId: string): Row[] {
    const me = this.me()
    return me ? this.all(noteId).filter((r) => r.server === me.server && r.user_id === me.userId) : []
  }
  private again(row: Row): Row | undefined {
    return this.ctx.db.get<Row>('SELECT * FROM share_links WHERE server = :server AND user_id = :user_id AND share_id = :share_id', { server: row.server, user_id: row.user_id, share_id: row.share_id })
  }
  private set(row: Row, values: Partial<Row>): void {
    this.ctx.db.run(`UPDATE share_links SET ${Object.keys(values).map((k) => `${k} = :${k}`).join(', ')} WHERE server = :key_server AND user_id = :key_user AND share_id = :key_share`,
      { ...values, key_server: row.server, key_user: row.user_id, key_share: row.share_id })
  }
  private insert(row: Row): void {
    const names = Object.keys(row)
    this.ctx.db.run(`INSERT INTO share_links (${names.join(', ')}) VALUES (${names.map((n) => `:${n}`).join(', ')})`, { ...row })
  }
  private forget(row: Row): void {
    this.ctx.db.run('DELETE FROM share_links WHERE server = :server AND user_id = :user_id AND share_id = :share_id', { server: row.server, user_id: row.user_id, share_id: row.share_id })
  }

  /** The id on the server of the note's live link, for comments. One the server has not confirmed yet has nowhere to put them. */
  remoteId(noteId: string): string | null { return this.mine(noteId).find((row) => !row.revoke && row.known !== '')?.share_id ?? null }
  /** Which of my notes a link address belongs to. */
  noteFor(url: string): string | null {
    return url ? this.ctx.db.get<{ note_id: string }>('SELECT note_id FROM share_links WHERE url = :url', { url })?.note_id ?? null : null
  }

  private content(noteId: string, withTranscript: boolean, source: ShareSource | null, note: Note = this.ctx.use('notes').get(noteId)): Content {
    let transcript: TranscriptLine[] | null = null
    if (withTranscript) {
      const me = this.server.user()?.name ?? null
      transcript = this.ctx.db.all<{ source: string; speaker: string | null; start_ms: number; text: string }>(
        'SELECT source, speaker, start_ms, text FROM segments WHERE note_id = :noteId AND final = 1 AND redacted = 0 AND hidden = 0 ORDER BY start_ms', { noteId })
        .map((s) => ({ speaker: s.speaker ?? (s.source === 'mic' ? me : null), startMs: Math.max(0, Math.round(s.start_ms)), text: s.text }))
    }
    const doc = source === 'ai' ? note.aiDoc : source === 'mine' ? note.userDoc ?? { type: 'doc' as const, content: [] } : null
    return {
      title: note.title, ...(doc ? { doc: forOthers(doc) } : {}), transcript,
      meetingAt: note.startedAt ?? note.createdAt, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }
  }
  /** What the note says now of what the link shows. Without a chosen part, or with it gone, it comes without text: the copy keeps the last one. */
  private text(row: Row): Content | null {
    return this.exists(row.note_id) ? this.content(row.note_id, !!row.transcript, row.source) : null
  }
  /** The state a request asks for, the parts of the note that go with it, and what the page has afterwards. */
  private plan(row: Row): { was: State | null; want: State; content: Content | null; fields: Partial<Content>; hash: string } {
    const was = known(row), stay = was ? staying(row) : 0, wish = wanted(row)
    const want = was ? { ...wish, source: stay & EDIT ? was.source : wish.source, transcript: wish.transcript && (was.transcript || !(stay & LINES)) } : wish
    const content = this.text({ ...row, source: want.source, transcript: Number(want.transcript) })
    const here = content ? printsOf(content) : ['', '', want.transcript ? '' : NO_LINES], page = split(row.hash)
    const go = was ? apart(here, page) & ~(stay & ~(want.transcript ? 0 : LINES)) : ALL
    const { title, doc, transcript, ...when } = content ?? {}
    return {
      was, want, content, hash: here.map((print, i) => (go & 1 << i && print ? print : page[i])).join(''),
      fields: {
        ...(go & EDIT && doc ? { doc, ...when } : {}), ...(go & TITLE && title !== undefined ? { title } : {}),
        ...(go & LINES && (transcript || !want.transcript) ? { transcript: transcript ?? null } : {}),
      },
    }
  }
  private exists(noteId: string): boolean { return !!this.ctx.db.get('SELECT 1 FROM notes WHERE id = :noteId AND trashed_at IS NULL', { noteId }) }

  // --- what the screen says ---

  get(noteId: string): NoteShare | null {
    const mine = this.mine(noteId), all = this.all(noteId)
    // signed out, or in as someone else: a link that is still open must not drop out of sight
    const row = mine[0] ?? all[0]
    if (!row) return null
    const signedOut = !mine.length
    let stale = false, held = false, older = false, byProgram = false, differ = 0, going = 0
    if (!signedOut && !row.revoke) {
      const content = this.text(row), stay = staying(row), all = content ? apart(printsOf(content), split(row.hash)) : 0
      // one made elsewhere may simply have notes this computer never had
      held = !!row.source && !!content && !content.doc && row.elsewhere !== 1 && !(row.expires_at !== null && row.expires_at <= Date.now())
      differ = all & stay
      older = !!stay && (!!differ || !content || !row.source || !row.known || !!row.loose)
      byProgram = older && !!((differ || stay) & row.program & ~row.older)
      going = all & ~stay
      stale = !!row.known && !!going
    }
    const { parts, ...most } = reach(row)
    const { source, ...access } = wanted(row)
    const here = new Set(mine.map((r) => r.share_id))
    const others = all.filter((r) => r.share_id !== row.share_id).map((r): OtherLink => ({
      id: r.share_id, account: r.account, server: r.server, visibility: reach(r).visibility, pendingRemoval: !!r.revoke, signedOut: !here.has(r.share_id),
    }))
    return {
      noteId, id: row.share_id, account: row.account, server: row.server, workspaceId: row.workspace_id, url: row.url, ...most, parts, source, wanted: access,
      confirmed: !row.pending && !row.loose, pendingRemoval: !!row.revoke, stale, held, older, byProgram, signedOut, others,
      serverBack: row.elsewhere === 3 && older,
      elsewhere: (row.elsewhere === 1 && !!(row.older & EDIT)) || ([1, 2].includes(row.elsewhere) && !!(differ & row.older)), replaced: row.elsewhere === 2 && !stale,
      transcriptOff: known(row)?.transcript ? null : ([null, 'here', 'there', 'server'] as const)[row.off] ?? null, linesRemoved: row.off === 4 && !((differ | going) & LINES), cleanedAgain: !!(row.cleaned & AGAIN) && !(going & (EDIT | TITLE)),
      differs: [...(differ & EDIT ? ['text' as const] : []), ...(differ & TITLE ? ['title' as const] : []), ...(differ & LINES ? ['transcript' as const] : [])],
      open: others.reduce((most, other) => wider(most, other.visibility), most.visibility),
    }
  }

  /** Links asked to stop that the server has not removed yet, whoever made them. */
  waiting(): number { return this.ctx.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM share_links WHERE revoke = 1')!.n }

  /** Links whose note is not on this computer: made on another one, or before this copy of the data. */
  loose(): LooseLink[] {
    return this.ctx.db.all<Row>('SELECT * FROM share_links WHERE note_id NOT IN (SELECT id FROM notes WHERE trashed_at IS NULL) ORDER BY title, share_id')
      .map((r) => this.asLoose(r))
  }
  private asLoose(r: Row): LooseLink {
    const title = r.title || this.ctx.db.get<{ title: string }>('SELECT title FROM notes WHERE id = :id', { id: r.note_id })?.title || ''
    return { id: r.share_id, title, account: r.account, server: r.server, visibility: reach(r).visibility, url: r.url, pendingRemoval: !!r.revoke }
  }

  // --- what the person asks for ---

  /** Writes down what is wanted, then carries it out. Without an answer it stays wanted, and the result says so. */
  async save(input: SaveInput): Promise<NoteShare | null> {
    this.want(input)
    this.changed(input.noteId)
    this.saving.add(input.noteId)
    let code: string | null
    try { code = await this.serial(() => this.sync(input.noteId, true)) } finally { this.saving.delete(input.noteId) }
    this.open()
    if (code) throw new AppError(code, code)
    return this.get(input.noteId)
  }

  private want(input: SaveInput): void {
    const me = this.me(), user = this.server.user()
    if (!me || !user) throw new AppError('server_sign_in', 'Sign in to the server first.')
    if (!this.exists(input.noteId)) throw new AppError('share_trashed', 'This note is in the trash.')
    const live = this.mine(input.noteId).filter((r) => r.revoke !== 1)
    const same = live.find((r) => r.workspace_id === input.workspaceId), previous = same ?? live[0]
    const source = input.source ?? previous?.source ?? (this.ctx.use('notes').get(input.noteId).aiDoc ? 'ai' : 'mine')
    // keeping a date that has passed would report success and leave the link dead
    if (input.expiresInDays === 'keep' && previous?.expires_at && previous.expires_at <= Date.now()) throw new AppError('server_share_expired', 'The link has ended.')
    const expiresAt = input.expiresInDays === 'keep' ? previous?.expires_at ?? null : input.expiresInDays === null ? null : Date.now() + input.expiresInDays * DAY
    const want: State = { visibility: input.visibility, transcript: input.transcript, source, expiresAt, people: input.people }
    // without the text, a link can only be closed further
    if (!this.content(input.noteId, false, source).doc && !(same && takesAway(wanted(same), want))) throw new AppError('share_no_summary', 'This note no longer has an AI summary.')
    this.ctx.db.tx(() => {
      this.ctx.db.run('UPDATE share_stopped SET again = 0 WHERE note_id = :noteId', { noteId: input.noteId })
      const others = live.filter((r) => r.workspace_id !== input.workspaceId)
      // a note has one link: the one in another workspace goes when this one is there
      for (const other of others) {
        const was = known(other)
        this.set(other, was ? { ...asColumns(was), pending: 0, revoke: 2 } : { revoke: 1 })
      }
      if (same) {
        const given = this.asked(same, want, !!input.text, input.source !== undefined)
        return this.set(same, { ...asColumns(want), revoke: 0, pending: 1, wish: same.wish + 1, found: 0, given, cleaned: same.cleaned & ~AGAIN, ...(want.source === same.source ? {} : { carried: onlyRest(same.carried) }), ...(want.transcript ? { off: 0 } : {}), ...(never(same) ? { older: 0 } : {}), ...(same.elsewhere === 2 ? { elsewhere: 0 } : {}) })
      }
      this.insert({
        share_id: randomUUID(), note_id: input.noteId, server: me.server, user_id: me.userId, account: user.email, workspace_id: input.workspaceId, url: '', title: '',
        ...asColumns(want), revoke: 0, pending: 1, wish: 1, loose: 0, known: '', reach: '', base: 0, revision: 0, mark: '', hash: '', sent_hash: '', outs: '[]', found: 0, elsewhere: 0, older: 0, program: 0, kept: '', waited: 0, given: LINK, carried: 0, agreed: '', off: 0, cleaned: 0,
      })
    })
  }

  /** What is still to reach the page once the person asks for `want`. Who may open it and until when is no reason to send the text. */
  private asked(row: Row, want: State, text: boolean, chosen = false): number {
    const was = known(row), source = was ? was.source : row.source, same = want.source === row.source
    // of a link that does not say which notes it shows, only a choice made in the form counts; and one made before a program changed those notes is not made again by saving something else
    const part = want.source !== source && (source !== null || chosen) && !(same && row.program & EDIT && !(bits(row) & PART))
    return ((same ? row.given : onlyRest(row.given)) & ~(part ? PART | EDIT : PART)) | LINK | (text ? SEND : 0) | (part ? PART : 0) | (want.transcript && !was?.transcript ? LINES : 0)
  }

  /** Whether a link of the note that had ended was open again, because the server was put back, and was ended once more. Until a new one is asked for. */
  endedAgain(noteId: string): boolean { return !!this.ctx.db.get('SELECT 1 FROM share_stopped WHERE note_id = :noteId AND again = 1', { noteId }) }

  /** Revokes every link of the note. Offline or signed out, that waits and is sent as soon as the server can hear it. */
  async remove(noteId: string): Promise<NoteShare | null> {
    this.revoke('note_id = :noteId', { noteId })
    this.changed(noteId)
    // a link asked for in the meantime is carried out here too, and may be refused
    await this.step(noteId)
    this.open()
    return this.get(noteId)
  }
  /** Revokes one link, for those that have no note here. */
  private async invited(noteId: string, workspaceId: string) {
    const id = this.mine(noteId).find((r) => r.workspace_id === workspaceId)?.share_id
    if (!id) return { base: '', list: [] }
    const base = `/api/v1/shares/${encodeURIComponent(id)}/guests`
    return { base, list: await this.server.request('GET', base, undefined, shapes.guests) }
  }
  async guests(noteId: string, workspaceId: string): Promise<{ email: string; paused: boolean }[] | null> {
    try { return (await this.invited(noteId, workspaceId)).list.map(({ email, paused }) => ({ email, paused })) } catch (e) {
      // a server from before there were invitations has none
      return (e as { code?: string }).code === 'server_not_found' ? [] : null
    }
  }
  async resumeGuests(noteId: string, workspaceId: string): Promise<void> {
    const { base, list } = await this.invited(noteId, workspaceId)
    for (const guest of list.filter((g) => g.paused)) await this.server.request('POST', `${base}/${encodeURIComponent(guest.id)}/resume`)
  }
  async stopLink(shareId: string): Promise<void> {
    const row = this.ctx.db.get<Row>('SELECT * FROM share_links WHERE share_id = :shareId', { shareId })
    if (!row) return
    this.revoke('share_id = :shareId', { shareId })
    this.changed(row.note_id)
    await this.step(row.note_id)
  }
  private revoke(where: string, params: Record<string, string>): void {
    this.ctx.db.run(`UPDATE share_links SET revoke = 1 WHERE ${where}`, params)
    // never sent: there is nothing to take back
    this.ctx.db.run("DELETE FROM share_links WHERE revoke = 1 AND known = '' AND loose = 0")
  }

  /**
   * Asks every link of this copy of the notes to stop, whichever account made it, and names those the server has not
   * confirmed. A link another computer made, of a note that is not here, is that computer's to keep.
   */
  async stopAll(): Promise<LooseLink[]> {
    const theirs = this.ctx.db.all<{ note_id: string }>('SELECT DISTINCT note_id FROM share_links')
    this.revoke('found = 0 OR note_id IN (SELECT id FROM notes)', {})
    for (const { note_id } of theirs) this.changed(note_id)
    for (const { note_id } of this.ctx.db.all<{ note_id: string }>('SELECT DISTINCT note_id FROM share_links WHERE revoke = 1')) {
      if (this.closed || !this.me()) break
      if (this.mine(note_id).length) await this.serial(() => this.sync(note_id))
      // with no server there, every link would only wait for the same silence
      if (!this.server.status().reachable) break
    }
    this.open()
    return this.ctx.db.all<Row>('SELECT * FROM share_links WHERE revoke = 1 ORDER BY title, share_id').map((r) => this.asLoose(r))
  }

  /** Whether someone else can open a link to the note, as far as is known here, and is still meant to. */
  openToOthers(noteId: string): boolean {
    return this.all(noteId).some((r) => !r.revoke && othersRead(wanted(r)) && othersRead(known(r)) && (r.expires_at === null || r.expires_at > Date.now()))
  }

  /** The person edited the note: what of it a link shows is to reach the page, even if another computer changes that first. Only for `note.edited`. */
  edited(noteId: string, fields: string[]): void {
    for (const row of this.all(noteId)) {
      const given = row.given | (fields.includes('title') ? TITLE : 0) | (row.source && fields.includes(row.source === 'ai' ? 'aiDoc' : 'userDoc') ? EDIT : 0)
        | (row.transcript && fields.includes('transcript') ? LINES : 0)
      if (given !== row.given) this.set(row, { given })
    }
  }
  /** Personal data was taken out of these parts of the note, or that was undone. Only for `note.redacted`. */
  redacted(noteId: string, fields: string[], undone: boolean): void {
    for (const row of this.all(noteId)) {
      const parts = (fields.includes('title') ? TITLE : 0) | (row.source && fields.includes(row.source === 'ai' ? 'aiDoc' : 'userDoc') ? EDIT : 0)
      this.set(row, { cleaned: undone ? row.cleaned & ~parts : row.cleaned | parts })
    }
  }
  /**
   * A program changed the note: what a link shows of that goes nowhere until the person edits it, or says so. What they had asked for before
   * no longer counts for it, also when that is on its way and has to be sent again. Only for `note.byProgram`.
   */
  hold(noteId: string, fields: string[], before: Note): void {
    for (const row of this.all(noteId)) {
      const shows = (source: ShareSource | null | undefined): boolean => !!source && fields.includes(source === 'ai' ? 'aiDoc' : 'userDoc')
      const title = fields.includes('title') ? TITLE : 0, now = title | (shows(row.source) ? EDIT : 0)
      // the notes the page still shows count too: a change to others can be refused
      const shown = known(row)?.source ?? row.source, program = row.program | now | (shows(shown) ? EDIT : 0)
      if (!(now | program)) continue
      // what could go until now is what an undo brings back; while other notes are being chosen it is not known which text that is
      const free = now & ~staying(row), words = printsOf(this.content(noteId, false, row.source, before)), old = split(row.kept)
      const kept = old.map((print, i) => (i === 0 && shown !== row.source ? UNKNOWN : free & 1 << i ? words[i] || UNKNOWN : row.program & 1 << i ? print : UNKNOWN)).join('')
      this.set(row, { program, kept, waited: (row.waited & row.program & ~free) | (free & allowed(row, bits(row))), given: without(row, row.given, now), carried: without(row, row.carried, now) })
    }
  }
  /** An edit that was undone is not one still to be sent, and what a program wrote and is out of the note again holds nothing back. */
  private tidy(noteId: string): void {
    for (const row of this.mine(noteId)) {
      const text = row.program ? this.text(row) : null
      if (text) {
        const here = printsOf(text), kept = split(row.kept), back = row.program & those((i) => here[i] === kept[i])
        if (back) { row.program &= ~back; row.given |= row.waited & back; this.set(row, { program: row.program, given: row.given }) }
      }
      if (row.loose || !row.known) continue
      const now = text ?? this.text(row)
      if (!now) continue
      const here = printsOf(now), page = split(row.hash)
      if (row.transcript && here[2] === page[2] && row.agreed !== here[2]) this.set(row, { agreed: here[2]! })
      if (!(row.given || row.program) || row.pending) continue
      const same = those((i) => here[i] === page[i]), given = apart(here, page) ? row.given & ~same : 0, program = row.program & ~same
      if (given !== row.given || program !== row.program) this.set(row, { given, program })
    }
  }
  update(noteId: string): Promise<void> {
    // nothing goes out, but the screen may have to say now that the page differs
    if (!this.closed && this.all(noteId).some((r) => r.older || r.program)) this.changed(noteId)
    return this.step(noteId)
  }
  private step(noteId: string): Promise<void> { return this.serial(async () => this.report(await this.sync(noteId))) }

  /** Everything waiting: answers that never came, removals asked for offline, notes edited since, links made elsewhere. */
  async flush(): Promise<void> {
    if (this.closed) return
    // a note that went while the app could not react takes its links with it, but only those that were made here
    this.revoke('revoke <> 1 AND (note_id IN (SELECT id FROM notes WHERE trashed_at IS NOT NULL) OR (found = 0 AND note_id NOT IN (SELECT id FROM notes)))', {})
    const me = this.me()
    if (!me) return
    const code = await this.serial(() => this.look().then(() => '', codeOf))
    // with no server there, every link would only wait for the same silence
    if (['server_offline', 'server_sign_in', 'closing'].includes(code)) return
    for (const { note_id } of this.ctx.db.all<{ note_id: string }>('SELECT DISTINCT note_id FROM share_links WHERE server = :server AND user_id = :userId', me)) {
      if (!this.closed) await this.step(note_id)
    }
  }

  private report(code: string | null): void { if (code) this.refused(code) }

  // --- talking to the server ---

  /** Carries out what is written down for a note. Resolves to why a wish was refused, if one was; silence is not an error. */
  private async sync(noteId: string, asked = false): Promise<string | null> {
    const before = JSON.stringify(this.closed || this.all(noteId))
    if (!this.closed) this.tidy(noteId)
    let refusal: string | null = null
    const skip = new Set<string>()
    try {
      // each turn settles one thing; the bound is for a server that never agrees with itself
      for (let turn = 0; turn < 24 && !this.closed; turn++) {
        const rows = this.mine(noteId).filter((r) => !skip.has(r.share_id))
        const row = rows.find((r) => r.revoke === 1) ?? rows.find((r) => !r.revoke && this.due(r))
        if (!row) break
        if (row.revoke) { await this.end(row); continue }
        if (row.loose) {
          await this.look()
          const now = this.again(row)
          // still unanswered: whatever is on its way is overtaken by asking again
          if (!now || now.revoke || !now.loose) continue
        }
        const code = await this.send(row.share_id)
        if (!code) continue
        // one that is gone has still to be ended here
        if (code !== 'server_share_ended') skip.add(row.share_id)
        if (code !== 'behind') refusal ??= code
      }
    } catch (e) {
      if (this.closed) return null
      const code = codeOf(e)
      if (!code) throw e
      if (!['server_offline', 'server_sign_in', 'server_too_many_requests', 'closing'].includes(code)) this.ctx.log.warn('share waits', { code })
      if (code === 'server_sign_in' && asked) refusal = code
    }
    if (!this.closed && JSON.stringify(this.all(noteId)) !== before) this.changed(noteId)
    return refusal
  }

  private due(row: Row): boolean {
    if (row.pending || row.loose) return true
    if (row.expires_at !== null && row.expires_at <= Date.now()) return false
    return !!Object.keys(this.plan(row).fields).length
  }

  /**
   * Deletes the link, and forgets it only once the server has ended its id for good and no longer lists it. That it
   * is simply not there is no answer: the request that makes it may be late.
   */
  private async end(row: Row): Promise<void> {
    if (never(row)) return this.forget(row)
    try { await this.request('DELETE', `/api/v1/shares/${encodeURIComponent(row.share_id)}`) } catch (e) {
      if (codeOf(e) !== 'server_share_ended' && (codeOf(e) !== 'server_not_found' || await this.server.modern())) throw e
    }
    const { shares, complete } = await this.list()
    this.compare(shares, complete)
    if (shares.some((s) => s.id === row.share_id)) throw new AppError('server_not_acai', 'The server still has a link it said was gone.')
    this.forget(row)
    // kept for good: a server put back to an earlier copy has it again
    const key = { server: row.server, userId: row.user_id, id: row.share_id }
    if (this.ctx.db.get('SELECT 1 FROM share_stopped WHERE server = :server AND user_id = :userId AND share_id = :id', key)) {
      this.ctx.db.run('UPDATE share_stopped SET again = 1 WHERE server = :server AND user_id = :userId AND share_id = :id', key)
      this.refused('server_share_back')
    } else this.ctx.db.run('INSERT INTO share_stopped (server, user_id, share_id, note_id) VALUES (:server, :userId, :id, :noteId)', { ...key, noteId: row.note_id })
  }

  /** Every link of the account in use, as the server has them. */
  private async list(): Promise<{ shares: Share[]; complete: boolean }> {
    const me = JSON.stringify(this.me())
    const shares = new Map<string, Share>()
    for (let after = ''; ;) {
      const page = await this.request<Share[]>('GET', `/api/v1/shares${after ? `?after=${encodeURIComponent(after)}` : ''}`, undefined, shapes.shares)
      // another account's list would make every link here look gone
      if (JSON.stringify(this.me()) !== me) throw new AppError('server_sign_in', 'The account changed.')
      const size = shares.size
      for (const share of page) shares.set(share.id, share)
      if (page.length < PAGE) return { shares: [...shares.values()], complete: true }
      // an older server gives the same page again
      if (shares.size === size) return { shares: [...shares.values()], complete: false }
      after = page.at(-1)!.id
    }
  }
  private async look(): Promise<void> {
    if (!this.me()) return
    const { shares, complete } = await this.list()
    this.compare(shares, complete)
  }

  /** Sets what is written here against what the server holds, and takes in the links this computer does not know. */
  private compare(shares: Share[], complete: boolean): void {
    const me = this.me()!, user = this.server.user()!
    const rows = new Map(this.ctx.db.all<Row>('SELECT * FROM share_links WHERE server = :server AND user_id = :userId', me).map((r) => [r.share_id, r]))
    const touched = new Set<string>()
    const stopped = new Set(this.ctx.db.all<{ id: string }>('SELECT share_id AS id FROM share_stopped WHERE server = :server AND user_id = :userId', me).map((s) => s.id))
    let ended = false
    this.ctx.db.tx(() => {
      for (const share of shares) {
        const row = rows.get(share.id)
        rows.delete(share.id)
        if (row) { if (this.heard(row, share)) touched.add(row.note_id); continue }
        this.adopt(share, me, user.email, stopped.has(share.id))
        touched.add(share.noteId)
      }
      if (!complete) return
      // gone from the server. One it never had may still be on its way, and one being stopped is not done yet.
      for (const row of rows.values()) if (row.known && row.revoke !== 1) { ended = this.gone(row) || ended; touched.add(row.note_id) }
    })
    for (const noteId of touched) this.changed(noteId)
    if (ended) this.refused('server_share_ended')
  }

  /**
   * A link made on another computer, or known to this one before its data was put back. Which text is the newer one is not known, so
   * nothing from here replaces the page until the person edits the note, however it was put here. One that had ended is back because the
   * server was put back to an earlier copy, and is ended again.
   */
  private adopt(share: Share, me: { server: string; userId: string }, account: string, stopped: boolean): void {
    const state = stateOf(share, sourceIn(share.hash))
    const row: Row = {
      share_id: share.id, note_id: share.noteId, server: me.server, user_id: me.userId, account, workspace_id: share.workspaceId, url: share.url, title: share.title,
      ...asColumns(state), revoke: stopped ? 1 : 0, pending: 0, wish: 0, loose: 0, known: JSON.stringify(state), reach: JSON.stringify(reachOf(state)),
      base: share.revision, revision: share.revision, mark: share.hash, hash: pageOf(share).join(''), sent_hash: '', outs: '[]', found: 1, elsewhere: 1, older: ALL, program: 0, kept: '', waited: 0, given: 0, carried: 0, agreed: '', off: 0, cleaned: 0,
    }
    this.insert(row)
  }

  /** Takes in what the server says about a link. True when something here changed. */
  private heard(row: Row, share: Share): boolean {
    const before = known(row), ours = share.revision === row.revision && share.hash === row.mark
    // The server was put back to an earlier copy: it counts from an older number, or was written to since and came to the same one with another page.
    // A workspace that forbids transcripts takes them off under the same number, which is not that.
    const had = split(row.hash), page = pageOf(share)
    const back = !!row.known && !ours && (share.revision < row.base || (share.revision === row.base && !!those((i) => had[i] !== UNKNOWN && page[i] !== had[i] && (i < 2 || share.hasTranscript))))
    // the last request has not arrived, and still may
    const late = !!row.loose && share.revision < row.revision
    const state = stateOf(share, sourceIn(share.hash) ?? (late ? known(row)?.source ?? null : null))
    const values: Partial<Row> = { url: share.url, title: share.title, base: share.revision, known: JSON.stringify(state), reach: JSON.stringify(late ? widest(reach(row), reachOf(state)) : reachOf(state)) }
    if (!late) Object.assign(values, { loose: 0, revision: share.revision, outs: '[]' })
    if (ours) {
      if (row.loose) {
        // what went from here is there now, and those parts of the page follow this note
        const went = allowed(row, row.carried), older = row.older & ~went
        Object.assign(values, { hash: pageOf(share).join(''), carried: 0, older, program: row.program & ~went, elsewhere: older || row.elsewhere === 2 ? row.elsewhere : 0 })
      }
    } else if (late && share.revision >= row.base && fromJson<string[]>(row.outs, []).includes(share.hash)) {
      // an earlier request from here
      values.hash = pageOf(share).join('')
    } else if (!late || share.revision !== row.base || back) Object.assign(values, this.moved(row, state, share, late, back))
    // it was taken off here and the server has not done that yet: no answer from before may bring it back
    const taking = [1, 3].includes(row.off) && !row.transcript && !!known(row)?.transcript && !!state.transcript
    if (state.transcript) values.off = taking || row.off === 4 ? row.off : 0
    else if (!ours && !late && row.transcript && known(row)?.transcript) values.off = 2
    const settled = !late && (!row.pending || (ours && row.loose === row.wish))
    if (settled || (late && !row.pending)) Object.assign(values, asColumns(state), taking ? { transcript: 0 } : {})
    // a copy from before the transcript was taken off: it goes again
    if (back && state.transcript && !row.transcript) Object.assign(values, { transcript: 0, off: 3 })
    if (settled) values.pending = 0
    if (settled && row.pending) this.replaced(row)
    const changed = (Object.keys(values) as (keyof Row)[]).some((k) => values[k] !== row[k])
    if (changed) this.set(row, values)
    // asked for here, and open to someone for the first time
    const now = this.again({ ...row, ...values })
    if (row.pending && now && !now.pending && !now.revoke && othersRead(known(now)) && !othersRead(before)) setImmediate(() => { if (!this.closed) this.ctx.bus.emit('note.shared', { id: row.note_id }) })
    return changed
  }

  /**
   * Another computer changed the link. In the parts it changed, this one adds nothing by itself any more. What the person did here and
   * has not reached the page yet still goes: what it takes the place of stays in the note over there, and both computers say what happened.
   */
  private moved(row: Row, state: State, share: Share, late: boolean, back: boolean): Partial<Row> {
    const now = this.text(row), here = now ? printsOf(now) : ['', '', ''], before = split(row.hash), page = pageOf(share)
    // a request without an answer may have arrived before the other computer's
    const sent = split(row.loose ? row.sent_hash : ''), went = allowed(row, row.carried)
    const arrived = those((i) => page[i] !== UNKNOWN && page[i] === sent[i])
    const outs = row.loose ? fromJson<string[]>(row.outs, []).map((mark) => split(mark.split(':')[2] ?? '')) : []
    // of an earlier copy, which another computer may have changed since, nothing is known of any part
    const theirs = back ? apart(here, page) : those((i) => page[i] === UNKNOWN || ![before, here, sent, ...outs].some((known) => known[i] === page[i]))
    // an edit undone since, or of notes the link no longer shows, is not one
    const undone = those((i) => here[i] === before[i]) | (!row.pending && state.source !== row.source ? EDIT : 0) | (!state.transcript && (!row.pending || known(row)?.transcript) ? LINES : 0)
    const done = row.loose && !(went & ~arrived) ? row.carried : row.carried & arrived & ALL
    // and personal data taken out of the text or title: the clean ones go again, if they are just what the page had, and it shows the same notes
    const clean = back ? row.cleaned & (state.source === row.source ? EDIT | TITLE : TITLE) & those((i) => here[i] === before[i] && here[i] !== page[i]) : 0
    // that copy may show again lines taken out here: they are compared, and may only leave the page
    const asked = ((row.given | (row.carried & ~done)) & ~undone) | (back && row.transcript && state.transcript ? LINES : 0) | clean
    // the text was sent by hand before anybody here could see that the transcript would bring something back
    const left = asked & SEND && theirs & LINES ? (asked & ~SEND) | EDIT | TITLE : asked
    const older = back ? ALL : (row.older & ~(went & arrived)) | theirs
    return {
      ...(late ? { given: left & ~row.carried, carried: left & row.carried } : { mark: share.hash, given: left, carried: 0 }), hash: page.join(''), older, program: row.program & ~(went & arrived), ...(back ? { agreed: '' } : {}), ...(clean ? { cleaned: row.cleaned | AGAIN } : {}),
      elsewhere: back ? 3 : theirs ? (theirs & allowed(row, left) & (EDIT | TITLE) ? 2 : 1) : older || row.elsewhere === 2 ? row.elsewhere : 0,
    }
  }

  /**
   * The transcript was edited here and on another computer. What one of them took out must not come back because the other edited, so the
   * page's lines are compared with the ones here: these go only when they add nothing; when each lacks something of the other, the page
   * loses its transcript until the person asks for it again. The row to go on with, or null when the link has to be looked at again.
   */
  private async cross(row: Row): Promise<Row | null> {
    let page: TranscriptLine[] | null = null
    try { page = (await this.request<SharedNote>('GET', `/api/v1/shares/${encodeURIComponent(row.share_id)}`, undefined, shapes.sharedNote)).transcript } catch (e) { if (codeOf(e) !== 'server_not_acai') this.refusal(e) }
    const now = this.again(row), content = now && this.text(now)
    if (!now || !content?.transcript || !crossed(now) || now.hash !== row.hash) return null
    const key = (line: TranscriptLine): string => JSON.stringify([line.speaker, line.startMs, line.text])
    const there = new Set(page?.map(key)), here = new Set(content.transcript.map(key))
    // not known: as if they differed
    const more = !page || [...here].some((line) => !there.has(line)), less = !page || [...there].some((line) => !here.has(line))
    if (more && less) this.set(now, { transcript: 0, off: now.elsewhere === 3 ? 3 : 1 })
    else if (more) this.set(now, { given: now.given & ~LINES, carried: now.carried & ~LINES })
    else {
      if (now.elsewhere === 3) this.set(now, { off: 4 })
      return now
    }
    return null
  }

  /** The new link is there: the ones it takes the place of can go. */
  private replaced(row: Row): void {
    this.ctx.db.run('UPDATE share_links SET revoke = 1 WHERE revoke = 2 AND note_id = :noteId AND server = :server AND user_id = :userId AND share_id <> :id', { noteId: row.note_id, server: row.server, userId: row.user_id, id: row.share_id })
  }
  private kept(row: Row): void {
    this.ctx.db.run('UPDATE share_links SET revoke = 0 WHERE revoke = 2 AND note_id = :noteId AND server = :server AND user_id = :userId', { noteId: row.note_id, server: row.server, userId: row.user_id })
  }

  /**
   * The server no longer has this link. It is made anew only for what the person wrote here and asked to share, or when they are asking for
   * a link right now (`asked`): a wait for a new date or other readers must not open again what somebody closed. Then the
   * person has to hear of it, and this returns true. Either way the old id is ended for good, in case a request for it is still on its way.
   */
  private gone(row: Row, asked = false): boolean {
    const wanted = !!row.pending && !row.revoke, text = wanted ? this.text(row) : null
    // written here and undone again is not something to share anew, and of a link never heard of nobody knows what its page had
    const again = wanted && (asked || !!(row.known && text && bits(row) & (EDIT | TITLE) & apart(printsOf(text), split(row.hash))))
    if (again) {
      // asking for a link takes all of the note, but not what a program changed since and was waiting
      const given = without({ ...row, known: '' }, bits(row) | LINK, row.program & ~allowed(row, bits(row)))
      this.insert({
        ...row, share_id: randomUUID(), url: '', loose: 0, known: '', reach: '', base: 0, revision: 0, mark: '', hash: '', sent_hash: '', outs: '[]', wish: 1, elsewhere: 0,
        // lines may have been taken out on another computer before the end, which nobody can tell any more: the new link has none until they are asked for
        ...(row.known && row.transcript ? { transcript: 0, off: 2 } : {}), older: 0, given, carried: 0, agreed: '',
      })
    } else if (wanted) this.kept(row)
    this.set(row, { revoke: 1 })
    return wanted && !again
  }

  /**
   * Sends what is wanted, or only the text when just that changed. Null when it is worth looking again, 'behind' when
   * the server keeps an older copy for now, which the screen shows, otherwise why the wish was refused.
   */
  private async send(shareId: string): Promise<string | null> {
    // asked first: between reading the row and sending it nothing may happen, not even a change of account
    const modern = await this.server.modern()
    this.open()
    const me = this.me()
    let row = me && this.ctx.db.get<Row>('SELECT * FROM share_links WHERE server = :server AND user_id = :userId AND share_id = :shareId', { ...me, shareId })
    if (!row || row.revoke) return null
    // The page may be newer: only who may read goes, with what the person changed here. A link not made yet waits for the person.
    if (!row.known && staying(row)) return 'behind'
    if (crossed(row)) {
      row = await this.cross(row)
      if (!row || JSON.stringify(this.me()) !== JSON.stringify(me)) return null
    }
    const { was, want, content, fields, hash } = this.plan(row)
    const whole = !!row.pending || !!row.loose
    let code: string
    try {
      if (!modern) throw new AppError('server_old', 'The server is too old.')
      if (!content?.doc && was?.source !== want.source) throw new AppError('share_no_summary', 'This note no longer has an AI summary.')
      const access = whole ? { visibility: want.visibility, people: want.people, expiresAt: want.expiresAt, ...(want.transcript ? {} : { transcript: null }) } : {}
      await this.put(row, want, { ...fields, ...access }, hash)
      return null
    } catch (e) { code = this.refusal(e) }

    const now = this.again(row)
    if (!now || now.revoke) return null
    if (code === 'server_share_changed') { await this.look(); return null }
    if (code === 'server_share_exists') return this.meet(now)
    // Stopped while its answer was missing, by an administrator or from another computer: a link the person is asking for now is another one.
    if (code === 'server_share_ended' && !was) return this.gone(now, this.saving.has(now.note_id)) ? code : null
    if (code === 'server_not_found' && was) return this.gone(now) ? 'server_share_ended' : null
    // a rule of the workspace no longer allows the transcript: stop sending it
    if (code === 'server_transcripts_off' && !row.pending && row.transcript) { this.set(now, { transcript: 0 }); return null }
    if (!row.pending) return 'behind'
    const less = modern && was && takesAway(was, want)
    if (less) {
      try {
        // the text on the server stays as it was
        const [text, title, lines] = split(now.hash)
        await this.put(now, want, less, [text, title, 'transcript' in less ? NO_LINES : lines].join(''), false)
        return null
      } catch (e) { this.refusal(e) }
    }
    this.takeBack(row, code)
    return code
  }

  /** The code of a clear refusal. Anything else is passed on: the outcome is not known. */
  private refusal(e: unknown): string {
    const code = codeOf(e)
    if (!REFUSED.has(code)) throw e
    return code
  }

  /** One request that changes a link. Marked before it goes out, and cleared only by an answer that matches it. */
  private async put(row: Row, want: State, fields: Record<string, unknown>, hash: string, all = true): Promise<void> {
    const mark = markOf(want.source, fields, hash)
    // the same request again keeps its number, so whichever arrives first does the work once
    const revision = row.loose && mark === row.mark && row.revision > row.base ? row.revision : Math.max(row.revision, row.base) + 1
    const was = row.loose
    // `loose` also says which wish went out: a later one is not confirmed by the answer to this
    this.set(row, {
      ...(all ? { given: 0, carried: bits(row) } : { given: bits(row), carried: 0 }), outs: JSON.stringify([...(was ? fromJson<string[]>(row.outs, []) : []), mark]),
      loose: row.pending ? row.wish : -1, revision, mark, sent_hash: hash, reach: JSON.stringify(row.reach ? widest(fromJson<Reach>(row.reach, reachOf(want)), reachOf(want)) : reachOf(want)),
    })
    const id = encodeURIComponent(row.share_id)
    const path = row.known ? `/api/v1/shares/${id}` : `/api/v1/workspaces/${encodeURIComponent(row.workspace_id)}/shares/${id}`
    let share: Share
    try {
      share = await this.request<Share>('PUT', path, { ...fields, ...(row.known ? {} : { noteId: row.note_id }), revision, base: row.base, hash: mark }, shapes.share)
    } catch (e) {
      // this one did nothing, but an earlier one without an answer may still be on its way
      const code = codeOf(e)
      const now = this.again(row)
      if ((REFUSED.has(code) || LATER.has(code)) && !was && now) this.set(row, { loose: 0, reach: row.reach, revision: row.revision, mark: row.mark, outs: '[]', given: bits(now), carried: 0 })
      throw e
    }
    const same = share.id === row.share_id && share.revision === revision && share.hash === mark && share.visibility === ('visibility' in fields ? want.visibility : share.visibility)
      && (!('transcript' in fields) || share.hasTranscript === !!fields.transcript)
    if (!same) throw new AppError('server_not_acai', 'The answer does not match what was sent.')
    const now = this.again(row)
    if (now) this.heard(now, share)
  }

  /** The note already has a link in this workspace, made on another computer: that one gets the wish, unless Stop came first. */
  private async meet(row: Row): Promise<string | null> {
    await this.look()
    const now = this.again(row)
    const other = this.mine(row.note_id).find((r) => r.workspace_id === row.workspace_id && r.share_id !== row.share_id && r.known && r.revoke !== 1)
    if (!now) return null
    if (!other) return 'behind'
    this.ctx.db.tx(() => {
      if (now.revoke === 1) this.set(other, { revoke: 1 })
      else {
        // what a program changed and was waiting here goes on waiting there, with what those parts said before
        const want = wanted(now), wait = now.program & ~allowed(now, bits(now)), kept = split(now.kept), old = split(other.kept)
        const given = (this.asked(other, want, false) | bits(now)) & ~wait & ~(wait & EDIT ? PART : 0)
        this.set(other, {
          ...asColumns(want), pending: 1, wish: other.wish + 1, found: 0, revoke: 0, given, ...(want.source === other.source ? {} : { carried: onlyRest(other.carried) }),
          program: other.program | wait, waited: (other.waited & ~wait) | (now.waited & wait), kept: old.map((print, i) => (wait & 1 << i ? kept[i] : print)).join(''),
        })
      }
      this.set(now, { revoke: 1 })
    })
    return null
  }

  /** The server said no: what is wanted goes back to what is there, unless the person has asked for something else since. */
  private takeBack(row: Row, code: string): void {
    const now = this.again(row)
    if (!now || now.wish !== row.wish) return
    const was = known(now)
    this.ctx.log.warn('share refused', { code })
    if (was) this.set(now, { ...asColumns(was), pending: 0, given: (was.source === now.source ? bits(now) : onlyRest(bits(now))) & ~(SEND | PART | LINK), carried: 0 })
    else if (now.loose) this.set(now, { revoke: 1 })
    else this.forget(now)
    this.kept(now)
  }
}
