import { join } from 'node:path'
import { expect, test } from './app'

/** Demo mode: the task service answers from its stand-in, so nothing leaves the computer. */
test('turns picked action items into tasks and links them', async ({ electronApp, page }) => {
  await page.getByRole('button', { name: 'Conexões' }).click()
  await page.getByRole('listitem', { name: 'Todoist' }).getByRole('button', { name: 'Conectar' }).click()
  const connect = page.getByRole('dialog', { name: 'Conectar Todoist' })
  await connect.getByLabel('Token de API').fill('todoist_demonstracao')
  await connect.getByRole('button', { name: 'Conectar', exact: true }).click()
  await expect(connect).toBeHidden()

  await page.getByRole('button', { name: 'Início' }).click()
  await page.getByRole('button', { name: 'Nova nota' }).click()
  await page.getByLabel('Título da nota').fill('Planejamento do trimestre')
  await page.getByLabel('Título da nota').blur()
  const invoke = <T>(method: string, input?: unknown): Promise<T> => page.evaluate(async ([method, input]) => {
    const { acai } = window as unknown as { acai: { invoke(m: string, i: unknown): Promise<{ value: unknown }> } }
    return (await acai.invoke(method as string, input)).value
  }, [method, input] as const) as Promise<T>
  const [note] = await invoke<{ id: string }[]>('notes.list', {})
  const box = (text: string) => ({ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  await invoke('notes.setUserDoc', { id: note!.id, doc: { type: 'doc', content: [{ type: 'taskList', content: [box('Enviar a proposta revisada'), box('Marcar a próxima reunião')] }] } })

  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  const share = page.getByRole('dialog', { name: 'Enviar para…' })
  const create = share.getByRole('button', { name: 'Criar tarefas' })
  await expect(create).toBeDisabled()
  await share.getByRole('combobox', { name: 'Projeto' }).click()
  await page.getByRole('option', { name: 'Lançamento' }).click()
  await share.getByRole('checkbox', { name: 'Enviar a proposta revisada' }).check()
  const preview = share.getByRole('region', { name: 'Prévia do conteúdo' })
  await expect(preview).toContainText('Projeto: Lançamento')
  await expect(preview).toContainText('1. Enviar a proposta revisada')
  await expect(preview).toContainText('ninguém é atribuído')
  await expect(preview).not.toContainText('Marcar a próxima reunião')

  const shots = process.env['SHOTS']
  if (shots) {
    for (const theme of ['light', 'dark'] as const) {
      for (const width of [1200, 700]) {
        await electronApp.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setContentSize(size, 900), width)
        await page.emulateMedia({ colorScheme: theme })
        await page.screenshot({ path: join(shots, `tasks-${theme}-${width}.png`) })
      }
    }
    await page.emulateMedia({ colorScheme: null })
  }

  await create.click()
  await expect(share).toBeHidden()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  await share.getByRole('combobox', { name: 'Projeto' }).click()
  await page.getByRole('option', { name: 'Lançamento' }).click()
  // nothing is picked again on its own, and what was sent links to its task
  await expect(share.getByRole('checkbox', { name: 'Enviar a proposta revisada' })).not.toBeChecked()
  await expect(share.getByRole('button', { name: 'Abrir no Todoist' })).toBeVisible()
  await expect(share).toContainText('Enviar a proposta revisada: criada.')

  // a second time, the history says it was there already
  await share.getByRole('checkbox', { name: 'Enviar a proposta revisada' }).check()
  await create.click()
  await expect(share).toBeHidden()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  await expect(share).toContainText('Enviar a proposta revisada: já existia.')

  // the same item in other words: the task that exists is offered, and only what is ticked changes in it
  await share.getByRole('button', { name: 'Cancelar' }).click()
  await invoke('notes.setUserDoc', { id: note!.id, doc: { type: 'doc', content: [{ type: 'taskList', content: [box('Enviar a proposta final'), box('Marcar a próxima reunião')] }] } })
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  await share.getByRole('combobox', { name: 'Projeto' }).click()
  await page.getByRole('option', { name: 'Lançamento' }).click()
  await share.getByRole('checkbox', { name: 'Enviar a proposta final' }).check()
  const former = share.getByRole('status', { name: 'Tarefas que já existem' })
  await expect(former).toContainText('Enviar a proposta revisada')
  await former.getByRole('button', { name: 'Atualizar esta' }).click()
  const title = share.getByRole('checkbox', { name: 'Título', exact: true })
  const update = share.getByRole('button', { name: 'Atualizar tarefa' })
  await expect(title).toBeChecked()
  await expect(preview).toContainText('só o que está abaixo é substituído')
  await title.uncheck()
  await expect(update).toBeDisabled()
  await title.check()
  if (shots) await page.screenshot({ path: join(shots, 'tasks-update.png') })
  await update.click()
  await expect(share).toBeHidden()
  await page.getByRole('button', { name: 'Mais opções' }).click()
  await page.getByRole('menuitem', { name: 'Enviar para…' }).click()
  await expect(share).toContainText('Enviar a proposta final: atualizada.')
})
