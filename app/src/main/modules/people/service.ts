import { AppError } from '@shared/contract'
import type { CompanyItem, PersonDetail, PersonItem } from '@shared/contracts/people'
import { companyDomain } from '@shared/mail'
import type { Id, Person } from '@shared/types'
import { newId, type Db, type Migration } from '../../core/db'

export const MIGRATIONS: Migration[] = [{
  id: 'people/001-init',
  sql: `
CREATE TABLE people_emails (email TEXT PRIMARY KEY COLLATE NOCASE, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE);
CREATE INDEX people_emails_by_person ON people_emails(person_id);
CREATE TABLE people_domains (domain TEXT PRIMARY KEY COLLATE NOCASE, company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE);
CREATE TABLE people_distinct (
  a TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, b TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, PRIMARY KEY (a, b));

-- whoever became "me" first stays "me" until the person says otherwise; how many lost the mark goes to the log
CREATE TABLE people_unmarked (n INTEGER NOT NULL);
INSERT INTO people_unmarked SELECT COUNT(*) - 1 FROM people WHERE is_me = 1 HAVING COUNT(*) > 1;
UPDATE people SET is_me = 0 WHERE is_me = 1 AND id <> (SELECT id FROM people WHERE is_me = 1 ORDER BY created_at, id LIMIT 1);
CREATE TRIGGER people_one_me_i AFTER INSERT ON people WHEN new.is_me = 1 AND EXISTS (SELECT 1 FROM people WHERE is_me = 1 AND id <> new.id)
  BEGIN UPDATE people SET is_me = 0 WHERE id = new.id; END;
CREATE TRIGGER people_one_me_u AFTER UPDATE OF is_me ON people WHEN new.is_me = 1 AND EXISTS (SELECT 1 FROM people WHERE is_me = 1 AND id <> new.id)
  BEGIN UPDATE people SET is_me = 0 WHERE id = new.id; END;

-- the one the person marked by hand: nothing else, such as a calendar whose address changed, takes that mark off
CREATE TABLE people_me (person_id TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE);
CREATE TRIGGER people_me_stays AFTER UPDATE OF is_me ON people WHEN new.is_me = 0 AND EXISTS (SELECT 1 FROM people_me WHERE person_id = new.id)
  BEGIN UPDATE people SET is_me = 1 WHERE id = new.id; END;
`,
}, {
  // a text from before a merge, such as an earlier version of a note, still names who was merged
  id: 'people/002-merged',
  sql: `
CREATE TABLE people_merged (id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE);
CREATE INDEX people_merged_by_person ON people_merged(person_id);
`,
}]

/** How many people the migration unmarked as "me", told once. */
export function unmarked(db: Db): number {
  const n = db.get<{ n: number }>('SELECT n FROM people_unmarked')?.n ?? 0
  if (n) db.run('DELETE FROM people_unmarked')
  return n
}

export interface PeopleService {
  me(): Person | null
  get(id: Id): Person | null
  /** matches name, email and company, ignoring accents and case; whole matches come first */
  find(text: string, limit?: number): Person[]
}

interface Row { id: string; name: string; email: string | null; company_id: string | null; job_title: string | null; linkedin: string | null; about: string; is_me: number; company_name: string | null }
interface CompanyRow { id: string; name: string; domain: string | null; about: string }
interface Stats { id: string; notes: number; last: number | null }
type Page = { query?: string; sort?: 'recent' | 'name'; offset?: number; limit?: number }
type PersonPatch = { name?: string | undefined; email?: string | null | undefined; jobTitle?: string | null | undefined; linkedin?: string | null | undefined; about?: string | undefined; company?: string | null | undefined }
type CompanyPatch = { name?: string | undefined; domain?: string | null | undefined; about?: string | undefined }

export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
const collator = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true })
const PERSON = 'SELECT p.id, p.name, p.email, p.company_id, p.job_title, p.linkedin, p.about, p.is_me, c.name AS company_name FROM people p LEFT JOIN companies c ON c.id = p.company_id'
/** someone who only appears in trashed notes is in the trash with them; the local API has the same rule */
const PRESENT = `(p.is_me = 1 OR NOT EXISTS (SELECT 1 FROM note_people x WHERE x.person_id = p.id)
  OR EXISTS (SELECT 1 FROM note_people x JOIN notes y ON y.id = x.note_id WHERE x.person_id = p.id AND y.trashed_at IS NULL))`
const IN = (name: string) => `IN (SELECT value FROM json_each(:${name}))`

/** Sees and tidies the people and companies that attendance created. Merging is the one place it rewrites attendance. */
export class People implements PeopleService {
  /** `renamed` runs in the same step as a new name, a merge or a deletion, for texts that name these people */
  constructor(private db: Db, private changed: (noteIds: Id[]) => void, private renamed: (ids: Id[]) => void = () => {}) {}

  // ---- service
  me(): Person | null { const r = this.db.get<Row>(`${PERSON} WHERE p.is_me = 1`); return r ? toPerson(r) : null }
  get(id: Id): Person | null { const r = this.db.get<Row>(`${PERSON} WHERE p.id = :id`, { id }); return r ? toPerson(r) : null }
  find(text: string, limit = 10): Person[] {
    if (!fold(text)) return []
    return this.list({ query: text, limit }).items.map(({ companyName: _c, notes: _n, lastMeeting: _l, ...p }) => p)
  }

  // ---- people
  list(f: Page & { companyId?: Id | undefined; trashed?: boolean } = {}): { items: PersonItem[]; total: number } {
    const aliases = new Map<string, string>()
    for (const a of this.db.all<{ person_id: string; email: string }>('SELECT person_id, email FROM people_emails')) aliases.set(a.person_id, `${aliases.get(a.person_id) ?? ''} ${a.email}`)
    const where = [...(f.trashed ? [] : [PRESENT]), ...(f.companyId ? ['p.company_id = :companyId'] : [])].join(' AND ')
    const all = this.items(where, f.companyId ? { companyId: f.companyId } : {})
    const whole = fold(f.query ?? '')
    const words = whole.split(' ').filter(Boolean)
    const found = words.length ? all.filter((p) => { const hay = fold(`${p.name} ${p.email ?? ''}${aliases.get(p.id) ?? ''} ${p.companyName ?? ''}`); return words.every((w) => hay.includes(w)) }) : all
    const exact = (p: PersonItem) => (whole && (fold(p.name) === whole || p.email === whole) ? 1 : 0)
    found.sort((a, b) => exact(b) - exact(a) || (f.sort === 'name' ? 0 : (b.lastMeeting ?? -1) - (a.lastMeeting ?? -1)) || collator.compare(a.name, b.name) || a.id.localeCompare(b.id))
    const offset = f.offset ?? 0
    return { items: found.slice(offset, offset + (f.limit ?? 60)), total: found.length }
  }

  detail(id: Id): PersonDetail {
    const [item] = this.items('p.id = :id', { id })
    if (!item) throw new AppError('person_not_found', 'This person no longer exists.')
    return { ...item, otherEmails: this.db.all<{ email: string }>('SELECT email FROM people_emails WHERE person_id = :id ORDER BY email', { id }).map((r) => r.email) }
  }

  create(input: PersonPatch & { name: string }): PersonDetail {
    const id = newId()
    this.db.tx(() => {
      const email = input.email?.toLowerCase() || null
      if (email) this.freeEmail(email, id)
      const byDomain = email && !input.company ? this.companyByEmail(email) : null
      this.db.run('INSERT INTO people (id, name, email, company_id, job_title, linkedin, about, created_at) VALUES (:id, :name, :email, :company, :job, :linkedin, :about, :now)', {
        id, name: input.name, email, company: input.company ? this.companyNamed(input.company) : byDomain, job: input.jobTitle || null,
        linkedin: link(input.linkedin), about: input.about ?? '', now: Date.now(),
      })
    })
    this.changed([])
    return this.detail(id)
  }

  save(id: Id, patch: PersonPatch): PersonDetail {
    this.db.tx(() => {
      const now = this.row(id)
      const set: Record<string, string | null> = {}
      if (patch.name !== undefined) set.name = patch.name
      if (patch.email !== undefined) {
        const email = patch.email?.toLowerCase() || null
        if (email && email !== now.email?.toLowerCase()) {
          this.freeEmail(email, id)
          // choosing one of the other addresses as the main one swaps them, so both still mean this person
          if (this.db.run('DELETE FROM people_emails WHERE email = :email', { email }) && now.email) this.alias(now.email, id)
        }
        set.email = email
      }
      if (patch.jobTitle !== undefined) set.job_title = patch.jobTitle || null
      if (patch.linkedin !== undefined) set.linkedin = link(patch.linkedin)
      if (patch.about !== undefined) set.about = patch.about
      if (patch.company !== undefined) {
        const same = patch.company && now.company_name && fold(patch.company) === fold(now.company_name)
        if (!same) set.company_id = patch.company ? this.companyNamed(patch.company) : null
      }
      if (Object.keys(set).length) this.db.run(`UPDATE people SET ${Object.keys(set).map((c) => `${c} = :${c}`).join(', ')} WHERE id = :id`, { ...set, id })
      if (set.name !== undefined && set.name !== now.name) this.renamed([id])
    })
    this.changed(patch.name !== undefined || patch.email !== undefined ? this.notesOf([id]) : [])
    return this.detail(id)
  }

  delete(id: Id): void {
    this.row(id)
    const notes = this.notesOf([id])
    this.db.tx(() => {
      const gone = [id, ...this.db.all<{ id: string }>('SELECT id FROM people_merged WHERE person_id = :id', { id }).map((r) => r.id)]
      this.db.run('DELETE FROM people WHERE id = :id', { id })
      this.renamed(gone)
    })
    this.changed(notes)
  }

  setMe(id: Id, me = true): void {
    const notes = this.db.tx(() => {
      this.row(id)
      const before = this.db.all<{ id: string }>('SELECT id FROM people WHERE is_me = 1').map((r) => r.id)
      this.db.run(`DELETE FROM people_me${me ? '' : ' WHERE person_id = :id'}`, me ? {} : { id })
      if (me) this.db.run('UPDATE people SET is_me = 0 WHERE is_me = 1')
      this.db.run('UPDATE people SET is_me = :me WHERE id = :id', { id, me })
      if (me) this.db.run('INSERT INTO people_me (person_id) VALUES (:id)', { id })
      return this.notesOf([id, ...before])
    })
    this.changed(notes)
  }

  merge(keep: Id, remove: Id[]): PersonDetail {
    const gone = [...new Set(remove)]
    if (gone.includes(keep)) throw new AppError('merge_self', 'A record cannot be merged with itself.')
    const notes = this.db.tx(() => {
      const kept = this.row(keep)
      const others = gone.map((id) => this.row(id))
      const ids = JSON.stringify(gone)
      const touched = this.notesOf([keep, ...gone])
      this.db.run(`INSERT OR IGNORE INTO note_people (note_id, person_id, role) SELECT note_id, :keep, role FROM note_people WHERE person_id ${IN('ids')}`, { keep, ids })
      this.db.run(`UPDATE tasks SET owner_id = :keep WHERE owner_id ${IN('ids')}`, { keep, ids })
      // through the notes, so the index on segments is used
      this.db.run(`UPDATE segments SET speaker_id = :keep WHERE note_id ${IN('notes')} AND speaker_id ${IN('ids')}`, { keep, ids, notes: JSON.stringify(touched) })
      this.moveChats('personId', keep, ids)
      this.db.run(`UPDATE people_emails SET person_id = :keep WHERE person_id ${IN('ids')}`, { keep, ids })
      this.db.run(`UPDATE people_me SET person_id = :keep WHERE person_id ${IN('ids')}`, { keep, ids })
      this.db.run(`UPDATE people_merged SET person_id = :keep WHERE person_id ${IN('ids')}`, { keep, ids })
      this.db.run('INSERT OR REPLACE INTO people_merged (id, person_id) SELECT value, :keep FROM json_each(:ids)', { keep, ids })
      this.db.run(`INSERT OR IGNORE INTO people_distinct (a, b) SELECT min(:keep, other), max(:keep, other) FROM (
        SELECT CASE WHEN a ${IN('ids')} THEN b ELSE a END AS other FROM people_distinct WHERE a ${IN('ids')} OR b ${IN('ids')})
        WHERE other <> :keep AND other NOT ${IN('ids')}`, { keep, ids })

      const next = { ...kept }
      for (const o of others) {
        if (unnamed(next) && !unnamed(o)) next.name = o.name
        next.email ||= o.email
        next.company_id ||= o.company_id
        next.job_title ||= o.job_title
        next.linkedin ||= o.linkedin
        next.is_me ||= o.is_me
      }
      next.about = joined([kept, ...others])
      // the removed rows go first: an email is unique and only one row can be "me"
      this.db.run(`DELETE FROM people WHERE id ${IN('ids')}`, { ids })
      for (const o of others) if (o.email && o.email.toLowerCase() !== next.email?.toLowerCase()) this.alias(o.email, keep)
      this.db.run('UPDATE people SET name = :name, email = :email, company_id = :company_id, job_title = :job_title, linkedin = :linkedin, about = :about, is_me = :is_me WHERE id = :id',
        { id: keep, name: next.name, email: next.email, company_id: next.company_id, job_title: next.job_title, linkedin: next.linkedin, about: next.about, is_me: next.is_me })
      this.renamed([keep, ...gone])
      return touched
    })
    this.changed(notes)
    return this.detail(keep)
  }

  duplicates(): PersonItem[][] {
    const byName = new Map<string, PersonItem[]>()
    for (const p of this.items(PRESENT)) {
      const key = fold(p.name)
      if (!key || key.includes('@')) continue
      const same = byName.get(key)
      if (same) same.push(p); else byName.set(key, [p])
    }
    const distinct = new Set(this.db.all<{ a: string; b: string }>('SELECT a, b FROM people_distinct').map((r) => `${r.a} ${r.b}`))
    const apart = (x: Id, y: Id) => distinct.has(x < y ? `${x} ${y}` : `${y} ${x}`)
    const out: PersonItem[][] = []
    for (const same of byName.values()) {
      if (same.length < 2) continue
      // the best record first: it is the one offered to keep
      same.sort((a, b) => Number(b.isMe) - Number(a.isMe) || b.notes - a.notes || Number(!!b.email) - Number(!!a.email) || a.id.localeCompare(b.id))
      const groups: PersonItem[][] = []
      for (const p of same) {
        const group = groups.find((g) => g.every((o) => !apart(o.id, p.id)))
        if (group) group.push(p); else groups.push([p])
      }
      out.push(...groups.filter((g) => g.length > 1))
    }
    return out.sort((a, b) => collator.compare(a[0]!.name, b[0]!.name))
  }

  keepSeparate(ids: Id[]): void {
    const unique = [...new Set(ids)].sort()
    this.db.tx(() => {
      for (const id of unique) this.row(id)
      for (const [i, a] of unique.entries()) for (const b of unique.slice(i + 1)) this.db.run('INSERT OR IGNORE INTO people_distinct (a, b) VALUES (:a, :b)', { a, b })
    })
    this.changed([])
  }

  // ---- companies
  companies(f: Page = {}): { items: CompanyItem[]; total: number } {
    const words = fold(f.query ?? '').split(' ').filter(Boolean)
    const found = this.companyItems().filter((c) => { const hay = fold(`${c.name} ${c.domain ?? ''}`); return words.every((w) => hay.includes(w)) })
    found.sort((a, b) => (f.sort === 'name' ? 0 : (b.lastMeeting ?? -1) - (a.lastMeeting ?? -1)) || collator.compare(a.name, b.name) || a.id.localeCompare(b.id))
    const offset = f.offset ?? 0
    return { items: found.slice(offset, offset + (f.limit ?? 60)), total: found.length }
  }

  company(id: Id): CompanyItem {
    const [item] = this.companyItems(id)
    if (!item) throw new AppError('company_not_found', 'This company no longer exists.')
    return item
  }

  createCompany(input: CompanyPatch & { name: string }): CompanyItem {
    const id = newId()
    this.db.tx(() => {
      const domain = host(input.domain)
      if (domain) this.freeDomain(domain, id)
      this.db.run('INSERT INTO companies (id, name, domain, about, created_at) VALUES (:id, :name, :domain, :about, :now)', { id, name: input.name, domain, about: input.about ?? '', now: Date.now() })
    })
    this.changed([])
    return this.company(id)
  }

  saveCompany(id: Id, patch: CompanyPatch): CompanyItem {
    this.db.tx(() => {
      const now = this.companyRow(id)
      const set: Record<string, string | null> = {}
      if (patch.name !== undefined) set.name = patch.name
      if (patch.about !== undefined) set.about = patch.about
      if (patch.domain !== undefined) {
        const domain = host(patch.domain)
        if (domain && domain !== now.domain) {
          this.freeDomain(domain, id)
          if (this.db.run('DELETE FROM people_domains WHERE domain = :domain', { domain }) && now.domain) this.domainAlias(now.domain, id)
        }
        set.domain = domain
      }
      if (Object.keys(set).length) this.db.run(`UPDATE companies SET ${Object.keys(set).map((c) => `${c} = :${c}`).join(', ')} WHERE id = :id`, { ...set, id })
    })
    this.changed([])
    return this.company(id)
  }

  /** The people stay, without a company. */
  deleteCompany(id: Id): void {
    this.companyRow(id)
    this.db.run('DELETE FROM companies WHERE id = :id', { id })
    this.changed([])
  }

  mergeCompanies(keep: Id, remove: Id[]): CompanyItem {
    const gone = [...new Set(remove)]
    if (gone.includes(keep)) throw new AppError('merge_self', 'A record cannot be merged with itself.')
    this.db.tx(() => {
      const next = { ...this.companyRow(keep) }
      const others = gone.map((id) => this.companyRow(id))
      const ids = JSON.stringify(gone)
      this.db.run(`UPDATE people SET company_id = :keep WHERE company_id ${IN('ids')}`, { keep, ids })
      this.moveChats('companyId', keep, ids)
      this.db.run(`UPDATE people_domains SET company_id = :keep WHERE company_id ${IN('ids')}`, { keep, ids })
      for (const o of others) next.domain ||= o.domain
      next.about = joined([next, ...others])
      this.db.run(`DELETE FROM companies WHERE id ${IN('ids')}`, { ids })
      for (const o of others) if (o.domain && o.domain !== next.domain) this.domainAlias(o.domain, keep)
      this.db.run('UPDATE companies SET domain = :domain, about = :about WHERE id = :id', { id: keep, domain: next.domain, about: next.about })
    })
    this.changed([])
    return this.company(keep)
  }

  // ---- internals
  /** One query for the rows and one for the counts, however many there are. */
  private items(where?: string, params: Record<string, string> = {}): PersonItem[] {
    const rows = this.db.all<Row>(`${PERSON}${where ? ` WHERE ${where}` : ''}`, params)
    const stats = this.stats(`SELECT np.person_id AS id, COUNT(*) AS notes, MAX(COALESCE(n.started_at, n.created_at)) AS last FROM note_people np JOIN notes n ON n.id = np.note_id
      WHERE n.trashed_at IS NULL${where ? ` AND np.person_id IN (SELECT p.id FROM people p WHERE ${where})` : ''} GROUP BY np.person_id`, params)
    return rows.map((r) => ({ ...toPerson(r), companyName: r.company_name, notes: stats.get(r.id)?.notes ?? 0, lastMeeting: stats.get(r.id)?.last ?? null }))
  }

  private companyItems(id?: Id): CompanyItem[] {
    const params: Record<string, string> = id ? { id } : {}
    const rows = this.db.all<CompanyRow>(`SELECT id, name, domain, about FROM companies${id ? ' WHERE id = :id' : ''}`, params)
    const stats = this.stats(`SELECT p.company_id AS id, COUNT(DISTINCT np.note_id) AS notes, MAX(COALESCE(n.started_at, n.created_at)) AS last
      FROM people p JOIN note_people np ON np.person_id = p.id JOIN notes n ON n.id = np.note_id
      WHERE n.trashed_at IS NULL AND p.company_id ${id ? '= :id' : 'IS NOT NULL'} GROUP BY p.company_id`, params)
    const sizes = new Map(this.db.all<{ id: string; n: number }>(`SELECT p.company_id AS id, COUNT(*) AS n FROM people p WHERE p.company_id ${id ? '= :id' : 'IS NOT NULL'} AND ${PRESENT} GROUP BY p.company_id`, params).map((r) => [r.id, r.n]))
    return rows.map((r) => ({ ...r, people: sizes.get(r.id) ?? 0, notes: stats.get(r.id)?.notes ?? 0, lastMeeting: stats.get(r.id)?.last ?? null }))
  }

  private stats(sql: string, params: Record<string, string>): Map<string, Stats> { return new Map(this.db.all<Stats>(sql, params).map((s) => [s.id, s])) }
  private notesOf(ids: Id[]): Id[] {
    return this.db.all<{ note_id: string }>(`SELECT DISTINCT note_id FROM note_people WHERE person_id ${IN('ids')}`, { ids: JSON.stringify(ids) }).map((r) => r.note_id)
  }
  private row(id: Id): Row {
    const row = this.db.get<Row>(`${PERSON} WHERE p.id = :id`, { id })
    if (!row) throw new AppError('person_not_found', 'This person no longer exists.')
    return row
  }
  private companyRow(id: Id): CompanyRow {
    const row = this.db.get<CompanyRow>('SELECT id, name, domain, about FROM companies WHERE id = :id', { id })
    if (!row) throw new AppError('company_not_found', 'This company no longer exists.')
    return row
  }
  /** Chats about a merged record go on about the one that stays. */
  private moveChats(field: 'personId' | 'companyId', keep: Id, ids: string): void {
    this.db.run(`UPDATE chat_threads SET scope = json_set(scope, '$.${field}', :keep) WHERE json_valid(scope) AND json_extract(scope, '$.${field}') ${IN('ids')}`, { keep, ids })
  }
  private freeEmail(email: string, id: Id): void {
    const other = this.db.get<{ present: number }>(`SELECT ${PRESENT} AS present FROM people p WHERE p.id <> :id AND (p.email = :email OR p.id = (SELECT person_id FROM people_emails WHERE email = :email))`, { email, id })
    if (!other) return
    // the lists do not show that person, so the message has to say where they are
    throw other.present ? new AppError('email_taken', 'Another person already uses this email.') : new AppError('email_in_trash', 'Someone who is only in notes in the trash uses this email.')
  }
  private freeDomain(domain: string, id: Id): void {
    if (this.db.get('SELECT 1 FROM companies WHERE domain = :domain AND id <> :id UNION ALL SELECT 1 FROM people_domains WHERE domain = :domain AND company_id <> :id', { domain, id }))
      throw new AppError('domain_taken', 'Another company already uses this domain.')
  }
  private alias(email: string, id: Id): void { this.db.run('INSERT OR REPLACE INTO people_emails (email, person_id) VALUES (:email, :id)', { email: email.toLowerCase(), id }) }
  private domainAlias(domain: string, id: Id): void { this.db.run('INSERT OR REPLACE INTO people_domains (domain, company_id) VALUES (:domain, :id)', { domain, id }) }
  private companyByEmail(email: string): Id | null {
    const domain = companyDomain(email)
    if (!domain) return null
    // a company may have been given the whole address, mail server included
    for (const d of new Set([email.split('@')[1]!, domain])) {
      const found = this.db.get<{ id: string }>('SELECT id FROM companies WHERE domain = :d UNION ALL SELECT company_id FROM people_domains WHERE domain = :d', { d })
      if (found) return found.id
    }
    return null
  }
  private companyNamed(name: string): Id {
    const found = this.db.all<{ id: string; name: string }>('SELECT id, name FROM companies ORDER BY created_at').find((c) => fold(c.name) === fold(name))
    if (found) return found.id
    const id = newId()
    this.db.run('INSERT INTO companies (id, name, created_at) VALUES (:id, :name, :now)', { id, name, now: Date.now() })
    return id
  }
}

const toPerson = (r: Row): Person => ({ id: r.id, name: r.name, email: r.email, isMe: !!r.is_me, companyId: r.company_id, jobTitle: r.job_title, linkedin: r.linkedin, about: r.about })
/** Everything written in each record, the kept one first; the same text is not repeated. */
function joined(records: { about: string }[]): string {
  const texts: string[] = []
  for (const { about } of records) if (about.trim() && !texts.some((t) => t.trim() === about.trim())) texts.push(about)
  return texts.join('\n\n')
}
/** attendance names someone after their email when the calendar gives no name */
const unnamed = (r: Row): boolean => !r.name || r.name.toLowerCase() === r.email?.toLowerCase()
function link(value: string | null | undefined): string | null {
  if (!value) return null
  const url = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`
  if (!/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(url)) throw new AppError('person_bad_link', 'This address is not valid.')
  return url
}
function host(value: string | null | undefined): string | null {
  if (!value) return null
  const domain = value.toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').replace(/[/?#].*$/, '').replace(/^www\./, '')
  if (!/^[^\s.]+(\.[^\s.]+)+$/.test(domain)) throw new AppError('company_bad_domain', 'This address is not valid.')
  return domain
}
