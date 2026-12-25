import { AppError } from '@shared/contract'
import { fillIn, runsAlone } from '@shared/recipes'
import type { Id, Recipe } from '@shared/types'
import { fromJson } from '../../core/db'
import type { Ctx } from '../../core/module'
import { halfHeard, locked } from '../../lock'
import { worthReading } from '../../material'
import type { Chats } from './chats'
import type { Recipes } from './recipes'

type Told = { noteId: Id; threadId: Id | null; name: string; error: string | null }

/** The recipes of one meeting, one at a time. */
interface Turn { recipeId: Id | null; threadId: Id | null; /** how many could not be asked */ failed: number; /** the person was told that no AI service is connected */ unset: boolean }

/** Runs the recipes the person chose when a meeting ends, one after the other and once per note. Each answer is a conversation beside the note. */
export class AfterMeeting {
  private running = new Map<Id, Turn>()
  /** meetings that ended and whose last words are still coming */
  private owed = new Set<Id>()
  private closing = false
  constructor(private ctx: Ctx, private recipes: Recipes, private chats: Chats, private tell: (t: Told) => void) {}

  ended(noteId: Id): void {
    if (!this.chosen().length) return
    this.owed.add(noteId)
    this.ctx.db.run('INSERT OR IGNORE INTO recipe_runs (note_id) VALUES (:noteId)', { noteId })
  }
  /** Every word is written down. A meeting that ends because the app closes waits for the next start. */
  settled(noteId: Id, reason: string): void { this.owed.delete(noteId); if (reason !== 'quit') void this.run(noteId) }
  /** Run after a restore: what a backup says was waiting is not sent now. */
  drop(): void { this.ctx.db.run('DELETE FROM recipe_runs WHERE done = 0') }
  /** Run at start and when the app is unlocked. */
  resume(): void { for (const r of this.ctx.db.all<{ note_id: string }>('SELECT note_id FROM recipe_runs WHERE done = 0')) void this.run(r.note_id) }
  /** The meeting goes on: what was being answered about its first part is not the answer. */
  async again(noteId: Id): Promise<void> { await this.takeBack(noteId) }
  async stop(noteId: Id): Promise<void> { const threadId = this.running.get(noteId)?.threadId; if (threadId) await this.chats.stop(threadId) }

  /** The app is closing: what was half answered is asked again next time. */
  async leave(): Promise<void> {
    this.closing = true
    for (const noteId of [...this.running.keys()]) await this.takeBack(noteId)
  }
  /** Turns off those that are gone or can no longer run alone, so that none comes back on by itself. */
  tidy(): void {
    const kept = this.chosen().map((r) => r.id)
    if (kept.length !== this.ctx.settings.get<Id[]>('recipes.after').length) this.ctx.settings.set('recipes.after', kept)
  }

  private async run(noteId: Id): Promise<void> {
    if (this.running.has(noteId)) return
    const turn: Turn = { recipeId: null, threadId: null, failed: 0, unset: false }
    this.running.set(noteId, turn)
    try { while (this.running.get(noteId) === turn && await this.next(noteId, turn)); }
    finally { if (this.running.get(noteId) === turn) this.running.delete(noteId) }
  }
  /** One recipe, the first that had no turn yet; false when there is nothing more to do now. What allows it is looked at again each time. */
  private async next(noteId: Id, turn: Turn): Promise<boolean> {
    const { db } = this.ctx
    turn.recipeId = turn.threadId = null
    if (this.closing || !db.writable || locked(this.ctx) || this.owed.has(noteId) || halfHeard(this.ctx, noteId)) return false
    const ran = this.ran(noteId)
    if (!ran) return false
    const note = this.ctx.use('notes').get(noteId)
    // taken up again meanwhile: its end is still to come
    if (note.status === 'recording' || note.status === 'paused') return false
    const left = this.chosen().filter((r) => !ran.includes(r.id)), recipe = left[0]
    if (!recipe || note.trashedAt || !worthReading(db, note)) { this.finish(noteId, ran.length > 0); return false }
    // written down before it is asked, so that no recipe is asked twice, whatever happens in between
    db.run('UPDATE recipe_runs SET ran = :ran, done = :done WHERE note_id = :noteId', { noteId, ran: JSON.stringify([...ran, recipe.id]), done: left.length === 1 })
    turn.recipeId = recipe.id
    const told: Told = { noteId, threadId: null, name: recipe.name, error: null }
    try {
      const { threadId } = this.chats.send({ scope: { kind: 'note', noteId }, text: fillIn(recipe.prompt), shown: recipe.name, model: recipe.model || undefined, files: [], alone: true })
      turn.threadId = threadId
      const last = await this.chats.finished(threadId)
      if (this.running.get(noteId) !== turn) return false
      if (last?.meta.state !== 'stopped') this.tell({ ...told, threadId, error: typeof last?.meta.error === 'string' ? last.meta.error : null })
    } catch (e) {
      if (!(e instanceof AppError)) this.ctx.log.error('the recipe after a meeting failed', e)
      // without an AI service none of them can run, and one message says it for all
      const unset = !this.ctx.use('ai').ready()
      if (!unset || !turn.unset) this.tell({ ...told, error: e instanceof AppError ? e.code : 'internal' })
      turn.unset ||= unset
      // nothing was asked by any of them, so the note may have its turn later
      if (++turn.failed === ran.length + 1 && left.length === 1) this.finish(noteId, false)
    }
    return left.length > 1
  }
  /** Gives up what is being answered, which has its turn again later; the answers that are ready stay. */
  private async takeBack(noteId: Id): Promise<void> {
    const turn = this.running.get(noteId)
    if (!turn?.threadId) return
    this.running.delete(noteId)
    const ran = this.ctx.db.get<{ ran: string }>('SELECT ran FROM recipe_runs WHERE note_id = :noteId', { noteId })
    if (ran) this.ctx.db.run('UPDATE recipe_runs SET done = 0, ran = :ran WHERE note_id = :noteId', { noteId, ran: JSON.stringify(fromJson<Id[]>(ran.ran, []).filter((id) => id !== turn.recipeId)) })
    await this.chats.remove(turn.threadId)
  }
  /** The recipes that had their turn, or null when this note waits for none. */
  private ran(noteId: Id): Id[] | null {
    const row = this.ctx.db.get<{ done: number; ran: string }>('SELECT done, ran FROM recipe_runs WHERE note_id = :noteId', { noteId })
    return row?.done === 0 ? fromJson<Id[]>(row.ran, []) : null
  }
  private chosen(): Recipe[] { return this.ctx.settings.get<Id[]>('recipes.after').flatMap((id) => { const r = this.recipes.get(id); return r && runsAlone(r) ? [r] : [] }) }
  /** Done with this note for good, or as if it had never waited. */
  private finish(noteId: Id, forGood: boolean): void {
    this.ctx.db.run(forGood ? 'UPDATE recipe_runs SET done = 1 WHERE note_id = :noteId' : 'DELETE FROM recipe_runs WHERE note_id = :noteId', { noteId })
  }
}
