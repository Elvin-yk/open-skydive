// Switch headless test harnesses from the startup console to the command dock
// without starting real OS screen capture.
export async function openPractice(page) {
  await page.waitForSelector('body[data-ready=yes]')
  await page.evaluate(async () => {
    await window.sky?.call?.('openPractice')
    window.__openDockForTest?.()
  })
  await page.locator('#prompt').waitFor({ state: 'visible' })
}
