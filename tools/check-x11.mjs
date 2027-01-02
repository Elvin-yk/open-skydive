// Use a private, empty Xvfb display. The test operates a disposable note window.
// No remote model, account, installed apps, real display, or authentication needed.
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { _electron } from 'playwright-core'
import { checkDesktopMark, configureDesktop, fixtureModel } from './x11-desktop.mjs'
import assert from 'node:assert/strict'

if (!/^:\d+$/.test(process.env.DISPLAY) || process.env.DISPLAY !== process.env.SKYDIVE_PRIVATE_XVFB) {
  throw Error('Only run on a private Xvfb instance. Set SKYDIVE_PRIVATE_XVFB to its DISPLAY.')
}
const run = (...args) => execFileSync('xdotool', args.map(String)).toString().trim()
const tmp = await mkdtemp(join(tmpdir(), 'valen-skydive-x11-'))
const flags = ['--disable-dev-shm-usage', '--disable-gpu', '--user-data-dir=' + tmp]
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
const model = await fixtureModel()
const app = await _electron.launch({
  env: model.env,
  executablePath: process.env.SKYDIVE_TEST_EXECUTABLE || createRequire(import.meta.url)('electron'),
  args: process.env.SKYDIVE_TEST_EXECUTABLE ? flags : [...flags, '.'],
})
const dir = process.env.SKYDIVE_SCREENSHOTS
try {
  const page = await app.firstWindow()
  await page.waitForSelector('body[data-ready=yes]')
  const take = async (name) => {
    if (!dir) return
    const base64 = await app.evaluate(async ({ desktopCapturer, screen }) => {
      const { size } = screen.getPrimaryDisplay()
      const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
      return source.thumbnail.toPNG().toString('base64')
    })
    await writeFile(join(dir, name + '.png'), Buffer.from(base64, 'base64'))
  }
  const fixture = await app.evaluate(async ({ BrowserWindow, screen }) => {
    const { bounds } = screen.getPrimaryDisplay()
    const w = (globalThis.fixture = new BrowserWindow({
      ...bounds,
      frame: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    }))
    const html =
      '<!doctype html><meta charset="utf-8"><title>Practice pad</title><style>*{box-sizing:border-box}body{margin:0;display:grid;place-content:center;min-height:100vh;background:linear-gradient(135deg,#d6eaf9,#e4deff);font:18px Arial;color:#334}main{width:600px;text-align:left;border-radius:22px;background:white;padding:32px;box-shadow:0 15px 55px #37437522}p{font-size:14px;color:#616b85}input{width:100%;padding:16px;font:24px Arial;border:2px solid #c7cdec;border-radius:14px}button{margin-top:20px;border:0;background:#205de8;color:white;font:18px Arial;border-radius:12px;padding:14px 35px}h1{margin-top:0}</style><main><h1>Field notes</h1><p>Title</p><input placeholder="Give your note a name"><button onclick="this.textContent=\'Saved locally\'">Save note</button></main>'
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    w.showInactive()
    return { id: w.getNativeWindowHandle().readUInt32LE(0), bounds }
  })
  const notes = app.windows().find((w) => w !== page)
  await notes.waitForSelector('input')
  const barId = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w !== globalThis.fixture)
      .getNativeWindowHandle()
      .readUInt32LE(0),
  )
  const point = async (selector) => {
    const { x, y, width, height } = await notes.locator(selector).boundingBox()
    return [
      Math.round(((x + width / 2) * 1000) / fixture.bounds.width),
      Math.round(((y + height / 2) * 1000) / fixture.bounds.height),
    ].join(',')
  }
  const submit = async (text) => {
    await page.locator('#prompt').fill(text)
    await page.locator('#prompt').press('Enter')
  }
  const wait = async (phase) => {
    await page.waitForFunction(
      (p) => [p, 'error'].includes(document.querySelector('#feedback').dataset.phase),
      phase,
      { timeout: 8000 },
    )
    const status = await page.locator('#status').textContent()
    assert.equal(await page.locator('#feedback').getAttribute('data-phase'), phase, status)
  }
  await configureDesktop(app, page)
  await page.waitForTimeout(350)
  const bar = () => {
    run('windowraise', barId)
    run('windowfocus', '--sync', barId)
  }
  const target = () => run('windowfocus', '--sync', fixture.id)
  target()
  await page.waitForTimeout(100)
  bar()
  const pos = await point('input')
  await take('notes-fixture')
  await submit('点击 ' + pos)
  await wait('review')
  await page.waitForTimeout(240)
  await take('review-desktop')
  await page.locator('#allow').click()
  await wait('done')
  assert.equal(await notes.evaluate(() => document.activeElement.tagName), 'INPUT')
  console.log('Reviewed pointer action reached the note window')
  target()
  await page.waitForTimeout(100)
  bar()
  const saved = await page.evaluate(() => window.sky.call('workflowSave', {
    version: 1, name: 'Reusable text', scope: 'any',
    params: [{ name: 'title', label: 'Title', defaultValue: '', required: true }],
    steps: [{ name: 'type', text: '{{title}}' }],
  }))
  await page.locator('#prompt').fill('/Reusable')
  await page.locator('.wfSlashRunBtn').first().click()
  await page.locator('#wfParamFields input').fill('Alpine journal')
  await page.locator('#wfParamSubmit').click()
  await wait('review')
  await page.locator('#allow').click()
  await wait('done')
  assert.equal(await notes.locator('input').inputValue(), 'Alpine journal')
  assert.equal((await page.evaluate((id) => window.sky.call('workflowDelete', id), saved.id)).removed, true)
  console.log('Restored input focus and typed into the note window')
  bar()
  await submit('圈出 ' + (await point('button')) + ' Save here')
  await wait('done')
  await page.waitForTimeout(240)
  await take('marked-desktop')
  await submit('移动 700,800; 等待 2500; 点击 ' + (await point('button')))
  await page.waitForFunction(
    () => document.querySelector('#feedback').dataset.phase === 'running'
      && /等待|wait/i.test(document.querySelector('#status').title),
    null,
    { timeout: 5000 },
  )
  // Wait until the native move has finished and we're actually in the wait step.
  const { current, manual } = await app.evaluate(({ screen, BrowserWindow }, id) => {
    const { bounds } = screen.getPrimaryDisplay()
    const panel = BrowserWindow.getAllWindows().find((w) => w.getNativeWindowHandle().readUInt32LE(0) === id).getBounds()
    const dip = { x: Math.round(bounds.x + 0.7 * (bounds.width - 1)), y: Math.round(bounds.y + 0.8 * (bounds.height - 1)) }
    const candidates = [
      { x: bounds.x + 24, y: bounds.y + 24 }, { x: bounds.x + bounds.width - 24, y: bounds.y + 24 },
      { x: bounds.x + 24, y: bounds.y + bounds.height - 24 }, { x: bounds.x + bounds.width - 24, y: bounds.y + bounds.height - 24 },
    ]
    const target = candidates.find(({ x, y }) => !(x >= panel.x && x < panel.x + panel.width && y >= panel.y && y < panel.y + panel.height))
    if (!target) throw Error('No pointer target outside the panel')
    return { current: screen.dipToScreenPoint(dip), manual: screen.dipToScreenPoint(target) }
  }, barId)
  const location = run('getmouselocation', '--shell')
  const actualX = Number(/^X=(\d+)$/m.exec(location)?.[1])
  const actualY = Number(/^Y=(\d+)$/m.exec(location)?.[1])
  assert.ok(Math.hypot(actualX - current.x, actualY - current.y) <= 3, 'The native move has reached its target')
  run('mousemove', '--sync', manual.x, manual.y)
  // Motion alone is ignored. Physical input must still stop the pending click.
  await page.waitForTimeout(100)
  assert.equal(await page.locator('#feedback').getAttribute('data-phase'), 'running')
  run('mousedown', '1', 'sleep', '0.12', 'mouseup', '1')
  await wait('paused')
  await page.waitForTimeout(2600)
  assert.equal(await page.locator('#feedback').getAttribute('data-phase'), 'paused', 'The cancelled wait stays paused')
  assert.equal(await notes.locator('button').textContent(), 'Save note', 'No click after pointer takeover')
  console.log('Human pointer took over')
  run('keydown', 'Escape')
  await page.waitForTimeout(100)
  run('keyup', 'Escape')
  await page.waitForTimeout(100)
  run('keydown', 'Escape')
  await page.waitForTimeout(100)
  run('keyup', 'Escape')
  await page.waitForSelector('body:not(.desktop)', { timeout: 4000 })
  console.log('Double Escape exited desktop mode')
  if (process.env.SKYDIVE_TEST_OCR === '1') {
    // A duplicate label outside the selected area would make an uncropped match ambiguous.
    await notes.evaluate(() => {
      const twin = document.createElement('button')
      twin.textContent = 'Save note'
      twin.style.cssText = 'position:absolute;left:35px;bottom:68px'
      document.body.append(twin)
    })
    const area = await notes.locator('main').boundingBox()
    const box = {
      x: Math.round(area.x) - 32,
      y: Math.round(area.y) - 35,
      w: Math.round(area.width) + 64,
      h: Math.round(area.height) + 70,
    }
    await configureDesktop(app, page, { ocr: true, crop: { x: box.x, y: box.y, width: box.w, height: box.h } })
    await page.waitForTimeout(450)
    bar()
    await submit('click "Save note"')
    await wait('review')
    // Change the UI while the review is open. Neither the decoy at the old
    // coordinates nor the real button at a new location should receive a click.
    await notes.evaluate(() => {
      const button = document.querySelector('main button')
      const decoy = button.cloneNode()
      decoy.id = 'decoy'
      decoy.textContent = 'Archive'
      decoy.removeAttribute('onclick')
      const { left, top, width, height } = button.getBoundingClientRect()
      Object.assign(decoy.style, {
        position: 'fixed',
        left: left + 'px',
        top: top + 'px',
        width: width + 'px',
        height: height + 'px',
        margin: 0,
        background: '#e5edff',
        color: '#162643',
      })
      button.style.background = '#d1ebfe'
      button.style.color = '#133051'
      button.before(decoy)
      button.style.transform = 'translateX(240px)'
      if (document.elementFromPoint(left + width / 2, top + height / 2) !== decoy)
        throw Error('Decoy misplaced')
      window.clicked = []
      document.addEventListener('click', (e) => window.clicked.push(e.target.textContent))
    })
    await page.locator('#allow').click()
    await wait('error')
    assert.match(await page.locator('#status').innerText(), /moved|已移动/i)
    assert.deepEqual(await notes.evaluate(() => window.clicked), [])
    console.log('Target moved after review started. No native click delivered')
    await notes.evaluate(() => {
      document.querySelector('#decoy').remove()
      document.querySelector('main button').removeAttribute('style')
    })
    bar()
    await submit('click "Save note"')
    await wait('review')
    await page.locator('#allow').click()
    await wait('done')
    assert.equal(await notes.locator('main button').textContent(), 'Saved locally')
    assert.equal(await notes.locator('body>button').textContent(), 'Save note')
    await take('scoped-ocr')
    console.log('Selected workspace, local OCR, duplicate excluded, reviewed click verified')
    await page.evaluate(() => window.sky.call('configure', { mode: 'local', desktop: false }))
    await page.waitForSelector('body:not(.desktop)')
    await notes.evaluate(() => {
      document.querySelector('body>button').remove()
      document.querySelector('main button').textContent = 'Save note'
    })
    await configureDesktop(app, page, { guide: true, ocr: true })
    bar()
    await submit('circle "Save note"')
    await page.waitForFunction(
      () => ['error', 'done'].includes(document.querySelector('#feedback').dataset.phase),
      null,
      { timeout: 55000 },
    )
    await page.waitForTimeout(300)
    await take('vision-desktop')
    await wait('done')
    await checkDesktopMark(app, notes.locator('button'))
    assert.equal(await notes.locator('button').textContent(), 'Save note')
    console.log('Guide marker centered on the note button without clicking')
  }
} finally {
  model.close()
  await app.close()
  await rm(tmp, { recursive: true, force: true })
}
