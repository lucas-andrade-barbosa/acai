/** A folder on this computer: an Obsidian vault or any place for Markdown files. */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { Text } from '@shared/contracts/connectors'
import { yaml } from '../format'
import type { NoteExport } from '../note'
import { action, DeliveryError, type ProviderModule } from '../provider'

/** A name any system accepts. */
export const fileName = (s: string): string =>
  s.replace(/[<>:"/\\|?*\u0000-\u001f#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 100).trim() || 'nota'

const two = (n: number): string => String(n).padStart(2, '0')
const day = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}` }

export function markdownFile(note: NoteExport, links: boolean): string {
  const at = note.startedAt ?? note.event?.startsAt ?? note.createdAt
  const list = (key: string, values: string[]) => (values.length ? [`${key}:`, ...values.map((v) => `  - ${yaml(v)}`)] : [])
  return [
    '---',
    `title: ${yaml(note.title)}`,
    `date: ${new Date(at).toISOString()}`,
    ...list('people', note.people.filter((p) => !p.isMe).map((p) => (links ? `[[${fileName(p.name || p.email || '')}]]` : p.name || p.email || ''))),
    ...list('tags', note.tags.map((t) => t.replace(/\s+/g, '-'))),
    `acai_id: ${note.id}`,
    '---',
    '',
    `# ${note.title}`,
    '',
    note.body,
    '',
  ].join('\n')
}

/** The folder the person chose, or one inside it. */
function target(root: string, sub: string): string {
  const dir = resolve(root, sub || '.')
  const inside = relative(root, dir)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new DeliveryError('bad_folder', 'The subfolder must stay inside the chosen folder.')
  return dir
}

/** The note's own file if it was written before, otherwise a name no other note is using. */
function place(dir: string, note: { id: string; base: string }): string {
  const owner = (path: string): string | null => { try { return /^acai_id: (\S+)$/m.exec(readFileSync(path, 'utf8').slice(0, 4000))?.[1] ?? '' } catch { return null } }
  const mine = readdirSync(dir).filter((f) => f.endsWith('.md')).find((f) => owner(join(dir, f)) === note.id)
  const { base } = note
  if (mine) return join(dir, mine)
  for (let i = 1; ; i++) {
    const path = join(dir, `${base}${i > 1 ? ` (${i})` : ''}.md`)
    if (owner(path) === null) return path
  }
}

/** Written aside and renamed, so a sync tool never reads half a note. A failure leaves nothing behind. */
function write(path: string, text: string): void {
  const part = join(dirname(path), `.acai-${randomUUID()}.part`)
  try {
    writeFileSync(part, text, { flag: 'wx' })
    renameSync(part, path)
  } catch (e) {
    try { rmSync(part, { force: true }) } catch { /* the next note sent here tries again */ }
    throw e
  }
}
const PART = /^\.acai-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/
/** The name earlier versions wrote aside with. Other programs may use one like it, so the text has to be the app's as well. */
const OLD_PART = /^\d{4}-\d\d-\d\d .+\.md\.tmp$/, OURS = /^---\ntitle: [^\n]*\ndate: [^\n]*\n(?:[^\n]+\n)*?acai_id: \S+\n---\n/
/** Removes what was left aside when the app closed in the middle. Another computer may share the folder, so what is new stays. */
function removeParts(dir: string): void {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (!f.isFile() || !(PART.test(f.name) || OLD_PART.test(f.name))) continue
    const path = join(dir, f.name)
    try {
      if (statSync(path).mtimeMs < Date.now() - 60_000 && (PART.test(f.name) || OURS.test(readFileSync(path, 'utf8')))) rmSync(path, { force: true })
    } catch { /* in use: the next note sent here tries again */ }
  }
}

function folder(id: string, name: string, description: Text, links: boolean): ProviderModule {
  return {
    provider: {
      id, name, category: 'files', description,
      // the same note always goes to the same file
      idempotent: true,
      auth: { kind: 'fields', fields: [{ id: 'folder', label: { pt: 'Pasta', en: 'Folder' }, type: 'folder' }] },
      async connect({ credentials }) {
        const path = credentials.folder!
        if (!isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new DeliveryError('bad_folder', 'This folder does not exist.')
        const real = resolve(path)
        return { account: basename(path) || path, identity: process.platform === 'win32' ? real.toLowerCase() : real }
      },
      actions: [action({
        id: 'file', label: { pt: 'Salvar arquivo Markdown', en: 'Save a Markdown file' },
        options: [{ id: 'subfolder', label: { pt: 'Subpasta (opcional)', en: 'Subfolder (optional)' }, type: 'text', optional: true, placeholder: 'Reuniões' }],
        also: ['tags'],
        compose: (note) => ({
          id: note.id, base: `${day(note.startedAt ?? note.event?.startsAt ?? note.createdAt)} ${fileName(note.title)}`, content: markdownFile(note, links),
        }),
        show: (file) => file.content,
        async run({ connection, payload, options }) {
          const root = connection.credentials.folder!
          if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new DeliveryError('bad_folder', 'The folder is no longer there.')
          const dir = target(root, options.subfolder ?? '')
          try {
            mkdirSync(dir, { recursive: true })
            removeParts(dir)
            write(place(dir, payload), payload.content)
          } catch (e) {
            if (e instanceof DeliveryError) throw e
            throw new DeliveryError('bad_folder', 'The file could not be written in this folder.', 'maybe')
          }
          return {}
        },
      })],
    },
  }
}

export default [
  folder('obsidian', 'Obsidian', { pt: 'Salve as reuniões no seu cofre, com propriedades e links para as pessoas.', en: 'Save meetings in your vault, with properties and links to people.' }, true),
  folder('markdown', 'Markdown (.md)', { pt: 'Salve cada reunião como arquivo .md em uma pasta (Drive, OneDrive, Dropbox…).', en: 'Save each meeting as a .md file in a folder (Drive, OneDrive, Dropbox…).' }, false),
] satisfies ProviderModule[]
