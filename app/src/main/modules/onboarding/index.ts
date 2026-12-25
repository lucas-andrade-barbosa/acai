import { z } from 'zod'
import { notesContract } from '@shared/contracts/notes'
import { onboardingContract } from '@shared/contracts/onboarding'
import { newId } from '../../core/db'
import { appLanguage } from '../../language'
import { defineModule } from '../../core/module'
import { SAMPLE, sampleSql } from '../notes/sample'
import { sample } from './sample'

export default defineModule({
  id: 'onboarding',
  settings: {
    'onboarding.done': z.boolean().default(false),
    'onboarding.step': z.number().int().min(0).max(10).default(0),
    /** it has been on the screen once: notes made meanwhile do not make the person an old user */
    'onboarding.started': z.boolean().default(false),
  },
  setup(ctx) {
    // demo and test runs open straight into the app unless they ask for the introduction
    const wanted = !ctx.fake || process.env.ACAI_ONBOARDING === '1'
    const show = (): boolean => {
      if (!wanted || ctx.settings.get('onboarding.done')) return false
      if (ctx.settings.get('onboarding.started')) return true
      // someone who already has notes is not new here; decided once, so emptying the library later brings nothing back
      const known = !!ctx.db.get("SELECT 1 FROM notes WHERE source != 'demo' LIMIT 1")
      ctx.settings.set(known ? 'onboarding.done' : 'onboarding.started', true)
      return !known
    }
    ctx.handle(onboardingContract, {
      state: () => ({ show: show() }),
      finish: () => { ctx.settings.set('onboarding.done', true); ctx.broadcast(onboardingContract, 'changed', { show: false }) },
      restart: () => { ctx.settings.set('onboarding.step', 0); ctx.settings.set('onboarding.started', true); ctx.settings.set('onboarding.done', false); ctx.broadcast(onboardingContract, 'changed', { show: true }) },
      sample: () => {
        const kept = ctx.db.get<{ id: string }>(`SELECT n.id FROM notes n WHERE n.trashed_at IS NULL AND ${sampleSql()}`)
        if (kept) return { noteId: kept.id }
        const text = sample(appLanguage(ctx.settings))
        const notes = ctx.use('notes')
        const { id } = notes.create({ title: text.title, ...SAMPLE })
        notes.update(id, { userDoc: text.mine, aiDoc: text.ai, status: 'ready' })
        ctx.db.tx(() => text.lines.forEach(([source, line], i) => ctx.db.run(
          'INSERT INTO segments (id, note_id, source, start_ms, end_ms, text) VALUES (:id, :noteId, :source, :start, :end, :text)',
          { id: newId(), noteId: id, source, start: i * 7000, end: i * 7000 + 6000, text: line })))
        ctx.broadcast(notesContract, 'changed', { ids: [id] })
        return { noteId: id }
      },
    })
  },
})
