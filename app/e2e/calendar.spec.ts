import { expect, test } from './app'

const ics = (start: Date): string => {
  const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '')
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//test//EN', 'BEGIN:VEVENT', 'UID:review', 'DTSTAMP:20260101T000000Z', `DTSTART:${stamp(start)}`, 'DURATION:PT30M',
    'SUMMARY:Revisão do contrato', 'ATTENDEE;CN=Lia Costa:mailto:lia@cliente.com.br', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
}

test('connects a demo calendar, sees what is coming and opens a note from a meeting', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByRole('button', { name: 'Entrar com Google' }).click()
  await expect(page.getByRole('switch', { name: 'Mostrar Trabalho (demonstração)' })).toBeChecked()
  await page.getByRole('button', { name: 'Início' }).click()
  const coming = page.getByRole('region', { name: 'A seguir' })
  await expect(coming.getByRole('button', { name: 'Entrar em Kickoff do projeto Aurora' })).toBeVisible()
  await coming.getByRole('button', { name: /^Kickoff do projeto Aurora/ }).click()
  await expect(page.getByLabel('Título da nota')).toHaveValue('Kickoff do projeto Aurora')

  // the note remembers its event, and can let go of it
  await page.getByRole('button', { name: /^Hoje,|^Amanhã,/ }).click()
  await page.getByRole('button', { name: 'Desvincular' }).click()
  await expect(page.getByRole('button', { name: 'Vincular evento' })).toBeVisible()
})

test('imports a calendar file and hides it', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByLabel('Arquivo de agenda').setInputFiles({ name: 'trabalho.ics', mimeType: 'text/calendar', buffer: Buffer.from(ics(new Date(Date.now() + 3 * 3_600_000))) })
  await expect(page.getByRole('switch', { name: 'Mostrar trabalho' })).toBeVisible()
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByRole('region', { name: 'A seguir' }).getByText('Revisão do contrato')).toBeVisible()
  await page.getByRole('region', { name: 'A seguir' }).getByRole('button', { name: 'Calendário' }).click()
  await page.getByRole('switch', { name: 'Mostrar trabalho' }).click()
  await page.getByRole('button', { name: 'Início' }).click()
  await expect(page.getByText('Revisão do contrato')).toBeHidden()
})

test('explains a calendar address that cannot be reached', async ({ page }) => {
  await page.getByRole('button', { name: 'Conectar agenda' }).click()
  await page.getByLabel('Endereço privado da agenda (iCal)').fill('http://exemplo.com.br/agenda.ics')
  await expect(page.getByText('Este endereço não é criptografado')).toBeVisible()
  await page.getByLabel('Endereço privado da agenda (iCal)').fill('https://exemplo.com.br/agenda.ics')
  await expect(page.getByText('Este endereço não é criptografado')).toBeHidden()
  await page.getByRole('button', { name: 'Adicionar' }).click()
  await expect(page.getByRole('alert')).toContainText('Não foi possível acessar a agenda agora.')
})

test('closes the invitation to connect a calendar for good', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Conectar agenda' })).toBeVisible()
  await page.getByRole('button', { name: 'Dispensar o convite' }).click()
  await expect(page.getByRole('button', { name: 'Conectar agenda' })).toBeHidden()
  await page.reload()
  await expect(page.getByRole('navigation').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Conectar agenda' })).toBeHidden()
})
