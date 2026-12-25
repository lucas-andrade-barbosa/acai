import { existsSync, lutimesSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { launch, newProfile, removeProfile } from './app'

/*
 * At start the app clears the folders a cut-off run of Claude Code left in the temporary folder. Run in the app itself,
 * as the Node it carries removes links differently from the one the unit tests run on.
 */
test('clearing old folders touches nothing that is not the app’s own', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acai-e2e-tmp-'))
  const profile = newProfile()
  const outside = join(root, 'outside')
  const temp = join(root, 'temp')
  const old = new Date(Date.now() - 3 * 60 * 60_000)
  const aged = (path: string) => utimesSync(path, old, old)
  const folder = (path: string, file?: string) => { mkdirSync(path, { recursive: true }); if (file) writeFileSync(join(path, file), 'keep'); return path }
  folder(outside, 'precious.txt')
  folder(temp)
  // links named like the app's folders, and one lying inside such a folder
  const links = [join(temp, 'acai-claude-aaaaaa'), join(folder(join(temp, 'acai-claude-bbbbbb')), 'inner')]
  for (const link of links) symlinkSync(outside, link, 'junction')
  lutimesSync(links[0]!, old, old)
  aged(join(temp, 'acai-claude-bbbbbb'))
  aged(folder(join(temp, 'acai-claude-meus documentos'), 'carta.txt'))
  aged(folder(join(temp, 'acai-claude-cccccc'), 'instructions.txt'))

  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  Object.assign(process.env, { TEMP: temp, TMP: temp, TMPDIR: temp })
  let app
  try {
    app = await launch(profile)
    await app.firstWindow()
    await expect.poll(() => existsSync(join(temp, 'acai-claude-cccccc'))).toBe(false)
    expect(existsSync(join(outside, 'precious.txt'))).toBe(true)
    expect(existsSync(join(temp, 'acai-claude-meus documentos', 'carta.txt'))).toBe(true)
  } finally {
    for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
    await app?.close()
    // the links go first: nothing here may follow one either
    for (const link of links) { try { unlinkSync(link) } catch { /* gone */ } }
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    removeProfile(profile)
  }
})
