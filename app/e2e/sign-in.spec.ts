import type { ElectronApplication } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

/**
 * Answers some of the app's own calls in place of the real ones: a demo run signs in at once, and has no service that could refuse.
 * An answer of `{ code }` under `fail` is an error, and `'waits'` never comes.
 */
async function answer(app: ElectronApplication, answers: Record<string, unknown>): Promise<void> {
  await app.evaluate(({ ipcMain }, given) => {
    const g = globalThis as unknown as { answers?: Record<string, unknown> }
    const first = !g.answers
    g.answers = { ...g.answers, ...given }
    if (!first) return
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
    const real = handlers.get('acai:invoke')!
    ipcMain.removeHandler('acai:invoke')
    ipcMain.handle('acai:invoke', async (event, channel: string, input: unknown) => {
      const given = g.answers![channel]
      if (given === undefined || given === null) return real(event, channel, input)
      if (given === 'waits') return new Promise(() => {})
      const fail = (given as { fail?: { code: string } }).fail
      return fail ? { ok: false, error: { ...fail, message: '' } } : { ok: true, value: given }
    })
  }, answers)
}
const status = (google: object, microsoft: object) => ({ 'oauth.status': { google: { clientId: '', hasSecret: false, ready: false, warns: false, ...google }, microsoft: { clientId: '', tenant: 'common', ready: false, ...microsoft } } })

test('a copy without the publisher’s sign-in goes straight to the guide by the calendar’s address', async ({ electronApp, page }) => {
  await answer(electronApp, status({}, {}))
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await expect(page.getByRole('button', { name: 'Conectar Google Agenda passo a passo' })).toBeVisible()
  await expect(page.getByText(/veio sem/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Entrar com/ })).toHaveCount(0)
  // nothing technical is on the page
  await expect(page.getByLabel('ID do cliente (client ID)').first()).toBeHidden()
  await shots(electronApp, page, 'no-button')

  // with only one of the two, the other is not a dead button either
  await answer(electronApp, status({ ready: true }, {}))
  await page.reload()
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Entrar com Microsoft' })).toHaveCount(0)
  await expect(page.getByText(/veio sem/)).toHaveCount(0)
  // the guide stays as the second way
  await expect(page.getByRole('button', { name: 'Conectar Google Agenda passo a passo' })).toBeVisible()
})

test('tells in plain words how a sign-in goes: waiting, refused, connected', async ({ electronApp, page }) => {
  await answer(electronApp, { ...status({ ready: true, warns: true }, { ready: true }), 'calendar.connect': 'waits', 'calendar.reopenSignIn': true })
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await expect(page.getByText(/O Google ainda não conferiu o Açaí/)).toBeVisible()
  await shots(electronApp, page, 'buttons')
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Termine de entrar na página do Google' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Abrir a página de novo' })).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Entrar com/ })).toHaveCount(0)
  await shots(electronApp, page, 'waiting')
  // it goes on while the person looks at something else
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await expect(page.getByRole('button', { name: 'Abrir a página de novo' })).toBeVisible()

  await page.reload()
  await answer(electronApp, { 'calendar.connect': { fail: { code: 'oauth_denied' } } })
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Microsoft' }).click()
  await expect(page.getByRole('alert')).toContainText('a permissão não foi dada na página da Microsoft')
  await shots(electronApp, page, 'refused')
  await answer(electronApp, { 'calendar.connect': null })
  await page.getByRole('button', { name: 'Tentar de novo' }).click()
  // the account, the next meeting and the reminder are there at once
  await expect(page.getByRole('group', { name: 'Próxima reunião' })).toContainText('Kickoff do projeto Aurora')
  await expect(page.getByRole('group', { name: 'Próxima reunião' })).toContainText('O Açaí avisa 1 min antes de cada reunião.')
  await shots(electronApp, page, 'connected')
})

test('an access that ended is one click away from working again', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('group', { name: 'Próxima reunião' })).toBeVisible()
  const accounts = await page.evaluate(() => window.acai.invoke('calendar.accounts', undefined)) as { value: object[] }
  await answer(electronApp, { 'calendar.accounts': accounts.value.map((a) => ({ ...a, name: 'ana@exemplo.com.br', error: 'auth_expired' })), 'calendar.connect': 'waits' })
  await page.getByRole('button', { name: 'Início' }).click()
  await page.reload()
  const ended = page.getByRole('group', { name: 'Acesso vencido: ana@exemplo.com.br' })
  await expect(ended).toContainText('parou de atualizar')
  await shots(electronApp, page, 'ended')
  await ended.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(ended.getByRole('button', { name: 'Abrir a página de novo' })).toBeVisible()
  await ended.getByRole('button', { name: 'Cancelar' }).click()
  // refused for another reason than its age: the way out is the same
  await answer(electronApp, { 'calendar.accounts': accounts.value.map((a) => ({ ...a, name: 'ana@exemplo.com.br', error: 'oauth_failed' })) })
  await page.reload()
  await expect(ended.getByRole('button', { name: 'Entrar com Google' })).toBeEnabled()
})

test('the first steps have the buttons and nothing technical', async ({ electronApp, page }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'onboarding.step', value: 2 }))
  await electronApp.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.webContents.send('acai:event', 'onboarding:changed', { show: true }) })
  const intro = page.getByRole('dialog')
  await expect(intro.getByRole('heading', { name: 'Sua agenda', exact: true })).toBeVisible()
  await expect(intro.getByText('Avançado')).toHaveCount(0)
  await expect(intro.getByLabel('Endereço privado da agenda (iCal)')).toBeHidden()
  await shots(electronApp, page, 'first-steps')
  await intro.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(intro.getByRole('group', { name: 'Próxima reunião' })).toContainText('Kickoff do projeto Aurora')
  await shots(electronApp, page, 'first-steps-connected')
})

test('creating events is asked for the first time it is wanted', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Novo evento' }).click()
  const dialog = page.getByRole('dialog', { name: 'Novo evento' })
  await dialog.getByLabel('Título').fill('Retorno com o cliente')
  await expect(dialog.getByRole('button', { name: 'Criar evento' })).toHaveCount(0)
  await shots(electronApp, page, 'permission')
  await dialog.getByRole('button', { name: 'Continuar com Google' }).click()
  // what was typed before is still there
  await expect(dialog.getByRole('button', { name: 'Criar evento' })).toBeEnabled()
  await expect(dialog.getByLabel('Título')).toHaveValue('Retorno com o cliente')
})

test('someone with an app of their own sets it under Advanced, and can stop using it', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  const own = page.getByRole('form', { name: 'Google' })
  await expect(own).toBeHidden()
  await page.getByText('Avançado', { exact: true }).click()
  await own.getByLabel('ID do cliente (client ID)').fill('meu-id')
  await own.getByLabel('Chave secreta do cliente').fill('minha-chave')
  await own.getByRole('button', { name: 'Salvar' }).click()
  await own.getByRole('button', { name: 'Parar de usar' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Parar de usar' }).click()
  await expect(own.getByRole('button', { name: 'Parar de usar' })).toBeHidden()
  await expect(own.getByLabel('ID do cliente (client ID)')).toHaveValue('')
})
