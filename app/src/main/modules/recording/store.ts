import { unnamed } from '@shared/transcript'
import type { Id, Segment, SegmentSource } from '@shared/types'
import { newId, type Db, type Migration } from '../../core/db'
import { appLanguage } from '../../language'

export const RECORDING_MIGRATIONS: Migration[] = [{
  id: 'recording/001-sessions',
  sql: `
CREATE TABLE recording_sessions (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, started_at INTEGER NOT NULL, offset_ms INTEGER NOT NULL,
  heard_ms INTEGER NOT NULL DEFAULT 0, seen_at INTEGER NOT NULL, ended_at INTEGER, reason TEXT, settled INTEGER NOT NULL DEFAULT 0);
CREATE INDEX recording_sessions_by_note ON recording_sessions(note_id);`,
}, {
  id: 'recording/002-voices',
  sql: `
CREATE TABLE voice_names (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, source TEXT NOT NULL, voice TEXT NOT NULL, name TEXT NOT NULL,
  PRIMARY KEY (note_id, source, voice));`,
}, {
  id: 'recording/003-no-words',
  sql: `ALTER TABLE recording_sessions ADD COLUMN no_words TEXT;`,
}]

interface Row { id: string; note_id: string; source: SegmentSource; speaker_id: string | null; speaker: string | null; start_ms: number; end_ms: number; text: string; final: number; redacted: number; voice: string | null; named: number; hidden: number }
/** `named`: the name was given to this line alone */
export type SavedLine = Segment & { named?: boolean }
const toSegment = (r: Row): SavedLine => ({
  id: r.id, noteId: r.note_id, source: r.source, speakerId: r.speaker_id, speaker: r.speaker, startMs: r.start_ms, endMs: r.end_ms, text: r.text, final: !!r.final, redacted: !!r.redacted, voice: r.voice, named: !!r.named, hidden: !!r.hidden,
})

/** how many earlier meetings are asked for the names given there */
const MEETINGS = 5

/** What a voice is called until somebody names it. */
export const personName = (settings: Parameters<typeof appLanguage>[0], n: number): string => `${appLanguage(settings) === 'en' ? 'Person' : 'Pessoa'} ${n}`

/** Lines of transcripts, and one row per stretch of recording so nothing is forgotten when the app ends by surprise. */
export class RecordingStore {
  constructor(private db: Db) {}

  lines(noteId: Id): Segment[] { return this.db.all<Row>('SELECT * FROM segments WHERE note_id = :noteId ORDER BY start_ms, rowid', { noteId }).map(toSegment) }
  /** The name of a voice, or of one line that was given its own. */
  nameOf(noteId: Id, source: SegmentSource, voice: string, id: Id): string | null {
    return this.db.get<{ speaker: string | null }>('SELECT speaker FROM segments WHERE id = :id AND named = 1', { id })?.speaker ?? this.voiceName(noteId, source, voice)
  }
  /** The names of all voices of a note at once. */
  names(noteId: Id): (source: SegmentSource, voice: string) => string | null {
    const all = new Map(this.db.all<{ source: string; voice: string; name: string }>('SELECT source, voice, name FROM voice_names WHERE note_id = :noteId', { noteId }).map((r) => [`${r.source}|${r.voice}`, r.name]))
    return (source, voice) => all.get(`${source}|${voice}`) ?? null
  }
  private voiceName(noteId: Id, source: SegmentSource, voice: string): string | null {
    return this.db.get<{ name: string }>('SELECT name FROM voice_names WHERE note_id = :noteId AND source = :source AND voice = :voice', { noteId, source, voice })?.name ?? null
  }
  /** See `knownNames` in the contract. A name whose lines were all deleted or redacted is not brought up again. */
  knownNames(noteId: Id, source: SegmentSource): string[] {
    const people = (note: string): string => `(SELECT group_concat(np.person_id ORDER BY np.person_id) FROM note_people np JOIN people p ON p.id = np.person_id WHERE np.note_id = ${note} AND p.is_me = 0)`
    const lines = this.db.all<{ speaker: string; voice: string | null }>(`
      WITH this AS (SELECT n.id, coalesce(n.started_at, n.created_at) AS at, e.series_id, e.account_id, ${people('n.id')} AS people FROM notes n LEFT JOIN events e ON e.id = n.event_id WHERE n.id = :noteId),
      before AS (SELECT n.id, coalesce(n.started_at, n.created_at) AS at FROM this, notes n LEFT JOIN events e ON e.id = n.event_id
        WHERE n.id <> this.id AND n.trashed_at IS NULL AND coalesce(n.started_at, n.created_at) < this.at
          AND ((e.series_id = this.series_id AND e.account_id = this.account_id) OR ${people('n.id')} = this.people)
        ORDER BY 2 DESC LIMIT :meetings)
      SELECT s.speaker, s.voice FROM before JOIN segments s ON s.note_id = before.id
      WHERE s.speaker IS NOT NULL AND s.redacted = 0 AND s.hidden = 0 AND (s.source = 'mic') = (:source = 'mic')
        AND (s.named = 1 OR EXISTS (SELECT 1 FROM voice_names v WHERE v.note_id = s.note_id AND v.source = s.source AND v.voice = s.voice))
      GROUP BY before.id, s.speaker, s.voice ORDER BY before.at DESC, min(s.start_ms)`, { noteId, source, meetings: MEETINGS })
    return [...new Set(lines.filter((l) => !unnamed(l)).map((l) => l.speaker))]
  }
  /** the highest number a voice of this note goes by */
  voices(noteId: Id): number {
    return this.db.get<{ n: number }>(`SELECT COALESCE(MAX(CAST(SUBSTR(voice, 3) AS INTEGER)), 0) AS n FROM (
      SELECT voice FROM segments WHERE note_id = :noteId UNION ALL SELECT voice FROM voice_names WHERE note_id = :noteId) WHERE voice LIKE 'n:%'`, { noteId })!.n
  }
  /**
   * Names who said these lines: these alone, or with `everywhere` all that the voice says in the note, now and later. Without a name they go
   * back to what `label` says of the voice. Voices with the same name stay two voices, so a mistake in one never reaches the other.
   */
  name(noteId: Id, ids: Id[], name: string | null, everywhere: boolean, label: (voice: string) => string | null): number {
    const these = 'note_id = :noteId AND id IN (SELECT value FROM json_each(:ids))', chosen = { noteId, ids: JSON.stringify(ids) }
    return this.db.tx(() => {
      // lines nobody told apart are known by what they were called, so that can come back too
      for (const { source, speaker } of this.db.all<{ source: string; speaker: string | null }>(`SELECT DISTINCT source, speaker FROM segments WHERE ${these} AND voice IS NULL`, chosen))
        this.db.run("UPDATE segments SET voice = 'was:' || COALESCE(speaker, '') WHERE note_id = :noteId AND source = :source AND voice IS NULL AND speaker IS :speaker", { noteId, source, speaker })
      let changed = 0
      for (const { source, voice } of this.db.all<{ source: SegmentSource; voice: string }>(`SELECT DISTINCT source, voice FROM segments WHERE ${these}`, chosen)) {
        const own = label(voice), key = { noteId, source, voice }, here = `${these} AND source = :source AND voice = :voice`
        if (everywhere) {
          if (name === null) this.db.run('DELETE FROM voice_names WHERE note_id = :noteId AND source = :source AND voice = :voice', key)
          else this.db.run('INSERT INTO voice_names (note_id, source, voice, name) VALUES (:noteId, :source, :voice, :name) ON CONFLICT DO UPDATE SET name = excluded.name', { ...key, name })
          this.db.run(`UPDATE segments SET named = 0 WHERE ${here}`, { ...chosen, ...key })
          changed += this.db.run('UPDATE segments SET speaker = :to, speaker_id = NULL WHERE note_id = :noteId AND source = :source AND voice = :voice AND named = 0', { ...key, to: name ?? own })
        } else if (name !== null) {
          changed += this.db.run(`UPDATE segments SET speaker = :name, speaker_id = NULL, named = 1 WHERE ${here}`, { ...chosen, ...key, name })
        } else {
          // a name of their own goes first; otherwise they do without the name of the voice
          const known = this.voiceName(noteId, source, voice)
          changed += this.db.run(`UPDATE segments SET speaker_id = NULL,
            speaker = CASE WHEN named = 1 AND speaker IS NOT :own THEN COALESCE(:known, :own) ELSE :own END,
            named = CASE WHEN :known IS NULL OR (named = 1 AND speaker IS NOT :own) THEN 0 ELSE 1 END WHERE ${here}`, { ...chosen, ...key, own, known })
        }
      }
      return changed
    })
  }
  /** Brings back lines that were hidden for repeating the other side. */
  reveal(noteId: Id, ids?: Id[]): Id[] {
    return this.db.all<{ id: Id }>(`UPDATE segments SET hidden = 0 WHERE note_id = :noteId AND hidden = 1 ${ids ? 'AND id IN (SELECT value FROM json_each(:ids))' : ''} RETURNING id`,
      { noteId, ...(ids ? { ids: JSON.stringify(ids) } : {}) }).map((r) => r.id)
  }
  save(s: SavedLine): void { this.saveAll([s]) }
  saveAll(lines: SavedLine[]): void {
    if (lines.length) this.db.run(`INSERT INTO segments (id, note_id, source, speaker_id, speaker, start_ms, end_ms, text, final, redacted, voice, named, hidden)
      SELECT value ->> 'id', value ->> 'noteId', value ->> 'source', value ->> 'speakerId', value ->> 'speaker', value ->> 'startMs', value ->> 'endMs', value ->> 'text',
        value ->> 'final', value ->> 'redacted', value ->> 'voice', COALESCE(value ->> 'named', 0), COALESCE(value ->> 'hidden', 0) FROM json_each(:lines) WHERE true
      ON CONFLICT(id) DO UPDATE SET speaker_id = excluded.speaker_id, speaker = excluded.speaker, start_ms = excluded.start_ms, end_ms = excluded.end_ms,
        text = excluded.text, final = excluded.final, redacted = excluded.redacted, voice = excluded.voice, hidden = excluded.hidden`, { lines: JSON.stringify(lines) })
  }
  remove(noteId: Id, ids?: Id[]): SavedLine[] {
    return this.db.all<Row>(`DELETE FROM segments WHERE note_id = :noteId ${ids ? 'AND id IN (SELECT value FROM json_each(:ids))' : ''} RETURNING *`,
      { noteId, ...(ids ? { ids: JSON.stringify(ids) } : {}) }).map(toSegment)
  }
  /** Words that were still changing are kept as they were last heard. */
  settleLines(noteId: Id): Segment[] {
    return this.db.all<Row>('UPDATE segments SET final = 1 WHERE note_id = :noteId AND final = 0 RETURNING *', { noteId }).map(toSegment)
  }

  /** where the next stretch of this note's recording begins */
  length(noteId: Id): number {
    return this.db.get<{ ms: number }>(`SELECT MAX(
      COALESCE((SELECT MAX(end_ms) FROM segments WHERE note_id = :noteId), 0),
      COALESCE((SELECT MAX(offset_ms + heard_ms) FROM recording_sessions WHERE note_id = :noteId), 0)) AS ms`, { noteId })!.ms
  }
  begin(noteId: Id, offsetMs: number): Id {
    const id = newId(), now = Date.now()
    this.db.tx(() => {
      this.settle(noteId)
      this.db.run('INSERT INTO recording_sessions (id, note_id, started_at, offset_ms, seen_at) VALUES (:id, :noteId, :now, :offsetMs, :now)', { id, noteId, offsetMs, now })
    })
    return id
  }
  beat(id: Id, heardMs: number): void { this.db.run('UPDATE recording_sessions SET heard_ms = :heardMs, seen_at = :now WHERE id = :id', { id, heardMs, now: Date.now() }) }
  /** `settled` is false when the person still has to say whether to go on */
  end(id: Id, heardMs: number, reason: string, settled: boolean): void {
    this.db.run('UPDATE recording_sessions SET heard_ms = :heardMs, seen_at = :now, ended_at = :now, reason = :reason, settled = :settled WHERE id = :id', { id, heardMs, reason, settled, now: Date.now() })
  }
  /** The same for the latest recording of a note, once its sound was read; null when there were words. Silence where the person took words out needs no explanation. */
  noWordsIn(noteId: Id, why: 'silence' | 'lost' | null): void { this.db.run(`UPDATE recording_sessions SET no_words = CASE WHEN :why = 'silence' AND EXISTS (SELECT 1 FROM removed_speech WHERE note_id = :noteId) THEN NULL ELSE :why END WHERE id = (SELECT id FROM recording_sessions WHERE note_id = :noteId ORDER BY started_at DESC, rowid DESC LIMIT 1)`, { noteId, why }) }
  noWords(id: Id, why: 'silence' | 'lost'): void { this.db.run('UPDATE recording_sessions SET no_words = :why WHERE id = :id', { id, why }) }
  /** Why the latest recording of a note has no text; null when there is some, from wherever, or it is not known. */
  wordless(noteId: Id): 'silence' | 'lost' | null {
    if (this.db.get('SELECT 1 FROM segments WHERE note_id = :noteId LIMIT 1', { noteId })) return null
    return this.db.get<{ why: 'silence' | 'lost' | null }>('SELECT no_words AS why FROM recording_sessions WHERE note_id = :noteId ORDER BY started_at DESC, rowid DESC LIMIT 1', { noteId })?.why ?? null
  }
  /** How the latest recording of a note ended. */
  lastEnd(noteId: Id): { at: number; reason: string } | null {
    const s = this.db.get<{ at: number | null; reason: string | null }>('SELECT ended_at AS at, reason FROM recording_sessions WHERE note_id = :noteId ORDER BY started_at DESC, rowid DESC LIMIT 1', { noteId })
    return s?.at != null && s.reason ? { at: s.at, reason: s.reason } : null
  }
  /** Closes what a crash left open. Returns the notes it touched. */
  recover(): Id[] {
    return this.db.all<{ note_id: string }>("UPDATE recording_sessions SET ended_at = seen_at, reason = 'crash' WHERE ended_at IS NULL RETURNING note_id").map((r) => r.note_id)
  }
  unsettled(): { noteId: Id; endedAt: number }[] {
    return this.db.all(`SELECT s.note_id AS noteId, MAX(s.ended_at) AS endedAt FROM recording_sessions s JOIN notes n ON n.id = s.note_id
      WHERE s.settled = 0 AND s.ended_at IS NOT NULL AND n.trashed_at IS NULL GROUP BY s.note_id ORDER BY endedAt DESC`)
  }
  settle(noteId: Id): boolean { return this.db.run('UPDATE recording_sessions SET settled = 1 WHERE note_id = :noteId AND settled = 0', { noteId }) > 0 }
}
