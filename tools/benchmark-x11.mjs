// From the app root, on a disposable display only:
// xvfb-run -a -s "-screen 0 1440x900x24" sh -c 'SKYDIVE_PRIVATE_XVFB=$DISPLAY node tools/benchmark-x11.mjs'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import { openPractice } from './launch-practice.mjs'

const { DISPLAY, SKYDIVE_PRIVATE_XVFB, SKYDIVE_TEST_EXECUTABLE } = process.env
if (process.platform !== 'linux' || !/^:\d+$/.test(DISPLAY) || DISPLAY !== SKYDIVE_PRIVATE_XVFB) {
  throw Error('Only run on a private Xvfb instance. Set SKYDIVE_PRIVATE_XVFB to its DISPLAY.')
}
const run = (...args) => execFileSync('xdotool', args.map(String), { timeout: 5000 }).toString().trim()
if (run('getdisplaygeometry') !== '1440 900') throw Error('Expected a 1440x900 Xvfb screen')

const tmp = await mkdtemp(join(tmpdir(), 'open-skydive-bench-'))
const flags = ['--disable-dev-shm-usage', '--disable-gpu', '--user-data-dir=' + tmp]
if (process.platform === 'linux') flags.push('--password-store=basic')
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
const launchEnv = { ...process.env }
if (process.platform === 'linux') {
  delete launchEnv.DBUS_SESSION_BUS_ADDRESS
  delete launchEnv.GNOME_KEYRING_CONTROL
}
let app
try {
  app = await _electron.launch({
    executablePath: SKYDIVE_TEST_EXECUTABLE || createRequire(import.meta.url)('electron'),
    args: SKYDIVE_TEST_EXECUTABLE ? flags : [...flags, '.'],
    env: launchEnv,
  })
  const page = await app.firstWindow()
  await openPractice(page)
  const { bar, target, version } = await app.evaluate(async ({ BrowserWindow, screen, app }) => {
    const { bounds, scaleFactor } = screen.getPrimaryDisplay()
    if (screen.getAllDisplays().length !== 1 || scaleFactor !== 1) throw Error('Expected one unscaled screen')
    const id = (w) => w.getNativeWindowHandle().readUInt32LE(0)
    const bar = id(BrowserWindow.getAllWindows()[0])
    const w = (globalThis.fixture = new BrowserWindow({
      ...bounds,
      frame: false,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    }))
    const html = `<!doctype html><title>Click benchmark</title>
      <style>button{position:absolute;top:522px;width:120px;height:80px}</style>
      <button id="left" style="left:120px">Left</button>
      <button id="right" style="left:1199px">Right</button>`
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    w.showInactive()
    return { bar, target: id(w), version: app.getVersion() }
  })
  const pad = app.windows().find((w) => w !== page)
  await pad.waitForSelector('#left')
  await pad.evaluate(() => {
    // Translate each renderer's monotonic clock to the same time origin.
    const now = () => performance.timeOrigin + performance.now()
    document.addEventListener('pointermove', (e) => {
      const s = window.sample
      if (e.isTrusted && s && e.clientX === s.x && e.clientY === 562) s.arrival ??= now()
    })
    document.addEventListener('click', (e) => {
      if (e.isTrusted && window.sample) {
        window.sample.clicks.push({
          at: now(),
          id: e.target.id,
          x: e.clientX,
          y: e.clientY,
        })
      }
    })
  })
  await page.locator('#computer').click()
  await page.locator('#mode').selectOption('local')
  await page.locator('#speed').selectOption('fast')
  await page.locator('#apply').click()
  await page.waitForSelector('body.desktop')
  await page.waitForTimeout(350)
  const waitPhase = async (phase) => {
    await page.waitForFunction(
      (p) => [p, 'error', 'paused'].includes(document.querySelector('#feedback').dataset.phase),
      phase,
      { timeout: 8000 },
    )
    if ((await page.locator('#feedback').getAttribute('data-phase')) !== phase) {
      throw Error(await page.locator('#status').textContent())
    }
  }
  const trial = async (right) => {
    const x = right ? 1259 : 180
    const command = right ? 'click 875,625' : 'click 125,625'
    run('windowfocus', '--sync', target)
    run('mousemove', right ? 180 : 1259, 562)
    await page.waitForTimeout(100)
    run('windowraise', bar)
    run('windowfocus', '--sync', bar)
    await page.locator('#prompt').fill(command)
    await page.locator('#prompt').press('Enter')
    await waitPhase('review')
    await pad.evaluate((x) => (window.sample = { x, clicks: [] }), x)
    // Approve through the same handler without moving the real pointer to the bar.
    const start = await page.locator('#allow').evaluate((button) => {
      const t = performance.timeOrigin + performance.now()
      button.click()
      return t
    })
    await waitPhase('done')
    await pad.waitForTimeout(100)
    const { arrival, clicks } = await pad.evaluate(() => window.sample)
    const click = clicks[0]
    const ok =
      clicks.length === 1 &&
      click.id === (right ? 'right' : 'left') &&
      click.x === x &&
      click.y === 562 &&
      arrival >= start &&
      arrival <= click.at
    const elapsed = (t) => (t == null ? null : Math.round((t - start) * 10) / 10)
    return {
      command,
      ok,
      pointerMs: elapsed(arrival),
      clickMs: elapsed(click?.at),
      clicks: clicks.length,
    }
  }
  const warmup = [await trial(true), await trial(false)]
  const trials = []
  for (let i = 0; i < 12; i++) trials.push(await trial(i % 2 === 0))
  const passed = trials.filter((r) => r.ok)
  const stats = (key) => {
    const times = passed.map((r) => r[key]).sort((a, b) => a - b)
    const percentile = (p) => times[Math.ceil(times.length * p) - 1] ?? null
    return { p50: percentile(0.5), p95: percentile(0.95) }
  }
  console.log(
    JSON.stringify(
      {
        version,
        mode: 'local',
        speed: 'fast',
        screen: [1440, 900],
        distancePx: 1079,
        from: 'approval',
        percentile: 'nearest rank, successful trials only',
        successes: passed.length,
        attempts: trials.length,
        successRate: passed.length / trials.length,
        pointerMs: stats('pointerMs'),
        clickMs: stats('clickMs'),
        warmup,
        trials,
      },
      null,
      2,
    ),
  )
  if (passed.length !== trials.length) process.exitCode = 1
} finally {
  await app?.close()
  await rm(tmp, { recursive: true, force: true })
}
