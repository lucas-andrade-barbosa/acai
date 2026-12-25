import type { Locator, Page } from '@playwright/test'
import { expect, test } from './app'

/** Tests on somebody's computer open no sound device: there the page gets a stand-in that only keeps the time. */
const real = process.env.ACAI_TEST_DEVICES === '1'
const standIn = () => {
  class Pretended extends EventTarget {
    src = ''; currentTime = 0; playbackRate = 1; seeking = false
    private timer = 0
    removeAttribute() { this.src = '' }
    play() { clearInterval(this.timer); this.timer = window.setInterval(() => { this.currentTime += 0.1 * this.playbackRate; this.dispatchEvent(new Event('timeupdate')) }, 100); return Promise.resolve() }
    pause() { clearInterval(this.timer) }
  }
  Object.assign(window, { Audio: Pretended })
}
const position = (page: Page) => page.getByRole('slider', { name: 'Posição no áudio' })
const at = async (page: Page) => Number(await position(page).inputValue())

test('keeps the sound of a recording and plays it beside the words', async ({ page }) => {
  if (!real) await page.evaluate(standIn)
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.keepSound', value: true }))
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const log = page.getByRole('log', { name: 'Transcrição' }), player = page.getByRole('group', { name: 'Áudio da gravação' })
  await expect(log).toContainText('Quem cuida da revisão', { timeout: 15_000 })
  await expect(player).toBeHidden()
  await page.getByRole('button', { name: 'Encerrar' }).click()
  await expect(player).toBeVisible()

  // it plays, and shows which words are being said
  await player.getByRole('button', { name: 'Ouvir' }).click()
  await expect(log.locator('[data-heard]')).toContainText('Bom dia, pessoal')
  await expect.poll(() => at(page)).toBeGreaterThan(400)
  await player.getByRole('button', { name: 'Pausar o áudio' }).click()
  const paused = await at(page)
  await page.waitForTimeout(500)
  expect(await at(page)).toBe(paused)

  // the time beside somebody's words plays from there
  await log.getByRole('article', { name: /^Outros/ }).first().getByRole('button', { name: /^0:0/ }).click()
  await expect(log.locator('[data-heard]')).toContainText('doze mil reais')
  await player.getByRole('button', { name: 'Pausar o áudio' }).click()
  await player.getByRole('button', { name: /^Velocidade/ }).click()
  await expect(player.getByRole('button', { name: 'Velocidade: 1.25×' })).toBeVisible()
  await position(page).focus()
  await page.keyboard.press('Home')
  await expect.poll(() => at(page)).toBe(0)

  await page.getByRole('button', { name: 'Mais' }).last().click()
  await page.getByRole('menuitem', { name: 'Excluir áudio' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Excluir' }).click()
  await expect(player).toBeHidden()
  await expect(log).toContainText('Quem cuida da revisão')
})

/** Records a little with the sound kept, and leaves the note open at its transcript. */
async function kept(page: Page): Promise<{ log: Locator; player: Locator }> {
  if (!real) await page.evaluate(standIn)
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.keepSound', value: true }))
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  const log = page.getByRole('log', { name: 'Transcrição' })
  await expect(log).toContainText('Quem cuida da revisão', { timeout: 15_000 })
  await page.getByRole('button', { name: 'Encerrar' }).click()
  // it pushes the lines down when it appears
  const player = page.getByRole('group', { name: 'Áudio da gravação' })
  await expect(player).toBeVisible()
  return { log, player }
}

test('is silent as soon as the computer or the app is locked', async ({ electronApp, page }) => {
  // a test run has no way to the speakers at all
  expect(await electronApp.evaluate(({ app }) => app.commandLine.hasSwitch('disable-audio-output'))).toBe(true)
  const { player } = await kept(page)
  const listen = player.getByRole('button', { name: 'Ouvir' }), pause = player.getByRole('button', { name: 'Pausar o áudio' })
  // the computer, with no password in the app
  await listen.click()
  await expect(pause).toBeVisible()
  await electronApp.evaluate(({ powerMonitor }) => { powerMonitor.emit('lock-screen') })
  await expect(listen).toBeVisible()
  const stopped = await at(page)
  await page.waitForTimeout(500)
  expect(await at(page)).toBe(stopped)

  await page.evaluate(() => window.acai.invoke('privacy.setPassword', { password: 'uva-passa' }))
  await listen.click()
  await expect(pause).toBeVisible()
  await page.evaluate(() => window.acai.invoke('privacy.lock', undefined))
  await expect(page.getByRole('dialog', { name: 'O Açaí está bloqueado' })).toBeVisible()
  await page.evaluate(() => window.acai.invoke('privacy.unlock', { password: 'uva-passa' }))
  await expect(listen).toBeVisible()
})

test('says that deleted words are still in the audio, and deletes both when asked', async ({ page }) => {
  const { log, player } = await kept(page)
  const line = log.locator('[data-line]', { hasText: 'doze mil reais' }), ask = page.getByRole('alertdialog', { name: 'Excluir 1 fala?' })
  // by focus: a line that moves away from under the mouse loses its buttons
  const remove = async () => { await line.focus(); await line.getByRole('button', { name: 'Excluir fala' }).click(); await expect(ask).toContainText('O áudio desta nota ainda tem o que foi dito.') }
  await remove()
  await ask.getByRole('button', { name: 'Cancelar' }).click()
  await expect(line).toBeVisible()
  await remove()
  await ask.getByRole('checkbox').check()
  await ask.getByRole('button', { name: 'Excluir' }).click()
  await expect(line).toBeHidden()
  await expect(player).toBeHidden()
  await expect(log).toContainText('Quem cuida da revisão')
  // nothing is left to hear, so nothing is asked
  await log.locator('[data-line]', { hasText: 'Quem cuida' }).focus()
  await log.locator('[data-line]', { hasText: 'Quem cuida' }).getByRole('button', { name: 'Excluir fala' }).click()
  await expect(log).not.toContainText('Quem cuida')
})

test('turned off in the middle it stops there and asks about what was kept', async ({ page, electronApp }) => {
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.keepSound', value: true }))
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByRole('button', { name: 'Transcrição', exact: true }).click()
  await page.getByRole('button', { name: 'Gravar' }).click()
  await expect(page.getByRole('log', { name: 'Transcrição' })).toContainText('Bom dia', { timeout: 15_000 })
  // the notice copied from the reminder says that the sound is kept, after the person's own words too
  const copied = async () => {
    await page.getByRole('button', { name: 'Copiar aviso' }).click()
    return electronApp.evaluate(({ clipboard }) => clipboard.readText())
  }
  expect(await copied()).toContain('O som da reunião também fica guardado')
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'privacy.consentPt', value: 'Pessoal, vou transcrever.' }))
  await expect(page.getByText('Vai junto com o seu texto')).toBeVisible()
  expect(await copied()).toBe('Pessoal, vou transcrever. O som da reunião também fica guardado no meu computador.')
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Áudio', exact: true }).click()
  await page.getByRole('switch', { name: 'Guardar o áudio' }).click()
  await page.getByRole('alertdialog', { name: 'O som parou de ser guardado' }).getByRole('button', { name: 'Excluir o som' }).click()
  await expect(page.getByRole('alertdialog')).toBeHidden()
  const left = await page.evaluate(async () => {
    const state = await window.acai.invoke('recording.state', undefined) as { value: { noteId: string; keeping: string | null; state: string } }
    const sound = await window.acai.invoke('recording.sound', { noteId: state.value.noteId }) as { value: unknown[] }
    return [state.value.state, state.value.keeping, sound.value]
  })
  expect(left).toEqual(['recording', null, []])
})

test('tells the participants that the sound is kept, and offers one period for words and sound', async ({ page }) => {
  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Privacidade', exact: true }).click()
  const notice = page.getByLabel('Texto do aviso')
  await expect(notice).toHaveValue(/transcreve esta reunião/)
  await expect(notice).not.toHaveValue(/som da reunião/)
  await page.evaluate(() => window.acai.invoke('app.setSetting', { key: 'recording.keepSound', value: true }))
  await expect(notice).toHaveValue(/O som da reunião também fica guardado/)
  await notice.fill('Pessoal, vou transcrever.')
  await expect(page.getByText('Diga isso também no seu texto.')).toBeVisible()

  await page.getByRole('combobox', { name: 'Apagar transcrições' }).click()
  await page.getByRole('option', { name: 'Após 1 mês' }).click()
  const ask = page.getByRole('alertdialog', { name: 'Salvar esta regra?' })
  await ask.getByRole('checkbox', { name: /mesmo prazo para o áudio/ }).check()
  await ask.getByRole('button', { name: 'Salvar' }).click()
  await expect(page.getByRole('combobox', { name: 'Apagar áudio gravado' })).toHaveText(/Após 1 mês/)
})
