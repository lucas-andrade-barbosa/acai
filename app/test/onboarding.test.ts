import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notesContract } from '@shared/contracts/notes'
import { onboardingContract } from '@shared/contracts/onboarding'
import app from '@main/modules/app'
import notes from '@main/modules/notes'
import onboarding from '@main/modules/onboarding'
import { setSystemLocale } from '@main/language'
import { isSample } from '@main/modules/notes/sample'
import { testHost } from './helpers'

let t: ReturnType<typeof testHost>
const api = () => t.client(onboardingContract)

describe('introduction', () => {
  beforeEach(() => vi.stubEnv('ACAI_ONBOARDING', ''))
  afterEach(async () => { vi.unstubAllEnvs(); await t.dispose() })

  it('shows on a first run until it is finished, and again when asked', async () => {
    t = testHost([notes, onboarding], { fake: false })
    expect(await api().state()).toEqual({ show: true })
    await api().finish()
    expect(await api().state()).toEqual({ show: false })
    await api().restart()
    expect(await api().state()).toEqual({ show: true })
  })

  it('stays away from someone who already has notes, and from demo runs that did not ask', async () => {
    t = testHost([notes, onboarding], { fake: false })
    await t.client(notesContract).create({ title: 'mine' })
    expect(await api().state()).toEqual({ show: false })
    await t.dispose()
    t = testHost([notes, onboarding])
    expect(await api().state()).toEqual({ show: false })
  })

  it('decides once who is new: notes made or deleted later change nothing', async () => {
    t = testHost([notes, onboarding], { fake: false })
    await t.client(notesContract).create({ title: 'mine' })
    expect(await api().state()).toEqual({ show: false })
    t.host.db.run('DELETE FROM notes')
    expect(await api().state()).toEqual({ show: false })
    await t.dispose()
    // someone new who makes a note from the tray halfway still gets to the end
    t = testHost([notes, onboarding], { fake: false })
    expect(await api().state()).toEqual({ show: true })
    await t.client(notesContract).create({ title: 'mine' })
    expect(await api().state()).toEqual({ show: true })
  })

  it('makes one sample note with a transcript and hands back the same one', async () => {
    t = testHost([app, notes, onboarding], { fake: false })
    const { noteId } = await api().sample()
    expect(await api().sample()).toEqual({ noteId })
    expect(t.host.db.get('SELECT count(*) AS n FROM segments WHERE note_id = :noteId', { noteId })).toEqual({ n: 4 })
    // the sample does not count as a note of the person's own
    expect(await api().state()).toEqual({ show: true })
  })

  it('writes the sample in the language the app runs in, and marks it as one', async () => {
    for (const [system, title] of [['pt-BR', 'Exemplo: lançamento do site novo'], ['en-US', 'Sample: launching the new website']] as const) {
      setSystemLocale(system)
      t = testHost([app, notes, onboarding], { fake: false })
      const { noteId } = await api().sample()
      const note = await t.client(notesContract).get({ id: noteId })
      expect(note.title).toBe(title)
      expect(isSample(note)).toBe(true)
      expect([...t.host.ctx('test').use('notes').samples()]).toEqual([noteId])
      if (system === 'pt-BR') await t.dispose()
    }
  })
})
