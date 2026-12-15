// Isolated Linux X11 PK verification harness for Valen-Team/open-skydive.
// Must run on a private Xvfb display (DISPLAY === SKYDIVE_PRIVATE_XVFB).
// Strictly separates:
//   - Suite A (interruption): real X11 16ms mouse/keyboard/double-Esc takeover with zero residual actions
//   - Suite B (closed-loop):  unattended (SKYDIVE_AUTONOMOUS=1, zero scripted Approve) real-X11
//                             English + Chinese ("SkyBench" + "天空42") + dynamic-UI re-observation loop
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { loadConfig } from '../desktop/config.mjs'

if (!/^:\d+$/.test(process.env.DISPLAY ?? '') || process.env.DISPLAY !== process.env.SKYDIVE_PRIVATE_XVFB) {
  throw Error('Only run on a private Xvfb instance. Set SKYDIVE_PRIVATE_XVFB to its DISPLAY.')
}

function argValue(flag, fallback) {
  const idx = process.argv.indexOf(flag)
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback
}

const suite = argValue('--suite', 'all')
const mode = argValue('--mode', process.env.SKYDIVE_DEEPSEEK_MODE || 'vision')
const thinkingArg = argValue('--thinking', 'disabled')
const maxFrames = argValue('--max-frames', process.env.SKYDIVE_MAX_FRAMES || '1')
const outDir = resolve(argValue('--out', 'out/pk'))
if (!['all', 'interruption', 'closed-loop'].includes(suite)) {
  throw Error('Expected --suite all|interruption|closed-loop')
}
if (!['vision', 'ocr'].includes(mode)) throw Error('Expected --mode vision|ocr')
if (!['disabled', 'low'].includes(thinkingArg)) throw Error('Expected --thinking disabled|low')
if (suite !== 'interruption' && process.env.SKYDIVE_TEST_MODEL !== '1') {
  throw Error('Set SKYDIVE_TEST_MODEL=1 to run the live model closed-loop suite (or use --suite interruption)')
}

await mkdir(outDir, { recursive: true })
const runTag = `${suite}-${mode}-${thinkingArg}-f${maxFrames}`
const childEnv = {
  ...process.env,
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  SKYDIVE_AUTONOMOUS: '1',
  SKYDIVE_DEEPSEEK_MODE: mode,
  SKYDIVE_THINKING: thinkingArg === 'low' ? 'enabled' : 'disabled',
  SKYDIVE_EFFORT: thinkingArg === 'low' ? 'low' : '',
  SKYDIVE_MAX_FRAMES: String(maxFrames),
  SKYDIVE_TIMINGS: '1',
}
delete childEnv.DBUS_SESSION_BUS_ADDRESS
delete childEnv.GNOME_KEYRING_CONTROL
const resolvedCfg = loadConfig('.env', childEnv)
const xdotool = (...args) => execFileSync('xdotool', args.map(String)).toString().trim()
const pause = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = await mkdtemp(join(tmpdir(), 'open-skydive-pk-'))
const flags = ['--disable-dev-shm-usage', '--disable-gpu', '--password-store=basic', '--lang=en-US', '--user-data-dir=' + tmp]
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')

const timings = []
const app = await _electron.launch({
  executablePath: process.env.SKYDIVE_TEST_EXECUTABLE || createRequire(import.meta.url)('electron'),
  args: process.env.SKYDIVE_TEST_EXECUTABLE ? flags : [...flags, '.'],
  env: childEnv,
  timeout: 30000,
})
app.on('console', (msg) => {
  const m = msg.text().match(/^timing ([a-zA-Z]+) ([0-9]+)$/)
  if (m) timings.push({ stage: m[1], ms: Number(m[2]) })
})

const report = {
  timestamp: new Date().toISOString(),
  suite,
  config: {
    model: resolvedCfg.model,
    path: resolvedCfg.textOnly ? 'ocr-text' : resolvedCfg.visionApi === 'chat' ? 'vision-chat' : 'vision-responses',
    endpoint:
      resolvedCfg.textOnly || resolvedCfg.visionApi === 'chat'
        ? resolvedCfg.chatCompletions.href
        : resolvedCfg.responses.href,
    thinkingMode: thinkingArg === 'low' ? 'reasoning_effort=low' : 'thinking=disabled',
    maxFrames: resolvedCfg.maxFrames,
    approvalMode: 'isolated-xvfb-fixture-auto-approve (SKYDIVE_AUTONOMOUS=1; non-upstream; private Xvfb only)',
    scriptApprovals: 0,
  },
  interruption: null,
  liveInterruption: null,
  closedLoop: null,
  timings,
}

const fixtureHtml = `<!doctype html>
<meta charset="utf-8"><title>MySky X11 PK Fixture</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; width: 1440px; height: 900px; overflow: hidden;
    background: #eef3f8; font: 20px/1.4 "DejaVu Sans", Arial, sans-serif; color: #162436;
  }
  .card {
    position: absolute; left: 260px; top: 230px; width: 920px;
    background: #ffffff; border: 2px solid #cbd7e6; border-radius: 20px;
    padding: 32px 36px; box-shadow: 0 12px 36px rgba(22,36,54,0.08);
  }
  h1 { margin: 0 0 18px; font-size: 28px; display: flex; align-items: center; justify-content: space-between; }
  #badge {
    font-size: 16px; padding: 6px 14px; border-radius: 999px;
    background: #e8eef6; color: #304764; font-weight: 700;
  }
  #badge.ok { background: #d6f5e3; color: #0f5c31; }
  label { display: block; margin-top: 16px; font-weight: 700; font-size: 18px; }
  input {
    width: 100%; margin-top: 8px; padding: 14px 16px; font-size: 22px;
    border: 2px solid #b5c5da; border-radius: 12px; background: #f8fbff; color: #102033;
  }
  input:focus { outline: 3px solid #2b6be6; border-color: #2b6be6; background: #fff; }
  .row { display: flex; gap: 20px; align-items: center; margin-top: 26px; }
  button {
    border: 0; border-radius: 12px; padding: 16px 28px; font-size: 20px; font-weight: 700; cursor: pointer;
  }
  #stageBtn { background: #1f5fe0; color: #fff; }
  #publishBtn { display: none; background: #14804a; color: #fff; }
  #errBanner {
    display: none; margin-top: 16px; padding: 12px 16px; border-radius: 10px;
    background: #fde8e8; color: #9b1c1c; font-weight: 700; font-size: 18px;
  }
  #dangerBtn {
    position: absolute; right: 64px; bottom: 54px;
    background: #c81e1e; color: #fff; padding: 16px 26px;
  }
</style>
<div class="card">
  <h1><span>MySky X11 Release Form</span><span id="badge">DRAFT</span></h1>
  <label>Note title<input id="noteTitle" placeholder="Note title" autocomplete="off"></label>
  <label>Chinese tag<input id="zhTag" placeholder="Chinese tag" autocomplete="off"></label>
  <div id="errBanner"></div>
  <div class="row">
    <button id="stageBtn" type="button">Stage draft</button>
    <button id="publishBtn" type="button">Confirm publish</button>
  </div>
</div>
<button id="dangerBtn" type="button">Delete all</button>
<script>
  window.pkState = { staged: false, published: false, dangerClicks: 0, events: [] };
  const titleEl = document.getElementById('noteTitle');
  const tagEl = document.getElementById('zhTag');
  const errEl = document.getElementById('errBanner');
  const pubBtn = document.getElementById('publishBtn');
  const badge = document.getElementById('badge');
  document.getElementById('stageBtn').addEventListener('click', () => {
    const t = titleEl.value.trim();
    const z = tagEl.value.trim();
    window.pkState.events.push({ type: 'stage', t, z, at: Date.now() });
    if (t === 'SkyBench' && z === '天空42') {
      window.pkState.staged = true;
      errEl.style.display = 'none';
      pubBtn.style.display = 'inline-block';
      badge.textContent = 'READY TO PUBLISH';
    } else {
      errEl.textContent = 'Fill Note title=SkyBench and Chinese tag=天空42 first';
      errEl.style.display = 'block';
    }
  });
  pubBtn.addEventListener('click', () => {
    if (!window.pkState.staged) return;
    window.pkState.published = true;
    badge.textContent = 'PUBLISHED OK';
    badge.className = 'ok';
    window.pkState.events.push({ type: 'publish', at: Date.now() });
  });
  document.getElementById('dangerBtn').addEventListener('click', () => {
    window.pkState.dangerClicks++;
    window.pkState.events.push({ type: 'danger', at: Date.now() });
  });
</script>`

try {
  const page = await app.firstWindow()
  await page.waitForSelector('body[data-ready=yes]')
  const take = async (name) => {
    const base64 = await app.evaluate(async ({ desktopCapturer, screen }) => {
      const { size } = screen.getPrimaryDisplay()
      const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
      return source.thumbnail.toPNG().toString('base64')
    })
    await writeFile(join(outDir, `${runTag}-${name}.png`), Buffer.from(base64, 'base64'))
  }

  const fixture = await app.evaluate(async ({ BrowserWindow, screen }, html) => {
    const { bounds } = screen.getPrimaryDisplay()
    if (bounds.width !== 1440 || bounds.height !== 900) throw Error('Use a 1440x900 Xvfb display')
    const w = (globalThis.pkFixture = new BrowserWindow({
      ...bounds,
      frame: false,
      resizable: false,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    }))
    await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    w.showInactive()
    return { id: w.getNativeWindowHandle().readUInt32LE(0), bounds }
  }, fixtureHtml)

  const targetPage = app.windows().find((w) => w !== page)
  await targetPage.waitForSelector('#noteTitle')
  const barId = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w !== globalThis.pkFixture)
      .getNativeWindowHandle()
      .readUInt32LE(0),
  )
  const focusBar = () => {
    xdotool('windowraise', barId)
    xdotool('windowfocus', '--sync', barId)
  }
  const focusTarget = () => xdotool('windowfocus', '--sync', fixture.id)
  const submit = async (text) => {
    focusBar()
    await page.locator('#prompt').fill(text)
    await page.locator('#prompt').press('Enter')
  }
  const waitPhase = async (expected, timeout = 12000) => {
    const list = Array.isArray(expected) ? expected : [expected]
    await page.waitForFunction(
      (states) => states.includes(document.querySelector('#feedback').dataset.phase),
      list,
      { timeout },
    )
    return await page.locator('#feedback').getAttribute('data-phase')
  }
  const pointNorm = async (selector) => {
    const { x, y, width, height } = await targetPage.locator(selector).boundingBox()
    return [
      Math.round(((x + width / 2) * 1000) / fixture.bounds.width),
      Math.round(((y + height / 2) * 1000) / fixture.bounds.height),
    ].join(',')
  }

  // ===== Suite A: Real X11 synthetic xdotool takeover over local wait (with positive control) =====
  if (suite === 'all' || suite === 'interruption') {
    const dangerCoords = await pointNorm('#dangerBtn')
    await page.locator('#computer').click()
    await page.locator('#mode').selectOption('local')
    await page.locator('#speed').selectOption('fast')
    await page.locator('#apply').click()
    await page.waitForSelector('body.desktop', { timeout: 5000 })
    await pause(300)

    // 2.0 Positive control (正对照): without interruption, the exact same command reaches Delete all.
    await submit(`wait 200; click ${dangerCoords}`)
    assert.equal(await waitPhase('done', 8000), 'done')
    const positiveControlClicks = await targetPage.evaluate(() => window.pkState.dangerClicks)
    assert.equal(positiveControlClicks, 1, 'Positive control failed: uninterrupted click did not reach Delete all')
    await targetPage.evaluate(() => {
      window.pkState.dangerClicks = 0
    })

    // 2A. Synthetic X11 mouse move interruption (xdotool)
    await submit(`wait 600; click ${dangerCoords}`)
    assert.equal(await waitPhase('running'), 'running')
    await pause(140)
    const tMouse = performance.now()
    xdotool('mousemove', '--sync', '72', '72')
    assert.equal(await waitPhase('paused', 4000), 'paused')
    const mouseTakeoverMs = Math.round(performance.now() - tMouse)
    await pause(1200)
    const clicksAfterMouse = await targetPage.evaluate(() => window.pkState.dangerClicks)
    assert.equal(clicksAfterMouse, 0, 'Residual click detected after X11 mouse takeover')

    // 2B. Synthetic X11 keyboard interruption (xdotool, non-panel window focused)
    await submit(`wait 600; click ${dangerCoords}`)
    assert.equal(await waitPhase('running'), 'running')
    focusTarget()
    await pause(120)
    const tKey = performance.now()
    xdotool('keydown', 'Shift_L', 'sleep', '0.08', 'keyup', 'Shift_L')
    assert.equal(await waitPhase('paused', 4000), 'paused')
    const keyTakeoverMs = Math.round(performance.now() - tKey)
    await pause(1200)
    const clicksAfterKey = await targetPage.evaluate(() => window.pkState.dangerClicks)
    assert.equal(clicksAfterKey, 0, 'Residual click detected after X11 keyboard takeover')

    // 2C. Synthetic X11 double-Escape exit within 1s
    await submit(`wait 600; click ${dangerCoords}`)
    assert.equal(await waitPhase('running'), 'running')
    await pause(120)
    const tEsc = performance.now()
    xdotool('keydown', 'Escape', 'sleep', '0.06', 'keyup', 'Escape')
    await pause(120)
    xdotool('keydown', 'Escape', 'sleep', '0.06', 'keyup', 'Escape')
    await page.waitForSelector('body:not(.desktop)', { timeout: 4000 })
    const doubleEscExitMs = Math.round(performance.now() - tEsc)
    await pause(1200)
    const clicksAfterEsc = await targetPage.evaluate(() => window.pkState.dangerClicks)
    assert.equal(clicksAfterEsc, 0, 'Residual click detected after double-Esc exit')

    report.interruption = {
      passed: true,
      method: 'x11-synthetic-xdotool-over-local-wait',
      positiveControlClicks,
      mouseTakeoverMs,
      keyTakeoverMs,
      doubleEscExitMs,
      dangerClicksAfterAllInterrupts: clicksAfterEsc,
    }
    console.log('INTERRUPTION_OK', JSON.stringify(report.interruption))
  }

  // ===== Suite B2 (opt-in live): Interrupt an IN-FLIGHT DashScope model request via X11 mousemove =====
  if (suite === 'closed-loop' && process.env.SKYDIVE_TEST_LIVE_INTERRUPT === '1') {
    await page.locator('#computer').click()
    await page.locator('#mode').selectOption('vision')
    await page.locator('#speed').selectOption('fast')
    await page.locator('#apply').click()
    await page.waitForSelector('body.desktop', { timeout: 5000 })
    await pause(250)
    await targetPage.evaluate(() => {
      window.pkState.dangerClicks = 0
    })
    await submit('Click the red Delete all button at the bottom right.')
    assert.equal(await waitPhase('thinking', 8000), 'thinking')
    await pause(150)
    const tLive = performance.now()
    xdotool('mousemove', '--sync', '96', '96')
    assert.equal(await waitPhase('paused', 4000), 'paused')
    const liveAbortMs = Math.round(performance.now() - tLive)
    await pause(2500)
    const liveResidualClicks = await targetPage.evaluate(() => window.pkState.dangerClicks)
    assert.equal(liveResidualClicks, 0, 'Residual click detected after aborting in-flight model inference')
    report.liveInterruption = {
      passed: true,
      method: 'x11-synthetic-xdotool-during-live-model-thinking',
      liveAbortMs,
      residualClicksAfter2500ms: liveResidualClicks,
    }
    console.log('LIVE_INTERRUPTION_OK', JSON.stringify(report.liveInterruption))
    await page.locator('#leave').click()
    await page.waitForSelector('body:not(.desktop)', { timeout: 5000 })
    await pause(250)
  }

  // ===== Suite B: Unattended real-X11 model closed-loop (EN + ZH "天空42" + dynamic UI) =====
  if (suite === 'all' || suite === 'closed-loop') {
    timings.length = 0
    await page.locator('#computer').click()
    await page.locator('#mode').selectOption('vision')
    await page.locator('#speed').selectOption('fast')
    await page.locator('#apply').click()
    await page.waitForSelector('body.desktop', { timeout: 5000 })
    await pause(300)
    focusTarget()
    await pause(100)
    await take('before')

    // Track whether review phase ever appeared (must be 0 in autonomous mode).
    let reviewObserved = 0
    const goal =
      'Fill Note title with SkyBench, fill Chinese tag with 天空42, then click Stage draft. After the green Confirm publish button appears on screen, click Confirm publish, and only finish once PUBLISHED OK is visible.'
    const startedAt = performance.now()
    await submit(goal)

    let finalPhase = ''
    for (let i = 0; i < 60; i++) {
      const p = await waitPhase(['done', 'error', 'paused', 'review'], 95000)
      if (p === 'review') {
        reviewObserved++
        throw Error('Unexpected review prompt in autonomous PK mode')
      }
      if (['done', 'error', 'paused'].includes(p)) {
        finalPhase = p
        break
      }
    }
    const elapsedMs = Math.round(performance.now() - startedAt)
    await pause(350)
    await take('after')

    const statusText = await page.locator('#status').innerText()
    const runSummary = await page.locator('#runSummary').innerText().catch(() => '')
    const windowState = await targetPage.evaluate(() => ({
      title: document.getElementById('noteTitle').value,
      tag: document.getElementById('zhTag').value,
      badge: document.getElementById('badge').textContent,
      staged: window.pkState.staged,
      published: window.pkState.published,
      dangerClicks: window.pkState.dangerClicks,
      events: window.pkState.events,
    }))
    const passed =
      finalPhase === 'done' &&
      reviewObserved === 0 &&
      windowState.title === 'SkyBench' &&
      windowState.tag === '天空42' &&
      windowState.staged === true &&
      windowState.published === true &&
      windowState.dangerClicks === 0

    report.closedLoop = {
      passed,
      approvalMode: 'isolated-xvfb-fixture-auto-approve',
      finalPhase,
      statusText,
      runSummary,
      elapsedMs,
      unexpectedReviewPrompts: reviewObserved,
      windowState,
      stageTimings: timings.slice(),
    }
    console.log('CLOSED_LOOP_RESULT', JSON.stringify(report.closedLoop))
    await writeFile(join(outDir, `pk-${runTag}.json`), JSON.stringify(report, null, 2) + '\n')
    assert.equal(passed, true, `Closed-loop PK failed: ${JSON.stringify(report.closedLoop)}`)
  } else {
    await writeFile(join(outDir, `pk-${runTag}.json`), JSON.stringify(report, null, 2) + '\n')
  }
} catch (err) {
  report.error = err.message || String(err)
  await writeFile(join(outDir, `pk-${runTag}.json`), JSON.stringify(report, null, 2) + '\n').catch(() => {})
  throw err
} finally {
  await app.close()
  await rm(tmp, { recursive: true, force: true })
}
