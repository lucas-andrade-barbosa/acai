import { fakeAiServer } from '../test/fakes/ai-server'
import { expect, test } from './app'
import { shots } from './shots'

test('the menu of the conversation lists the models by name, and how long the chosen one thinks', async ({ electronApp, page }) => {
  const server = await fakeAiServer(() => ({ text: 'Pronto.' }))
  try {
    await page.evaluate(async (url) => {
      await window.acai.invoke('app.setSetting', { key: 'ai.urls', value: { anthropic: url, custom: url } })
      await window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' })
      await window.acai.invoke('ai.setUrl', { provider: 'custom', url })
    }, server.url)
    await page.getByRole('button', { name: 'Conversar' }).click()
    const button = page.getByRole('button', { name: /^Modelo de IA/ }), effort = page.getByRole('radiogroup', { name: 'Esforço' })
    // the version, and not the service twice
    await expect(button).toHaveText('Claude Opus 5.6')
    await button.click()
    await expect(page.getByLabel('Buscar modelo ou digitar o nome')).toBeFocused()
    await expect(page.getByRole('button', { name: 'Claude Haiku 5.5', exact: true })).toBeVisible()
    await expect(effort.getByRole('radio')).toHaveCount(6)
    await expect(effort.getByRole('radio', { name: 'Automático' })).toBeChecked()
    // a key is paid by what it answers
    await expect(page.getByText('Com mais esforço, ele pensa por mais tempo e cada resposta custa mais.')).toBeVisible()

    // by the keyboard, and the menu stays open to see what was chosen
    await effort.getByRole('radio', { name: 'Automático' }).focus()
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    await expect(effort.getByRole('radio', { name: 'Profundo', exact: true })).toBeChecked()
    await expect(button).toHaveAccessibleName('Modelo de IA: Claude Opus 5.6 · Profundo')
    await shots(electronApp, page, 'menu')
    await page.keyboard.press('Escape')
    await expect(effort).toBeHidden()
    const send = async () => { await page.getByLabel('Pergunte algo').fill('Oi'); const before = server.seen.length; await page.getByRole('button', { name: 'Enviar', exact: true }).click(); await expect.poll(() => server.seen.length).toBeGreaterThan(before); return server.seen.at(-1)!.body }
    expect(await send()).toMatchObject({ model: 'claude-opus-5-6', output_config: { effort: 'high' } })
    await expect(page.getByRole('article', { name: 'Resposta' }).last()).toContainText('Pronto.')

    // the effort goes along to a model that takes it, and not to one that has none
    await button.click()
    await page.getByRole('button', { name: 'Claude Haiku 5.5', exact: true }).click()
    await expect(button).toHaveText('Claude Haiku 5.5 · Profundo')
    await button.click()
    await page.getByLabel('Buscar modelo ou digitar o nome').fill('gemma')
    await page.getByRole('button', { name: 'gemma4:e4b', exact: true }).click()
    await expect(button).toHaveText('Outro servidor compatível · gemma4:e4b')
    await button.click()
    await expect(page.getByRole('button', { name: 'gemma4:e4b', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(effort).toHaveCount(0)
    await page.getByRole('button', { name: 'Claude Haiku 5.5', exact: true }).click()
    await button.click()
    await effort.getByRole('radio', { name: 'Máximo' }).click()
    await expect(button).toHaveText('Claude Haiku 5.5 · Máximo')
    await page.keyboard.press('Escape')

    // remembered, for this conversation and the next
    await page.reload()
    await page.getByRole('button', { name: 'Conversar' }).click()
    await expect(button).toHaveText('Claude Haiku 5.5 · Máximo')
    expect(await send()).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'max' } })
    // the notes keep the model and the effort of the settings
    const status = await page.evaluate(() => window.acai.invoke('ai.status', undefined)) as { value: { smart: string } }
    expect(status.value.smart).toBe('anthropic/claude-opus-5-6')
  } finally { await server.close() }
})

test('the two usual models take an effort in the settings', async ({ electronApp, page }) => {
  const server = await fakeAiServer()
  try {
    await page.evaluate(async (url) => {
      await window.acai.invoke('app.setSetting', { key: 'ai.urls', value: { anthropic: url } })
      await window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' })
    }, server.url)
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('button', { name: 'Inteligência artificial' }).click()
    const careful = page.getByRole('button', { name: /^Notas e conversas/ })
    await expect(careful).toHaveText('Claude Opus 5.6')
    await careful.click()
    // checked once it is saved
    await page.getByRole('radio', { name: 'Muito profundo' }).click()
    await expect(page.getByRole('radio', { name: 'Muito profundo' })).toBeChecked()
    await expect(careful).toHaveText('Claude Opus 5.6 · Muito profundo')
    await shots(electronApp, page, 'settings')
    await page.keyboard.press('Escape')
    const status = await page.evaluate(() => window.acai.invoke('ai.status', undefined)) as { value: { smart: string; fast: string } }
    expect(status.value).toMatchObject({ smart: 'anthropic/claude-opus-5-6#xhigh', fast: 'anthropic/claude-haiku-5-5' })
  } finally { await server.close() }
})

test('the list is one stop for the keyboard, and one that does not load says so', async ({ electronApp, page }) => {
  const server = await fakeAiServer()
  try {
    await page.evaluate(async (url) => {
      await window.acai.invoke('app.setSetting', { key: 'ai.urls', value: { anthropic: url, openai: 'http://127.0.0.1:1' } })
      await window.acai.invoke('ai.setKey', { provider: 'openai', key: 'sk-teste' })
      await window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' })
    }, server.url)
    await page.getByRole('button', { name: 'Conversar' }).click()
    const button = page.getByRole('button', { name: /^Modelo de IA/ }), search = page.getByLabel('Buscar modelo ou digitar o nome')
    await expect(button).toHaveText(/GPT-6\.2 Sol$/)
    await button.click()
    const again = page.getByRole('button', { name: 'Tentar de novo' }), effort = page.getByRole('radiogroup', { name: 'Esforço' })
    await expect(page.getByText('Não foi possível carregar a lista de modelos.')).toBeVisible()
    await expect(page.getByText('Conecte um serviço para ver os modelos.')).toHaveCount(0)
    // what is known of the usual model does not need the list
    await expect(effort.getByRole('radio', { name: 'Máximo' })).toBeVisible()
    await shots(electronApp, page, 'list-failed')

    await search.focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('button', { name: /^Padrão/ })).toBeFocused()
    await page.keyboard.press('End')
    await expect(again).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('button', { name: 'Claude Opus 5.6', exact: true })).toBeFocused()
    // from the list to the effort, and back to where it was
    await page.keyboard.press('Tab')
    await expect(effort.getByRole('radio', { name: 'Automático' })).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(page.getByRole('button', { name: 'Claude Opus 5.6', exact: true })).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.press('ArrowUp')
    await expect(search).toBeFocused()

    await page.evaluate(async (url) => {
      await window.acai.invoke('app.setSetting', { key: 'ai.urls', value: { anthropic: url, openai: url } })
      // a key belongs to the address it was typed for
      await window.acai.invoke('ai.setKey', { provider: 'openai', key: 'sk-teste' })
    }, server.url)
    await again.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'GPT-6.2 Sol', exact: true })).toBeVisible()
    await expect(again).toHaveCount(0)
    // the keyboard goes on in the list
    await expect(page.getByRole('button', { name: /^Padrão/ })).toBeFocused()
    await page.getByRole('button', { name: 'Claude Haiku 5.5', exact: true }).click()
    await expect(button).toHaveText('Claude Haiku 5.5')

    // disconnecting its service gives the conversation back to the usual model
    await page.evaluate(() => window.acai.invoke('ai.removeKey', { provider: 'anthropic' }))
    await expect(button).toHaveText(/GPT-6\.2 Sol$/)
  } finally { await server.close() }
})

test('a question to a service that is no longer connected says which, and what to do', async ({ electronApp, page }) => {
  const server = await fakeAiServer()
  const set = (key: string, value: unknown) => page.evaluate(([key, value]) => window.acai.invoke('app.setSetting', { key, value }), [key, value] as const)
  try {
    await set('ai.urls', { anthropic: server.url })
    await page.evaluate(() => window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' }))
    // as after a sign-in that ended while Claude was connected too
    await set('chat.model', 'chatgpt/gpt-6-luna#high')
    await page.reload()
    await page.getByRole('button', { name: 'Conversar' }).click()
    const box = page.getByLabel('Pergunte algo')
    await box.fill('O que ficou combinado?')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    await expect(page.getByText('ChatGPT: este serviço não está conectado. Entre nele ou conecte de novo, ou escolha outro modelo no menu da conversa.')).toBeVisible()
    await shots(electronApp, page, 'service-gone')
    // the question is still there, and nobody else was given it
    await expect(box).toHaveText('O que ficou combinado?')
    expect(server.seen).toHaveLength(0)

    await set('app.language', 'en')
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('ChatGPT: this service is not connected. Sign in to it or connect it again, or choose another model in the chat’s menu.')).toBeVisible()
    await page.getByRole('button', { name: 'Open settings' }).last().click()
    await expect(page.getByRole('heading', { name: 'Artificial intelligence' })).toBeVisible()
  } finally { await server.close() }
})

test('answering again with a service that is no longer connected says so too, and keeps the answer there was', async ({ page }) => {
  const server = await fakeAiServer(() => ({ text: 'Primeira resposta.' }))
  const set = (key: string, value: unknown) => page.evaluate(([key, value]) => window.acai.invoke('app.setSetting', { key, value }), [key, value] as const)
  try {
    await set('ai.urls', { anthropic: server.url })
    await page.evaluate(() => window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' }))
    await page.getByRole('button', { name: 'Conversar' }).click()
    await page.getByLabel('Pergunte algo').fill('O que ficou combinado?')
    await page.getByRole('button', { name: 'Enviar', exact: true }).click()
    const answer = page.getByRole('article', { name: 'Resposta' })
    await expect(answer).toContainText('Primeira resposta.')
    await expect(page.getByRole('button', { name: 'Responder de novo' })).toBeVisible()
    const asked = server.seen.length

    await set('chat.model', 'chatgpt/gpt-6-luna')
    await expect(page.getByRole('button', { name: /^Modelo de IA/ })).toHaveText('ChatGPT · GPT-6 Luna')
    await page.getByRole('button', { name: 'Responder de novo' }).click()
    await expect(page.getByText('ChatGPT: este serviço não está conectado. Entre nele ou conecte de novo, ou escolha outro modelo no menu da conversa.')).toBeVisible()
    await expect(answer).toHaveCount(1)
    await expect(answer).toContainText('Primeira resposta.')
    expect(server.seen).toHaveLength(asked)
  } finally { await server.close() }
})

test('a recipe whose service is no longer connected says that it is the recipe’s, and sends nothing', async ({ electronApp, page }) => {
  const server = await fakeAiServer()
  const set = (key: string, value: unknown) => page.evaluate(([key, value]) => window.acai.invoke('app.setSetting', { key, value }), [key, value] as const)
  try {
    await set('ai.urls', { anthropic: server.url })
    await page.evaluate(async () => {
      await window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' })
      await window.acai.invoke('recipes.save', { name: 'Riscos', prompt: 'Liste os riscos', model: 'chatgpt/gpt-6-luna#high' })
    })
    await page.getByRole('button', { name: 'Conversar' }).click()
    const box = page.getByLabel('Pergunte algo')
    await box.fill('/riscos')
    await page.keyboard.press('Enter')
    await expect(page.getByText('ChatGPT: esta receita usa um serviço que não está conectado. Entre nele ou conecte de novo, ou escolha outro modelo na receita.')).toBeVisible()
    await shots(electronApp, page, 'recipe-gone')
    expect(server.seen).toHaveLength(0)
    await page.getByRole('button', { name: 'Abrir configurações' }).last().click()
    await expect(page.getByRole('heading', { name: 'Inteligência artificial' })).toBeVisible()
  } finally { await server.close() }
})

test('an effort the model did not accept is said at the answer, and no longer shown as chosen', async ({ electronApp, page }) => {
  let passing = true
  const server = await fakeAiServer((s) => {
    const effort = (s.body.output_config as { effort?: string } | undefined)?.effort
    if (effort === 'max') return { status: 400, type: 'invalid_request_error', message: 'output_config.effort: max is not supported' }
    if (effort === 'high' && passing) { passing = false; return { status: 400, type: 'invalid_request_error', message: 'Provider returned error' } }
    return { text: 'Ficou para sexta.' }
  })
  const set = (key: string, value: unknown) => page.evaluate(([key, value]) => window.acai.invoke('app.setSetting', { key, value }), [key, value] as const)
  try {
    await set('ai.urls', { anthropic: server.url })
    await page.evaluate(() => window.acai.invoke('ai.setKey', { provider: 'anthropic', key: 'sk-teste' }))
    await set('chat.model', 'anthropic/claude-opus-5-6#max')
    await page.getByRole('button', { name: 'Conversar' }).click()
    const button = page.getByRole('button', { name: /^Modelo de IA/ }), answer = page.getByRole('article', { name: 'Resposta' })
    await expect(button).toHaveText('Claude Opus 5.6 · Máximo')
    const send = async (text: string) => { await page.getByLabel('Pergunte algo').fill(text); await page.getByRole('button', { name: 'Enviar', exact: true }).click() }
    await send('Quando ficou a entrega?')
    await expect(answer).toContainText('Respondido sem o esforço escolhido, que este modelo não aceitou.')
    await expect(button).toHaveText('Claude Opus 5.6')
    await shots(electronApp, page, 'without-effort')
    await send('E o contrato?')
    await expect(answer).toHaveCount(2)
    await expect(answer.last()).toContainText('Ficou para sexta.')
    await expect(answer.last()).not.toContainText('sem o esforço')
    await button.click()
    await expect(page.getByRole('radio', { name: 'Muito profundo' })).toBeVisible()
    await expect(page.getByRole('radio', { name: 'Máximo' })).toHaveCount(0)

    // a refusal that does not say what it is about leaves the choice as it is, and the answer claims no more than it knows
    await page.getByRole('radio', { name: 'Profundo', exact: true }).click()
    await page.keyboard.press('Escape')
    await send('E o preço?')
    await expect(answer).toHaveCount(3)
    await expect(answer.last()).toContainText('Esta resposta veio sem o esforço escolhido.')
    await expect(button).toHaveText('Claude Opus 5.6 · Profundo')
    await shots(electronApp, page, 'effort-unsure')
    await send('E o prazo?')
    await expect(answer).toHaveCount(4)
    await expect(answer.last()).toContainText('Ficou para sexta.')
    await expect(answer.last()).not.toContainText('sem o esforço')
  } finally { await server.close() }
})
