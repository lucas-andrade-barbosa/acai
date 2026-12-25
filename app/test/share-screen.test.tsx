/** What the share dialog says about a link, and what its one click for a withdrawn summary asks for. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shareLabel, type LinkQuestions, type NoteShare, type Visibility } from '@shared/contracts/share'

const calls = vi.hoisted(() => {
  const calls: { channel: string; input: unknown }[] = []
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener: () => {}, matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    acai: { invoke: async (channel: string, input: unknown) => { calls.push({ channel, input }); return { ok: true, value: { confirmed: true } } }, on: () => () => {} },
  }
  return calls
})
const { chosen, onChip, Published, replace, send } = await import('../src/renderer/src/modules/share/dialog')
const { Questions, QuestionsForm } = await import('../src/renderer/src/modules/share/questions')
const { addStrings, t } = await import('../src/renderer/src/core/i18n')
const { strings } = await import('../src/renderer/src/modules/share/strings')
addStrings(strings)
beforeEach(() => { calls.length = 0 })

const access = { visibility: 'public' as Visibility, transcript: false, expiresAt: null, people: [] as string[] }
const link = (more: Partial<NoteShare> = {}): NoteShare => ({
  ...access, wanted: access, noteId: 'n', id: 'i', account: 'ana@example.com', server: 'https://a', workspaceId: 'w', url: 'https://a/s/x', source: 'ai', parts: ['ai'], confirmed: true,
  pendingRemoval: false, stale: false, held: false, older: false, byProgram: false, signedOut: false, elsewhere: false, replaced: false, differs: [], transcriptOff: null, linesRemoved: false, cleanedAgain: false, serverBack: false, others: [], open: 'public', ...more,
})
const shown = (s: NoteShare) => renderToStaticMarkup(<Published current={s} />)

describe('the share dialog', () => {
  it('says plainly that a withdrawn summary is still read by others, and offers to replace it', async () => {
    const held = link({ held: true, wanted: { ...access, expiresAt: 5, transcript: true } })
    expect(shown(held)).toContain(t('share.held'))
    expect(shown(held)).toContain(t('share.held.replace'))
    expect(shown(link())).not.toContain(t('share.held.replace'))
    expect(calls).toEqual([])
    await replace(held)
    // the person's own notes, and nothing else about the link
    expect(calls).toEqual([{ channel: 'share.save', input: { noteId: 'n', workspaceId: 'w', visibility: 'public', transcript: true, people: [], source: 'mine', text: true, expiresInDays: 'keep' } }])
  })

  it('shows as chosen what the link carries once it changes, whatever was picked before', () => {
    // opened with the summary, which was then replaced by the person's own notes
    expect([chosen(null, 'ai', false), chosen(null, 'mine', false)]).toEqual(['ai', 'mine'])
    expect(chosen({ source: 'ai', over: 'ai' }, 'mine', false)).toBe('mine')
    // picked and not saved yet
    expect(chosen({ source: 'mine', over: 'ai' }, 'ai', true)).toBe('mine')
    expect([chosen(null, null, true), chosen(null, null, false), chosen({ source: 'mine', over: null }, null, true)]).toEqual(['ai', 'mine', 'mine'])
  })

  it('says that the page shows newer text after a restore, and sends the text from here only when asked', async () => {
    const older = link({ older: true })
    expect(shown(older)).toContain(t('share.older'))
    expect(shown(link({ older: true, confirmed: false }))).toContain(t('share.older.waiting'))
    // changed from another computer: no backup is spoken of, and the text here can still be sent
    const elsewhere = shown(link({ older: true, elsewhere: true }))
    expect(elsewhere).toContain(t('share.elsewhere'))
    expect(elsewhere).toContain(t('share.older.send'))
    expect(elsewhere).not.toContain(t('share.differs.transcript'))
    const back = shown(link({ older: true, serverBack: true }))
    expect(back).toContain(t('share.older.server'))
    expect(back).toContain(t('share.older.send'))
    expect(shown(link({ linesRemoved: true }))).toContain(t('share.linesRemoved'))
    expect(shown(link({ cleanedAgain: true }))).toContain(t('share.cleanedAgain'))
    for (const why of ['here', 'there', 'server'] as const) expect(shown(link({ transcriptOff: why }))).toContain(t(`share.transcriptOff.${why}`))
    // the text is the one from here, and the rest of the page is not
    const parts = shown(link({ older: true, elsewhere: true, differs: ['title', 'transcript'] }))
    for (const key of ['share.elsewhere.parts', 'share.differs.title', 'share.differs.transcript', 'share.older.send'] as const) expect(parts).toContain(t(key))
    expect(shown(link({ older: true, elsewhere: true, replaced: true, differs: ['transcript'] }))).toContain(t('share.replaced'))
    expect(elsewhere).not.toContain(t('share.older'))
    // an edit made here before that was known went over it: said, with nothing to send
    const over = shown(link({ replaced: true }))
    expect(over).toContain(t('share.replaced'))
    expect(over).not.toContain(t('share.older.send'))
    for (const s of [link(), link({ elsewhere: true }), link({ older: true, held: true })]) expect(shown(s)).not.toContain(t('share.older.send'))
    expect(calls).toEqual([])
    await send(older, older.source)
    expect(calls).toEqual([{ channel: 'share.save', input: { noteId: 'n', workspaceId: 'w', visibility: 'public', transcript: false, people: [], source: 'ai', text: true, expiresInDays: null } }])
  })

  it('says that a program changed the note, and updates the page only when asked', async () => {
    const changed = link({ older: true, byProgram: true })
    expect(shown(changed)).toContain(t('share.program'))
    expect(shown(changed)).toContain(t('share.program.send'))
    expect(shown(changed)).not.toContain(t('share.older'))
    expect(shown(changed)).not.toContain(t('share.older.send'))
    expect(shown(link({ older: true, byProgram: true, elsewhere: true }))).toContain(t('share.program'))
    expect(shown(link({ older: true, byProgram: true, confirmed: false }))).toContain(t('share.program.waiting'))
    expect(shown(link({ older: true, byProgram: true, held: true }))).toContain(t('share.held'))
    // and under the note's title, without the window being opened
    expect([onChip(changed, t), onChip(link(), t), onChip(link({ older: true }), t)]).toEqual([t('share.chip.public') + t('share.chip.program'), t('share.chip.public'), t('share.chip.public')])
    expect(shown(link({ older: true }))).not.toContain(t('share.program'))
    expect(calls).toEqual([])
    await send(changed, changed.source)
    expect(calls.map((c) => c.channel)).toEqual(['share.save'])
  })

  it('tells who may still open a link whose change is not confirmed', () => {
    const html = shown(link({ confirmed: false, visibility: 'private', open: 'private', transcript: true, people: ['bia@example.com'], wanted: { ...access, visibility: 'private' }, parts: ['ai', 'mine'] }))
    for (const text of [t('share.maybe.private'), t('share.maybe.parts'), t('share.maybe.transcript'), t('share.maybe.people', { people: 'bia@example.com' })]) expect(html).toContain(text)
    expect(shown(link({ confirmed: false }))).toContain(t('share.maybe.public'))
  })

  it('names another account’s link and what to do about it', () => {
    const html = shown(link({ visibility: 'private', others: [{ id: 'o', account: 'bia@example.com', server: 'https://b', visibility: 'public', pendingRemoval: false, signedOut: true }] }))
    expect(html).toContain('bia@example.com')
    expect(html).toContain('https://b')
    expect(html).toContain(t('share.other.signedOut'))
  })

  it('has words for every state a link can be in', () => {
    const states = [link(), link({ held: true }), link({ signedOut: true }), link({ pendingRemoval: true }), link({ signedOut: true, pendingRemoval: true }),
      ...(['private', 'workspace', 'public'] as const).flatMap((visibility) => [link({ visibility, open: visibility }), link({ visibility, open: visibility, confirmed: false })]),
      ...(['workspace', 'public'] as const).map((open) => link({ visibility: 'private', open }))]
    for (const s of states) for (const lang of ['pt-BR', 'en'] as const) expect(strings[lang]).toHaveProperty([`share.chip.${shareLabel(s)}`])
  })

  it('says who may ask, which service answers, whose key pays and whether the transcript goes', () => {
    const state: LinkQuestions = { who: 'readers', choices: ['none', 'readers'], service: 'Anthropic', agreed: 'anthropic', changed: false, off: false, workspace: 'Equipe', transcript: false, limits: { person: 20, link: 100 } }
    const html = (more: Partial<LinkQuestions> = {}) => renderToStaticMarkup(<QuestionsForm state={{ ...state, ...more }} save={async () => undefined} />)
    const names = { service: 'Anthropic', workspace: 'Equipe' }
    for (const text of [t('share.questions.who.readers'), t('share.questions.link.about', names), t('share.questions.link.sent', names), t('share.questions.link.sent.no_transcript'), t('share.questions.link.limits', state.limits)]) expect(html()).toContain(text)
    expect(html()).not.toContain(t('share.questions.link.changed', names))
    expect(html({ transcript: true })).toContain(t('share.questions.link.sent.transcript'))
    expect(html({ who: 'none', changed: true })).toContain(t('share.questions.link.changed', names))
    expect(html()).not.toContain(t('share.questions.link.off'))
    const off = html({ off: true })
    expect([off.includes(t('share.questions.link.off')), off.includes(t('share.questions.link.about', names)), off.includes('<details class="rounded-lg border border-line px-3 py-2" open')]).toEqual([true, false, true])
  })

  it('does not hide that questions may be open when the link has an address but is not ready', () => {
    const says = (more: Partial<NoteShare>) => renderToStaticMarkup(<Questions link={link(more)} />)
    for (const more of [{ confirmed: false }, { signedOut: true }, { pendingRemoval: true }]) expect(says(more), JSON.stringify(more)).toContain(t('share.questions.unknown'))
    expect(says({ url: null as never, confirmed: false })).toBe('')
  })

  it('uses the words of the web page', async () => {
    // by a path the compiler does not follow: the app is not built with the server's code
    const file = pathToFileURL(join(import.meta.dirname, '../../server/src/web/questions-i18n.ts')).href
    const { questionWords } = await import(/* @vite-ignore */ file) as { questionWords: typeof strings }
    for (const lang of ['pt-BR', 'en'] as const) {
      const page: Record<string, string> = questionWords[lang], app: Record<string, string> = strings[lang]
      const own = Object.keys(app).filter((key) => key.startsWith('share.questions.') && !['share.questions.unknown', 'share.questions.notSaved'].includes(key))
      expect(own.length).toBeGreaterThan(10)
      for (const key of own) expect(app[key]).toBe(page[key.slice('share.questions.'.length)])
      for (const code of ['questions_off', 'questions_service_changed', 'questions_not_public']) expect(app[`error.server_${code}`]).toBe(page[`error.${code}`])
    }
  })
})

it('only the share window can choose: no other part of the app names it', () => {
  const root = join(import.meta.dirname, '../src')
  const named = readdirSync(root, { recursive: true, encoding: 'utf8' }).map((f) => f.replaceAll('\\', '/')).filter((f) => /\.tsx?$/.test(f) && /setQuestions|ShareQuestions/.test(readFileSync(join(root, f), 'utf8')))
  expect(named.sort()).toEqual(['main/modules/share/index.ts', 'main/modules/share/questions.ts', 'renderer/src/modules/share/questions.tsx', 'shared/contracts/share.ts'])
})
