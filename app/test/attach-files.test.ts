/** What dropping, pasting, opening and deleting files does in the window, apart from drawing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const app = vi.hoisted(() => {
  const state = { calls: [] as { channel: string; input: any }[], answer: (_channel: string, _input: any): unknown => undefined, toasts: [] as string[], errors: [] as string[], asked: [] as { title: string; body: string }[], yes: true }
  ;(globalThis as any).window = {
    location: { hash: '' }, addEventListener: () => {},
    acai: {
      invoke: async (channel: string, input: unknown) => {
        state.calls.push({ channel, input })
        try { return { ok: true, value: state.answer(channel, input) } } catch (e) { return { ok: false, error: { code: (e as Error).message, message: '' } } }
      },
      on: () => () => undefined,
    },
  }
  return state
})
vi.mock('../src/renderer/src/ui', () => ({
  confirm: async (a: { title: string; body: string }) => { app.asked.push(a); return app.yes },
  toast: (text: string) => { app.toasts.push(text) }, toastError: (e: { code: string }) => { app.errors.push(e.code) },
}))
const { attach, open, passFocus, remove, taken } = await import('../src/renderer/src/modules/attachments/actions')
const { addStrings } = await import('../src/renderer/src/core/i18n')
const { strings } = await import('../src/renderer/src/modules/attachments/strings')
addStrings(strings)

beforeEach(() => { app.calls = []; app.toasts = []; app.errors = []; app.asked = []; app.yes = true; app.answer = () => undefined })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const picture = new File(['x'], 'image.png', { type: 'image/png' }), pdf = new File(['x'], 'Contrato.pdf', { type: 'application/pdf' }), folder = new File([], 'Fotos')
const data = (files: File[], text = '') => ({
  files, getData: (type: string) => (type === 'text/plain' ? text : ''),
  items: [...(text ? [{ kind: 'string' }] : []), ...files.map((f) => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: f === folder }) }))],
}) as unknown as DataTransfer
const title = { paste: true, inText: false, used: false }
const names = (r: { list: File[] }) => r.list.map((f) => f.name)
const added = () => app.calls.filter((c) => c.channel === 'attachments.add').map((c) => c.input.name)

describe('what a paste or a drop attaches', () => {
  it('leaves text copied together with its picture to be pasted as text', () => {
    expect(names(taken(data([picture], 'total 1200'), title))).toEqual([])
    expect(names(taken(data([picture]), title))).toEqual(['image.png'])
    // a picture dragged from a page also carries its address
    expect(names(taken(data([picture], 'https://exemplo.test/a.png'), { ...title, paste: false }))).toEqual(['image.png'])
  })
  it('leaves pictures to the text they fall on', () => {
    expect(names(taken(data([picture, pdf]), { ...title, inText: true }))).toEqual(['Contrato.pdf'])
    expect(names(taken(data([picture, pdf]), { ...title, used: true }))).toEqual(['Contrato.pdf'])
  })
  it('says what is wrong with each file, and attaches the others', async () => {
    const broken = (name: string, error: string) => Object.assign(new File(['x'], name), { arrayBuffer: async () => { throw new DOMException('', error) } })
    const { list, folders } = taken(data([folder, pdf], 'Fotos'), { ...title, paste: false })
    await attach('n1', [...list, broken('sumiu.pdf', 'NotFoundError'), broken('preso.pdf', 'NotReadableError')], folders)
    expect(added()).toEqual(['Contrato.pdf'])
    expect(app.toasts).toEqual([
      '"Fotos" é uma pasta. Só arquivos podem ser anexados.',
      '"sumiu.pdf" não está mais onde estava. Ele pode ter sido movido, renomeado ou excluído.',
      'Não foi possível ler "preso.pdf". Ele pode ter mudado ou estar em uso por outro programa.',
    ])
  })
  it('says which file the disk has no room for', async () => {
    app.answer = () => { throw new Error('disk_full') }
    await attach('n1', [pdf])
    expect([app.toasts, app.errors]).toEqual([['Não há espaço no disco para "Contrato.pdf". Libere espaço e tente de novo.'], []])
    app.answer = () => { throw new Error('note_not_found') }
    await attach('n1', [pdf])
    expect(app.errors).toEqual(['note_not_found'])
  })
})

describe('a file of the note', () => {
  const file = { id: 'a1', name: 'proposta.html' } as Parameters<typeof open>[0]
  const opens = () => app.calls.map((c) => c.input)
  it.each([['.html', 'Este é um arquivo do tipo .html.'], ['', 'O nome deste arquivo não diz de que tipo ele é.']])('of the kind "%s" is opened only after a yes', async (asks, says) => {
    app.answer = (_c, input) => (input.sure ? { opened: true } : { opened: false, asks })
    app.yes = false
    await open(file)
    expect(opens()).toEqual([{ id: 'a1' }])
    expect(app.asked[0]!.title).toBe('Abrir "proposta.html"?')
    expect(app.asked[0]!.body.startsWith(says)).toBe(true)
    app.yes = true
    await open(file)
    expect(opens().slice(1)).toEqual([{ id: 'a1' }, { id: 'a1', sure: true }])
  })
  it('opens without a question when it is harmless', async () => {
    app.answer = () => ({ opened: true })
    await open(file)
    expect([app.asked, opens()]).toEqual([[], [{ id: 'a1' }]])
  })
  it('tells whether it was deleted', async () => {
    app.yes = false
    expect(await remove(file)).toBe(false)
    app.yes = true
    expect(await remove(file)).toBe(true)
    app.answer = () => { throw new Error('attachment_not_found') }
    expect(await remove(file)).toBe(false)
    expect(app.errors).toEqual(['attachment_not_found'])
  })
})

describe('the focus after a file is deleted', () => {
  const body = { closest: () => null }, question = { closest: () => ({}) }, title = { closest: () => null }
  const page = (activeElement: unknown) => { const d = { body, activeElement }; vi.stubGlobal('document', d); return d }
  it.each([['nothing', body], ['an older place', title]])('goes on once the question has closed and left it on %s', (_where, left) => {
    vi.useFakeTimers()
    const d = page(question), focus = vi.fn()
    passFocus(() => ({ focus }) as unknown as HTMLElement)
    vi.advanceTimersByTime(60)
    expect(focus).not.toHaveBeenCalled()
    d.activeElement = left
    vi.advanceTimersByTime(60)
    expect(focus).toHaveBeenCalledTimes(1)
  })
  it('stays with a person who went elsewhere', () => {
    page(title)
    const focus = vi.fn()
    passFocus(() => ({ focus }) as unknown as HTMLElement)
    expect(focus).not.toHaveBeenCalled()
  })
})
