import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Parts } from '@shared/contracts/documents'
import { documentsContract } from '@shared/contracts/documents'
import documents from '@main/modules/documents'
import { removeOldPages } from '@main/modules/documents/leftovers'
import notesModule from '@main/modules/notes'
import { RECORDING_MIGRATIONS } from '@main/modules/recording/store'
import { defineModule } from '@main/core/module'
import { testHost } from './helpers'

type Answer = (request: { url: string }) => Response
/** Stands for Electron: a window reads its page from its own session, as the real one does. */
const el = vi.hoisted(() => ({ temp: '', file: '', answer: null as Answer | null, url: '', shown: '', fails: '' as '' | 'load' | 'pdf' | 'print', during: () => {}, open: 0 }))
vi.mock('electron', () => {
  const protocol = { isProtocolHandled: () => !!el.answer, handle: (_scheme: string, answer: Answer) => { el.answer = answer } }
  class BrowserWindow {
    static getAllWindows = () => []
    private gone = false
    constructor(private o: { webPreferences: { session: { protocol: typeof protocol } } }) { el.open++ }
    async loadURL(url: string) {
      expect(this.o.webPreferences.session.protocol).toBe(protocol)
      el.url = url
      if (el.fails === 'load') throw new Error('ERR_FAILED')
      const r = el.answer!({ url })
      expect(r.status).toBe(200)
      el.shown = await r.text()
      el.during()
    }
    webContents = {
      printToPDF: async () => { if (el.fails === 'pdf') throw new Error('no PDF'); return Buffer.from('%PDF-') },
      print: (_o: unknown, done: (printed: boolean, why: string) => void) => { if (el.fails === 'print') done(false, 'failed'); else done(true, '') },
    }
    isDestroyed() { return this.gone }
    destroy() { this.gone = true; el.open-- }
  }
  return {
    app: { getPath: () => el.temp, getSystemLocale: () => 'pt-BR' }, shell: {}, clipboard: {}, BrowserWindow, session: { fromPartition: () => ({ protocol }) },
    dialog: { showSaveDialog: async () => ({ filePath: el.file }) },
  }
})

const PARTS: Parts = { userNotes: true, aiNotes: true, people: true, transcript: false }
const attachments = defineModule({ id: 'attachment-rows', migrations: RECORDING_MIGRATIONS, setup() {} })
const start = (fake: boolean) => testHost([notesModule, attachments, documents], { fake })
/** Everything below a folder, but the database, which is where the text belongs. */
const files = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => !f.startsWith('test.sqlite')).sort()

let t: ReturnType<typeof testHost> | undefined
beforeEach(() => { Object.assign(el, { temp: mkdtempSync(join(tmpdir(), 'acai-test-temp-')), url: '', shown: '', fails: '', during: () => {}, open: 0 }) })
afterEach(async () => { await t?.dispose(); t = undefined; rmSync(el.temp, { recursive: true, force: true }) })

describe('the page of a PDF', () => {
  const ready = () => {
    t = start(true)
    el.file = join(t.dir, 'nota.pdf')
    const notes = t.host.ctx('test').use('notes'), id = notes.create({ title: 'Salário' }).id
    notes.update(id, { userDoc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'texto secreto' }] }] } })
    return { id, api: t.client(documentsContract), before: files(t.dir), dir: t.dir }
  }
  it('is given from memory, and no file ever has it', async () => {
    const { id, api, before, dir } = ready()
    let during: string[][] = []
    el.during = () => { during = [files(el.temp), files(dir)] }
    await api.export({ ids: [id], format: 'pdf', parts: PARTS })
    expect(el.shown).toContain('texto secreto')
    expect(during).toEqual([[], before])
    expect(readFileSync(el.file, 'utf8')).toBe('%PDF-')
    expect(el.answer!({ url: el.url }).status).toBe(404)
    await api.print({ id, parts: PARTS })
    expect(during).toEqual([[], [...before, 'nota.pdf'].sort()])
    expect(el.answer!({ url: el.url }).status).toBe(404)
    expect(el.open).toBe(0)
  })
  it.each(['load', 'pdf', 'print'] as const)('is forgotten when it fails (%s)', async (fails) => {
    const { id, api, before, dir } = ready()
    el.fails = fails
    await expect(fails === 'print' ? api.print({ id, parts: PARTS }) : api.export({ ids: [id], format: 'pdf', parts: PARTS })).rejects.toThrow()
    expect(el.answer!({ url: el.url }).status).toBe(404)
    expect([files(el.temp), files(dir)]).toEqual([[], before])
    expect(el.open).toBe(0)
  })
})

describe('pages an earlier version left in the temporary folder', () => {
  const PAGE = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>Salário</title></head><body>texto secreto</body></html>`
  const id = (n: number) => `0f8fad5b-d9cb-469f-a165-70867728950${n}`
  const put = (name: string, text = PAGE) => writeFileSync(join(el.temp, name), text)
  const OTHERS = ['acai-notas.html', `acai-${id(3)}.txt`, `acai-${id(4)}.html.bak`, `outro-${id(5)}.html`, `acai-${id(6)}.html`, `acai-${id(7)}.html`]
  const fill = () => {
    put(`acai-${id(1)}.html`)
    // closed before the text was in
    put(`acai-${id(2)}.html`, '')
    for (const name of OTHERS.slice(0, 4)) put(name)
    put(OTHERS[4]!, '<!doctype html><html><body>de outro programa</body></html>')
    mkdirSync(join(el.temp, OTHERS[5]!))
  }
  it('are removed, and nothing else is', async () => {
    fill()
    expect(await removeOldPages(el.temp)).toBe(2)
    expect(files(el.temp)).toEqual([...OTHERS].sort())
  })
  it('are removed when the app starts', async () => {
    fill()
    t = start(false)
    await t.host.start()
    await vi.waitFor(() => expect(files(el.temp)).toEqual([...OTHERS].sort()))
  })
  it('are left alone by a test run, which uses the folder of a real computer', async () => {
    fill()
    t = start(true)
    await t.host.start()
    await new Promise((r) => setTimeout(r, 100))
    expect(files(el.temp)).toHaveLength(OTHERS.length + 2)
  })
})
