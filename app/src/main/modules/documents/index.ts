import { existsSync, mkdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, shell, type SaveDialogOptions } from 'electron'
import { z } from 'zod'
import { AppError } from '@shared/contract'
import { documentsContract, FORMATS, MOST_AT_ONCE, partsSchema, type Format, type Parts } from '@shared/contracts/documents'
import { docToMarkdown, docToPlain } from '@shared/doc'
import { docToHtml } from '@shared/html'
import { clock } from '@shared/text'
import type { Doc, DocNode } from '@shared/types'
import { defineModule } from '../../core/module'
import { writeFailure, writeWhole } from '../../files'
import { appLanguage, type Lang } from '../../language'
import { toSrt, toVtt } from '../transfer/subtitles'
import { compose, fileName, localIso, markdownFile, titleOf } from './compose'
import { docToDocx, readPicture } from './docx'
import { IMAGE_TYPES } from '../attachments/service'
import { removeOldPages } from './leftovers'
import { outgoing, type Image } from './pictures'
import { redraw, toPdf, toPrinter } from './page'
import { Copies, spokenLines } from './service'
import { migrations, Versions } from './versions'
import { words } from './words'

export default defineModule({
  id: 'documents',
  migrations,
  settings: {
    'documents.parts': partsSchema.default({ userNotes: true, aiNotes: true, people: true, transcript: false }),
    'documents.format': z.enum(FORMATS).default('docx'),
  },
  setup(ctx) {
    const lang = (): Lang => appLanguage(ctx.settings)
    const versions = new Versions(ctx.db, (noteId) => ctx.broadcast(documentsContract, 'versionsChanged', { noteId }))
    const copies = new Copies(ctx.db, () => ctx.use('notes'), () => ctx.use('attachments'), lang, () => { try { return ctx.use('tasks') } catch { return null } })
    ctx.bus.on('note.updated', ({ id, fields }) => { if (fields.includes('userDoc')) versions.keep(id) })

    const load = (id: string, parts: Parts) => {
      const note = ctx.use('notes').get(id)
      const lines = parts.transcript ? spokenLines(ctx.db, id) : []
      return { note, title: titleOf(note, lang()), doc: compose(note, lines, parts, lang(), clock) }
    }
    /** The file behind an image of a note, by the id in its address. */
    const file = (src: string): Picked | null => {
      const id = /^acai-file:\/\/attachment\/([\w-]+)$/.exec(src)?.[1]
      const row = id ? ctx.db.get<Picked>("SELECT path, mime FROM attachments WHERE id = :id AND mime LIKE 'image/%'", { id }) : undefined
      return row && existsSync(row.path) ? row : null
    }
    /** The pictures of a document as they may leave; one that cannot is missing from the map. */
    const pictures = async (doc: Doc, o?: Parameters<typeof outgoing>[2]): Promise<Map<string, Image & { path: string }>> => {
      const out = new Map<string, Image & { path: string }>()
      for (const src of imagesIn(doc)) {
        const f = file(src)
        const image = f && await outgoing({ data: readFileSync(f.path), mime: f.mime }, redraw, o)
        if (f && image) out.set(src, { ...image, path: f.path })
      }
      return out
    }
    const page = async ({ title, doc }: { title: string; doc: Doc }) => {
      const found = await pictures(doc)
      const shown = describeImages(doc, words[lang()].image, (src) => found.has(src))
      return { title, lang: lang(), html: docToHtml(shown, (src) => { const p = found.get(src); return p ? `data:${p.mime};base64,${p.data.toString('base64')}` : null }) }
    }
    const write = async (id: string, format: Format, parts: Parts, path: string): Promise<void> => {
      if (format === 'vtt' || format === 'srt') {
        const lines = spokenLines(ctx.db, id)
        if (!lines.length) throw new AppError('no_transcript', 'This note has no transcript.')
        return writeWhole(path, (format === 'vtt' ? toVtt : toSrt)(lines))
      }
      const { note, title, doc } = load(id, parts)
      if (format === 'pdf') return writeWhole(path, await toPdf(await page({ title, doc })))
      if (format === 'docx') {
        const found = await pictures(doc, { holds: ['image/png', 'image/jpeg', 'image/gif'], upright: true })
        return writeWhole(path, docToDocx(doc, { title, lang: lang(), missing: words[lang()].image, picture: (src) => { const p = found.get(src); return p ? readPicture(p.data) : null } }))
      }
      if (format === 'txt') return writeWhole(path, `${docToPlain(describeImages(doc, words[lang()].image))}\n`)
      const front = { title, date: localIso(note.createdAt), acai_id: note.id, attendees: parts.people ? note.people.map((p) => p.name.split('@')[0]!) : [] }
      await writeMarkdown(path, front, doc, await pictures(doc))
    }
    /** Markdown keeps images in files of their own, in a folder beside it. A failure takes away what was added. */
    const writeMarkdown = async (path: string, front: Parameters<typeof markdownFile>[0], doc: Doc, found: Map<string, Image & { path: string }>): Promise<void> => {
      const folder = `${basename(path).replace(/\.md$/i, '')} - ${words[lang()].images}`, at = join(dirname(path), folder)
      const files = new Map<string, Buffer>()
      // brackets and spaces would end the address early
      const address = (name: string) => encodeURIComponent(name).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29'))
      const linked = mapDoc(describeImages(doc, words[lang()].image, (src) => found.has(src)), (x) => {
        const p = x.type === 'image' ? found.get(String(x.attrs?.src ?? '')) : undefined
        if (!p) return x
        const name = `${basename(p.path, extname(p.path))}${IMAGE_TYPES[p.mime] ?? extname(p.path)}`
        files.set(name, p.data)
        return { ...x, attrs: { ...x.attrs, src: `${address(folder)}/${address(name)}` } }
      })
      const added: string[] = [], made = files.size > 0 && !existsSync(at)
      try {
        if (files.size) mkdirSync(at, { recursive: true })
        for (const [name, data] of files) {
          const to = join(at, name), fresh = !existsSync(to)
          await writeWhole(to, data)
          if (fresh) added.push(to)
        }
        await writeWhole(path, markdownFile(front, linked))
      } catch (e) {
        for (const f of added) rmSync(f, { force: true })
        if (made) try { rmdirSync(at) } catch { /* someone else put something there */ }
        throw e
      }
    }
    const save = async (id: string, format: Format, parts: Parts, path: string): Promise<void> => {
      try { await write(id, format, parts, path) } catch (e) { throw writeFailure(e) }
    }
    let exporting: { stop: boolean } | null = null
    /** what may be shown in its folder */
    const exported = new Set<string>()

    ctx.handle(documentsContract, {
      copy: async ({ id, as, parts }) => {
        const { doc } = load(id, parts)
        // images live inside the app, so a copy has their descriptions
        const plain = describeImages(doc, words[lang()].image)
        if (as === 'markdown') await clipboard.writeText(docToMarkdown(plain, { escape: true }))
        else await clipboard.write([new ClipboardItem({ 'text/plain': docToPlain(plain), 'text/html': docToHtml(plain) })])
      },
      export: async ({ ids, format, parts }, { senderId }) => {
        if (ids.length > MOST_AT_ONCE) throw new AppError('too_many_notes', `Up to ${MOST_AT_ONCE} notes can be exported at once.`)
        if (exporting) throw new AppError('notes_export_running', 'Another export is still running.')
        exporting = { stop: false }
        try {
          const win = BrowserWindow.getAllWindows().find((w) => w.webContents.id === senderId)
          if (ids.length === 1) {
            const note = ctx.use('notes').get(ids[0]!)
            const options: SaveDialogOptions = { defaultPath: join(app.getPath('documents'), `${fileName(titleOf(note, lang()))}.${format}`), filters: [{ name: NAMES[format], extensions: [format] }] }
            const { filePath } = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
            if (!filePath) return null
            await save(note.id, format, parts, filePath)
            exported.add(filePath)
            return { files: 1, total: 1, path: filePath }
          }
          const options = { defaultPath: app.getPath('documents'), properties: ['openDirectory' as const, 'createDirectory' as const] }
          const { filePaths: [folder] } = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
          if (!folder) return null
          const notes = ids.map((id) => ctx.use('notes').get(id))
          let files = 0, silent = 0, failed: string | undefined
          for (const note of notes) {
            if (exporting.stop) break
            const day = new Date(note.startedAt ?? note.createdAt)
            const name = fileName(`${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')} ${titleOf(note, lang())}`)
            // files already there are never replaced
            let path = join(folder, `${name}.${format}`)
            for (let n = 2; existsSync(path); n++) path = join(folder, `${name} (${n}).${format}`)
            try {
              await save(note.id, format, parts, path)
              files++
            } catch (e) {
              const code = e instanceof AppError ? e.code : 'file_not_written'
              if (code === 'no_transcript') silent++
              else if (!files) throw e
              else {
                ctx.log.error('export broke off', e)
                failed = code
                break
              }
            }
            ctx.broadcast(documentsContract, 'exportProgress', { done: files + silent, total: notes.length })
            await new Promise((resolve) => setImmediate(resolve))
          }
          if (!files && silent) throw new AppError('no_transcript', 'These notes have no transcript.')
          exported.add(folder)
          return { files, total: notes.length, path: folder, ...(failed ? { failed } : {}), ...(silent ? { silent } : {}) }
        } finally { exporting = null }
      },
      stopExport: () => { if (exporting) exporting.stop = true },
      info: ({ id }) => ({ transcript: spokenLines(ctx.db, id).length > 0 }),
      print: async ({ id, parts }) => toPrinter(await page(load(id, parts))).catch((e: unknown) => { throw writeFailure(e) }),
      reveal: ({ path }) => { if (!exported.has(path)) throw new AppError('invalid_input', 'unknown file'); shell.showItemInFolder(path) },
      versions: ({ id }) => versions.list(id),
      // the page may load the app's own images by their address
      versionHtml: ({ id, versionId }) => docToHtml(versions.doc(id, versionId), (src) => (/^acai-file:\/\/attachment\/[\w-]+$/.test(src) ? src : null)),
      restoreVersion: ({ id, versionId }) => {
        const doc = versions.doc(id, versionId)
        // the text being replaced stays in the history
        versions.keep(id)
        versions.close(id)
        ctx.use('notes').update(id, { userDoc: doc })
      },
      duplicate: ({ id }) => copies.duplicate(id),
      merge: ({ ids }) => copies.merge(ids),
    })
  },
  start(ctx) {
    // a test run leaves the folder of this computer alone
    if (ctx.fake) return
    void removeOldPages(app.getPath('temp')).then((count) => { if (count) ctx.log.info('pages of notes left by an earlier version removed', { count }) }, (e: unknown) => ctx.log.error('old pages were not looked for', e))
  },
})

interface Picked { path: string; mime: string }
const NAMES: Record<Format, string> = { docx: 'Word', pdf: 'PDF', md: 'Markdown', txt: 'Text', vtt: 'WebVTT', srt: 'SubRip' }

const mapNodes = (n: DocNode, change: (n: DocNode) => DocNode): DocNode => change(n.content ? { ...n, content: n.content.map((c) => mapNodes(c, change)) } : n)
const mapDoc = (doc: Doc, change: (n: DocNode) => DocNode): Doc => ({ ...doc, content: (doc.content ?? []).map((n) => mapNodes(n, change)) })
const imagesIn = (doc: Doc): Set<string> => {
  const out = new Set<string>()
  mapDoc(doc, (n) => { if (n.type === 'image') out.add(String(n.attrs?.src ?? '')); return n })
  return out
}
/** Each picture that will not be there is named where it was, by its description if it has one. */
const describeImages = (doc: Doc, unnamed: string, kept: (src: string) => boolean = () => false): Doc => mapDoc(doc, (x) => (
  x.type === 'image' && !kept(String(x.attrs?.src ?? '')) ? { type: 'paragraph', content: [{ type: 'text', text: `[${String(x.attrs?.alt || unnamed)}]`, marks: [{ type: 'italic' }] }] } : x))
