/** The notice for the people in a meeting: what it says, and how it gets into the description of an event. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnEvent } from '@shared/contracts/calendar'
import { noticeText, noticeWordings } from '@shared/told'

const app = vi.hoisted(() => {
  const state = { copied: [] as string[], settings: {} as Record<string, unknown>, clicks: new Map<string, () => void>(), coming: false, answers: 'at once' as 'at once' | 'late' | 'never' }
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener() {},
    acai: {
      invoke: async (channel: string, input: any) => {
        if (channel === 'app.copy') state.copied.push(input.text)
        return { ok: true, value: channel === 'app.settings' ? state.settings : [] }
      },
      on: () => () => undefined,
    },
  }
  return state
})
// drawn without a browser, a store shows what it began with; here it shows what it holds
vi.mock('zustand', async (original) => {
  const real = await original<typeof import('zustand')>()
  return { ...real, create: (make: any) => { const store = real.createStore(make); return Object.assign((pick?: any) => real.useStore({ ...store, getInitialState: store.getState } as any, pick), store) } }
})
vi.mock('../src/renderer/src/ui', async () => {
  const { createElement: h, Fragment } = await import('react')
  const plain = ({ children }: any) => h('div', null, children)
  return {
    toast: () => undefined, toastError: () => undefined, Dialog: ({ children, footer }: any) => h(Fragment, null, children, footer), Field: plain, Spinner: plain, Switch: plain, Select: plain,
    Button: ({ children, disabled, onClick }: any) => { app.clicks.set(String(children), onClick); return h('button', { disabled }, children) }, Input: () => null,
  }
})
// drawn without a browser nothing is asked, so the real ones never get an answer
vi.mock('../src/renderer/src/modules/recording/coming', async (original) => {
  const { useState } = await import('react'), real = await original<typeof import('../src/renderer/src/modules/recording/coming')>()
  return {
    useSpeechComing: () => {
      const [asked, ask] = useState(false), unknown = real.useSpeechComing()
      if (app.answers === 'late' && !asked) ask(true)
      return app.answers === 'never' || (app.answers === 'late' && !asked) ? unknown : app.coming
    },
    useKeeping: () => { const unknown = real.useKeeping(); return app.answers === 'never' ? unknown : false },
  }
})
const { loadSettings } = await import('../src/renderer/src/core/settings')
const { MOST, noticeIn, withNotice, withoutNotice } = await import('../src/renderer/src/modules/calendar/notice')
const { changesOf, useEditEvent } = await import('../src/renderer/src/modules/calendar/edit-state')
const { EditScreen } = await import('../src/renderer/src/modules/calendar/edit-event')
const { newEvent, useNewEvent } = await import('../src/renderer/src/modules/calendar/new-event-state')
const { NewEventHost } = await import('../src/renderer/src/modules/calendar/new-event')

const settings = async (values: Record<string, unknown>) => { app.settings = { 'app.language': 'pt-BR', 'privacy.consentPt': '', 'privacy.consentEn': '', 'recording.keepSound': false, 'calendar.notice': false, ...values }; await loadSettings() }
const SOUND = 'O som da reunião também fica guardado no meu computador.'

describe('the notice', () => {
  it('says that the sound is kept only while it is, in both languages, for a call and for an invitation', () => {
    for (const lang of ['pt-BR', 'en'] as const) for (const event of [false, true]) {
      const [plain, sound] = [false, true].map((on) => noticeText({ own: '', lang, sound: on, event }).text)
      expect(sound).toContain(lang === 'en' ? 'also kept on my computer' : 'fica guardado no meu computador')
      expect(plain).not.toMatch(/guardado|gravada|kept|recorded/)
    }
  })
  it('does not send people in an invitation to a chat that is not there yet', () => {
    expect(noticeText({ own: '', lang: 'pt-BR', sound: false }).text).toContain('aqui no chat')
    expect(noticeText({ own: '', lang: 'pt-BR', sound: false, event: true }).text).not.toContain('chat')
    expect(noticeText({ own: '', lang: 'en', sound: true }).text).toContain('here in the chat')
    expect(noticeText({ own: '', lang: 'en', sound: true, event: true }).text).not.toContain('chat')
  })
  it('is the person’s own text, with the sentence about the sound while it is kept and they did not write it', () => {
    const own = ' Vou transcrever. '
    expect(noticeText({ own, lang: 'pt-BR', sound: false, event: true })).toEqual({ text: 'Vou transcrever.', added: '' })
    expect(noticeText({ own, lang: 'pt-BR', sound: true, event: true })).toEqual({ text: `Vou transcrever. ${SOUND}`, added: SOUND })
    expect(noticeText({ own: `${SOUND} Tudo bem?`, lang: 'pt-BR', sound: true })).toEqual({ text: `${SOUND} Tudo bem?`, added: '' })
  })
})

describe('the notice in a description', () => {
  const notice = 'Vou transcrever (é só para mim).\nFale se não quiser: custa $& zero.'
  it('goes after what is there, once, and leaves nothing behind when taken out', () => {
    for (const before of ['', 'Pauta', 'Pauta\n']) {
      const after = withNotice(before, notice, [notice])!
      expect(after.startsWith(before) && after.endsWith(notice)).toBe(true)
      expect(withNotice(after, notice, [notice])).toBe(after)
      expect(withoutNotice(after, [notice])).toBe(before)
    }
  })
  it('is found again after a calendar broke its lines elsewhere, and not once the person changed it', () => {
    const back = `Pauta\r\n\r\n${notice.replace('\n', '\r\n').replace('só para', 'só\r\npara')}\r\n\r\nSala 2`
    expect(noticeIn(back, notice, [notice])).toBe('current')
    expect(withoutNotice(back, [notice])).toBe('Pauta\r\n\r\nSala 2')
    expect(noticeIn(back.replace('zero', 'pouco'), notice, [notice])).toBe('none')
  })
  it('is not cut to fit', () => {
    expect(withNotice('a'.repeat(MOST - notice.length - 2), notice, [notice])).toHaveLength(MOST)
    expect(withNotice('a'.repeat(MOST - notice.length - 1), notice, [notice])).toBeNull()
  })
})

describe('a notice whose words changed since', () => {
  const own = { 'pt-BR': 'Vou gravar', en: 'I will record.' }
  const now = (mine: string, lang: 'pt-BR' | 'en', sound: boolean) => noticeText({ own: mine, lang, sound, event: true }).text
  it('is replaced where it is, and taken out whole, as the sound begins or stops being kept', () => {
    for (const lang of ['pt-BR', 'en'] as const) for (const mine of ['', own[lang]]) for (const sound of [true, false]) {
      const known = noticeWordings({ ...own, [lang]: mine }), old = now(mine, lang, !sound), notice = now(mine, lang, sound)
      const there = `Pauta\n\n${old}\n\nSala 2`
      expect(noticeIn(there, notice, known)).toBe('old')
      expect(withNotice(there, notice, known)).toBe(`Pauta\n\n${notice}\n\nSala 2`)
      expect(withoutNotice(there, known)).toBe('Pauta\n\nSala 2')
    }
  })
  it('is found in the other language, and in the standard words from before the person wrote their own', () => {
    const known = noticeWordings(own), notice = now(own['pt-BR'], 'pt-BR', false)
    for (const old of [now(own.en, 'en', true), now('', 'pt-BR', true), now('', 'en', false)]) {
      expect(withNotice(`Pauta\n\n${old}`, notice, known)).toBe(`Pauta\n\n${notice}`)
      expect(withoutNotice(`Pauta\n\n${old}`, known)).toBe('Pauta')
    }
  })
  it('becomes one where there were two, and all are taken out', () => {
    const known = noticeWordings(own), notice = now(own['pt-BR'], 'pt-BR', true), two = `Pauta\n\n${now('', 'en', true)}\n\n${notice}`
    expect(withNotice(two, notice, known)).toBe(`Pauta\n\n${notice}`)
    expect(withoutNotice(two, known)).toBe('Pauta')
    expect(noticeIn(`${notice}\n\n${now('', 'en', true)}`, notice, known)).toBe('old')
  })
  it('is only whole words, also with accents', () => {
    const known = noticeWordings(own)
    for (const text of ['Vou gravaremos', 'EuVou gravar', 'Vou gravará']) {
      expect(noticeIn(text, own['pt-BR'], known)).toBe('none')
      expect(withoutNotice(text, known)).toBe(text)
    }
    expect(noticeIn('Pauta. Vou gravar, tá?', own['pt-BR'], known)).toBe('current')
  })
  it('that no longer fits is left as it is', () => {
    const there = `${'a'.repeat(MOST - 12)}\n\nVou gravar`
    expect(withNotice(there, now(own['pt-BR'], 'pt-BR', true), noticeWordings(own))).toBeNull()
  })
})

const UPDATE = 'calendar.notice.update', ADD = 'calendar.notice.add', REMOVE = 'calendar.notice.remove', COPY = 'calendar.notice.copy'
const draw = (el: Parameters<typeof renderToStaticMarkup>[0]): string => { app.clicks.clear(); return renderToStaticMarkup(el) }

describe('a new event', () => {
  beforeEach(() => { useNewEvent.setState({ proposal: null, busy: false, sent: null, unsure: false }) })
  const screen = () => draw(createElement(NewEventHost))
  it('has no notice until the person puts it there', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.' }); newEvent({ description: 'Pauta' })
    expect(screen()).toContain('>Pauta</textarea>')
    expect([app.clicks.has(ADD), app.clicks.has(REMOVE)]).toEqual([true, false])
  })
  it('starts with it, in sight, for whoever asked for that', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.', 'calendar.notice': true, 'recording.keepSound': true }); newEvent({ description: 'Pauta' })
    expect(screen()).toContain(`>Pauta\n\nVou transcrever. ${SOUND}</textarea>`)
    expect([app.clicks.has(ADD), app.clicks.has(REMOVE)]).toEqual([false, true])
  })
  it.each([true, false])('says in the end whether the sound is kept when that is known late: %s', async (coming) => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.', 'calendar.notice': true }); newEvent({ description: 'Pauta' })
    Object.assign(app, { coming, answers: 'late' })
    try { expect(screen()).toContain(`>Pauta\n\nVou transcrever.${coming ? ` ${SOUND}` : ''}</textarea>`) } finally { Object.assign(app, { coming: false, answers: 'at once' }) }
  })
  it('says that the sound is kept while nobody could tell', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.', 'calendar.notice': true }); newEvent({ description: 'Pauta' })
    app.answers = 'never'
    try { expect(screen()).toContain(`>Pauta\n\nVou transcrever. ${SOUND}</textarea>`) } finally { app.answers = 'at once' }
  })
  it('keeps a description the notice does not fit in', async () => {
    const long = 'a'.repeat(MOST)
    await settings({ 'calendar.notice': true }); newEvent({ description: long })
    expect(screen().includes(`>${long}</textarea>`)).toBe(true)
    expect(screen().includes('calendar.notice.long')).toBe(true)
  })
})

describe('an event that exists', () => {
  const event: OwnEvent = { eventId: 'e', calendarName: 'Pessoal', accountName: 'a', alwaysTells: false, online: false, version: '1', title: 'Retorno', startsAt: 0, endsAt: 3_600_000, location: '', description: 'Pauta', guests: [] }
  const screen = (more: Partial<OwnEvent> = {}) => { useEditEvent.setState({ eventId: 'e', event: { ...event, ...more }, stale: false, step: 'form', edits: useEditEvent.getState().edits }); return draw(createElement(EditScreen, { state: useEditEvent.getState() })) }
  const changes = () => changesOf(event, useEditEvent.getState().edits).changes
  beforeEach(() => { useEditEvent.setState({ edits: {} }); app.copied = [] })
  it('gets it only when the person asks, also when new events start with it, and only as a change to review', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.', 'calendar.notice': true })
    screen()
    expect(changes()).toEqual({})
    app.clicks.get(ADD)!()
    expect(changes()).toEqual({ description: 'Pauta\n\nVou transcrever.' })
    screen()
    app.clicks.get(REMOVE)!()
    expect(changes()).toEqual({})
  })
  it('has the button to update or take out a notice from before the sound was kept, or after', async () => {
    for (const sound of [true, false]) {
      await settings({ 'privacy.consentPt': 'Vou transcrever.', 'recording.keepSound': sound })
      const [old, today] = [`Pauta\n\nVou transcrever.${sound ? '' : ` ${SOUND}`}`, `Pauta\n\nVou transcrever.${sound ? ` ${SOUND}` : ''}`]
      useEditEvent.setState({ edits: {} })
      screen({ description: old })
      expect([ADD, UPDATE, REMOVE].map((b) => app.clicks.has(b))).toEqual([false, true, true])
      app.clicks.get(UPDATE)!()
      expect(changes()).toEqual({ description: today })
      screen({ description: old })
      expect([ADD, UPDATE, REMOVE].map((b) => app.clicks.has(b))).toEqual([false, false, true])
      useEditEvent.setState({ edits: {} })
      screen({ description: old })
      app.clicks.get(REMOVE)!()
      expect(useEditEvent.getState().edits).toEqual({ description: 'Pauta' })
    }
  })
  it('says that the sound is kept while a speech model is awaited', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.' })
    app.coming = true
    try {
      useEditEvent.setState({ edits: {} })
      screen()
      app.clicks.get(ADD)!()
      expect(changes()).toEqual({ description: `Pauta\n\nVou transcrever. ${SOUND}` })
    } finally { app.coming = false }
  })
  it('gets the standard text for an invitation while the person has none of their own', async () => {
    await settings({})
    screen()
    app.clicks.get(ADD)!()
    expect(changes().description).toContain('respondendo a este convite')
  })
  it('that has an online meeting in its description is left alone: the notice is copied', async () => {
    await settings({ 'privacy.consentPt': 'Vou transcrever.' })
    screen({ online: true })
    expect([app.clicks.has(ADD), app.clicks.has(COPY)]).toEqual([false, true])
    app.clicks.get(COPY)!()
    await vi.waitFor(() => expect(app.copied).toEqual(['Vou transcrever.']))
    expect(changes()).toEqual({})
  })
})
