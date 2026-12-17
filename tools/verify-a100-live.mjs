// Live verification harness for self-hosted DeepSeek-V4.1-Flash-1214 on A100 vLLM.
// Usage:
//   node tools/verify-a100-live.mjs --part api --out out/a100-verify
//   xvfb-run -a -s "-screen 0 1440x900x24" sh -c 'SKYDIVE_PRIVATE_XVFB=$DISPLAY node tools/verify-a100-live.mjs --part x11 --out out/a100-verify'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, selectModel } from '../desktop/config.mjs'
import { planDeepSeek } from '../desktop/deepseek-vision.mjs'
import { planChatVision } from '../desktop/chat-vision.mjs'
import { Activity } from '../src/activity.mjs'

const args = process.argv.slice(2)
const arg = (flag, fallback) => {
  const i = args.indexOf(flag)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const part = arg('--part', 'api')
const outDir = arg('--out', 'out/a100-verify')
const baseUrl = process.env.DEEPSEEK_BASE_URL || 'http://127.0.0.1:8000/v1'
const modelId = process.env.DEEPSEEK_MODEL || 'DeepSeek-V4.1-Flash-1214'

await mkdir(outDir, { recursive: true })

if (part === 'api') {
  const imgBytes = await readFile(new URL('../tests/note.jpg', import.meta.url))
  const dataUri = 'data:image/jpeg;base64,' + imgBytes.toString('base64')
  const config = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: baseUrl,
    DEEPSEEK_MODEL: modelId,
    CHAT_BASE_URL: baseUrl,
    CHAT_MODEL: modelId,
    VALEN_DISABLED: '1',
  })
  const deepseekProvider = selectModel(config, 'deepseek')
  const chatProvider = selectModel(config, 'chat')

  async function runDirectCase(label, fn) {
    const activity = new Activity()
    const started = performance.now()
    let firstActionMs = null
    let lastHttpUrl = null
    let lastRequestBody = null
    const wrappedFetch = async (url, init) => {
      lastHttpUrl = String(url)
      lastRequestBody = JSON.parse(init.body)
      return fetch(url, init)
    }
    const actions = await fn(activity, wrappedFetch, () => {
      if (firstActionMs == null) firstActionMs = Math.round((performance.now() - started) * 10) / 10
    })
    const totalMs = Math.round((performance.now() - started) * 10) / 10
    const report = activity.report()
    return {
      label,
      httpUrl: lastHttpUrl,
      model: lastRequestBody?.model,
      stream: Boolean(lastRequestBody?.stream),
      thinking: lastRequestBody?.thinking ?? null,
      chatTemplateKwargs: lastRequestBody?.chat_template_kwargs ?? null,
      firstActionMs,
      totalMs,
      tokens: report.tokens,
      actions,
    }
  }

  const results = []
  // 1. Native deepseek-vision buffered click on Save note
  results.push(
    await runDirectCase('deepseek-vision-buffered-save-note', (activity, send) =>
      planDeepSeek(
        deepseekProvider,
        {
          goal: 'Click the Save note button',
          config: { desktop: true, speed: 'normal' },
          screenshotSize: { width: 1440, height: 900 },
          history: [],
          memory: [],
          rounds: 1,
          activity,
        },
        dataUri,
        new AbortController().signal,
        send,
      ),
    ),
  )

  // 2. Native deepseek-vision SSE streaming action proposal on Save note (v0.6.0 streaming path)
  results.push(
    await runDirectCase('deepseek-vision-sse-streaming-save-note', (activity, send, markFirst) =>
      planDeepSeek(
        deepseekProvider,
        {
          goal: 'Click the Save note button and tell me after clicking',
          config: { desktop: true, speed: 'fast' },
          screenshotSize: { width: 1440, height: 900 },
          history: [],
          memory: [],
          rounds: 1,
          activity,
          onStreamAction: () => markFirst(),
        },
        dataUri,
        new AbortController().signal,
        send,
      ),
    ),
  )

  // 3. Native deepseek-vision SSE streaming Chinese guide mark on Title input
  results.push(
    await runDirectCase('deepseek-vision-sse-streaming-zh-mark-title', (activity, send, markFirst) =>
      planDeepSeek(
        deepseekProvider,
        {
          goal: '请圈出 Give your note a name 输入框，并标注 标题。',
          config: { desktop: true, guide: true, speed: 'fast' },
          screenshotSize: { width: 1440, height: 900 },
          history: [],
          memory: [],
          rounds: 1,
          activity,
          onStreamAction: () => markFirst(),
        },
        dataUri,
        new AbortController().signal,
        send,
      ),
    ),
  )

  // 4. Generic chat-vision slot pointed at same local vLLM DeepSeek-V4.1-Flash-1214
  results.push(
    await runDirectCase('chat-vision-sse-streaming-save-note', (activity, send, markFirst) =>
      planChatVision(
        chatProvider,
        {
          goal: 'Click the Save note button',
          config: { desktop: true, speed: 'fast' },
          screenshotSize: { width: 1440, height: 900 },
          history: [],
          memory: [],
          rounds: 1,
          activity,
          onStreamAction: () => markFirst(),
        },
        dataUri,
        new AbortController().signal,
        send,
      ),
    ),
  )

  const summary = {
    part: 'api',
    timestamp: new Date().toISOString(),
    endpoint: baseUrl,
    model: modelId,
    fixture: 'tests/note.jpg',
    results,
  }
  await writeFile(join(outDir, 'a100-api-results.json'), JSON.stringify(summary, null, 2))
  console.log(JSON.stringify(summary, null, 2))
  // Basic assertions: every call returned a valid action with normalized coords
  for (const r of results) {
    assert.ok(Array.isArray(r.actions) && r.actions.length >= 1, `${r.label} returned no actions`)
    const first = r.actions[0]
    assert.ok(['click', 'mark'].includes(first.name), `${r.label} unexpected first action: ${first.name}`)
    assert.ok(first.x >= 0 && first.x <= 1000 && first.y >= 0 && first.y <= 1000)
  }
  process.exit(0)
}

if (part === 'x11') {
  if (!/^:\d+$/.test(process.env.DISPLAY || '') || process.env.DISPLAY !== process.env.SKYDIVE_PRIVATE_XVFB) {
    throw Error('Only run --part x11 on a private Xvfb display with SKYDIVE_PRIVATE_XVFB=$DISPLAY')
  }
  const { _electron } = await import('playwright-core')
  const { openPractice } = await import('./launch-practice.mjs')
  const runXdo = (...xargs) => execFileSync('xdotool', xargs.map(String), { timeout: 5000 }).toString().trim()
  const tmp = await mkdtemp(join(tmpdir(), 'open-skydive-a100-x11-'))
  const flags = [
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--password-store=basic',
    '--user-data-dir=' + tmp,
  ]
  if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
  const launchEnv = {
    ...process.env,
    DEEPSEEK_BASE_URL: baseUrl,
    DEEPSEEK_MODEL: modelId,
    VALEN_DISABLED: '1',
    SKYDIVE_DUAL_DECIDER: 'planner',
    SKYDIVE_TIMINGS: '1',
  }
  delete launchEnv.DBUS_SESSION_BUS_ADDRESS
  delete launchEnv.GNOME_KEYRING_CONTROL

  const app = await _electron.launch({
    executablePath: process.env.SKYDIVE_TEST_EXECUTABLE || createRequire(import.meta.url)('electron'),
    args: process.env.SKYDIVE_TEST_EXECUTABLE ? flags : [...flags, '.'],
    env: launchEnv,
    timeout: 30000,
  })
  const timings = []
  app.on('console', (msg) => {
    const text = msg.text()
    if (/^timing /.test(text)) timings.push(text)
  })
  try {
    const page = await app.firstWindow()
    await openPractice(page)
    const bootCaps = await page.evaluate(() => window.sky.call('boot'))
    assert.equal(bootCaps.defaultVisionSlot, 'deepseek')
    assert.equal(bootCaps.deepseek?.model, modelId)

    const takeScreen = async (name) => {
      const base64 = await app.evaluate(async ({ desktopCapturer, screen }) => {
        const { size } = screen.getPrimaryDisplay()
        const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size })
        return source.thumbnail.toPNG().toString('base64')
      })
      await writeFile(join(outDir, name + '.png'), Buffer.from(base64, 'base64'))
    }

    const fixture = await app.evaluate(async ({ BrowserWindow, screen }) => {
      const { bounds } = screen.getPrimaryDisplay()
      const w = (globalThis.fixture = new BrowserWindow({
        ...bounds,
        frame: false,
        show: false,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      }))
      const html = `<!doctype html><meta charset="utf-8"><title>A100 Live Pad</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;display:grid;place-content:center;min-height:100vh;background:#dce9f7;font:20px 'Noto Sans CJK SC',Arial,sans-serif;color:#1e293b}
  main{width:540px;border-radius:20px;background:#fff;padding:36px;box-shadow:0 16px 48px rgba(30,41,59,.15)}
  h1{margin:0 0 8px;font-size:30px}
  p.sub{margin:0 0 18px;color:#475569;font-size:16px}
  input{width:100%;padding:14px 18px;font:24px 'Noto Sans CJK SC',Arial,sans-serif;border:2px solid #475569;border-radius:12px;text-align:center;color:#0f172a}
  input::placeholder{color:#334155;opacity:1}
  .row{display:flex;gap:16px;margin-top:22px;align-items:center}
  button{border:0;border-radius:12px;padding:15px 30px;font:20px Arial,sans-serif;cursor:pointer;font-weight:600}
  #save{background:#1d4ed8;color:#fff}
  #confirm{display:none;background:#15803d;color:#fff}
  #receipt{margin-top:20px;font-size:20px;font-weight:700;color:#0f766e;min-height:28px}
</style>
<main>
  <h1>Field notes</h1>
  <p class="sub">Note title</p>
  <input id="noteTitle" placeholder="Type note title here">
  <div class="row">
    <button id="save">Save note</button>
    <button id="confirm">Confirm publish</button>
  </div>
  <div id="receipt"></div>
</main>
<script>
  window.events = [];
  const input = document.getElementById('noteTitle');
  const save = document.getElementById('save');
  const confirmBtn = document.getElementById('confirm');
  const receipt = document.getElementById('receipt');
  save.addEventListener('click', (e) => {
    window.events.push({ type: 'save', trusted: e.isTrusted, value: input.value });
    save.textContent = 'Draft saved';
    confirmBtn.style.display = 'inline-block';
    receipt.textContent = 'Draft ready: ' + input.value;
  });
  confirmBtn.addEventListener('click', (e) => {
    window.events.push({ type: 'confirm', trusted: e.isTrusted, value: input.value });
    confirmBtn.textContent = 'Published';
    receipt.textContent = 'Published: ' + input.value;
  });
</script>`
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
      w.showInactive()
      return { id: w.getNativeWindowHandle().readUInt32LE(0), bounds }
    })
    const notes = app.windows().find((w) => w !== page)
    await notes.waitForSelector('#noteTitle')
    const barId = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w !== globalThis.fixture && !w.webContents.getURL().includes('overlay.html'))
        .getNativeWindowHandle()
        .readUInt32LE(0),
    )

    const focusBar = () => {
      runXdo('windowraise', barId)
      runXdo('windowfocus', '--sync', barId)
    }
    const focusTarget = () => runXdo('windowfocus', '--sync', fixture.id)

    // Tap main-process fetch ONLY for telemetry (URL, model, stream, latency, reply JSON, usage)
    await app.evaluate(() => {
      const origFetch = globalThis.fetch
      globalThis.__a100Trace = []
      globalThis.fetch = async (url, init) => {
        const started = performance.now()
        const reqBody = init?.body ? JSON.parse(init.body) : null
        const res = await origFetch(url, init)
        const clone = res.clone()
        const contentType = res.headers.get('content-type') || ''
        void clone
          .text()
          .then((raw) => {
            let content = ''
            let usage = null
            if (/text\/event-stream/i.test(contentType)) {
              for (const line of raw.split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue
                const payload = line.slice(5).trim()
                if (!payload || payload === '[DONE]') continue
                try {
                  const ev = JSON.parse(payload)
                  if (ev.usage) usage = ev.usage
                  const delta = ev.choices?.[0]?.delta?.content
                  if (typeof delta === 'string') content += delta
                } catch {}
              }
            } else {
              try {
                const obj = JSON.parse(raw)
                content = obj?.choices?.[0]?.message?.content || ''
                usage = obj?.usage || null
              } catch {}
            }
            globalThis.__a100Trace.push({
              url: String(url),
              model: reqBody?.model,
              stream: Boolean(reqBody?.stream),
              status: res.status,
              elapsedMs: Math.round((performance.now() - started) * 10) / 10,
              content,
              usage,
            })
          })
          .catch(() => {})
        return res
      }
    })

    // Configure desktop vision mode using native DeepSeek slot -> local A100 vLLM
    const speedMode = arg('--speed', 'fast')
    const brainMode = arg('--brain', 'dual')
    await page.locator('#computer').click()
    await page.locator('#mode').selectOption('deepseek')
    await page.locator('#speed').selectOption(speedMode)
    await page.locator('#brain').selectOption(brainMode)
    await page.locator('#apply').click()
    await page.waitForSelector('body.desktop', { timeout: 5000 })
    await page.waitForTimeout(400)
    await takeScreen('a100-x11-01-before')

    // Helper: run a vision command, clicking #allow whenever a review prompt appears
    // (Explicitly recorded as scripted approval on isolated Xvfb)
    async function runWithScriptedApproval(promptText, maxWaitMs = 90000) {
      const started = performance.now()
      let approvals = 0
      const reviewLog = []
      focusTarget()
      await page.waitForTimeout(80)
      focusBar()
      await page.locator('#prompt').fill(promptText)
      await page.locator('#prompt').press('Enter')
      const deadline = Date.now() + maxWaitMs
      while (Date.now() < deadline) {
        const snap = await page.evaluate(() => ({
          phase: document.querySelector('#feedback')?.dataset.phase || '',
          status: document.querySelector('#status')?.textContent || '',
          allowVisible: !document.querySelector('#allow')?.hidden && !document.querySelector('#allow')?.disabled,
        }))
        if (snap.phase === 'done' || snap.phase === 'error' || snap.phase === 'paused') {
          return {
            phase: snap.phase,
            status: snap.status,
            approvals,
            reviewLog,
            elapsedMs: Math.round(performance.now() - started),
          }
        }
        if (snap.phase === 'review' && snap.allowVisible) {
          approvals++
          reviewLog.push({ step: approvals, status: snap.status, atMs: Math.round(performance.now() - started) })
          // Click #allow via DOM handler so real X11 mouse stays stationary (matches benchmark-x11.mjs)
          await page.locator('#allow').evaluate((btn) => btn.click())
          await page.waitForTimeout(180)
          continue
        }
        await page.waitForTimeout(120)
      }
      throw Error('Timed out waiting for vision task: ' + promptText)
    }

    // Case 1: Real X11 vision closed-loop (Chinese + English input, click Save note, observe dynamic Confirm publish, click Confirm publish)
    const closedLoop = await runWithScriptedApproval(
      '点击标题输入框，输入 天空42，点击 Save note 按钮；随后等绿色 Confirm publish 按钮出现后点击它，看到 Published: 天空42 后结束。',
      90000,
    )
    await page.waitForTimeout(300)
    await takeScreen('a100-x11-02-after-closed-loop')
    const domAfter = await notes.evaluate(() => ({
      titleValue: document.getElementById('noteTitle').value,
      saveText: document.getElementById('save').textContent,
      confirmText: document.getElementById('confirm').textContent,
      receipt: document.getElementById('receipt').textContent,
      events: window.events,
    }))
    const metricsAfter = await page.evaluate(() => document.querySelector('#metrics')?.textContent || '')

    // Case 2: In-flight vision/action interruption via physical X11 pointer move + double Esc
    await notes.evaluate(() => {
      window.interruptClicks = 0
      document.addEventListener('click', () => window.interruptClicks++)
    })
    focusTarget()
    await page.waitForTimeout(80)
    focusBar()
    await page.locator('#prompt').fill('点击 Draft saved 按钮')
    await page.locator('#prompt').press('Enter')
    // Wait briefly until thinking/review/running starts, then physically move X11 mouse to take over
    await page.waitForFunction(
      () => ['thinking', 'review', 'running'].includes(document.querySelector('#feedback')?.dataset.phase),
      null,
      { timeout: 10000 },
    )
    const interruptStart = performance.now()
    runXdo('mousemove', '--sync', '36', '52')
    await page.waitForFunction(
      () => document.querySelector('#feedback')?.dataset.phase === 'paused',
      null,
      { timeout: 5000 },
    )
    const takeoverMs = Math.round(performance.now() - interruptStart)
    await page.waitForTimeout(600)
    const residualClicksAfterMouse = await notes.evaluate(() => window.interruptClicks)
    // Double Escape exits desktop mode
    const escStart = performance.now()
    runXdo('keydown', 'Escape')
    await page.waitForTimeout(80)
    runXdo('keyup', 'Escape')
    await page.waitForTimeout(80)
    runXdo('keydown', 'Escape')
    await page.waitForTimeout(80)
    runXdo('keyup', 'Escape')
    await page.waitForSelector('body:not(.desktop)', { timeout: 4000 })
    const doubleEscExitMs = Math.round(performance.now() - escStart)

    await page.waitForTimeout(250)
    const modelCalls = await app.evaluate(() => globalThis.__a100Trace || [])
    const report = {
      part: 'x11',
      timestamp: new Date().toISOString(),
      endpoint: baseUrl,
      model: modelId,
      speedMode,
      brainMode,
      approvalMode: 'scripted #allow click in isolated Xvfb (unmodified v0.6.0 needsReview gate)',
      bootDefaultVisionSlot: bootCaps.defaultVisionSlot,
      bootDeepSeek: bootCaps.deepseek,
      closedLoop,
      domAfter,
      metricsAfter,
      interruption: {
        takeoverMs,
        residualClicksAfterMouse,
        doubleEscExitMs,
      },
      modelCalls,
      timings,
    }
    await writeFile(join(outDir, 'a100-x11-results.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))

    assert.equal(closedLoop.phase, 'done', 'Closed-loop did not finish: ' + closedLoop.status)
    assert.equal(domAfter.titleValue, '天空42', 'Chinese title did not land in X11 input')
    assert.equal(domAfter.receipt, 'Published: 天空42', 'Dynamic Confirm publish did not complete')
    assert.equal(residualClicksAfterMouse, 0, 'Residual click landed after mouse takeover')
  } finally {
    await app.close()
    await rm(tmp, { recursive: true, force: true })
  }
}
