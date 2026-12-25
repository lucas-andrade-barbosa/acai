import type { Page } from '@playwright/test'
import { expect, test } from './app'
import { shots } from './shots'

const invoke = <T>(page: Page, method: string, input?: unknown): Promise<T> => page.evaluate(async ([method, input]) => {
  const { acai } = window as unknown as { acai: { invoke(m: string, i: unknown): Promise<{ ok: boolean; value: unknown; error?: { message: string } }> } }
  const reply = await acai.invoke(method as string, input)
  if (!reply.ok) throw new Error(reply.error!.message)
  return reply.value
}, [method, input] as const) as Promise<T>

test('a repeating meeting is filed with a notice that undoes it, and the filing can be switched off', async ({ electronApp, page }) => {
  await invoke(page, 'calendar.connect', { kind: 'google' })
  const weekly = (await invoke<{ id: string; seriesId: string | null }[]>(page, 'calendar.upcoming', { days: 7 })).find((e) => e.seriesId)!
  const folder = await invoke<{ id: string }>(page, 'notes.saveFolder', { name: 'Clientes' })
  const { noteId } = await invoke<{ noteId: string }>(page, 'calendar.openNote', { eventId: weekly.id })
  await invoke(page, 'notes.addToFolder', { ids: [noteId], folderId: folder.id })

  const next = await invoke<{ id: string }>(page, 'notes.create', {})
  await invoke(page, 'calendar.link', { noteId: next.id, eventId: weekly.id })
  const notice = page.getByRole('status').filter({ hasText: 'foi para a pasta Clientes, como da última vez' })
  await expect(notice).toBeVisible()
  await shots(electronApp, page, 'filed-notice')
  await notice.getByRole('button', { name: 'Desfazer' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Desfeito: a nota saiu de Clientes.' })).toBeVisible()
  expect((await invoke<{ folderIds: string[] }>(page, 'notes.get', { id: next.id })).folderIds).toEqual([])

  await page.getByRole('button', { name: 'Configurações' }).click()
  await page.getByRole('button', { name: 'Calendário' }).click()
  const toggle = page.getByRole('switch', { name: 'Guardar reuniões que se repetem na mesma pasta' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await toggle.scrollIntoViewIfNeeded()
  await shots(electronApp, page, 'filing-setting')
})
