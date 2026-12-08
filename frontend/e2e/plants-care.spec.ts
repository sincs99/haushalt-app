import { expect, test, type Page } from '@playwright/test'
import { createSharedHousehold, expectLiveSync } from './helpers'

async function addOverdueTask(page: Page, kind: 'Giessen' | 'Düngen') {
  await page.getByRole('button', { name: 'Pflegeaufgabe hinzufügen' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: kind, exact: true }).click()
  await dialog.getByLabel('Nächste Fälligkeit (optional)').fill('2020-01-01')
  await dialog.getByRole('button', { name: 'Speichern' }).click()
  await expect(dialog).toBeHidden()
}

test('Pflegeabschlüsse aktualisieren Übersicht, Detail und Verlauf auf beiden Geräten', async ({ browser }, testInfo) => {
  const household = await createSharedHousehold(browser)
  const { pageA: detail, pageB: overview } = household
  try {
    await overview.setViewportSize({ width: 390, height: 844 })
    await detail.goto('/plants')
    await detail.getByRole('button', { name: 'Pflanze hinzufügen' }).first().click()
    const dialog = detail.getByRole('dialog')
    await dialog.getByLabel('Name', { exact: true }).fill('Zimmerfarn')
    await dialog.getByLabel('Giessen alle 7 Tage anlegen').uncheck()
    await dialog.getByRole('button', { name: 'Speichern' }).click()
    await detail.getByText('Zimmerfarn', { exact: true }).click()
    await addOverdueTask(detail, 'Giessen')
    await addOverdueTask(detail, 'Düngen')
    const water = detail.locator('.care-task-card').filter({ hasText: 'Giessen' })
    const fertilizer = detail.locator('.care-task-card').filter({ hasText: 'Düngen' })
    await expect(water.getByText('Überfällig')).toBeVisible()
    await expect(fertilizer.getByText('Überfällig')).toBeVisible()

    await overview.goto('/plants')
    await expectLiveSync(overview)
    await expectLiveSync(detail)
    const card = overview.getByRole('article', { name: 'Zimmerfarn' })
    await expect(card.getByRole('link', { name: 'Zimmerfarn' })).toBeVisible()
    await card.getByRole('button', { name: 'Gegossen', exact: true }).click()
    await expect(card.getByRole('button', { name: 'Heute gegossen' })).toBeDisabled()
    await expect(overview.getByRole('button', { name: 'Alle fälligen giessen' })).toHaveCount(0)
    await expect(water.getByText('Überfällig')).toHaveCount(0)
    await expect(water.getByRole('button', { name: 'Heute erledigt' })).toBeDisabled()
    await expect(fertilizer.getByText('Überfällig')).toBeVisible()
    await expect(detail.locator('.log-row')).toHaveCount(1)
    await expect(card.getByText(/Nächster Termin am/)).toBeVisible()
    await expect(card.getByText(/Überfällig/)).toHaveCount(1)
    expect(await overview.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await overview.screenshot({ path: testInfo.outputPath('nach-dem-giessen.png') })

    await fertilizer.getByRole('button', { name: 'Erledigt', exact: true }).click()
    await expect(card.getByText('Überfällig', { exact: false })).toHaveCount(0)
    await expect(detail.locator('.log-row')).toHaveCount(2)
    await overview.reload()
    await expect(card.getByRole('button', { name: 'Heute gegossen' })).toBeDisabled()
    await expect(card.getByText('Überfällig', { exact: false })).toHaveCount(0)

    // Eine neu hinzugekommene, fällige Giessaufgabe bleibt heute ausführbar.
    await addOverdueTask(detail, 'Giessen')
    await overview.getByRole('button', { name: 'Alle fälligen giessen' }).click()
    await expect(card.getByRole('button', { name: 'Heute gegossen' })).toBeDisabled()
    await expect(detail.locator('.log-row')).toHaveCount(3)
    await detail.reload()
    await expect(detail.locator('.log-row')).toHaveCount(3)
    await expect(detail.getByText('Überfällig', { exact: true })).toHaveCount(0)
  } finally {
    await household.close()
  }
})
