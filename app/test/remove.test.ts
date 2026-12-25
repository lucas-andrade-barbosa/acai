import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, rmdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isFolder, removeTree } from '@main/lib/remove'
import helper from '@main/lib/remove?modulePath'
import { emptyDir } from '@main/modules/privacy/files'
import { FOLDER_LINKS, hold, makeLink, type Kind } from './links'

const windows = process.platform === 'win32'
/** PowerShell can take long to start on a busy computer. */
const SLOW = 90_000
let root: string, links: string[]
const at = (...p: string[]) => join(root, ...p)
const put = (...p: string[]) => { mkdirSync(at(...p.slice(0, -1)), { recursive: true }); writeFileSync(at(...p), 'x') }

beforeEach(() => { root = realpathSync.native(mkdtempSync(join(tmpdir(), 'acai-remove-'))); links = [] })
afterEach(() => {
  // the links first, one by one, so that cleaning up depends on nothing that is tested here
  for (const l of links) if (lstatSync(l, { throwIfNoEntry: false })) try { unlinkSync(l) } catch { rmdirSync(l) }
  removeTree(root)
})

const KINDS: Kind[] = windows ? [...FOLDER_LINKS, 'dir', 'file'] : ['dir', 'file']
function link(kind: Kind, target: string, path: string): void { makeLink(kind, target, path); links.push(path) }
/** Windows lets only some accounts make symbolic links. The computers that check a change can. */
const can = (kind: Kind): boolean => {
  if (!windows || kind === 'junction' || kind === 'volume') return true
  const dir = mkdtempSync(join(tmpdir(), 'acai-remove-can-')), path = join(dir, 'l')
  try { symlinkSync(dir, path, 'dir'); rmdirSync(path); return true } catch { return false } finally { rmdirSync(dir) }
}
/** A folder with a link in it, and a link of its own, both to things that must stay. */
function scene(kind: Kind): void {
  put('outside', 'kept.txt'); put('outside', 'deeper', 'kept.txt'); put('tree', 'a', 'own.txt')
  const target = kind === 'file' ? at('outside', 'kept.txt') : at('outside')
  link(kind, target, at('tree', 'a', 'link'))
  link(kind, target, at('link'))
}
function expectOnlyLinksGone(): void {
  expect(readdirSync(root)).toEqual(['outside'])
  expect(existsSync(at('outside', 'kept.txt')) && existsSync(at('outside', 'deeper', 'kept.txt'))).toBe(true)
}

describe('removing a folder', () => {
  it.each(KINDS)('never enters a link (%s), inside or as the folder itself', (kind) => {
    if (!can(kind)) return
    scene(kind)
    removeTree(at('tree')); removeTree(at('link'))
    expectOnlyLinksGone()
  })

  // the Node of this computer is built with another library than Electron's, and hides what this is about
  it.each(KINDS)('nor when Electron is what runs it (%s)', (kind) => {
    if (!can(kind)) return
    scene(kind)
    const electron = createRequire(import.meta.url)('electron') as string
    const script = `import(${JSON.stringify(pathToFileURL(helper).href)}).then(({ removeTree }) => { for (const p of process.argv.slice(1)) removeTree(p); process.stdout.write(process.versions.electron) })`
    const ran = execFileSync(electron, ['-e', script, at('tree'), at('link')], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
    expect(ran).toMatch(/^\d+\./)
    expectOnlyLinksGone()
  })

  it('takes a link that leads nowhere, a file, and nothing at all', () => {
    mkdirSync(at('gone')); link(windows ? 'junction' : 'dir', at('gone'), at('tree-link')); rmdirSync(at('gone'))
    put('file')
    for (const name of ['tree-link', 'file', 'never', 'never/there']) removeTree(at(name))
    expect(readdirSync(root)).toEqual([])
  })

  it('takes read-only files, deep folders and any name', () => {
    put('tree', 'a', 'b', 'c', 'reunião 日本 😀.txt'); put('tree', '.hidden'); mkdirSync(at('tree', 'empty'))
    chmodSync(at('tree', '.hidden'), 0o444)
    removeTree(at('tree'))
    expect(readdirSync(root)).toEqual([])
  })

  it.runIf(windows)('leaves what another program holds, takes the rest and says so; and waits for it when asked to', async () => {
    for (const f of ['a', 'held', 'z']) put('tree', f)
    const held = await hold(at('tree', 'held'))
    try {
      expect(() => removeTree(at('tree'))).toThrow(expect.objectContaining({ code: 'EBUSY' }))
      expect(readdirSync(at('tree'))).toEqual(['held'])
      held.release()
      removeTree(at('tree'), 20)
      expect(existsSync(at('tree'))).toBe(false)
    } finally { await held.stop() }
  }, SLOW)

  it.runIf(windows).each(FOLDER_LINKS)('does not enter a link that another program holds (%s)', async (kind) => {
    put('outside', 'kept.txt'); put('audio', 'note', 'sound.wav')
    link(kind, at('outside'), at('audio', 'link'))
    const held = await hold(at('audio', 'link'))
    try {
      expect(() => removeTree(at('audio', 'link'))).toThrow()
      expect(emptyDir(at('audio'))).toBe(1)
      expect(readdirSync(at('audio'))).toEqual(['link'])
      expect(readdirSync(at('outside'))).toEqual(['kept.txt'])
    } finally { await held.stop() }
    removeTree(at('audio'))
    expect(readdirSync(root)).toEqual(['outside'])
    expect(readdirSync(at('outside'))).toEqual(['kept.txt'])
  }, SLOW)

  it.runIf(windows)('knows a folder written in other letters, and the top of a disk', () => {
    put('tree', 'a')
    expect(isFolder(root.slice(0, 3))).toBe(true)
    expect(isFolder(at('nowhere', 'tree'))).toBe(false)
    removeTree(at('TREE'))
    expect(readdirSync(root)).toEqual([])
  })
})

it.each(FOLDER_LINKS)('“delete everything” empties a folder the person moved to another disk, and nothing linked from inside it (%s)', (kind) => {
  put('disk', 'note', 'sound.wav'); put('outside', 'kept.txt')
  link(kind, at('outside'), at('disk', 'link')); link(kind, at('disk'), at('audio'))
  expect(emptyDir(at('audio'))).toBe(0)
  expect(readdirSync(at('disk'))).toEqual([])
  expect(existsSync(at('audio')) && existsSync(at('outside', 'kept.txt'))).toBe(true)
})

/** The one way to remove a folder is `lib/remove`: see there why. */
it('no code of the app removes a folder with what is in it by itself', () => {
  const src = resolve('src')
  const found = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    .filter((f) => /\brm(dir)?(Sync)?\s*\((\$\{[^}]*\}|[^;{}])*\{[^}]*\brecursive\b/.test(readFileSync(join(src, f), 'utf8').replace(/^\s*(\/?\*|\/\/).*$/gm, '')))
  expect(found).toEqual([])
})
