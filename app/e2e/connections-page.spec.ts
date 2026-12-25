import type { ElectronApplication } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const FEED = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', 'X-WR-CALNAME:Trabalho', 'END:VCALENDAR'].join('\r\n')

/** A demo run can sign in; a copy built without the publisher's credentials cannot, and says so here. */
const withoutSignIn = (app: ElectronApplication) => app.evaluate(({ ipcMain }) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
  const real = handlers.get('acai:invoke')!
  ipcMain.removeHandler('acai:invoke')
  ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => (channel === 'oauth.status'
    ? { ok: true, value: { google: { clientId: '', hasSecret: false, ready: false, warns: false }, microsoft: { clientId: '', tenant: 'common', ready: false } } }
    : real(event, channel, input)))
})

test('the Connections page lists the calendars and the AI services first, with filters and search', async ({ electronApp: app, page }) => {
  await withoutSignIn(app)
  await page.getByRole('button', { name: 'Conexões' }).click()
  const agenda = page.getByRole('region', { name: 'Agenda', exact: true })
  const ai = page.getByRole('region', { name: 'Inteligência artificial' })
  await expect(agenda.getByRole('heading', { level: 3 })).toHaveText(['Google Agenda', 'Outlook / Microsoft 365', 'Agenda por link ou arquivo'])
  await expect(ai.getByRole('heading', { level: 3 })).toHaveText([/^Claude\s*Recomendado$/, /^ChatGPT\s*Recomendado$/, 'DeepSeek', 'Grok', 'Gemini', 'Muse (Meta AI)'])
  // a demo has no Claude Code
  await expect(ai.getByRole('listitem', { name: 'Claude' })).toContainText('falta instalar o Claude Code')
  await expect(page.getByRole('region', { name: 'Outros serviços' }).getByRole('listitem', { name: 'Slack' })).toBeVisible()
  await shots(app, page, 'connections')

  await ai.getByRole('button', { name: 'Ver outras opções' }).click()
  await expect(ai.getByRole('listitem', { name: 'OpenRouter' })).toBeVisible()
  await ai.getByRole('button', { name: 'Entender Microsoft Copilot' }).click()
  await page.getByRole('dialog', { name: 'Microsoft Copilot' }).getByRole('button', { name: 'Fechar' }).click()
  await ai.getByRole('button', { name: 'Mostrar só as principais' }).click()

  const filters = page.getByRole('group', { name: 'Categorias' })
  await expect(filters.getByRole('button')).toContainText(['Tudo', 'Agenda', 'IA'])
  await filters.getByRole('button', { name: 'IA', exact: true }).click()
  await expect(agenda).toHaveCount(0)
  await expect(page.getByRole('listitem', { name: 'Slack' })).toHaveCount(0)
  await filters.getByRole('button', { name: 'Tudo' }).click()

  const search = page.getByRole('searchbox', { name: 'Buscar' })
  await search.fill('gmail')
  await expect(agenda.getByRole('listitem', { name: 'Google Agenda' })).toBeVisible()
  await search.fill('calendario')
  await expect(agenda.getByRole('listitem')).toHaveCount(3)
  await search.fill('openrouter')
  await expect(ai.getByRole('listitem', { name: 'OpenRouter' })).toBeVisible()
  await search.fill('nada disso aqui')
  await expect(page.getByText('Nada com esse nome.')).toBeVisible()
  await search.fill('')

  // no publisher's credentials in this build: the guide, and no word about a missing button
  await agenda.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  const google = page.getByRole('dialog', { name: 'Conectar o Google Agenda' })
  await expect(google.getByText('Passo 1 de 4')).toBeVisible()
  await expect(page.getByText(/veio sem/)).toHaveCount(0)
  await google.getByRole('button', { name: 'Fechar' }).click()

  // connected by a file, it says so here and under Connected
  await agenda.getByRole('button', { name: 'Conectar Agenda por link ou arquivo' }).click()
  const link = page.getByRole('dialog', { name: 'Agenda por link ou arquivo' })
  await link.locator('input[type=file]').setInputFiles({ name: 'trabalho.ics', mimeType: 'text/calendar', buffer: Buffer.from(FEED) })
  await expect(link).toHaveCount(0)
  await expect(agenda.getByRole('listitem', { name: 'Agenda por link ou arquivo' })).toContainText('Trabalho')

  // the same dialog as in the settings
  await ai.getByRole('button', { name: 'Conectar DeepSeek' }).click()
  const deepseek = page.getByRole('dialog', { name: 'DeepSeek' })
  await expect(deepseek.getByLabel('Chave de API')).toBeVisible()
  await deepseek.getByRole('button', { name: 'Fechar' }).click()
  // a demo reaches no service outside this computer, so the one connected here is a local one
  await ai.getByRole('button', { name: 'Ver outras opções' }).click()
  await ai.getByRole('button', { name: 'Conectar Ollama' }).click()
  const ollama = page.getByRole('dialog', { name: 'Ollama' })
  await ollama.getByRole('button', { name: 'Salvar e testar' }).click()
  await expect(ollama.getByRole('button', { name: 'Desconectar' })).toBeVisible()
  await ollama.getByRole('button', { name: 'Fechar' }).click()
  await expect(ai.getByRole('button', { name: 'Gerenciar Ollama' })).toBeVisible()

  await page.getByRole('tab', { name: 'Conectados' }).click()
  await expect(page.getByRole('listitem', { name: 'Ollama' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Agenda por link ou arquivo' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Google Agenda' })).toHaveCount(0)
  await shots(app, page, 'connected')
  await page.getByRole('button', { name: 'Gerenciar Agenda por link ou arquivo' }).click()
  await expect(page.getByRole('heading', { name: 'Calendário' })).toBeVisible()
})

test('Claude says it signs in with the account where Claude Code is installed, as the installer leaves it', async ({ electronApp: app, page }) => {
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => (channel === 'ai.program'
      ? { ok: true, value: { installed: true, signedIn: false, elsewhere: [] } }
      : real(event, channel, input)))
  })
  await page.getByRole('button', { name: 'Conexões' }).click()
  const claude = page.getByRole('listitem', { name: 'Claude' })
  await expect(claude).toContainText('Entre com a sua conta, pelo Claude Code')
  await expect(claude).not.toContainText('falta instalar')
  await claude.getByRole('button', { name: 'Conectar Claude' }).click()
  await expect(page.getByRole('dialog', { name: 'Claude' })).toContainText('Usar o meu plano do Claude')
})

/** Answers one of the app's calls in place of the real one; a `code` is a failure. */
const answer = (app: ElectronApplication, channel: string, reply: unknown) => app.evaluate(({ ipcMain }, given) => {
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
  const real = handlers.get('acai:invoke')!
  ipcMain.removeHandler('acai:invoke')
  ipcMain.handle('acai:invoke', async (event, name: string, input: unknown) => (name === given.channel ? given.reply : real(event, name, input)))
}, { channel, reply })

test('a calendar that cannot be read does not look like one that works', async ({ electronApp: app, page }) => {
  await answer(app, 'calendar.accounts', { ok: true, value: [{ id: 'a', kind: 'ics', name: 'Trabalho', lastSyncAt: null, error: 'calendar_unreachable', calendars: [], canWrite: false, ownAddress: null }] })
  await page.getByRole('button', { name: 'Conexões' }).click()
  const link = page.getByRole('listitem', { name: 'Agenda por link ou arquivo' })
  await expect(link).toContainText('Com problema na leitura: Trabalho')
  await expect(link.locator('svg.text-warning')).toHaveCount(1)
  await expect(link.locator('svg.text-success')).toHaveCount(0)
})

test('one part that fails to load does not hold back the others', async ({ electronApp: app, page }) => {
  await answer(app, 'calendar.accounts', { ok: false, error: { code: 'unexpected', message: '' } })
  await page.getByRole('button', { name: 'Conexões' }).click()
  await expect(page.getByRole('region', { name: 'Agenda', exact: true }).getByRole('alert')).toContainText('Não deu para carregar esta parte')
  await expect(page.getByRole('listitem', { name: 'ChatGPT' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Slack' })).toBeVisible()
})

test('the link dialog closes after a Google address too', async ({ page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Agenda por link ou arquivo' }).click()
  const link = page.getByRole('dialog', { name: 'Agenda por link ou arquivo' })
  await link.getByLabel('Endereço privado da agenda (iCal)').fill('https://calendar.google.com/calendar/ical/pessoa/private-demo/basic.ics')
  await link.getByRole('button', { name: 'Adicionar' }).click()
  await expect(link).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Gerenciar Google Agenda' })).toBeVisible()
})

test('a sign-in shows by itself where there is one', async ({ page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  const google = page.getByRole('dialog', { name: 'Google Agenda' })
  await google.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(google).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Gerenciar Google Agenda' })).toBeVisible()
  await expect(page.getByRole('listitem', { name: 'Google Agenda' })).toContainText('Agenda conectada: Google Calendar (demo)')
})
