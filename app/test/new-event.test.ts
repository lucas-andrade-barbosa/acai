/** What the New event screen sends and says, apart from drawing. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UnconfirmedEvent } from '@shared/contracts/calendar'

const app = vi.hoisted(() => {
  const state = { calls: [] as { channel: string; input: any }[], answer: async (_channel: string, _input: any): Promise<unknown> => ({ url: null }), toasts: [] as string[], errors: [] as string[] }
  ;(globalThis as any).window = {
    acai: {
      invoke: async (channel: string, input: unknown) => {
        state.calls.push({ channel, input })
        try { return { ok: true, value: await state.answer(channel, input) } } catch (e) { return { ok: false, error: { code: (e as Error).message, message: '' } } }
      },
      on: () => () => undefined,
    },
  }
  return state
})
vi.mock('../src/renderer/src/ui', () => ({ toast: (text: string) => { app.toasts.push(text) }, toastError: (e: { code: string }) => { app.errors.push(e.code) } }))

const { closeNewEvent, defaultTarget, guestsIn, newEvent, send, settle, targetsOf, unseen, useNewEvent } = await import('../src/renderer/src/modules/calendar/new-event-state')
const { fieldValue, skippedTo, whenText } = await import('../src/renderer/src/modules/calendar/when')

const HOUR = 3_600_000, DAY = 24 * HOUR
const target = (calendarId: string, more = {}) => ({ value: `a ${calendarId}`, label: calendarId, accountId: 'a', calendarId, main: false, visible: true, ...more })
const filled = (more = {}) => ({ title: 'Retorno', startsAt: Date.now() + HOUR, endsAt: Date.now() + 2 * HOUR, guests: ['caio@cliente.com.br'], location: '', description: '', ...more })
const created = () => app.calls.filter((c) => c.channel === 'calendar.createEvent').map((c) => c.input)
const fails = (code: string) => { app.answer = async () => { throw new Error(code) } }
const state = () => useNewEvent.getState()

beforeEach(() => {
  useNewEvent.setState({ proposal: null, busy: false, sent: null, unsure: false })
  app.calls = []; app.toasts = []; app.errors = []; app.answer = async () => ({ url: null })
})

describe('the calendar an event goes to', () => {
  it('starts on the person’s own main calendar, never on the first of the list', () => {
    const account = (id: string, canWrite: boolean, calendars: [string, boolean][]) => ({
      id, kind: 'google' as const, name: id, lastSyncAt: null, error: null, ownAddress: null, canWrite, calendars: calendars.map(([c, main]) => ({ id: c, name: c, color: null, visible: true, writable: true, main })),
    })
    expect(defaultTarget(targetsOf([account('a', false, [['só leitura', true]]), account('b', true, [['Agenda da Bia', false], ['Pessoal', true]])]))?.calendarId).toBe('Pessoal')
    expect(defaultTarget(targetsOf([account('b', true, [['Agenda da Bia', false], ['Equipe', false]])]))).toBeNull()
  })

  it('stays the same when an event without an answer is sent again, whatever the list or the fields say by then', async () => {
    newEvent()
    fails('calendar_uncertain')
    await send(target('pessoal'), filled())
    expect(state()).toMatchObject({ unsure: true, busy: false })
    app.answer = async () => ({ url: null })
    await send(target('agenda-da-bia'), filled({ title: 'Outro', guests: [] }))
    expect(created()).toHaveLength(2)
    expect(created()[1]).toEqual(created()[0])
    expect(state().proposal).toBeNull()
  })

  it('can be changed after a plain refusal', async () => {
    newEvent()
    fails('calendar_refused')
    await send(target('pessoal'), filled())
    expect(state()).toMatchObject({ unsure: false, sent: null })
    expect(app.errors).toEqual(['calendar_refused'])
    await send(target('equipe'), filled())
    expect(created().map((e) => e.calendarId)).toEqual(['pessoal', 'equipe'])
  })
})

it('refuses the guests that could not be invited, before anything is sent', () => {
  expect(guestsIn(' Caio@Cliente.com.br; caio@cliente.com.br, josé@exemplo.com.br\nana@exemplo.com.br caio..souza@cliente.com.br')).toEqual({
    invited: ['caio@cliente.com.br', 'josé@exemplo.com.br', 'ana@exemplo.com.br', 'caio..souza@cliente.com.br'], wrong: ['josé@exemplo.com.br', 'caio..souza@cliente.com.br'],
  })
  expect(guestsIn('  ')).toEqual({ invited: [], wrong: [] })
  expect(guestsIn('ana <ana@exemplo.com.br>, "bia"@exemplo.com.br').wrong).toEqual(['ana', '<ana@exemplo.com.br>', '"bia"@exemplo.com.br'])
})

describe('closing', () => {
  it('waits for the answer, and a second click sends nothing', async () => {
    let done!: (v: unknown) => void
    app.answer = () => new Promise((r) => { done = r })
    newEvent()
    const id = state().proposal!.requestId
    const sending = send(target('pessoal'), filled())
    await send(target('pessoal'), filled())
    closeNewEvent()
    newEvent({ title: 'Outro' })
    expect(state().proposal?.requestId).toBe(id)
    done({ url: null })
    await sending
    expect(state().proposal).toBeNull()
    expect(created()).toHaveLength(1)
  })

  it('an answer closes only its own screen', async () => {
    let done!: (v: unknown) => void
    app.answer = () => new Promise((r) => { done = r })
    newEvent()
    const sending = send(target('pessoal'), filled())
    useNewEvent.setState({ proposal: { requestId: 'other', title: 'Outro' }, busy: false, sent: null, unsure: false })
    done({ url: null })
    await sending
    expect(state().proposal?.requestId).toBe('other')
  })

  it('keeps the unsure event when another is asked for, until it turns out to exist', async () => {
    newEvent()
    fails('calendar_uncertain')
    await send(target('pessoal'), filled())
    const { requestId } = state().proposal!
    newEvent({ title: 'Outro' })
    expect(state().proposal!.requestId).toBe(requestId)
    const row = (outcome: UnconfirmedEvent['outcome']): UnconfirmedEvent => ({ requestId, outcome, accountId: 'a', calendarId: 'pessoal', calendarName: '', accountName: '', title: '', startsAt: 0, url: null })
    app.answer = async () => undefined
    settle([row(null)]); settle([row('missing')])
    expect(state().unsure).toBe(true)
    settle([row('found')])
    expect(state().proposal).toBeNull()
    expect(app.toasts).toHaveLength(1)
    expect(app.calls.at(-1)).toEqual({ channel: 'calendar.dismissUnconfirmed', input: { requestId } })
  })
})

describe('what is said', () => {
  it('when an event will not be on the home screen', () => {
    const at = Date.now()
    expect(unseen(target('x'), filled(), at)).toBeNull()
    expect(unseen(target('x', { visible: false }), filled(), at)).toBe('hidden')
    expect(unseen(target('x'), filled({ startsAt: at + 8 * DAY, endsAt: at + 8 * DAY + HOUR }), at)).toBe('later')
    expect(unseen(target('x'), filled({ startsAt: at - 2 * HOUR, endsAt: at - HOUR }), at)).toBe('past')
  })

  it('the date in the app’s language, both days when it goes past midnight', () => {
    const from = new Date(2026, 3, 3, 23, 0).getTime()
    expect(whenText(from, from + HOUR / 2, 'pt-BR')).toMatch(/sexta-feira, 3 de abril de 2026/)
    expect(whenText(from, from + 2 * HOUR, 'en')).toMatch(/Friday, April 3, 2026.*Saturday, April 4, 2026/)
  })

  it('an hour the clock skips', () => {
    const zone = process.env.TZ
    process.env.TZ = 'Europe/Berlin'
    try {
      expect(fieldValue(skippedTo('2026-03-29T02:30')!)).toBe('2026-03-29T03:30')
      for (const value of ['2026-03-29T01:30', '2026-03-29T03:30', '2026-10-25T02:30', '']) expect(skippedTo(value)).toBeNull()
    } finally {
      if (zone === undefined) delete process.env.TZ
      else process.env.TZ = zone
    }
  })
})
