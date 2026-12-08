import { expect, test } from '@playwright/test'
import { register, uniqueUser } from './helpers'

test('Kalenderwechsel am 31. und Verschieben neuer Termine', async ({ page }) => {
  await register(page, uniqueUser('Lena'), { householdName: 'Kalender-Haushalt' })
  await page.clock.setFixedTime(new Date('2027-01-31T12:00:00+01:00'))
  await page.goto('/calendar')
  await page.getByRole('button', { name: 'Monat', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Januar 2027' })).toBeVisible()
  await page.getByRole('button', { name: 'Nächster Monat' }).click()
  await expect(page.getByRole('button', { name: 'Februar 2027' })).toBeVisible()
  await page.getByRole('button', { name: 'Vorheriger Monat' }).click()
  await expect(page.getByRole('button', { name: 'Januar 2027' })).toBeVisible()

  await page.getByRole('button', { name: 'Neuer Termin' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Titel').fill('Gemeinsamer Ausflug')
  const start = dialog.getByLabel('Datum', { exact: true })
  const end = dialog.getByLabel('Enddatum')
  await start.fill('2027-02-04')
  await expect(end).toHaveValue('2027-02-04')
  await end.fill('2027-02-06')
  await start.fill('2027-02-12')
  await expect(end).toHaveValue('2027-02-14')
  await dialog.getByRole('checkbox', { name: 'Ganztägig' }).check()
  await dialog.getByRole('button', { name: 'Speichern' }).click()
  await expect(dialog).toBeHidden()

  await page.reload()
  await page.getByRole('button', { name: 'Nächster Monat' }).click()
  await page.getByRole('button', { name: '14', exact: true }).click()
  await expect(page.getByRole('button', { name: /Gemeinsamer Ausflug/ })).toBeVisible()
})
