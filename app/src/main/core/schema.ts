import type { Migration } from './db'

/** The tables several modules share. A module's private tables belong in its own `migrations`. */
export const CORE_MIGRATIONS: Migration[] = [{
  id: 'core/001-init',
  sql: `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE secrets (key TEXT PRIMARY KEY, value BLOB NOT NULL);

CREATE TABLE companies (id TEXT PRIMARY KEY, name TEXT NOT NULL, domain TEXT UNIQUE, about TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
CREATE TABLE people (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE COLLATE NOCASE, company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
  job_title TEXT, linkedin TEXT, about TEXT NOT NULL DEFAULT '', is_me INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);

CREATE TABLE templates (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, category TEXT NOT NULL DEFAULT '', context TEXT NOT NULL DEFAULT '',
  sections TEXT NOT NULL DEFAULT '[]', builtin INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0);

CREATE TABLE events (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, calendar_id TEXT NOT NULL, title TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0, location TEXT, join_url TEXT, description TEXT NOT NULL DEFAULT '', series_id TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed', attendees TEXT NOT NULL DEFAULT '[]');
CREATE INDEX events_by_start ON events(starts_at);

CREATE TABLE notes (
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', title_source TEXT NOT NULL DEFAULT 'none',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER, event_id TEXT,
  user_doc TEXT, user_text TEXT NOT NULL DEFAULT '', ai_doc TEXT, ai_text TEXT NOT NULL DEFAULT '',
  template_id TEXT REFERENCES templates(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'idle', summary_language TEXT,
  source TEXT NOT NULL DEFAULT 'live', trashed_at INTEGER, meta TEXT NOT NULL DEFAULT '{}');
CREATE INDEX notes_by_created ON notes(trashed_at, created_at DESC);
CREATE INDEX notes_by_event ON notes(event_id);
CREATE TABLE note_versions (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, template_id TEXT, doc TEXT NOT NULL, text TEXT NOT NULL,
  model TEXT, created_at INTEGER NOT NULL);
CREATE INDEX note_versions_by_note ON note_versions(note_id, created_at DESC);
CREATE TABLE note_people (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'attendee', PRIMARY KEY (note_id, person_id));
CREATE INDEX note_people_by_person ON note_people(person_id);

CREATE TABLE folders (
  id TEXT PRIMARY KEY, parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE, name TEXT NOT NULL, icon TEXT, description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '', pinned INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE note_folders (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL, PRIMARY KEY (note_id, folder_id));
CREATE INDEX note_folders_by_folder ON note_folders(folder_id);
CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT);
CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (note_id, tag_id));

CREATE TABLE segments (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, source TEXT NOT NULL, speaker_id TEXT, speaker TEXT,
  start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL, final INTEGER NOT NULL DEFAULT 1, redacted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX segments_by_note ON segments(note_id, start_ms);

CREATE TABLE recipes (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT, description TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL, category TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'any', builtin INTEGER NOT NULL DEFAULT 0, pinned INTEGER NOT NULL DEFAULT 0, uses INTEGER NOT NULL DEFAULT 0);
CREATE TABLE chat_threads (
  id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', scope TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE, role TEXT NOT NULL, content TEXT NOT NULL,
  citations TEXT NOT NULL DEFAULT '[]', model TEXT, created_at INTEGER NOT NULL, meta TEXT NOT NULL DEFAULT '{}');
CREATE INDEX chat_messages_by_thread ON chat_messages(thread_id, created_at);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY, note_id TEXT REFERENCES notes(id) ON DELETE CASCADE, title TEXT NOT NULL, owner_id TEXT REFERENCES people(id) ON DELETE SET NULL,
  due_at INTEGER, status TEXT NOT NULL DEFAULT 'open', segment_id TEXT, external TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX tasks_by_status ON tasks(status, due_at);
CREATE TABLE attachments (
  id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
  path TEXT NOT NULL, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL, meta TEXT NOT NULL DEFAULT '{}');

CREATE VIRTUAL TABLE notes_fts USING fts5(title, user_text, ai_text, content='notes', content_rowid='rowid', tokenize="unicode61 remove_diacritics 2");
CREATE TRIGGER notes_fts_i AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, user_text, ai_text) VALUES (new.rowid, new.title, new.user_text, new.ai_text); END;
CREATE TRIGGER notes_fts_d AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, user_text, ai_text) VALUES ('delete', old.rowid, old.title, old.user_text, old.ai_text); END;
CREATE TRIGGER notes_fts_u AFTER UPDATE OF title, user_text, ai_text ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, user_text, ai_text) VALUES ('delete', old.rowid, old.title, old.user_text, old.ai_text);
  INSERT INTO notes_fts(rowid, title, user_text, ai_text) VALUES (new.rowid, new.title, new.user_text, new.ai_text); END;

CREATE VIRTUAL TABLE segments_fts USING fts5(text, content='segments', content_rowid='rowid', tokenize="unicode61 remove_diacritics 2");
CREATE TRIGGER segments_fts_i AFTER INSERT ON segments BEGIN INSERT INTO segments_fts(rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER segments_fts_d AFTER DELETE ON segments BEGIN INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
CREATE TRIGGER segments_fts_u AFTER UPDATE OF text ON segments BEGIN
  INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO segments_fts(rowid, text) VALUES (new.rowid, new.text); END;
`,
}, {
  // `voice` tells apart who speaks, `named` is 1 when the name was given to this line alone, and `hidden` when the line only repeats the other side
  id: 'core/002-voices',
  sql: `
ALTER TABLE segments ADD COLUMN voice TEXT;
ALTER TABLE segments ADD COLUMN named INTEGER NOT NULL DEFAULT 0;
ALTER TABLE segments ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`,
}, {
  // which checkbox of a note is which task: `mark` and `checked` are how the box was last seen, so a later change can be told from an older state.
  // `kept` names what the person decided about a task, which writing the notes again leaves alone: owner, due, title, added.
  // `lines` are all the transcript lines a task was written from, as a JSON list, empty when they are not known
  id: 'core/003-task-boxes',
  sql: `
CREATE TABLE task_boxes (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, doc TEXT NOT NULL, position INTEGER NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, mark TEXT NOT NULL, checked INTEGER NOT NULL, PRIMARY KEY (note_id, doc, position));
CREATE INDEX task_boxes_by_task ON task_boxes(task_id);
CREATE INDEX tasks_by_note ON tasks(note_id);
ALTER TABLE tasks ADD COLUMN kept TEXT NOT NULL DEFAULT '';
ALTER TABLE tasks ADD COLUMN lines TEXT NOT NULL DEFAULT '';`,
}]
