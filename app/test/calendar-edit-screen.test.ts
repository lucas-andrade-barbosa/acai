/** What the edit screen sends, keeps and says, apart from the look of it. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OwnEvent } from '@shared/contracts/calendar'

const app = vi.hoisted(() => {
  const state = { calls: [] as { channel: string; input: any }[], answer: async (_channel: string): Promise<unknown> => undefined, errors: [] as string[], times: [] as ((value: string) => void)[] }
  ;(globalThis as any).window = {
    acai: {
      invoke: async (channel: string, input: unknown) => {
        state.calls.push({ channel, input })
        try { return { ok: true, value: await state.answer(channel) } } catch (e) { return { ok: false, error: { code: (e as Error).message, message: '' } } }
      },
      on: () => () => undefined,
    },
  }
  return state
})
vi.mock('../src/renderer/src/ui', async () => {
  const { createElement: h, Fragment } = await import('react')
  return {
    toast: () => undefined, toastError: (e: { code: string }) => { app.errors.push(e.code) },
    Button: ({ children, disabled }: any) => h('button', { disabled }, children), Dialog: ({ children, footer }: any) => h(Fragment, null, children, footer),
    Field: ({ children }: any) => h('div', null, children), Input: ({ value, type, onChange }: any) => { if (type) app.times.push((v) => onChange({ target: { value: v } })); return h('input', { value, readOnly: true }) }, Spinner: () => h('i'), Switch: () => h('b'),
  }
})

const { carried, changesOf, closeEdit, edit, editEvent, fieldsOf, look, openStep, sendEdit, useEditEvent } = await import('../src/renderer/src/modules/calendar/edit-state')
const { EditScreen } = await import('../src/renderer/src/modules/calendar/edit-event')

const event: OwnEvent = {
  eventId: 'e', calendarName: 'Pessoal', accountName: 'ana@exemplo.com.br', alwaysTells: false, online: false, version: '1',
  title: 'Retorno', startsAt: new Date(2030, 0, 7, 10).getTime() + 30_000, endsAt: new Date(2030, 0, 7, 11).getTime(), location: '', description: 'Pauta', guests: ['bia@exemplo.com.br'],
}

describe('what the edit screen sends', () => {
  it('sends nothing for what was left or typed back as it was', () => {
    expect(changesOf(event, {}).changes).toEqual({})
    expect(changesOf(event, { ...fieldsOf(event), title: ' Retorno ', guests: 'BIA@exemplo.com.br' }).changes).toEqual({})
  })
  it('sends only what differs, with who enters and who leaves', () => {
    const got = changesOf(event, { title: 'Outro', end: '2030-01-07T12:00', guests: 'caio@exemplo.com.br, errado' })
    expect(got.changes).toEqual({ title: 'Outro', endsAt: new Date(2030, 0, 7, 12).getTime(), guests: ['caio@exemplo.com.br', 'errado'] })
    expect(got).toMatchObject({ added: ['caio@exemplo.com.br', 'errado'], removed: ['bia@exemplo.com.br'], wrong: ['errado'], times: true })
  })
  it('does not hold an address that was already in the event against the person', () => {
    const got = changesOf({ ...event, guests: ['joão@exemplo.com.br'] }, { guests: 'joão@exemplo.com.br, bia@exemplo.com.br' })
    expect(got).toMatchObject({ wrong: [], added: ['bia@exemplo.com.br'] })
  })
  it('knows times that cannot be', () => {
    expect(changesOf(event, { end: '2030-01-07T09:00' }).times).toBe(false)
  })
})

describe('guests someone else changed meanwhile', () => {
  const [bia, caio, duda, eva] = ['bia@exemplo.com.br', 'caio@exemplo.com.br', 'duda@exemplo.com.br', 'eva@exemplo.com.br'] as const
  const before = { ...event, guests: [bia, caio] }
  const typed = { title: 'Outro', guests: `${bia}, ${duda}` } // Caio out, Duda in

  it('stay as they are: only who the person added or took out changes', () => {
    const after = { ...before, guests: [bia, caio, eva] }
    const edits = carried(before, after, typed)
    expect(edits.title).toBe('Outro')
    expect(changesOf(after, edits)).toMatchObject({ added: [duda], removed: [caio], changes: { guests: [bia, eva, duda] } })
    // one taken out elsewhere is not invited again
    expect(changesOf({ ...before, guests: [caio] }, carried(before, { ...before, guests: [caio] }, typed)).changes.guests).toEqual([duda])
    // and leaves when the person takes them out by name
    expect(changesOf(after, { ...edits, guests: `${bia}, ${duda}` }).removed).toEqual([caio, eva])
  })
  it('ask for nothing more when the change had arrived', () => {
    const after = { ...before, title: 'Outro', guests: [bia, duda] }
    expect(changesOf(after, carried(before, after, typed)).changes).toEqual({})
  })
  it('leave what is being typed alone when the list is the same', () => {
    expect(carried(before, { ...before, version: '2' }, { guests: `${bia}, du` })).toEqual({ guests: `${bia}, du` })
  })
})

describe('after a try', () => {
  const state = () => useEditEvent.getState()
  const screen = (): string => renderToStaticMarkup(createElement(EditScreen, { state: state() }))
  const settled = () => new Promise((r) => setTimeout(r))
  const button = (name: string): string => new RegExp(`<button[^>]*>${name.replaceAll('.', '\\.')}</button>`).exec(screen())?.[0] ?? ''
  const guest = 'bia@exemplo.com.br'
  let id = 0
  let now: OwnEvent
  /** what the service answers: a code to fail with, or null */
  let write: string | null, read: string | null

  beforeEach(async () => {
    closeEdit()
    app.calls = []; app.errors = []; write = read = null
    now = { ...event, eventId: `e${++id}` }
    app.answer = async (channel) => {
      const fails = channel === 'calendar.ownEvent' ? read : write
      if (fails) throw new Error(fails)
      return channel === 'calendar.ownEvent' ? now : undefined
    }
    editEvent(now.eventId)
    await settled()
  })

  for (const [code, notice] of [['calendar_edit_uncertain', 'lost'], ['calendar_changed', 'changed']] as const) {
    it(`keeps the notice and the edits when the event cannot be read again (${notice})`, async () => {
      edit({ title: 'Outro' }); openStep('review')
      write = code; read = 'calendar_unreachable'
      await sendEdit(); await settled()
      expect(screen()).toContain(`calendar.edit.${notice}.unread`)
      expect(screen()).toContain('value="Outro"')
      expect(button('calendar.edit.next')).toContain('disabled')
      expect(button('calendar.edit.delete')).toContain('disabled')
      expect(button('calendar.edit.again')).not.toBe('')
      // nothing goes out before the event is read
      openStep('review'); await sendEdit()
      expect(app.calls.filter((c) => c.channel === 'calendar.updateEvent')).toHaveLength(1)
      openStep('form')
      read = null
      await look()
      expect(screen()).toContain(`>calendar.edit.${notice}<`)
      expect(screen()).toContain('value="Outro"')
      expect(button('calendar.edit.next')).not.toContain('disabled')
      // typing does not take back what was said
      edit({ location: 'Sala 2' })
      expect(screen()).toContain(`>calendar.edit.${notice}<`)
    })
  }

  it('sends the guests as they are by then, with what the person changed', async () => {
    edit({ guests: `${guest}, caio@exemplo.com.br` }); openStep('review')
    write = 'calendar_changed'
    now = { ...now, version: '2', guests: [guest, 'eva@exemplo.com.br'] }
    await sendEdit(); await settled()
    write = null
    openStep('review'); await sendEdit()
    expect(app.calls.filter((c) => c.channel === 'calendar.updateEvent').at(-1)!.input).toMatchObject({ version: '2', changes: { guests: [guest, 'eva@exemplo.com.br', 'caio@exemplo.com.br'] } })
  })

  /** Types in the field of the start (0) or of the end (1). */
  const type = (field: 0 | 1, value: string) => { app.times = []; screen(); app.times[field]!(value) }
  /** Someone else changes the event, so the change is refused and the event read again. */
  const meanwhile = async (more: Partial<OwnEvent>) => {
    openStep('review'); write = 'calendar_changed'
    now = { ...now, version: '2', ...more }
    await sendEdit(); await settled()
  }
  const day = (hour: number, minute = 0) => new Date(2030, 0, 7, hour, minute).getTime()

  it('does not bring back an old value the person typed over and put back', async () => {
    edit({ title: 'Outro' }); edit({ title: 'Retorno ' })
    type(0, '2030-01-07T09:00'); type(0, '2030-01-07T10:00')
    edit({ location: 'Sala 2' })
    await meanwhile({ title: 'Retorno adiado', startsAt: day(15), endsAt: day(16) })
    expect(changesOf(state().event!, state().edits).changes).toEqual({ location: 'Sala 2' })
    expect(screen()).toContain('value="Retorno adiado"')
  })
  it('moves the start without touching how long the event is by then', async () => {
    type(0, '2030-01-07T11:00')
    expect(screen()).toContain('value="2030-01-07T12:00"')
    await meanwhile({ endsAt: day(12) })
    expect(changesOf(state().event!, state().edits).changes).toEqual({ startsAt: day(11), endsAt: day(13) })
  })
  it('keeps the end the person chose, also when it is the one there was', async () => {
    type(0, '2030-01-07T09:30'); type(1, '2030-01-07T11:00')
    await meanwhile({ title: 'Outro' })
    expect(changesOf(state().event!, state().edits).changes).toEqual({ startsAt: day(9, 30) })
    // and it moves along when the start moves again
    type(0, '2030-01-07T10:30')
    expect(screen()).toContain('value="2030-01-07T12:00"')
  })

  it('says before another try that Outlook may tell the guests twice, also when the screen was closed in between', async () => {
    now = { ...now, alwaysTells: true, guests: [guest] }
    await look()
    openStep('delete')
    expect(screen()).not.toContain('calendar.edit.twice')
    write = 'calendar_edit_uncertain'
    await sendEdit(); await settled()
    for (const step of ['review', 'delete'] as const) { openStep(step); expect(screen()).toContain('calendar.edit.twice') }
    closeEdit(); editEvent(now.eventId); await settled(); openStep('delete')
    expect(screen()).toContain('calendar.edit.twice')
    // settled: nothing is left to arrive
    write = null
    await sendEdit()
    editEvent(now.eventId); await settled(); openStep('delete')
    expect(screen()).not.toContain('calendar.edit.twice')
  })
  it('does not say so for Google, which refuses the second', async () => {
    now = { ...now, guests: [guest] }
    await look()
    openStep('delete'); write = 'calendar_edit_uncertain'
    await sendEdit(); await settled(); openStep('delete')
    expect(screen()).not.toContain('calendar.edit.twice')
  })
  it('says what a deletion without e-mail means for guests outside Google', async () => {
    now = { ...now, guests: [guest] }
    await look()
    openStep('delete'); expect(screen()).toContain('calendar.edit.tell.offDelete')
    openStep('review'); expect(screen()).not.toContain('calendar.edit.tell.offDelete')
  })
})
