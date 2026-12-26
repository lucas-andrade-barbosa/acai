import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const SECRET = 'https://calendar.google.com/calendar/ical/pessoa%40exemplo.com/private-demo/basic.ics'

/** No button for signing in, no browser, and a clipboard of the test's own: the computer's is never read. */
const prepare = (app: ElectronApplication) => app.evaluate(({ ipcMain, shell }) => {
  shell.openExternal = async () => {}
  const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
  const real = handlers.get('acai:invoke')!
  ipcMain.removeHandler('acai:invoke')
  ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => (channel === 'oauth.status'
    ? { ok: true, value: { google: { clientId: '', hasSecret: false, ready: false, warns: false }, microsoft: { clientId: '', tenant: 'common', ready: false } } }
    : real(event, channel, input)))
})
const copy = (app: ElectronApplication, text: string) => app.evaluate((_, given) => { (globalThis as { acaiClipboard?: string }).acaiClipboard = given }, text)
const comeBack = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })

test('the guide goes from the first step to a connected Google calendar, with the address from the clipboard', async ({ electronApp: app, page }) => {
  await prepare(app)
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  const guide = page.getByRole('dialog', { name: 'Conectar o Google Agenda' })
  await expect(guide.getByRole('button', { name: 'Abrir o Google Agenda' })).toBeVisible()
  await expect(guide.getByRole('button', { name: 'Voltar' })).toHaveCount(0)

  // an address on the clipboard before the last step is left alone
  await copy(app, SECRET)
  await comeBack(page)
  for (const n of [1, 2, 3]) {
    await expect(guide.getByText(`Passo ${n} de 4`)).toBeVisible()
    await shots(app, page, `google-step-${n}`)
    // by keyboard
    await guide.getByRole('button', { name: 'Próximo' }).press('Enter')
  }
  await expect(guide.getByText('Passo 4 de 4')).toBeVisible()
  await expect(guide.getByText('Encontramos o endereço da sua agenda')).toHaveCount(0)
  await guide.getByRole('button', { name: 'Voltar' }).click()
  await expect(guide.getByText('Passo 3 de 4')).toBeVisible()
  await guide.getByRole('button', { name: 'Próximo' }).click()

  // text that is no calendar address is nothing to the guide
  await copy(app, 'minha senha secreta')
  await comeBack(page)
  await copy(app, 'https://calendar.google.com/calendar/r/settings')
  await comeBack(page)
  await expect(guide.getByText('O que foi copiado é o endereço de uma página', { exact: false })).toBeVisible()
  await shots(app, page, 'google-step-4')

  // the public address of a private calendar, or the code for a site: perhaps only the line above was copied
  const hidden = guide.getByText('A conta Google da sua empresa esconde esse endereço', { exact: false })
  await copy(app, 'https://calendar.google.com/calendar/ical/pessoa%40exemplo.com/public/basic.ics')
  await comeBack(page)
  await expect(guide.getByRole('alert')).toContainText('Esse é o endereço público')
  await expect(hidden).toHaveCount(0)
  await expect(guide.getByRole('alert')).toContainText('Se não há nada abaixo')
  await expect(guide.getByRole('button', { name: 'Não aparece para mim' })).toBeVisible()
  await shots(app, page, 'google-public')
  // the same text still there says nothing again
  await guide.getByRole('button', { name: 'Voltar' }).click()
  await guide.getByRole('button', { name: 'Próximo' }).click()
  await comeBack(page)
  await page.waitForTimeout(500)
  await expect(guide.getByRole('alert')).toHaveCount(0)
  await copy(app, '<iframe src="https://calendar.google.com/calendar/embed?src=pessoa"></iframe>')
  await comeBack(page)
  await expect(guide.getByRole('alert')).toContainText('Esse é o endereço público')
  // a server that is busy is not a wrong address
  await copy(app, 'https://calendar.google.com/calendar/ical/busy-demo/public/basic.ics')
  await comeBack(page)
  await expect(guide.getByRole('alert')).toContainText('A agenda não respondeu')
  await guide.getByRole('button', { name: 'Tentar de novo' }).click()
  // without https, the same warning as in the plain form
  await guide.getByLabel('Ou cole o endereço aqui').fill('http://exemplo.com/agenda.ics')
  await expect(guide.getByText('Este endereço não é criptografado', { exact: false })).toBeVisible()
  await guide.getByLabel('Ou cole o endereço aqui').fill('')

  await guide.getByRole('button', { name: 'Não aparece para mim' }).click()
  await expect(hidden).toBeVisible()
  await expect(guide.getByText('Não torne sua agenda pública', { exact: false })).toBeVisible()
  // this build cannot sign in, so nothing offers it
  await expect(guide.getByRole('button', { name: 'Entrar com Google' })).toHaveCount(0)
  await expect(guide.locator('blockquote')).toContainText('Compartilhar todas as informações sem que usuários externos possam alterar agendas')
  await shots(app, page, 'google-hidden')
  await guide.getByRole('button', { name: 'Voltar' }).click()

  // a company that refuses
  await copy(app, 'https://calendar.google.com/calendar/ical/pessoa/company-demo/basic.ics')
  await comeBack(page)
  await guide.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(guide.getByRole('alert')).toContainText('Sua empresa pode não permitir')
  await guide.getByRole('button', { name: 'Tentar de novo' }).click()

  await copy(app, SECRET)
  await comeBack(page)
  await expect(guide.getByText('Encontramos o endereço da sua agenda')).toBeVisible()
  await expect(guide).not.toContainText('private-demo')
  await shots(app, page, 'google-found')
  await guide.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(guide.getByText('Agenda conectada: Agenda de demonstração')).toBeVisible()
  await expect(guide.getByText('Próximo compromisso: Planejamento (demonstração)', { exact: false })).toBeVisible()
  await shots(app, page, 'google-done')
  await guide.getByRole('button', { name: 'Concluir' }).click()
  await expect(page.getByRole('button', { name: 'Gerenciar Google Agenda' })).toBeVisible()
  await expect(page.locator('body')).not.toContainText('private-demo')
})

test('the Outlook guide, from the settings', async ({ electronApp: app, page }) => {
  await prepare(app)
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await expect(page.getByText(/veio sem/)).toHaveCount(0)
  await shots(app, page, 'settings-calendar')
  await page.getByRole('button', { name: 'Conectar Outlook / Microsoft 365 passo a passo' }).click()
  const guide = page.getByRole('dialog', { name: 'Conectar o Outlook' })
  for (const n of [1, 2, 3]) {
    await expect(guide.getByText(`Passo ${n} de 4`)).toBeVisible()
    await shots(app, page, `outlook-step-${n}`)
    await guide.getByRole('button', { name: 'Próximo' }).click()
  }
  await shots(app, page, 'outlook-step-4')
  await guide.getByRole('button', { name: 'Não aparece para mim' }).click()
  await expect(guide.getByText('não deixa publicar a agenda', { exact: false })).toBeVisible()
  await shots(app, page, 'outlook-hidden')
  await guide.getByRole('button', { name: 'Voltar' }).click()
  // pasted by hand, for whoever prefers it
  await guide.getByLabel('Ou cole o endereço aqui').fill('https://outlook.live.com/owa/calendar/private-demo/calendar.ics')
  await guide.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(guide.getByText('Agenda conectada: Agenda de demonstração')).toBeVisible()
  await guide.getByRole('button', { name: 'Concluir' }).click()
  await expect(page.getByRole('button', { name: 'Conectar Outlook / Microsoft 365 passo a passo' })).toBeVisible()
})

test('a company that hides the address still has the way of a file', async ({ electronApp: app, page }) => {
  await prepare(app)
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  const guide = page.getByRole('dialog', { name: 'Conectar o Google Agenda' })
  for (let n = 1; n < 4; n++) await guide.getByRole('button', { name: 'Próximo' }).click()
  await guide.getByRole('button', { name: 'Não aparece para mim' }).click()
  await guide.locator('input[type=file]').setInputFiles({ name: 'trabalho.ics', mimeType: 'text/calendar', buffer: Buffer.from(['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', 'X-WR-CALNAME:Trabalho', 'END:VCALENDAR'].join('\r\n')) })
  await expect(guide.getByText('Agenda conectada: Trabalho')).toBeVisible()
})

test('no way back while the address is tried, and an all-day event is told without a time', async ({ electronApp: app, page }) => {
  await prepare(app)
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => {
      if (channel === 'calendar.nextEvent') return { ok: true, value: { read: true, event: { title: 'Feriado', startsAt: Date.now() + 86_400_000, allDay: true } } }
      if (channel === 'calendar.addLink') await new Promise((done) => setTimeout(done, 1500))
      return real(event, channel, input)
    })
  })
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  const guide = page.getByRole('dialog', { name: 'Conectar o Google Agenda' })
  for (let n = 1; n < 4; n++) await guide.getByRole('button', { name: 'Próximo' }).click()
  await guide.getByLabel('Ou cole o endereço aqui').fill(SECRET)
  await guide.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(guide.getByText('Testando o endereço…')).toBeVisible()
  await expect(guide.getByRole('button', { name: 'Voltar' })).toHaveCount(0)
  await expect(guide.getByText('Próximo compromisso: Feriado. Amanhã.')).toBeVisible()
})

test('a company that hides the address is offered the sign-in first, where the app has one', async ({ electronApp: app, page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('button', { name: 'Conectar Google Agenda' }).click()
  await page.getByText('Outro jeito: pelo endereço da agenda').click()
  await page.getByRole('button', { name: 'Conectar Google Agenda passo a passo' }).click()
  const guide = page.getByRole('dialog', { name: 'Conectar o Google Agenda' })
  for (let n = 1; n < 4; n++) await guide.getByRole('button', { name: 'Próximo' }).click()
  await guide.getByRole('button', { name: 'Não aparece para mim' }).click()
  await expect(guide.getByRole('listitem').first()).toContainText('Entre com a sua conta do Google. É o jeito mais simples e não precisa do endereço.')
  await shots(app, page, 'google-hidden-sign-in')
  // refused the first time: the guide says so, and closes once another try works
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    let refused = false
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => {
      if (channel !== 'calendar.connect' || refused) return real(event, channel, input)
      refused = true
      return { ok: false, error: { code: 'oauth_denied', message: '' } }
    })
  })
  await guide.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(guide.getByRole('alert')).toContainText('a permissão não foi dada na página do Google')
  await guide.getByRole('button', { name: 'Tentar de novo' }).click()
  await expect(guide).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Gerenciar Google Agenda' })).toBeVisible()
})
