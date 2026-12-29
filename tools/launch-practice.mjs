// Keep test launches in the practice canvas until the caller explicitly
// configures a disposable desktop. Language changes can reload the renderer.
export async function openPractice(page) {
  await page.waitForSelector('body[data-ready=yes]')
  if (await page.locator('body.standby').count()) await page.locator('#launchBack').click()
  if (await page.locator('#launch').isVisible()) {
    const direct = page.locator('#launchPractice:visible, #wizFinishPractice:visible').first()
    if (!(await direct.isVisible()) && (await page.locator('#wizStepTab1').isVisible())) {
      await page.locator('#wizStepTab1').click()
    }
    if (await direct.isVisible()) await direct.click()
  }
  await page.locator('#prompt').waitFor({ state: 'visible' })
}
