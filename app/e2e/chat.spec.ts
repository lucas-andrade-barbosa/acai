import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import { fakeAiServer } from '../test/fakes/ai-server'
import { docx, LOCKED, par, pdf } from '../test/fixtures/make-documents'
import { CARET, expect, test } from './app'
import { shots } from './shots'

/** A note with lines in it, made through the same bridge the interface uses. */
async function note(page: Page, title: string, lines: string[]): Promise<string> {
  return page.evaluate(async ([title, lines]) => {
    const made = await window.acai.invoke('notes.create', { title }) as { value: { id: string } }
    await window.acai.invoke('notes.setUserDoc', { id: made.value.id, doc: { type: 'doc', content: lines.map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) } })
    return made.value.id
  }, [title, lines] as const)
}
const mine = async (page: Page, id: string) => (await page.evaluate((i) => window.acai.invoke('notes.get', { id: i }), id) as { value: { userText: string } }).value.userText

test('asks about everything, opens the source and finds the chat again', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Conversar' })).toBeVisible()
  const id = await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais', 'Marina escolhe as telhas'])
  await page.getByRole('button', { name: 'Conversar' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Quanto custa o telhado?')
  await box.press('Enter')
  const answer = page.getByRole('article', { name: 'Resposta' })
  await expect(answer).toContainText('O telhado custa 9.500 reais')
  await expect(page.getByRole('heading', { name: 'Quanto custa o telhado?' })).toBeVisible()

  await answer.getByRole('button', { name: /fonte/ }).click()
  await answer.getByRole('button', { name: 'Fonte 1: Reforma da escola' }).click()
  await expect(page.getByLabel('Título da nota')).toHaveValue('Reforma da escola')
  expect(id).toBeTruthy()

  await page.getByRole('button', { name: 'Conversar' }).click()
  await page.getByRole('button', { name: /^Quanto custa o telhado\?/ }).click()
  await box.fill('Quem ganhou o campeonato?')
  await page.getByRole('button', { name: 'Enviar' }).click()
  await expect(answer).toHaveCount(2)
  await expect(answer.last()).toContainText('Suas notas não falam disso.')
  await page.getByRole('button', { name: 'Responder de novo' }).click()
  await expect(answer).toHaveCount(2)
  await expect(answer.last()).toContainText('Suas notas não falam disso.')
})

test('a source from a transcript says who spoke in the language of the app', async ({ page, electronApp }) => {
  const id = await note(page, 'Barca de volta', ['Horários'])
  const db = new DatabaseSync(join(await electronApp.evaluate(({ app }) => app.getPath('userData')), 'acai.sqlite'))
  db.exec('PRAGMA busy_timeout = 5000')
  const add = db.prepare("INSERT INTO segments (id, note_id, source, start_ms, end_ms, text, final, redacted) VALUES (?, ?, ?, ?, ?, ?, 1, 0)")
  add.run('eu', id, 'mic', 1000, 2000, 'A barca azul sai do cais')
  add.run('outros', id, 'system', 60_000, 61_000, 'A barca azul volta de noite')
  db.close()
  await page.getByRole('button', { name: 'Conversar' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Quando a barca azul sai e volta?')
  await box.press('Enter')
  const answer = page.getByRole('article', { name: 'Resposta' })
  await answer.getByRole('button', { name: /fonte/ }).click()
  await expect(answer.getByText('Eu: A barca azul sai do cais')).toBeVisible()
  await expect(answer.getByText('Outros: A barca azul volta de noite')).toBeVisible()
  await shots(electronApp, page, 'chat-sources')
})

test('asks beside a note, about that note only, and keeps the answer in it', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Conversar' })).toBeVisible()
  await note(page, 'Outra obra', ['O telhado custa 100 reais'])
  const id = await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais'])
  await page.getByText('Reforma da escola').click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Quanto custa o telhado?')
  await box.press('Enter')
  const answer = page.getByRole('article', { name: 'Resposta' })
  await expect(answer).toContainText('9.500')
  await expect(answer).not.toContainText('100 reais')
  await answer.getByRole('button', { name: 'Inserir na nota' }).click()
  const times = async () => (await mine(page, id)).match(/O telhado custa 9\.500 reais/g)?.length
  await expect.poll(times).toBe(2)
  await page.getByRole('button', { name: 'Desfazer' }).click()
  await expect.poll(times).toBe(1)
})

test('says which service gets the question', async ({ page }) => {
  await page.getByRole('button', { name: 'Conversar' }).click()
  await expect(page.getByRole('button', { name: 'Modelo de IA: Demonstração' })).toBeVisible()
  // nothing listens there, and nothing is asked
  await page.evaluate(async () => { await window.acai.invoke('ai.setUrl', { provider: 'custom', url: 'http://127.0.0.1:9' }); await window.acai.invoke('ai.setModel', { tier: 'smart', model: 'custom/meu-modelo' }) })
  await expect(page.getByRole('button', { name: 'Modelo de IA: Outro servidor compatível · meu-modelo' })).toBeVisible()
})

test('a long model name leaves the send button inside the box', async ({ page }) => {
  const id = await note(page, 'Obra', ['O telhado custa 9.500 reais'])
  await page.evaluate(async () => { await window.acai.invoke('ai.setUrl', { provider: 'custom', url: 'http://127.0.0.1:9' }); await window.acai.invoke('ai.setModel', { tier: 'smart', model: 'custom/um-modelo-com-um-nome-bem-comprido-mesmo' }) })
  /** How far the button passes the box around the question, and what is left of the scope's name. */
  const over = () => page.getByRole('button', { name: 'Enviar', exact: true }).evaluate((b) => { const box = b.parentElement!.parentElement!; return b.getBoundingClientRect().right - box.getBoundingClientRect().right })
  /** How far the arrow of the model's button passes the start of the send button. */
  const under = () => page.getByRole('button', { name: 'Enviar', exact: true }).evaluate((b) => b.previousElementSibling!.querySelector('svg')!.getBoundingClientRect().right - b.getBoundingClientRect().left)
  await page.getByRole('button', { name: 'Conversar' }).click()
  await expect(page.getByRole('button', { name: /^Modelo de IA: Outro servidor/ })).toBeVisible()
  for (const width of [1280, 1000, 420]) {
    await page.setViewportSize({ width, height: 700 })
    expect(await over(), `the chat at ${width}`).toBeLessThan(0)
    expect((await page.getByRole('button', { name: 'Sobre: Todas as notas' }).boundingBox())!.width, `the scope at ${width}`).toBeGreaterThan(30)
    expect(await under(), `the model's arrow at ${width}`).toBeLessThan(0)
  }
  await page.setViewportSize({ width: 1000, height: 700 })
  await page.getByRole('button', { name: 'Início' }).click()
  await page.locator(`[data-note="${id}"]`).click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  await expect(page.getByRole('button', { name: /^Modelo de IA: Outro servidor/ })).toBeVisible()
  expect(await over(), 'beside a note').toBeLessThan(0)
})

test('an answer goes into a note that is still being typed in, and comes out again', async ({ page }) => {
  const id = await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais'])
  await page.getByRole('button', { name: 'Reforma da escola' }).first().click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Quanto custa o telhado?')
  await box.press('Enter')
  await expect(page.getByRole('article', { name: 'Resposta' })).toContainText('9.500')
  const editor = page.locator('.ProseMirror')
  await editor.click()
  await page.keyboard.press(CARET.textEnd)
  await page.keyboard.type(' mais frete')
  // at once, before the editor saves by itself
  await page.getByRole('button', { name: 'Inserir na nota' }).click()
  await expect(editor).toContainText('Encontrei isto')
  await expect(editor).toContainText('mais frete')
  await expect.poll(() => mine(page, id)).toMatch(/mais frete[\s\S]*Encontrei isto/)
  await editor.click()
  await page.keyboard.press(CARET.textStart)
  await page.keyboard.type('Oi. ')
  await page.getByRole('button', { name: 'Desfazer', exact: true }).click()
  await expect(editor).not.toContainText('Encontrei isto')
  await expect.poll(() => mine(page, id)).toContain('Oi. ')
  expect(await mine(page, id)).toMatch(/mais frete/)
  expect(await mine(page, id)).not.toContain('Encontrei isto')
})

test('asks about the notes selected, a folder or a person from where they are listed', async ({ page }) => {
  const scope = (name: string) => expect(page.getByRole('button', { name: `Sobre: ${name}` })).toBeVisible()
  const first = await note(page, 'Telhado', ['O telhado custa 9.500 reais']), second = await note(page, 'Jardim', ['O jardim fica para maio'])
  await note(page, 'Outra', ['O telhado do vizinho custa 100 reais'])
  await page.evaluate(async ([a, b]) => {
    const made = await window.acai.invoke('notes.saveFolder', { name: 'Obra' }) as { value: { id: string } }
    await window.acai.invoke('notes.addToFolder', { ids: [a, b], folderId: made.value.id })
    await window.acai.invoke('notes.setPeople', { id: a, people: [{ name: 'Marina', email: null }] })
  }, [first, second] as const)

  await page.locator('[data-note]').filter({ hasText: 'Jardim' }).focus()
  await page.keyboard.press('Shift+ArrowDown')
  await page.getByRole('toolbar', { name: 'Notas selecionadas' }).getByRole('button', { name: 'Perguntar sobre as notas' }).press('Enter')
  await scope('2 notas')
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Quanto custa o telhado?')
  await box.press('Enter')
  const answer = page.getByRole('article', { name: 'Resposta' })
  await expect(answer).toContainText('9.500 reais')
  await expect(answer).not.toContainText('vizinho')

  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Obra', exact: true }).click()
  await page.getByRole('main').getByRole('button', { name: 'Opções de Obra' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Perguntar sobre a pasta' }).press('Enter')
  await scope('Obra')

  await page.locator('nav').getByRole('button', { name: 'Pessoas' }).click()
  await page.getByRole('button', { name: /Marina/ }).first().click()
  await page.getByRole('main').getByRole('button', { name: 'Mais opções' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Perguntar sobre as reuniões com esta pessoa' }).press('Enter')
  await scope('Marina')

  // with the chat already open, and what was typed stays
  await box.fill('Quanto custa')
  await page.getByRole('navigation', { name: 'Barra lateral' }).getByRole('button', { name: 'Opções de Obra' }).press('Enter')
  await page.getByRole('menuitem', { name: 'Perguntar sobre a pasta' }).press('Enter')
  await scope('Obra')
  await expect(box).toHaveValue('Quanto custa')
  await page.getByRole('button', { name: /^A pergunta alcança 2 notas/ }).press('Enter')
  const reached = page.getByRole('region', { name: 'Notas que a pergunta alcança' })
  await expect(reached.getByRole('listitem')).toHaveCount(2)
  await expect(reached).not.toContainText('Outra')
  await box.fill('Quanto custa o telhado?')
  await box.press('Enter')
  await expect(answer).toContainText('9.500 reais')
  await expect(answer).toContainText('1 de 2 notas lida por inteiro')
  await page.getByRole('button', { name: /^A pergunta alcança 2 notas/ }).press('Enter')
  await page.evaluate((id) => window.acai.invoke('notes.trash', { ids: [id] }), second)
  await expect(reached.getByRole('listitem')).toHaveCount(1)
  await page.getByRole('button', { name: 'Conversar' }).click()
  await scope('Todas as notas')
})

test('proposes a change to a note, which the person accepts, changes or refuses with the keyboard', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Conversar' })).toBeVisible()
  const id = await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais', 'Marina escolhe as cores', 'Rui liga na sexta'])
  await page.getByText('Reforma da escola').click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' }), text = page.getByRole('textbox', { name: 'Minhas notas' })
  await box.fill('Tira a parte do telhado')
  await box.press('Enter')
  const change = page.getByRole('region', { name: 'Mudança proposta em Reforma da escola' })
  await expect(change.locator('del')).toHaveText('O telhado custa 9.500 reais')
  await expect(change).toContainText('1 linha retirada')
  // said in words too, as a screen reader seldom says that a text is struck
  await expect(change).toContainText('Linha retirada: O telhado custa 9.500 reais')
  await expect(text).toContainText('telhado')
  const versions = page.getByRole('button', { name: 'Versões anteriores' })
  await expect(versions).toHaveCount(0)

  // refused, and that taken back: the keyboard stays in the card
  await change.getByRole('button', { name: 'Recusar' }).press('Enter')
  await expect(change).toContainText('Recusada. A nota não mudou.')
  const undo = change.getByRole('button', { name: 'Desfazer' })
  await expect(undo).toBeFocused()
  await page.keyboard.press('Enter')
  const accept = change.getByRole('button', { name: 'Aceitar', exact: true })
  await expect(accept).toBeFocused()

  await change.getByRole('button', { name: 'Mudar antes' }).press('Enter')
  const mineText = change.getByRole('textbox', { name: 'Texto novo' })
  await expect(mineText).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(accept).toBeFocused()
  await change.getByRole('button', { name: 'Mudar antes' }).press('Enter')
  await mineText.fill('Marina escolhe as cores\n\nRui liga na segunda')
  await mineText.press('ControlOrMeta+Enter')
  await expect(change).toContainText('Aceita.')
  await expect(change).toContainText('Linha mudada: Rui liga na sai sexta; entra segunda;')
  await expect(undo).toBeFocused()
  await expect(text).toContainText('Rui liga na segunda')
  await expect(text).not.toContainText('telhado')

  await versions.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Versões anteriores' })
  await expect(dialog).toContainText('O telhado custa 9.500 reais')
  await dialog.getByRole('button', { name: 'Usar esta versão' }).press('Enter')
  await expect(text).toContainText('O telhado custa 9.500 reais')
  await expect.poll(() => mine(page, id)).toContain('Rui liga na sexta')
})

test('a proposed change does not go over what the person is typing', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Conversar' })).toBeVisible()
  const id = await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais', 'Marina escolhe as cores'])
  await page.getByText('Reforma da escola').click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' }), text = page.getByRole('textbox', { name: 'Minhas notas' })
  await box.fill('Tira a parte do telhado')
  await box.press('Enter')
  const change = page.getByRole('region', { name: 'Mudança proposta em Reforma da escola' }), accept = change.getByRole('button', { name: 'Aceitar', exact: true })
  await expect(accept).toBeVisible()
  await text.getByText('Marina escolhe as cores').click()
  await page.keyboard.press(CARET.lineEnd)
  await page.keyboard.type(' e as telhas')
  // right away, before the text is stored on its own; the button may be gone already when it was
  await accept.click({ timeout: 2000 }).catch(() => {})
  await expect(change).toContainText('O texto da nota mudou depois desta proposta')
  await expect(accept).toHaveCount(0)
  await expect(text).toContainText('O telhado custa 9.500 reais')
  await expect.poll(() => mine(page, id)).toContain('Marina escolhe as cores e as telhas')
})

test('a transcript attached or pasted in the chat becomes a note when the person asks', async ({ page }) => {
  await page.getByRole('button', { name: 'Conversar' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  const count = () => page.evaluate(async () => (await window.acai.invoke('notes.list', {}) as { ok: true; value: unknown[] }).value.length)
  await expect(box).toBeVisible()
  const before = await count()
  await page.locator('input[type=file][accept*=".vtt"]').setInputFiles([
    { name: 'Obra.vtt', mimeType: 'text/vtt', buffer: Buffer.from('WEBVTT\n\n00:00:05.000 --> 00:00:07.000\n<v Marina>O telhado fica para março</v>\n') },
    { name: 'lista.txt', mimeType: 'text/plain', buffer: Buffer.from('Cimento\nAreia\nTelhas\nTinta') },
  ])
  // only offered, and only for the one that is a transcript
  const offer = page.getByRole('region', { name: 'Transcrição em Obra.vtt' })
  await expect(page.getByRole('region', { name: /^Transcrição em/ })).toHaveCount(1)
  expect(await count()).toBe(before)
  await offer.getByRole('button', { name: 'Criar nota' }).press('Enter')
  await expect(offer).toContainText('Nota criada com a transcrição.')
  await expect(offer.getByRole('button', { name: 'Abrir a nota' })).toBeFocused()
  expect(await count()).toBe(before + 1)

  // a long paste goes in as a file; a real one would use the clipboard of whoever is at this computer
  const talk = Array.from({ length: 60 }, (_, i) => `${i % 2 ? 'Rui' : 'Marina'}: frase número ${i} da conversa`).join('\n')
  await box.evaluate((el, text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, talk)
  const pasted = page.getByRole('region', { name: 'Transcrição em Transcrição colada.txt' })
  await expect(pasted).toBeVisible()
  await expect(box).toHaveValue('')
  await pasted.getByRole('button', { name: 'Criar nota' }).press('Enter')
  await pasted.getByRole('button', { name: 'Abrir a nota' }).press('Enter')
  await expect(page.getByLabel('Título da nota')).toBeVisible()
  expect(await count()).toBe(before + 2)
})

test('prepares a message and an event, which only the person sends', async ({ page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('listitem', { name: 'Slack' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Slack' })
  await connect.getByLabel('Webhook de um canal (mais simples) (opcional)').fill('https://hooks.slack.com/services/T/B/demonstracao')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()
  await page.getByRole('button', { name: 'Início' }).click()
  await note(page, 'Reforma da escola', ['O telhado custa 9.500 reais', 'Marina escolhe as telhas'])
  const sent = () => page.evaluate(async () => (await window.acai.invoke('connectors.history', {}) as { value: { status: string }[] }).value.length)

  await page.getByText('Reforma da escola').click()
  await page.getByRole('button', { name: 'Perguntar sobre esta nota' }).click()
  const box = page.getByRole('textbox', { name: 'Pergunte algo' })
  await box.fill('Prepara uma mensagem no Slack')
  await box.press('Enter')
  const card = page.getByRole('region', { name: 'Mensagem do Slack preparada' })
  await expect(card).toContainText('O telhado custa 9.500 reais')
  await expect(card).toContainText('O chat não envia nada')
  await card.getByRole('button', { name: 'Conferir e enviar' }).press('Enter')
  const share = page.getByRole('dialog', { name: 'Conferir e enviar' }), preview = share.getByRole('region', { name: 'Prévia do conteúdo' })
  await expect(preview).toContainText('O telhado custa 9.500 reais')
  await share.getByLabel('Mensagem').fill('O telhado fica para março')
  await expect(preview).toHaveText(/O telhado fica para março$/)
  await expect(preview).not.toContainText('9.500')
  expect(await sent()).toBe(0)
  await share.getByRole('button', { name: 'Enviar', exact: true }).press('Enter')
  await expect(share).toBeHidden()
  expect(await sent()).toBe(1)

  await box.fill('Marca uma reunião de retorno')
  await box.press('Enter')
  const event = page.getByRole('region', { name: 'Evento preparado: Reforma da escola' })
  await event.getByRole('button', { name: 'Conferir e criar' }).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Novo evento' })
  await expect(dialog.getByLabel('Título')).toHaveValue('Reforma da escola')
  await expect(dialog.getByLabel('Começa')).toHaveValue(/T10:00$/)
  // no calendar is connected here, so it does not speak of one that it reads
  await expect(dialog.getByText('Para criar eventos, conecte sua agenda entrando com a sua conta.')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('says when only the start of an attached file fit in the model', async ({ page }) => {
  const server = await fakeAiServer(() => ({ text: 'A ata fala do telhado.' }))
  try {
    const invoke = (name: string, input: unknown) => page.evaluate(([n, i]) => window.acai.invoke(n as string, i), [name, input] as const)
    await invoke('ai.setUrl', { provider: 'custom', url: server.url }); await invoke('ai.setModel', { tier: 'smart', model: 'custom/pequeno' })
    await page.getByRole('button', { name: 'Conversar' }).click()
    await page.getByRole('main').locator('input[type=file]').setInputFiles([{ name: 'ata.txt', mimeType: 'text/plain', buffer: Buffer.from('o telhado custa caro. '.repeat(1000)) }, { name: 'lista.txt', mimeType: 'text/plain', buffer: Buffer.from('telhas') }])
    const box = page.getByRole('textbox', { name: 'Pergunte algo' })
    await box.fill('Resuma os arquivos'); await page.getByRole('button', { name: 'Enviar' }).click()
    await expect(page.getByRole('article', { name: 'Resposta' })).toContainText('Só o começo deste arquivo coube no modelo de IA: ata.txt.')
  } finally { await server.close() }
})

test('the pages that read files from outside reach neither the disk nor this computer’s servers', async ({ electronApp: app }) => {
  const asked: string[] = []
  const server = createServer((q, r) => { asked.push(q.url!); r.setHeader('access-control-allow-origin', '*').end('here') })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const own = join(import.meta.dirname, '../package.json')
    const targets = [pathToFileURL(own).href, `http://localhost:${(server.address() as AddressInfo).port}/`]
    for (const name of ['reader', 'decode']) {
      const file = join(import.meta.dirname, `../out/renderer/${name}.html`)
      const got = await app.evaluate(async ({ BrowserWindow }, [page, urls]) => {
        const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'closed-page' } })
        try {
          await win.loadFile(page)
          return await win.webContents.executeJavaScript(`(async () => {
            const blocked = []
            document.addEventListener('securitypolicyviolation', (e) => blocked.push(e.effectiveDirective))
            const read = await Promise.all(${JSON.stringify(urls)}.map((u) => fetch(u).then((r) => r.text(), () => 'blocked')))
            // the page is told of each block a moment later
            for (let i = 0; i < 40 && blocked.length < read.length; i++) await new Promise((done) => setTimeout(done, 50))
            return { read, blocked }
          })()`) as { read: string[]; blocked: string[] }
        } finally { win.destroy() }
      }, [file, targets] as const)
      expect(got, name).toEqual({ read: ['blocked', 'blocked'], blocked: ['connect-src', 'connect-src'] })
    }
    expect(asked).toEqual([])
  } finally { server.close() }
})

test('reads PDF and Word files on this computer and sends only their words', async ({ electronApp: app, page }) => {
  const server = await fakeAiServer(() => ({ text: 'O contrato fala do telhado.' }))
  try {
    const invoke = (name: string, input: unknown) => page.evaluate(([n, i]) => window.acai.invoke(n as string, i), [name, input] as const)
    await invoke('ai.setUrl', { provider: 'custom', url: server.url }); await invoke('ai.setModel', { tier: 'smart', model: 'custom/pequeno' })
    await page.getByRole('button', { name: 'Conversar' }).click()
    const main = page.getByRole('main'), files = main.locator('input[type=file]'), send = page.getByRole('button', { name: 'Enviar' })
    const give = (...list: [string, Uint8Array][]) => files.setInputFiles(list.map(([name, data]) => ({ name, mimeType: name.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream', buffer: Buffer.from(data) })))
    // what cannot be read is said plainly, and nothing is attached
    await give(['escaneado.pdf', pdf([[], []])], ['cofre.pdf', pdf([['Segredo']], { trailer: LOCKED })], ['bomba.docx', docx(par('a'.repeat(70_000_000)))])
    const notices = page.getByRole('alert').or(page.getByRole('status'))
    await expect(notices.filter({ hasText: 'escaneado.pdf não tem texto para ler' }).first()).toBeVisible()
    await expect(notices.filter({ hasText: 'cofre.pdf tem senha' }).first()).toBeVisible()
    await expect(notices.filter({ hasText: 'Não foi possível ler bomba.docx' }).first()).toBeVisible({ timeout: 30_000 })
    await expect(main.getByRole('button', { name: /^Remover / })).toHaveCount(0)

    await give(['Contrato.pdf', pdf([['Contrato do telhado', 'Valor: R$ 9.500'], []])], ['Proposta.docx', docx(par('Proposta da Marina', '<w:pStyle w:val="Heading1"/>'))])
    await page.getByRole('textbox', { name: 'Pergunte algo' }).fill('Resuma os arquivos')
    await expect(main).toContainText('Contrato.pdf: 1 página não tem texto e ficou de fora.')
    await expect(send).toBeEnabled()
    await shots(app, page, 'chat-documents')
    await send.click()
    await expect(page.getByRole('article', { name: 'Resposta' })).toContainText('O contrato fala do telhado.')
    const sent = JSON.stringify(server.seen)
    for (const words of ['Contrato do telhado', 'Valor: R$ 9.500', '# Proposta da Marina']) expect(sent).toContain(words)
    // the pages that read them are gone
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('reader.html')).length)).toBe(0)
  } finally { await server.close() }
})
