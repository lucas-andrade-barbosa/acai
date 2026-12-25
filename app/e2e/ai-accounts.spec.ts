import type { Page } from '@playwright/test'
import { expect, test } from './app'

const shots = process.env.ACAI_SHOTS
/** Pictures for whoever reviews the change: `ACAI_SHOTS=<folder>`. */
async function shoot(page: Page, name: string) {
  if (!shots) return
  for (const theme of ['light', 'dark']) for (const width of [1200, 700]) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await page.setViewportSize({ width, height: 800 })
    await page.waitForTimeout(350)
    await page.screenshot({ path: `${shots}/${name}-${theme}-${width}.png` })
  }
  await page.setViewportSize({ width: 1200, height: 800 })
}

test('shows the main services, the others on request, and what each one takes to connect', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Inteligência artificial' }).click()
  for (const name of ['DeepSeek', 'Grok', 'Claude', 'Gemini', 'ChatGPT', 'Muse (Meta AI)']) await expect(page.getByRole('button', { name: `Conectar ${name}` })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Conectar Mistral' })).toHaveCount(0)
  await shoot(page, 'services-main')
  await page.getByRole('button', { name: 'Ver outras opções' }).click()
  for (const name of ['OpenAI', 'Qwen', 'Kimi', 'Mistral', 'OpenRouter', 'Groq', 'Ollama']) await expect(page.getByRole('button', { name: `Conectar ${name}`, exact: true })).toBeVisible()
  await shoot(page, 'services-all')
  await page.getByRole('button', { name: 'Entender Microsoft Copilot' }).click()
  await expect(page.getByText('não oferece isso a outros programas')).toBeVisible()
  await shoot(page, 'microsoft-copilot')
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click()

  await page.getByRole('button', { name: 'Conectar ChatGPT' }).click()
  await expect(page.getByRole('button', { name: 'Continuar com ChatGPT' })).toBeVisible()
  await expect(page.getByLabel('Chave de API')).toHaveCount(0)
  await shoot(page, 'connect-chatgpt')
  // a demo never opens the real sign-in page
  await page.getByRole('button', { name: 'Continuar com ChatGPT' }).click()
  await expect(page.getByText('Não foi possível falar com o serviço de IA')).toBeVisible()
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click()

  await page.getByRole('button', { name: 'Conectar Claude' }).click()
  await expect(page.getByText('também pode ler o Açaí')).toBeVisible()
  await shoot(page, 'connect-claude')
  await page.getByRole('button', { name: 'Abrir Assistentes' }).click()
  await page.getByRole('switch', { name: 'Permitir que assistentes leiam as notas' }).click()
  await page.getByLabel('Nome do programa').fill('ChatGPT')
  await page.getByRole('button', { name: 'Adicionar' }).click()
  await page.getByRole('button', { name: 'Copiar texto' }).click()
  await expect(page.getByRole('menuitem', { name: 'ChatGPT no computador e Codex' })).toBeVisible()
  await shoot(page, 'assistants-copy')
})

test('offers the Claude plan through Claude Code, and says what it needs', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Inteligência artificial' }).click()
  await page.getByRole('button', { name: 'Conectar Claude' }).click()
  await expect(page.getByText('Exige plano Pro ou maior')).toBeVisible()
  // a demo looks for no program on the computer
  await expect(page.getByText('O Claude Code não está instalado.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Como instalar' })).toBeVisible()
  await shoot(page, 'claude-code')
})

test('a refused ChatGPT account is explained for as long as it takes, and can be changed', async ({ page, electronApp }) => {
  // the answers of the service are made up here: `next` is what the sign-in ends with, or nothing while the person is on its page
  await electronApp.evaluate(({ BrowserWindow, ipcMain }) => {
    type Handler = (...args: unknown[]) => Promise<unknown>
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    const at = { account: '', asked: [] as unknown[], end: null as ((answer: { code?: string; account?: string }) => void) | null }
    ;(globalThis as unknown as { chatgpt: typeof at }).chatgpt = at
    const status = async (...args: unknown[]) => {
      const r = await real(args[0], 'ai.status', undefined) as { value: { providers: { id: string }[] } }
      if (at.account) for (const p of r.value.providers) if (p.id === 'chatgpt') Object.assign(p, { configured: true, hasKey: true, account: at.account })
      return r
    }
    handlers.set('acai:invoke', async (...args) => {
      const name = args[1], provider = (args[2] as { provider?: string } | undefined)?.provider
      if (name === 'ai.status') return status(...args)
      if (name === 'ai.test') return { ok: true, value: { ok: true, ms: 900, model: 'gpt', code: null, message: null } }
      if (name === 'ai.program') return { ok: true, value: { installed: true, signedIn: true, elsewhere: [] } }
      if (name === 'ai.cancelSignIn') { at.end?.({ code: 'oauth_cancelled' }); return { ok: true, value: undefined } }
      if (name !== 'ai.signIn' || provider !== 'chatgpt') return real(...args)
      at.asked.push(args[2])
      const answer = await new Promise<{ code?: string; account?: string }>((resolve) => { at.end = resolve })
      at.end = null
      if (answer.code) return { ok: false, error: { code: answer.code, message: '' } }
      at.account = answer.account!
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'ai:changed', null)
      return status(...args)
    })
  })
  const end = async (answer: { code?: string; account?: string }) => {
    await expect(page.getByRole('button', { name: 'Cancelar' })).toBeVisible()
    await electronApp.evaluate((_, answer) => (globalThis as unknown as { chatgpt: { end(a: unknown): void } }).chatgpt.end(answer), answer)
  }
  const reopened = async () => {
    await electronApp.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('acai:event', 'ai:refusedOnce', null) })
    await expect(page.getByText('abriu a página de novo')).toBeVisible()
  }
  const start = page.getByRole('button', { name: 'Continuar com ChatGPT' }), another = page.getByRole('button', { name: 'Usar outra conta' })
  const said = page.getByRole('alert')

  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Inteligência artificial' }).click()
  await page.getByRole('button', { name: 'Conectar ChatGPT' }).click()
  await expect(page.getByText('Com uma conta gratuita, pode não funcionar.')).toBeVisible()
  await shoot(page, '1-before')
  await start.click()
  await expect(page.getByText('Termine de entrar no navegador.')).toBeVisible()
  await shoot(page, '2-waiting')
  await reopened()
  await shoot(page, '3-waiting-again')
  await end({ code: 'ai_not_released' })
  await expect(said).toContainText('O ChatGPT não liberou esta conta para uso em outros apps.')
  await expect(said).toContainText('Isso costuma acontecer com contas gratuitas.')
  await expect(page.getByRole('button', { name: 'Escolher outro serviço' })).toBeVisible()
  await shoot(page, '4-refused-likely')

  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await end({ code: 'ai_plan' })
  await expect(said).toContainText('o plano desta conta não está liberado')
  await shoot(page, '5-refused-plan')

  // left on the page that opened again: what the person did is what is said, with the same ways on
  for (const [code, words, shot] of [
    ['oauth_cancelled', 'você cancelou', '5a-again-cancelled'], ['oauth_timeout', 'a página foi fechada, ou passou tempo demais', '5b-again-timeout'], ['oauth_denied', 'a permissão não foi dada', '5c-again-denied'],
  ] as const) {
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await expect(page.getByText('Termine de entrar no navegador.')).toBeVisible()
    await reopened()
    if (code === 'oauth_cancelled') await page.getByRole('button', { name: 'Cancelar' }).click()
    else await end({ code })
    await expect(said).toContainText(words)
    await expect(said).not.toContainText('não liberou')
    await expect(another).toBeVisible()
    await expect(page.getByRole('button', { name: 'Escolher outro serviço' })).toBeVisible()
    await shoot(page, shot)
  }

  // each of these has its own words, and says nothing of the account
  for (const [code, words, shot] of [
    ['oauth_timeout', 'a página foi fechada, ou passou tempo demais', '6-timeout'], ['ai_offline', 'Não foi possível falar com o serviço de IA', '7-offline'],
    ['oauth_denied', 'a permissão não foi dada', '8-denied'], ['oauth_failed', 'não concluiu a conexão', '9-failed'],
  ] as const) {
    await page.getByRole('button', { name: 'Tentar de novo' }).click()
    await end({ code })
    await expect(said).toContainText(words)
    await expect(said).not.toContainText('gratuitas')
    await shoot(page, shot)
  }

  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  await end({ account: 'ana@example.com' })
  await expect(page.getByText('Conectado como ana@example.com.')).toBeVisible()
  await shoot(page, '10-connected')
  await another.click()
  await expect(page.getByText('saia do ChatGPT no navegador')).toBeVisible()
  await shoot(page, '11-switching')
  await end({ code: 'ai_not_released' })
  await expect(said).toContainText('A conta que já estava conectada continua funcionando.')
  await expect(page.getByText('Conectado como ana@example.com.')).toBeVisible()
  await shoot(page, '12-switch-refused')
  await another.click()
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await expect(said).toHaveCount(0)
  await another.click()
  await end({ account: 'bia@example.com' })
  await expect(page.getByText('Conectado como bia@example.com.')).toBeVisible()
  expect(await electronApp.evaluate(() => (globalThis as unknown as { chatgpt: { asked: { another: boolean }[] } }).chatgpt.asked.map((a) => a.another))).toEqual([...Array<boolean>(10).fill(false), true, true, true])
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click()

  // the sign-in of Claude Code is the person's own: what changes is said before anything opens
  await page.getByRole('button', { name: 'Conectar Claude' }).click()
  await another.click()
  await expect(page.getByText('ela muda também para tudo o que você faz no Claude Code')).toBeVisible()
  await shoot(page, '13-claude-switch')
  await page.getByRole('button', { name: 'Cancelar' }).click()
  await page.getByRole('button', { name: 'Fechar', exact: true }).last().click()

  // from the Connections page it is the same dialog: the account, the other one, and why it was refused
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Gerenciar ChatGPT' }).click()
  const dialog = page.getByRole('dialog', { name: 'ChatGPT' })
  await expect(dialog.getByText('Conectado como bia@example.com.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Usar outra conta' }).click()
  await end({ code: 'ai_not_released' })
  await expect(said).toContainText('O ChatGPT não liberou esta conta para uso em outros apps.')
  await expect(said).toContainText('A conta que já estava conectada continua funcionando.')
  await shoot(page, '14-from-connections')
})
