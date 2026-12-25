import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

/**
 * Whoever reads transcript lines leaves out what was redacted and what only repeats the other side, or has a reason here not to.
 * Each entry is a piece of the one statement it is about.
 */
const REASONS: [file: string, piece: string, reason: string][] = [
  ['modules/api/routes.ts', 'text, final, redacted FROM segments', 'answers redacted lines without their text'],
  ['modules/chat/sources.ts', 'SELECT 1 FROM segments WHERE note_id', 'only looks whether a note has any line left'],
  ['modules/enhance/rules.ts', 'count(DISTINCT voice)', 'only counts who was heard; someone whose words were redacted was there as well'],
  ['material.ts', 'WHERE redacted = 1', 'looks for the redacted ones, to drop what was written from them'],
  ['material.ts', 's.redacted = 0', 'only looks whether lines are still there and not redacted, for what was written from them'],
  ['modules/documents/service.ts', 'max(end_ms)', 'where the merged conversation ends, counting every line'],
  ['modules/documents/service.ts', 'SELECT id FROM segments', 'duplicate and merge copy every line'],
  ['modules/documents/service.ts', 'INSERT INTO segments', 'the copies keep their marks'],
  ['modules/library/service.ts', 'WHERE rowid IN', 'the lines were just chosen by a statement that leaves them out'],
  ['modules/privacy/redact.ts', 'hidden OR redacted AS hidden', 'personal data leaves every stored line; hidden and redacted ones are counted and not shown'],
  ['modules/privacy/retention.ts', 'COUNT(*) AS count', 'counts what is deleted for its age, which is every line'],
  ['modules/recording/again.ts', 'CREATE TRIGGER removed_speech_repeated', 'looks for the times of redacted lines, not their words, so that they are not read again'],
  ['modules/recording/index.ts', 'r.segments(noteId)', 'the transcript itself, where hidden lines are shown on demand'],
  ['modules/widget/widget.ts', 'segments(noteId)', '`readable` leaves both out before the panel gets them'],
  ['modules/transfer/backup.ts', '${shown}', 'an older backup has no hidden lines, so the filter is added when it can be'],
  ['modules/transfer/import.ts', 'SELECT 1 FROM segments', 'whether the note has any line at all, so two transcripts are never mixed'],
  ['modules/transfer/export.ts', 'text, redacted, hidden FROM segments', 'the data has every line with its marks; what a person reads comes from `spokenLines` in documents'],
]
/** The lines' own store: it hands them out with their marks. */
const STORE = 'modules/recording/store.ts'

it('every reader of transcript lines leaves out redacted and hidden ones, or says why not', () => {
  const root = join(import.meta.dirname, '../src/main'), found: { file: string; text: string }[] = []
  for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
    const file = name.replaceAll('\\', '/')
    if (file === STORE) continue
    const source = ts.createSourceFile(file, readFileSync(join(root, name), 'utf8'), ts.ScriptTarget.Latest)
    const visit = (n: ts.Node): void => {
      // removing lines is not reading them
      const sql = (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) && /(?<!DELETE )\b(FROM|JOIN)\s+(\w+\.)?segments\b/i.test(n.getText(source))
      const call = ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'segments'
      if (sql || call) found.push({ file, text: n.getText(source) })
      else ts.forEachChild(n, visit)
    }
    visit(source)
  }
  const excused = (f: { file: string; text: string }) => REASONS.filter(([file, piece]) => f.file === file && f.text.includes(piece))
  expect(found.filter((f) => !(/\bredacted = 0\b/.test(f.text) && /\bhidden = 0\b/.test(f.text)) && !excused(f).length)).toEqual([])
  // a reason whose statement is gone would excuse the next one
  expect(REASONS.filter(([file, piece]) => found.filter((f) => f.file === file && f.text.includes(piece)).length !== 1)).toEqual([])
  expect(found.length).toBeGreaterThan(REASONS.length)
})
