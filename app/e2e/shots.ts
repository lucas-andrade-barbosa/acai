import type { ElectronApplication, Page } from '@playwright/test'
import { expect, test } from './app'

/** Both themes at a wide and a narrow window, kept with the test results for a person to look at. */
export async function shots(app: ElectronApplication, page: Page, name: string): Promise<void> {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => window.acai.invoke('app.setSetting', { key: 'app.theme', value }), theme)
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    for (const width of [1200, 700]) {
      await app.evaluate(({ BrowserWindow }, w) => { BrowserWindow.getAllWindows()[0]!.setContentSize(w, 820) }, width)
      await page.screenshot({ path: test.info().outputPath(`${name}-${theme}-${width}.png`), animations: 'disabled' })
    }
  }
  // in settings a narrow window has no sidebar to click on
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 820) })
}
