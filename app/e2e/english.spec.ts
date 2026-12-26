import { join } from 'node:path'
import { _electron, type Page } from '@playwright/test'
import { expect, newProfile, removeProfile, test } from './app'

/** What the app invents in a demo run, and names that stay as they are in every language. */
const OWN = /Açaí|demonstração|Português|português|Aniversário da Bia|Revisão semanal|Almoço|Reunião cancelada/g
/** A web address, which is the same in every language: the "com" of acainotes.com.br is not the Portuguese word. */
const ADDRESS = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+com(?:\.br)?(?![\p{L}\p{N}])(?:\/[\w./-]*)?/giu
/** Letters and words that only Portuguese has. */
const PORTUGUESE = /[ãõçáéíóúâêôà]|\b(não|você|para|com|uma|das|dos|notas?|gravar|conectar|excluir|salvar|abrir|fechar|seu|sua|esta|este|pastas?|pessoas?|nenhum|nenhuma|ainda|arquivos?|enviar|escolha|computador|texto|hoje|ontem|amanhã|dezembro|janeiro)\b/i

/** Every text of the page that a person reads or hears and that is not in English. */
async function leftOver(page: Page, where: string): Promise<string[]> {
  const texts = await page.evaluate(() => {
    const out = new Set<string>()
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
    for (let n: Node | null = walk.currentNode; n; n = walk.nextNode()) {
      if (n instanceof Text) { if (n.parentElement?.closest('[role=log], pre, style, script') == null && n.data.trim()) out.add(n.data.trim()) } else if (n instanceof Element) {
        for (const a of ['aria-label', 'placeholder', 'title', 'alt', 'aria-description']) { const v = n.getAttribute(a)?.trim(); if (v) out.add(v) }
      }
    }
    return [...out]
  })
  expect(texts.length, where).toBeGreaterThan(3)
  return texts.filter((text) => PORTUGUESE.test(text.replace(ADDRESS, '').replace(OWN, ''))).map((text) => `${where}: ${text}`)
}
/** A computer in English, whose owner never opened the settings. */
const start = (profile: string, first: boolean) => {
  const { ACAI_ONBOARDING: _, ...env } = process.env
  return _electron.launch({
    args: ['.', '--lang=en-US'], cwd: join(import.meta.dirname, '..'),
    env: { ...env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile, ...(first ? { ACAI_ONBOARDING: '1' } : {}) } as Record<string, string>,
  })
}

test('a computer in English gets the introduction in English', async () => {
  const profile = newProfile()
  const app = await start(profile, true)
  const found: string[] = []
  try {
    const page = await app.firstWindow(), intro = page.getByRole('dialog')
    await expect(intro.getByRole('heading', { name: 'Welcome to Açaí' })).toBeVisible()
    for (let step = 1; step <= 5; step++) {
      await expect(intro.getByRole('status').filter({ hasText: `Step ${step} of 5` })).toHaveCount(1)
      if (step === 4) {
        // the two that work with an account people already have come first, and say so
        const names = intro.getByRole('button', { name: /^(Connect|Manage) / })
        await expect(names.nth(0)).toHaveAccessibleName(/ Claude$/)
        await expect(names.nth(1)).toHaveAccessibleName(/ ChatGPT$/)
        await expect(intro.getByText('Recommended', { exact: true })).toHaveCount(2)
        await intro.getByRole('button', { name: 'See other options' }).click()
      }
      if (process.env.ACAI_SHOTS) await page.screenshot({ path: join(process.env.ACAI_SHOTS, `en-intro-${step}.png`) })
      found.push(...await leftOver(page, `introduction, step ${step}`))
      if (step < 5) await intro.getByRole('button', { name: 'Continue' }).click()
    }
    await intro.getByRole('button', { name: 'Open the sample note' }).click()
    await expect(intro).toHaveCount(0)
    found.push(...await leftOver(page, 'sample note'))
    expect(found).toEqual([])
  } finally {
    await app.close()
    removeProfile(profile)
  }
})

test('every page is in English on a computer in English', async () => {
  test.slow()
  const profile = newProfile()
  const app = await start(profile, false)
  const found: string[] = []
  try {
    const page = await app.firstWindow()
    const visit = async (path: string) => {
      await page.evaluate((to) => { window.location.hash = to }, path)
      await page.reload()
      await expect(page.getByRole('main')).toBeVisible()
      // what a page asks for arrives a moment later
      await page.waitForTimeout(500)
      if (process.env.ACAI_SHOTS) await page.screenshot({ path: join(process.env.ACAI_SHOTS, `en${path.replace(/\W+/g, '-')}.png`) })
      found.push(...await leftOver(page, path))
    }
    await expect(page.getByRole('button', { name: 'New note' }).first()).toBeVisible()
    for (const path of ['/', '/search', '/tasks', '/chat', '/people', '/connect', '/trash', '/shared', '/team-folders', '/settings']) await visit(path)
    for (const id of ['general', 'profile', 'audio', 'speech', 'ai', 'ai-notes', 'recipes', 'chat-tools', 'around', 'calendar', 'notifications', 'widget', 'dictation', 'shortcuts', 'system', 'transfer', 'your-data', 'privacy', 'app-lock', 'api', 'assistants', 'server', 'first-steps', 'about']) await visit(`/settings/${id}`)
    expect(found).toEqual([])
  } finally {
    await app.close()
    removeProfile(profile)
  }
})

test('a note, its menus and the dialogs of the connections are in English too', async () => {
  test.slow()
  const profile = newProfile()
  const app = await start(profile, false)
  const found: string[] = []
  try {
    const page = await app.firstWindow()
    const main = page.getByRole('main')
    /** Opens each menu of the page, one after another. */
    const menus = async (where: string) => {
      const all = main.locator('button[aria-haspopup=menu]:visible')
      for (let i = 0; i < await all.count(); i++) {
        await all.nth(i).click()
        await expect(page.getByRole('menu')).toBeVisible()
        found.push(...await leftOver(page, `${where}, menu ${i + 1}`))
        await page.keyboard.press('Escape')
        await expect(page.getByRole('menu')).toHaveCount(0)
      }
    }
    await page.getByRole('button', { name: 'New note' }).first().click()
    await page.getByLabel('Note title').fill('Website')
    await menus('new note')
    await main.getByRole('button', { name: 'Record', exact: true }).click()
    // with words in it, the transcript is a button in the note's header as well as an icon above it
    await main.getByRole('button', { name: 'See transcript' }).click()
    await expect(page.getByRole('log', { name: 'Transcript' }).getByRole('article').first()).toBeVisible({ timeout: 20_000 })
    found.push(...await leftOver(page, 'recording'))
    await page.getByRole('button', { name: 'Stop', exact: true }).first().click()
    await expect(main.getByRole('button', { name: 'Continue recording' })).toBeVisible({ timeout: 20_000 })
    await menus('recorded note')
    if (process.env.ACAI_SHOTS) await page.screenshot({ path: join(process.env.ACAI_SHOTS, 'en-note.png') })
    await main.getByRole('button', { name: 'Close transcript' }).click()
    await expect(page.getByRole('complementary', { name: 'Transcript' })).toHaveCount(0)
    await expect(main.getByRole('button', { name: 'See transcript' })).toBeVisible()

    await page.getByRole('button', { name: 'Connect', exact: true }).first().click()
    const connect = main.getByRole('button', { name: /^Connect / })
    await expect(connect.first()).toBeVisible()
    for (let i = 0, n = await connect.count(); i < n; i++) {
      const name = await connect.nth(i).getAttribute('aria-label')
      await connect.nth(i).click()
      await expect(page.getByRole('dialog')).toBeVisible()
      found.push(...await leftOver(page, name ?? ''))
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByRole('dialog')).toBeVisible()
    found.push(...await leftOver(page, 'commands'))
    expect(found).toEqual([])
  } finally {
    await app.close()
    removeProfile(profile)
  }
})
