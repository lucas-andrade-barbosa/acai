import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { expect, keys, mac, test } from './app'

const bar = (page: Page) => page.getByRole('group', { name: 'Gravação' })
const log = (page: Page) => page.getByRole('log', { name: 'Transcrição' })
async function record(page: Page) {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(bar(page)).toContainText('Gravando')
}

test('records a conversation, pauses, goes on and stops', async ({ page }) => {
  await record(page)
  await expect(log(page).getByRole('article', { name: /^Eu/ }).first()).toContainText('Vamos começar pela proposta do novo site.')
  await expect(log(page).getByRole('article', { name: /^Outros/ }).first()).toContainText('doze mil reais')
  await page.getByRole('button', { name: 'Pausar' }).click()
  await expect(bar(page)).toContainText('Em pausa')
  const paused = await bar(page).getByRole('timer').textContent()
  await page.waitForTimeout(1300)
  expect(await bar(page).getByRole('timer').textContent()).toBe(paused)
  await page.getByRole('button', { name: 'Retomar' }).click()
  await expect(bar(page)).toContainText('Gravando')
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
  await expect(log(page)).toContainText('Vamos começar pela proposta')
})

test('after the end, the note says that words are still being written, or that none were heard', async ({ page, electronApp }) => {
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(bar(page)).toContainText('Gravando')
  const id = await page.evaluate(async () => ((await window.acai.invoke('notes.list', {})) as { value: { id: string }[] }).value[0]!.id)
  const tell = (more: Record<string, unknown>) => electronApp.evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'recording:changed', { state: 'idle', noteId: null, startedAt: null, elapsedMs: 0, keeping: null, interrupted: [], writing: [], problem: null, ...s })
  }, more)
  await expect(page.getByRole('timer')).toHaveText(/0:0[4-9]/, { timeout: 15_000 })
  await tell({ state: 'recording', noteId: id, startedAt: Date.now(), problem: { code: 'speech_behind', source: null } })
  await expect(page.getByRole('alert')).toContainText('aparecem aos poucos')
  await page.screenshot({ path: 'test-results/shots/recording-behind.png' })
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
  await tell({ writing: [id] })
  await expect(page.getByRole('status').filter({ hasText: 'Ainda escrevendo o que foi dito' })).toBeVisible()
  await page.screenshot({ path: 'test-results/shots/recording-writing.png' })
  await tell({})
  await expect(page.getByText('Ainda escrevendo o que foi dito')).toHaveCount(0)
  // words were heard in this one
  await expect(page.getByText('Nenhuma fala foi ouvida')).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(bar(page)).toContainText('Gravando')
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
  // the voices of the demonstration speak from the first moment, so this one is made as if they had not
  const silent = await page.evaluate(async () => ((await window.acai.invoke('notes.list', {})) as { value: { id: string }[] }).value[0]!.id)
  const db = new DatabaseSync(join(await electronApp.evaluate(({ app }) => app.getPath('userData')), 'acai.sqlite'))
  db.prepare('DELETE FROM segments WHERE note_id = ?').run(silent)
  db.prepare("UPDATE recording_sessions SET no_words = 'silence' WHERE note_id = ?").run(silent)
  db.close()
  await page.reload()
  await page.getByRole('button', { name: /^Sem título/ }).first().click()
  await expect(page.getByText('Nenhuma fala foi ouvida')).toBeVisible()
  await page.screenshot({ path: 'test-results/shots/recording-nothing.png' })
  await page.getByRole('button', { name: 'Conferir o microfone' }).click()
  await expect(page.getByRole('heading', { name: 'Áudio', level: 1 })).toBeVisible()
})

test('the smallest window says that a recording goes on, and leads to it', async ({ page }) => {
  await record(page)
  await page.setViewportSize({ width: 420, height: 480 })
  const side = page.getByRole('button', { name: `Barra lateral (${keys('Ctrl+S')})` }), status = page.getByRole('button', { name: /^Gravando\. / })
  await expect(status).toHaveCount(0)
  await side.click()
  await expect(side).toBeFocused()
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Início' }).click()
  await expect(status).toContainText(/\d:\d\d/)
  await expect(side).toHaveAttribute('aria-expanded', 'false')
  // the screen already open closes it too
  await side.click()
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Início' }).click()
  await expect(side).toHaveAttribute('aria-expanded', 'false')
  await page.screenshot({ path: test.info().outputPath('small.png') })
  await status.click()
  await expect(bar(page)).toBeVisible()
})

/** The computer's sound stops during the invented recording, or comes back. */
const trouble = (app: ElectronApplication, code: string | null) => app.evaluate((_e, c) => { (globalThis as unknown as { acaiSound: { report(side: string, code: string | null): void } }).acaiSound.report('system', c) }, code)
/** The bar and what it warns of are whole in the window, under the panel and over none of it. */
async function apart(page: Page, panel: string, ...bottom: Locator[]) {
  const box = async (l: Locator) => { const b = (await l.boundingBox())!; return { top: b.y, bottom: b.y + b.height, left: b.x, right: b.x + b.width } }
  const side = await box(page.getByRole('complementary', { name: panel, exact: true })), view = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  for (const l of [bar(page), ...bottom]) {
    const b = await box(l)
    expect(b.top).toBeGreaterThanOrEqual(side.bottom)
    expect(b.bottom).toBeLessThanOrEqual(view.height)
    expect(b.left).toBeGreaterThanOrEqual(side.left)
    expect(b.right).toBeLessThanOrEqual(side.right)
  }
}
const themes = async (page: Page, name: string) => {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    await page.screenshot({ path: test.info().outputPath(`${name}-${theme}.png`), animations: 'disabled' })
  }
}

test('in a narrow window the recording is seen, paused and stopped under the open transcript', async ({ page, electronApp }) => {
  await page.setViewportSize({ width: 700, height: 480 })
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  const tell = page.getByRole('note').filter({ hasText: 'Avise as pessoas' })
  await expect(bar(page).getByRole('timer')).toHaveText(/\d:\d\d/)
  await expect(tell).toBeVisible()
  await expect(log(page)).toContainText('A Marina revisa os textos até sexta-feira.', { timeout: 15_000 })
  await apart(page, 'Transcrição', tell)
  await themes(page, 'narrow-tell')
  await tell.getByRole('button', { name: 'Fechar' }).click()
  await expect(tell).toHaveCount(0)

  // a long warning makes the list shorter, and its last line stays in sight
  const list = () => log(page).evaluate((el) => ({ scrolls: el.scrollHeight > el.clientHeight, left: el.scrollHeight - el.scrollTop - el.clientHeight < 2 }))
  await trouble(electronApp, 'system_stopped')
  const warning = page.getByRole('alert').filter({ hasText: 'O som do computador não voltou.' })
  await expect(warning).toBeVisible()
  await expect.poll(list).toEqual({ scrolls: true, left: true })
  await apart(page, 'Transcrição', warning)
  await themes(page, 'narrow-warning')
  await trouble(electronApp, null)

  await bar(page).getByRole('button', { name: 'Pausar' }).click()
  await expect(bar(page)).toContainText('Em pausa')
  await bar(page).getByRole('button', { name: 'Retomar' }).click()
  await expect(bar(page)).toContainText('Gravando')
  await bar(page).getByRole('button', { name: 'Encerrar' }).click()
  // nothing recorded: the panel has the whole place again
  await expect(bar(page)).toHaveCount(0)
  const panel = page.getByRole('complementary', { name: 'Transcrição' })
  await expect.poll(async () => { const b = (await panel.boundingBox())!; return b.y + b.height }).toBe(480)
  await expect(log(page)).toContainText('Vamos começar pela proposta')
  await page.getByRole('button', { name: 'Voltar à nota' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
})

test('in a narrow window the recording is seen under the chat, whose field stays free', async ({ page, electronApp }) => {
  await page.evaluate(() => window.acai.invoke('ai.setKey', { provider: 'openai', key: 'test-key' }))
  await page.setViewportSize({ width: 700, height: 700 })
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const field = page.getByRole('textbox', { name: 'Pergunte algo' }), tell = page.getByRole('note').filter({ hasText: 'Avise as pessoas' })
  await expect(tell).toBeVisible()
  await apart(page, 'Perguntar sobre esta nota', tell)
  await themes(page, 'narrow-chat')
  await trouble(electronApp, 'system_stopped')
  const warning = page.getByRole('alert').filter({ hasText: 'O som do computador não voltou.' })
  await expect(warning).toBeVisible()
  await apart(page, 'Perguntar sobre esta nota', warning)
  await field.click()
  await field.fill('O que ficou decidido?')
  await page.getByRole('button', { name: 'Enviar' }).click({ trial: true })
  await themes(page, 'narrow-chat-warning')
  await trouble(electronApp, null)
  await bar(page).getByRole('button', { name: 'Pausar' }).click()
  await expect(bar(page)).toContainText('Em pausa')

  await page.setViewportSize({ width: 420, height: 480 })
  await apart(page, 'Perguntar sobre esta nota', tell)
  await field.click()
  await themes(page, 'smallest-chat')
  // warnings taller than there is room for scroll, and the buttons and the field stay
  await tell.evaluate((el) => { el.style.minHeight = '500px' })
  await apart(page, 'Perguntar sobre esta nota')
  await field.click()
  await tell.getByRole('button', { name: 'Fechar' }).click()
  await expect(tell).toHaveCount(0)
  await bar(page).getByRole('button', { name: 'Encerrar' }).click()
  await expect(bar(page)).toHaveCount(0)

  // in a wide window the bar floats under the note, beside the panel
  await page.setViewportSize({ width: 1200, height: 700 })
  await page.getByRole('button', { name: 'Continuar gravação' }).click()
  await expect(bar(page)).toContainText('Gravando')
  const b = (await bar(page).boundingBox())!, p = (await page.getByRole('complementary', { name: 'Perguntar sobre esta nota' }).boundingBox())!
  expect(b.y + b.height).toBe(700 - 16)
  expect(p.y + p.height).toBe(700)
  const note = (await page.locator('main').boundingBox())!
  expect(Math.abs(b.x + b.width / 2 - (note.x + p.x) / 2)).toBeLessThanOrEqual(1)
  await themes(page, 'wide-chat')
})

test('keeps showing the recording from another page', async ({ page }) => {
  await record(page)
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: /Gravando/ }).click()
  await expect(bar(page)).toBeVisible()
  // a second note asks before taking over
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Encerrar e gravar aqui' }).click()
  await expect(bar(page)).toContainText('Gravando')
})

test('searches, copies, goes to a time and deletes lines', async ({ page, electronApp }) => {
  await record(page)
  await expect(log(page)).toContainText('A Marina revisa os textos até sexta-feira.', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()

  await log(page).press('ControlOrMeta+f')
  await page.getByRole('textbox', { name: 'Buscar na transcrição' }).fill('REVIS')
  await expect(page.getByRole('search').getByRole('status')).toHaveText('1 de 2')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('search').getByRole('status')).toHaveText('2 de 2')
  await expect(log(page).locator('mark[data-current]')).toHaveText('revis')
  await page.keyboard.press('Escape')

  // naming whoever is on the other side changes all they said
  await log(page).getByRole('button', { name: 'Outros' }).first().click()
  await page.getByRole('textbox', { name: 'Nome da pessoa' }).fill('Marina')
  await page.keyboard.press('Enter')
  await expect(log(page).getByRole('button', { name: 'Marina' }).first()).toBeVisible()
  await expect(log(page).getByRole('button', { name: 'Outros' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Copiar transcrição' }).click()
  await expect(page.getByText('Copiado')).toBeVisible()
  const copied = await electronApp.evaluate(({ clipboard }) => clipboard.readText())
  expect(copied).toContain('[0:00] Eu: Bom dia, pessoal.')

  const panel = page.getByRole('complementary', { name: 'Transcrição' })
  await panel.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Ir para um horário' }).click()
  await page.getByRole('textbox', { name: 'Ir para um horário' }).fill('0:02')
  await page.keyboard.press('Enter')
  await expect(log(page).locator('[data-target]')).toContainText('doze mil reais')

  const line = log(page).getByText('Quem cuida da revisão')
  // the buttons are there while the pointer is on the line. A window that another test opens over this one makes
  // Windows report the computer's own pointer, which stands elsewhere: then point at the line again
  await expect(async () => {
    await line.hover({ timeout: 2000 })
    await log(page).locator('[data-line]', { hasText: 'Quem cuida da revisão' }).getByRole('button', { name: 'Excluir fala' }).click({ timeout: 2000 })
  }).toPass({ timeout: 30_000 })
  await expect(line).toBeHidden()
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect(line).toBeVisible()

  await panel.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Selecionar falas' }).click()
  await page.getByRole('checkbox', { name: /Quem cuida/ }).check()
  await page.getByRole('checkbox', { name: /doze mil/ }).check()
  await expect(page.getByText('2 falas selecionadas')).toBeVisible()
  await panel.getByRole('button', { name: 'Excluir', exact: true }).click()
  await expect(line).toBeHidden()

  await panel.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Excluir transcrição' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click()
  await expect(page.getByText('Nada transcrito ainda')).toBeVisible()
})

test('shows what was hidden for repeating the other side, and brings it back', async () => {
  // the app starts twice here
  test.setTimeout(120_000)
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const launch = () => _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  let app = await launch()
  try {
    const first = await app.firstWindow()
    await first.getByRole('button', { name: 'Nova nota' }).click()
    await expect(first.getByRole('button', { name: 'Gravar' })).toBeVisible()
    await app.close()
    const db = new DatabaseSync(join(profile, 'acai.sqlite'))
    const { id } = db.prepare('SELECT id FROM notes').get() as { id: string }
    const add = db.prepare('INSERT INTO segments (id, note_id, source, speaker, voice, start_ms, end_ms, text, hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    add.run('a', id, 'system', 'Pessoa 1', 'n:1:x', 0, 3000, 'O frete sai na quinta de manhã.', 0)
    add.run('b', id, 'mic', null, 'r:x', 200, 3200, 'O frete sai na quinta de manhã.', 1)
    add.run('c', id, 'system', 'Pessoa 2', 'n:2:x', 4000, 7000, 'Quem recebe a carga é a Lúcia.', 0)
    add.run('d', id, 'mic', null, 'r:x', 4200, 7200, 'Quem recebe a carga é a Lúcia.', 1)
    add.run('e', id, 'mic', null, 'r:x', 8000, 9000, 'Combinado.', 0)
    db.close()

    await expect(async () => { app = await launch() }).toPass({ timeout: 30_000 })
    const page = await app.firstWindow()
    await page.getByRole('button', { name: /Nova nota|Sem título/ }).first().waitFor()
    await page.evaluate((to) => { location.hash = to }, `/note/${id}?panel=transcript`)
    await page.reload()
    await expect(log(page)).toContainText('Combinado.')
    const lines = log(page).locator('[data-line]')
    await expect(lines).toHaveCount(3)
    await expect(page.getByText('2 falas repetidas ocultadas')).toBeVisible()
    await page.getByRole('button', { name: 'Mostrar', exact: true }).click()
    await expect(lines).toHaveCount(5)
    await lines.nth(1).getByRole('button', { name: 'Trazer de volta' }).click()
    await expect(page.getByText('1 fala repetida ocultada')).toBeVisible()
    await page.getByRole('button', { name: 'Trazer todas de volta' }).click()
    await expect(page.getByText(/repetidas? ocultadas?/)).toHaveCount(0)
    await expect(lines).toHaveCount(5)

    // the same name for two voices, then one of them corrected
    const name = async (from: string, to: string) => {
      await log(page).getByRole('button', { name: from, exact: true }).last().click()
      await page.getByRole('textbox', { name: 'Nome da pessoa' }).fill(to)
      await page.getByRole('button', { name: 'Salvar' }).click()
    }
    await name('Pessoa 1', 'Lúcia')
    await name('Pessoa 2', 'Lúcia')
    await expect(log(page).getByRole('button', { name: 'Lúcia', exact: true })).toHaveCount(2)
    await name('Lúcia', '')
    await expect(log(page).getByRole('button', { name: 'Pessoa 2', exact: true })).toHaveCount(1)
    await expect(log(page).getByRole('button', { name: 'Lúcia', exact: true })).toHaveCount(1)
  } finally {
    await app.close().catch(() => undefined)
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the system to clean */ }
  }
})

test('a transcript of 3,000 lines opens fast, follows links and does not slow down a recording', async () => {
  // the app starts twice here
  test.setTimeout(150_000)
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const launch = () => _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  let app = await launch()
  try {
    const first = await app.firstWindow()
    await first.getByRole('button', { name: 'Nova nota' }).click()
    await expect(first.getByRole('button', { name: 'Gravar' })).toBeVisible()
    await app.close()

    const db = new DatabaseSync(join(profile, 'acai.sqlite'))
    const { id } = db.prepare('SELECT id FROM notes').get() as { id: string }
    const add = db.prepare("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final, redacted) VALUES (?, ?, ?, ?, ?, ?, 1, 0)")
    db.exec('BEGIN')
    for (let i = 0; i < 3000; i++) add.run(`line-${i}`, id, i % 3 ? 'system' : 'mic', i * 4000, i * 4000 + 3500, `Frase inventada número ${i}, com algumas palavras a mais.`)
    db.exec('COMMIT')
    db.close()

    await expect(async () => { app = await launch() }).toPass({ timeout: 30_000 })
    const page = await app.firstWindow()
    await page.getByRole('button', { name: /Nova nota|Sem título/ }).first().waitFor()
    // a line is marked for a moment only, which a slow computer can miss: the page keeps which ones were
    await page.addInitScript(() => {
      const marked: string[] = (window as unknown as { marked: string[] }).marked = []
      new MutationObserver(() => { for (const el of document.querySelectorAll('[data-target]')) if (!marked.includes(el.id)) marked.push(el.id) })
        .observe(document, { subtree: true, childList: true, attributeFilter: ['data-target'] })
    })
    /** Follows a link in a page that starts anew. It must mark that line, no other, and leave it in view. */
    const follow = async (link: string, line: string) => {
      await page.evaluate((to) => { location.hash = to }, `/note/${id}?panel=transcript${link}`)
      await page.reload()
      await expect.poll(() => page.evaluate(() => (window as unknown as { marked: string[] }).marked), { timeout: 15_000 }).toEqual([`line-${line}`])
      await expect(page.locator(`[id="line-${line}"]`)).toBeInViewport()
    }
    await follow('&line=line-1500', 'line-1500')
    await follow('&t=8001000', 'line-2000')
    // buttons exist only where the person is
    expect(await log(page).getByRole('button', { name: 'Excluir fala' }).count()).toBe(0)

    await bar(page).or(page.getByRole('button', { name: /Gravar|Continuar gravação/ })).last().click()
    // the line itself: when words are not there yet, looking for them in the whole transcript makes Playwright describe
    // all 3,000 lines for its error message, which holds the page for 6 to 9 s each time
    await expect(log(page).locator('[data-line]', { hasText: 'Bom dia, pessoal.' })).toHaveCount(1, { timeout: 15_000 })
    // how much of three seconds of talking goes to drawing, and how often words changed meanwhile
    const { busy, changes } = await page.evaluate(() => new Promise<{ busy: number; changes: number }>((done) => {
      let spent = 0, changes = 0
      const tasks = new PerformanceObserver((l) => { for (const e of l.getEntries()) spent += e.duration })
      tasks.observe({ entryTypes: ['longtask'] })
      const words = new MutationObserver(() => { changes++ })
      words.observe(document.querySelector('[role=log]')!, { subtree: true, characterData: true, childList: true })
      setTimeout(() => { tasks.disconnect(); words.disconnect(); done({ busy: spent / 3000, changes }) }, 3000)
    }))
    expect(changes).toBeGreaterThan(5)
    expect(busy).toBeLessThan(0.5)
  } finally {
    await app.close().catch(() => undefined)
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the system to clean */ }
  }
})

test('a recording cut short by a crash is offered again', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'acai-e2e-'))
  const env = { ...process.env, ACAI_FAKE: '1', ACAI_BACKGROUND: '1', ACAI_USER_DATA: profile } as Record<string, string>
  const launch = () => _electron.launch({ args: ['.', '--lang=pt-BR'], cwd: join(import.meta.dirname, '..'), env })
  let second: ElectronApplication | undefined
  try {
    const first = await launch()
    const page = await first.firstWindow()
    await record(page)
    await expect(log(page)).toContainText('Bom dia, pessoal.')
    // end the main process itself, which may not be the process that was launched
    const pid = await first.evaluate(() => process.pid)
    process.kill(pid, 'SIGKILL')
    await expect.poll(() => { try { process.kill(pid, 0); return 'running' } catch { return 'gone' } }).toBe('gone')

    // the killed app's helpers can hold its profile for a moment, and a second app then steps back
    await expect(async () => { second = await launch() }).toPass({ timeout: 30_000 })
    const again = await second!.firstWindow()
    await expect(again.getByRole('button', { name: /Uma gravação foi interrompida/ })).toBeVisible()
    // the list does not show it as being recorded now
    await expect(again.locator('[data-row]').first()).toBeVisible()
    await expect(again.locator('[data-row] .bg-rec')).toHaveCount(0)
    await again.getByRole('button', { name: /Uma gravação foi interrompida/ }).click()
    await again.getByRole('button', { name: 'Transcrição', exact: true }).click()
    await expect(log(again)).toContainText('Bom dia, pessoal.')
    await again.getByRole('button', { name: 'Continuar gravação' }).click()
    await expect(bar(again)).toContainText('Gravando')
  } finally {
    await second?.close()
    // helpers of the killed app may hold its files a little longer; a leftover folder says nothing about the app
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* left for the system to clean */ }
  }
})

test('closing the window keeps recording, and the tray brings it back or stops it', async ({ page, electronApp }) => {
  type TrayItem = { label?: string; click?: () => void }
  // the app's own window; while it is hidden the small recording window is there as well
  const main = await electronApp.browserWindow(page)
  const visible = () => main.evaluate((w) => w.isVisible()), mainId = await main.evaluate((w) => w.id)
  const labels = () => electronApp.evaluate(() => (globalThis as unknown as { acaiTray: { menu: TrayItem[] } }).acaiTray.menu.map((i) => i.label))
  const tray = (label: string) => electronApp.evaluate((_electron, label) => {
    const item = (globalThis as unknown as { acaiTray: { menu: TrayItem[] } }).acaiTray.menu.find((i) => i.label === label)!
    setTimeout(() => item.click!(), 0)
  }, label)
  await record(page)
  await expect(log(page).getByRole('article').first()).toBeVisible()
  await expect.poll(visible, { timeout: 30_000 }).toBe(true)
  // once in a few hundred times the page sleeps from the moment its window is hidden until it is seen again: Playwright would wait
  // for it after a click, so the button is pressed by the page a moment later, and what is hidden is asked of the app itself
  // on a Mac the button belongs to the system, out of the page's reach
  const close = () => mac ? main.evaluate((w) => { setTimeout(() => w.close(), 0) }) : page.getByRole('button', { name: 'Fechar', exact: true }).first().evaluate((button: HTMLElement) => { setTimeout(() => button.click(), 0) })
  await close()
  await expect.poll(visible).toBe(false)
  // hidden, it still writes down what is said
  const ask = <T>(name: string, input?: unknown) => electronApp.evaluate(async ({ BrowserWindow, ipcMain }, [id, name, input]) => {
    const w = BrowserWindow.fromId(id)!
    const invoke = (ipcMain as unknown as { _invokeHandlers: Map<string, (e: unknown, name: string, input: unknown) => Promise<{ value: unknown }>> })._invokeHandlers.get('acai:invoke')!
    return (await invoke({ sender: w.webContents, senderFrame: w.webContents.mainFrame }, name, input)).value
  }, [mainId, name, input] as const) as Promise<T>
  const saved = async () => {
    const { noteId } = await ask<{ noteId: string }>('recording.state')
    return (await ask<{ text: string; final: boolean }[]>('recording.transcript', { noteId })).filter((l) => l.final).map((l) => l.text)
  }
  const before = (await saved()).length
  await expect.poll(async () => (await saved()).length, { timeout: 20_000 }).toBeGreaterThan(before + 1)
  const last = (await saved()).at(-1)!
  await tray('Abrir o Açaí')
  await expect.poll(visible).toBe(true)
  await expect(bar(page)).toContainText('Gravando')
  await expect(log(page)).toContainText(last)
  await close()
  await expect.poll(visible).toBe(false)
  expect(await labels()).toContain('Parar gravação')
  await tray('Parar gravação')
  await expect.poll(async () => (await ask<{ state: string }>('recording.state')).state).toBe('idle')
  await tray('Abrir o Açaí')
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()
})

test('offers the names given in an earlier meeting with the same people', async ({ page }) => {
  const meeting = async () => {
    await page.getByRole('button', { name: 'Início' }).first().click()
    await record(page)
    await page.evaluate(async () => {
      const { value } = await window.acai.invoke('recording.state', undefined) as { value: { noteId: string } }
      await window.acai.invoke('notes.setPeople', { id: value.noteId, people: [{ name: 'Clara Reis', email: 'clara@cliente.example' }, { name: 'Davi Melo', email: 'davi@cliente.example' }] })
    })
    await expect(log(page).getByRole('button', { name: 'Outros' }).first()).toBeVisible()
    await log(page).getByRole('button', { name: 'Outros' }).first().click()
  }
  const dialog = page.getByRole('dialog', { name: 'Quem está falando?' }), before = dialog.getByRole('group', { name: /reuniões anteriores/ })
  await meeting()
  await expect(dialog.getByRole('button', { name: 'Clara Reis' })).toBeVisible()
  await expect(before).toHaveCount(0)
  await dialog.getByRole('textbox', { name: 'Nome da pessoa' }).fill('Clarinha')
  await page.keyboard.press('Enter')
  await expect(log(page).getByRole('button', { name: 'Clarinha' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(page.getByRole('button', { name: 'Continuar gravação' })).toBeVisible()

  await meeting()
  await expect(before.getByRole('button')).toHaveText(['Clarinha'])
  for (const theme of ['light', 'dark']) for (const width of [1200, 700]) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await page.setViewportSize({ width, height: 820 })
    await page.screenshot({ path: test.info().outputPath(`names-${theme}-${width}.png`), animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1200, height: 820 })
  // only offered: the voice has no name until one is chosen
  await expect(dialog.getByRole('textbox', { name: 'Nome da pessoa' })).toHaveValue('')
  await before.getByRole('button', { name: 'Clarinha' }).click()
  await expect(log(page).getByRole('button', { name: 'Clarinha' }).first()).toBeVisible()
  await expect(log(page).getByRole('button', { name: 'Outros' })).toHaveCount(0)
})
