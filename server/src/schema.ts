import type { Migration } from './db.ts'

/** A migration that has been released never changes; add a new one. */
export const MIGRATIONS: Migration[] = [{
  id: '001-accounts',
  sql: `
CREATE TABLE users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, password TEXT, created_at INTEGER NOT NULL);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, policy TEXT NOT NULL DEFAULT '{}');
CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','member','viewer')), created_at INTEGER NOT NULL, PRIMARY KEY (workspace_id, user_id));
CREATE INDEX members_by_user ON members(user_id);
CREATE TABLE invites (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE INDEX invites_by_workspace ON invites(workspace_id);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, via TEXT NOT NULL,
  csrf TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, seen_at INTEGER NOT NULL);
CREATE INDEX sessions_by_user ON sessions(user_id);
CREATE TABLE magic_links (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE, actor_id TEXT, actor TEXT NOT NULL,
  action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
CREATE INDEX audit_by_workspace ON audit(workspace_id, id DESC);
`,
}, {
  id: '002-shares',
  sql: `
CREATE TABLE shares (
  id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, note_id TEXT NOT NULL, title TEXT NOT NULL, doc TEXT NOT NULL, transcript TEXT,
  meeting_at INTEGER, time_zone TEXT, visibility TEXT NOT NULL CHECK (visibility IN ('private','workspace','public')),
  expires_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (owner_id, workspace_id, note_id));
CREATE INDEX shares_by_workspace ON shares(workspace_id, updated_at DESC);
CREATE TABLE share_people (
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (share_id, user_id));
CREATE INDEX share_people_by_user ON share_people(user_id);
`,
}, {
  // where someone has signed in from is looked up on every attempt, and the audit log only grows
  id: '003-sign-in-addresses',
  sql: "CREATE INDEX audit_sign_ins ON audit(actor, ip, at) WHERE action = 'auth.signed_in';",
}, {
  id: '004-share-revisions',
  sql: `
ALTER TABLE shares ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE shares ADD COLUMN hash TEXT NOT NULL DEFAULT '';
-- the large text goes last: to read a column that follows it, SQLite would have to walk through all of it
ALTER TABLE shares ADD COLUMN new_doc TEXT NOT NULL DEFAULT '';
ALTER TABLE shares ADD COLUMN new_transcript TEXT;
UPDATE shares SET new_doc = doc, new_transcript = transcript;
ALTER TABLE shares DROP COLUMN doc;
ALTER TABLE shares DROP COLUMN transcript;
ALTER TABLE shares RENAME COLUMN new_doc TO doc;
ALTER TABLE shares RENAME COLUMN new_transcript TO transcript;
-- ids that were revoked: a request to make the share that was still on its way must not bring it back
CREATE TABLE ended_shares (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (owner_id, id)) WITHOUT ROWID;
CREATE INDEX ended_shares_by_time ON ended_shares(owner_id, at);
`,
}, {
  id: '005-folders-and-comments',
  sql: `
CREATE TABLE folders (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, owner_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL, visibility TEXT NOT NULL CHECK (visibility IN ('members','workspace')), rev INTEGER NOT NULL, created_at INTEGER NOT NULL);
-- ids of folders that were stopped: a late or repeated create must not bring one back
CREATE TABLE stopped_folders (id TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY (id, owner_id));
CREATE INDEX folders_by_workspace ON folders(workspace_id);
CREATE TABLE folder_members (
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('editor','viewer')), PRIMARY KEY (folder_id, user_id));
-- a deleted note keeps its row, emptied, so that everyone's copy hears about it
CREATE TABLE folder_notes (
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE, id TEXT NOT NULL, version INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL, meeting_at INTEGER, time_zone TEXT, created_by TEXT NOT NULL, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL,
  -- the large text goes last: to read a column that follows it, SQLite would have to walk through all of it
  user_doc TEXT, ai_doc TEXT, PRIMARY KEY (folder_id, id));
CREATE TABLE comments (
  id TEXT PRIMARY KEY, share_id TEXT REFERENCES shares(id) ON DELETE CASCADE, folder_id TEXT, note_id TEXT,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, body TEXT NOT NULL, created_at INTEGER NOT NULL, resolved_at INTEGER,
  CHECK ((share_id IS NULL) <> (folder_id IS NULL)),
  FOREIGN KEY (folder_id, note_id) REFERENCES folder_notes(folder_id, id) ON DELETE CASCADE);
CREATE INDEX comments_by_share ON comments(share_id, created_at);
CREATE INDEX comments_by_note ON comments(folder_id, note_id, created_at);
CREATE TABLE mentions (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at INTEGER, PRIMARY KEY (comment_id, user_id));
CREATE INDEX mentions_by_user ON mentions(user_id);
`,
}, {
  id: '006-groups',
  // a row of group_members hangs on the person's membership, so whatever removes someone from a workspace removes them from its groups
  sql: `
CREATE TABLE user_groups (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name TEXT NOT NULL, name_key TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE (workspace_id, name_key), UNIQUE (id, workspace_id));
CREATE TABLE group_members (
  group_id TEXT NOT NULL, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (group_id, user_id),
  FOREIGN KEY (group_id, workspace_id) REFERENCES user_groups(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE);
CREATE INDEX group_members_by_member ON group_members(workspace_id, user_id);
`,
}, {
  id: '007-access-requests',
  // hangs on the person's membership: whoever leaves the workspace is no longer asking
  sql: `
CREATE TABLE access_requests (
  id TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE, workspace_id TEXT NOT NULL, user_id TEXT NOT NULL,
  declined INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, UNIQUE (share_id, user_id),
  FOREIGN KEY (workspace_id, user_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE);
CREATE INDEX access_requests_by_member ON access_requests(workspace_id, user_id);
`,
}, {
  id: '008-offers',
  // an offer hangs on its owner's membership: whoever leaves the workspace offers nothing there. Without its last group it is seen by its owner alone
  sql: `
CREATE TABLE offers (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('template','recipe')), item_id TEXT NOT NULL,
  name TEXT NOT NULL, audience TEXT NOT NULL CHECK (audience IN ('workspace','groups')), mark TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, body TEXT NOT NULL,
  UNIQUE (owner_id, workspace_id, kind, item_id), UNIQUE (id, workspace_id),
  FOREIGN KEY (workspace_id, owner_id) REFERENCES members(workspace_id, user_id) ON DELETE CASCADE);
CREATE INDEX offers_by_workspace ON offers(workspace_id, updated_at DESC);
CREATE TABLE offer_groups (
  offer_id TEXT NOT NULL, workspace_id TEXT NOT NULL, group_id TEXT NOT NULL, PRIMARY KEY (offer_id, group_id),
  FOREIGN KEY (offer_id, workspace_id) REFERENCES offers(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (group_id, workspace_id) REFERENCES user_groups(id, workspace_id) ON DELETE CASCADE);
CREATE INDEX offer_groups_by_group ON offer_groups(group_id);
`,
}, {
  id: '009-questions',
  // counts only: what is asked and answered is never stored
  sql: `
CREATE TABLE question_services (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE, service TEXT NOT NULL, address TEXT NOT NULL, model TEXT NOT NULL,
  sealed_key TEXT, enabled INTEGER NOT NULL, monthly INTEGER NOT NULL, month TEXT NOT NULL DEFAULT '', asked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE question_links (
  share_id TEXT PRIMARY KEY REFERENCES shares(id) ON DELETE CASCADE, who TEXT NOT NULL CHECK (who IN ('none','readers','anyone')),
  -- the service this was agreed to: another one needs a new yes
  agreed TEXT NOT NULL, month TEXT NOT NULL DEFAULT '', asked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE question_people (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, asked INTEGER NOT NULL, PRIMARY KEY (workspace_id, user_id)) WITHOUT ROWID;
-- a link that stops being public does not get its open questions back by becoming public again; whatever changes it
CREATE TRIGGER questions_not_public AFTER UPDATE OF visibility ON shares WHEN NEW.visibility <> 'public'
BEGIN UPDATE question_links SET who = 'readers' WHERE share_id = NEW.id AND who = 'anyone'; END;
`,
}, {
  // a request to stop transcribing holds nothing of who made it: only when
  id: '008-stop-links',
  sql: `
CREATE TABLE stop_links (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  heard_at INTEGER NOT NULL, asked_at INTEGER, received_at INTEGER, requests INTEGER NOT NULL DEFAULT 0);
CREATE INDEX stop_links_by_user ON stop_links(user_id);
`,
}, {
  id: '010-share-guests',
  // people from outside the workspace reading one note; only the hash of the address each one was sent is kept
  sql: `
CREATE TABLE share_guests (
  id TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE, email TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL, paused INTEGER NOT NULL DEFAULT 0, UNIQUE (share_id, email));
`,
}, {
  id: '011-spaces',
  // a space hangs on its group and goes with it: left behind, nobody could say who reads it
  sql: `
CREATE TABLE spaces (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, group_id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE (workspace_id, name_key), FOREIGN KEY (group_id, workspace_id) REFERENCES user_groups(id, workspace_id) ON DELETE CASCADE);
CREATE INDEX spaces_by_group ON spaces(group_id);
CREATE TABLE space_notes (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE, share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  added_at INTEGER NOT NULL, PRIMARY KEY (space_id, share_id));
CREATE INDEX space_notes_by_share ON space_notes(share_id);
`,
}]
