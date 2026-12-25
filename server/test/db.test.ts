import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Db } from '../src/db.ts'

let dir: string, db: Db
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'acai-db-'))
  db = new Db(join(dir, 'test.sqlite'), [])
  db['raw'].exec(`CREATE TABLE parents (id TEXT PRIMARY KEY);
    CREATE TABLE children (parent_id TEXT NOT NULL REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TABLE things (text TEXT);
    CREATE TRIGGER stuck BEFORE INSERT ON things WHEN NEW.text = 'stuck' BEGIN SELECT RAISE(ROLLBACK, 'stuck'); END`)
})
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
const add = (text: string) => db.run('INSERT INTO things (text) VALUES (:text)', { text })
const kept = () => db.all<{ text: string }>('SELECT text FROM things').map((r) => r.text)
const orphan = () => db.run("INSERT INTO children (parent_id) VALUES ('nobody')")
/** the next transaction works and is kept or undone as a whole */
const works = () => {
  expect(() => db.tx(() => { add('undone'); throw new Error('no') })).toThrow('no')
  db.tx(() => { add('next'); db.tx(() => add('inner')) })
  expect(kept()).toEqual(['next', 'inner'])
}

describe('a transaction that cannot be committed', () => {
  it('keeps nothing and leaves the database usable', () => {
    expect(() => db.tx(() => { add('lost'); orphan() })).toThrow('FOREIGN KEY')
    expect(kept()).toEqual([])
    works()
  })

  it('does so too when the work was nested', () => {
    expect(() => db.tx(() => { add('lost'); db.tx(() => orphan()) })).toThrow('FOREIGN KEY')
    expect(kept()).toEqual([])
    works()
  })

  it('says why when SQLite has already undone it', () => {
    expect(() => db.tx(() => { add('lost'); db.tx(() => add('stuck')) })).toThrow('stuck')
    expect(kept()).toEqual([])
    works()
  })

  it('takes no more writes after that, even when the failure was caught', () => {
    expect(() => db.tx(() => {
      try { db.tx(() => add('stuck')) } catch { /* as if it could go on */ }
      expect(() => add('alone')).toThrow('already undone')
      expect(() => db.tx(() => add('alone'))).toThrow('already undone')
    })).toThrow('already undone')
    expect(kept()).toEqual([])
    works()
  })

  it('takes no writes that answer with rows either', () => {
    add('old')
    expect(() => db.tx(() => {
      try { add('stuck') } catch { /* as if it could go on */ }
      expect(() => db.all("INSERT INTO things (text) VALUES ('alone') RETURNING text")).toThrow('already undone')
      expect(() => db.get('DELETE FROM things RETURNING text')).toThrow('already undone')
    })).toThrow('already undone')
    expect(kept()).toEqual(['old'])
  })

  it('keeps the code of a full disk', () => {
    const { page_count } = db.get<{ page_count: number }>('PRAGMA page_count')!
    db['raw'].exec(`PRAGMA max_page_count = ${page_count}`)
    expect(() => db.tx(() => add('x'.repeat(100_000)))).toThrow(expect.objectContaining({ errcode: 13 }))
    db['raw'].exec('PRAGMA max_page_count = 1000000')
    expect(kept()).toEqual([])
    works()
  })
})
