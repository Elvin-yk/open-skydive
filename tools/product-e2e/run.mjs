// Linux/X11 operator. Touch only the command bar, its menus and the specified
// user interruptions. Browser handles are for fixture setup and observation.
import { _electron, chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { appendFileSync, copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { cases, limits, modeFor } from './cases.mjs'
import { serve } from './targets.mjs'

const { LAB, OUT, HOME } = process.env
const probe = process.argv[3] === 'probe'
const id = probe ? process.argv[5] || 'probe' : process.argv[3]
const entry = cases.find(row => row[0] === id)
if (!probe && (!entry || process.env.SKYDIVE_TEST_MODEL !== '1')) throw Error('Select a case and opt in explicitly')
const dir = join(LAB, 'network')
const hold = join(dir, 'delay')
const file = name => join(OUT, name)
const read = path => readFileSync(path, 'utf8').trim()
const events = []
const log = (type, data = {}) => {
  const event = { time: Date.now(), type, ...data }
  events.push(event)
  appendFileSync(file('events.jsonl'), JSON.stringify(event) + '\n')
}
const x = (...args) => execFileSync('xdotool', args.map(String), { timeout: 3500, encoding: 'utf8' }).trim()
const snap = name => {
  execFileSync('scrot', ['-o', file(name + '.png')], { timeout: 3000 })
  log('frame', { name })
}
const access = key => JSON.parse(execFileSync('python3', ['access.py', key], { timeout: 4500 }))
const network = () => {
  const path = join(dir, 'transport.jsonl')
  return existsSync(path) ? read(path).split('\n').filter(Boolean).map(row => JSON.parse(row)) : []
}
const offset = network().length
const result = { id, started: Date.now(), limits }
const tabs = []
let desktop, app, bar, site
const ui = selector => bar.locator(selector)
const visible = selector => ui(selector).isVisible()
const click = async selector => {
  await ui(selector).click({ timeout: 4000 })
  if (selector !== '#allow' && selector !== '#deny') log('control', { selector })
}
async function until(check, ms = 6000) {
  const end = Date.now() + ms
  do {
    const value = await check()
    if (value) return value
    await wait(100)
  } while (Date.now() < end)
  return null
}
async function activate(i) {
  const title = site.fixtures[i][0]
  const wid = x('search', '--onlyvisible', '--name', '^' + title + ' -').split('\n').at(-1)
  x('windowactivate', '--sync', wid)
  await wait(300)
  log('focus', { i, title: x('getactivewindow', 'getwindowname') })
}
async function openTarget(i, position, size) {
  const ctx = await desktop.newContext({ viewport: null })
  await ctx.exposeBinding('observeInput', (_, data) => log('target', { i, ...data }))
  await ctx.addInitScript(() => {
    for (const kind of ['keydown', 'beforeinput', 'input', 'change', 'click', 'submit', 'paste', 'focusin']) {
      document.addEventListener(kind, e => {
        const t = e.target
        window.observeInput({ kind, at: Date.now(), trusted: e.isTrusted, key: e.key, input: e.inputType,
          tag: t.tagName, field: t.name || t.id || '', text: t.value, checked: t.checked,
          x: e.clientX, y: e.clientY, ctrl: e.ctrlKey })
      }, true)
    }
  })
  const tab = await ctx.newPage()
  await tab.goto(site.base + '/' + i)
  tabs[i] = tab
  await wait(240)
  const wid = x('search', '--onlyvisible', '--name', '^' + site.fixtures[i][0] + ' -').split('\n').at(-1)
  x('windowsize', wid, ...size)
  x('windowmove', wid, ...position)
  await wait(170)
  // Establish the operator's initial focus on an empty field before handing
  // the document over. Playwright focus alone can leave the omnibox active.
  if (['P05','P08','P09','P10','P11'].includes(id)) {
    await activate(i)
    const [x0, y0] = await tab.locator('input,textarea').first().evaluate(el => {
      const r = el.getBoundingClientRect()
      return [window.screenX + r.left + 28, window.screenY + outerHeight - innerHeight + r.top + 14].map(Math.round)
    })
    x('mousemove', x0, y0, 'click', 1)
    await wait(200)
    if (!await tab.evaluate(() => document.hasFocus() && document.activeElement.name === 'text'))
      throw Error('Initial field did not receive desktop focus')
    log('blankFocus', { i })
  }
}
async function capture() {
  const windows = []
  for (const [i, tab] of tabs.entries()) {
    windows.push({ ...await tab.evaluate(() => ({
      text: document.body.innerText,
      fields: Object.fromEntries([...document.querySelectorAll('input,select,textarea')].map(e =>
        [e.name, e.type === 'checkbox' ? e.checked : e.value])),
      active: document.activeElement.name, url: location.pathname,
    })), disk: site.read(i) })
  }
  return { windows, editor: id === 'P01' ? access('editor') : undefined }
}
async function prepare() {
  site = await serve(id === 'probe' ? 'P06' : id, OUT, log)
  if (site.fixtures.length) {
    desktop = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: false,
      chromiumSandbox: true, args: ['--disable-gpu', '--force-renderer-accessibility', '--disable-background-networking', '--no-first-run'] })
    if (['P02','P11'].includes(id)) {
      await openTarget(0, [15, 40], [690, 645])
      await openTarget(1, [722, 40], [690, 645])
    } else await openTarget(0, [42, 40], [1230, 650])
    await activate(0)
  }
  app = await _electron.launch({ executablePath: join(LAB, 'sky/node_modules/electron/dist/electron'),
    cwd: join(LAB, 'app'), chromiumSandbox: true,
    args: ['--disable-gpu', '--disable-dev-shm-usage', '--lang=en-US', '--user-data-dir=' + HOME + '/profile', '.'],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USER|LANG|LC_ALL|DISPLAY|GTK_MODULES|XDG_\w+|DBUS_SESSION_BUS_ADDRESS)$/.test(key))),
      NODE_EXTRA_CA_CERTS: join(LAB, 'guest.pem'),
      GEMINI_API_KEY: read(join(LAB, 'nonce')), SKYDIVE_PROVIDER: 'gemini', GEMINI_MODEL: 'gemini-helium', VALEN_DISABLED: '1' } })
  bar = await app.firstWindow()
  bar.setDefaultTimeout(6000)
  await ui('body[data-ready=yes]').waitFor()
  await wait(650)
  snap('wizard')
  for (const button of ['#wizStep1Next', '#wizStep2Next', '#wizFinishDesktop']) {
    if (await visible(button)) { await click(button); await wait(500) }
  }
  await ui('#prompt').waitFor({ state: 'visible' })
  await wait(850)
  result.auto = await ui('#modePill').getAttribute('data-safety')
  if (modeFor(id) !== 'turbo') {
    await click('#modePill')
    await click('[data-mode-option="' + modeFor(id) + '"]')
    await wait(300)
  }
  result.mode = await ui('#modePill').getAttribute('data-safety')
  if (id === 'P06' || id === 'probe') result.reload = await until(() => access('reload'))
  await bar.exposeFunction('recordNotification', data => log('notice', data))
  await bar.exposeFunction('observeBar', data => log('bar', data))
  await bar.exposeFunction('observeApprovalClick', data => log('control', data))
  await bar.evaluate(() => {
    // The target may react before Playwright returns from click().
    document.addEventListener('click', (event) => {
      const button = event.target?.closest?.('#allow, #deny')
      if (event.isTrusted && button) window.observeApprovalClick({ selector: '#' + button.id, time: Date.now() })
    }, { capture: true })
    // Observe the same outbound notifications as the UI. No IPC commands.
    window.sky.listen((op, data) => {
      if (op === 'configured') window.recordNotification({ op, data: { region: data?.region }, at: Date.now() })
      else if (['transcript', 'globalPttState', 'voiceReady', 'workspaceRegionChanged', 'state'].includes(op))
        window.recordNotification({ op, data, at: Date.now() })
    })
    let previous = ''
    const observe = () => {
      const elem = id => document.getElementById(id)
      const data = { phase: elem('feedback').dataset.phase, status: elem('status').innerText,
        panel: elem('feedback').innerText, prompt: elem('prompt').value, mic: elem('mic').getAttribute('aria-pressed'),
        review: elem('allow').getClientRects().length ? elem('review').innerText : '' }
      const encoded = JSON.stringify(data)
      if (encoded === previous) return
      previous = encoded
      window.observeBar({ ...data, at: Date.now() })
    }
    new MutationObserver(observe).observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true })
    setInterval(observe, 100)
    observe()
  })
  if (id === 'P07') await selectArea()
  if (probe && id === 'P01') {
    execFileSync('bash', ['-c', 'mousepad >/dev/null 2>&1 &'])
    await wait(1500)
  }
  if (tabs.length) await activate(0)
  await wait(500)
  result.initial = await capture()
  snap('initial')
}


async function selectArea() {
  // Use the X11 panel menu, including the real workspace drag.
  await bar.bringToFront()
  snap('tray')
  const icon = await until(() => {
    const tree = execFileSync('xwininfo', ['-root', '-tree'], { encoding: 'utf8', timeout: 3500 })
    for (const line of tree.split('\n')) {
      const match = line.match(/^\s+(0x[0-9a-f]+) "electron": \("electron" "Electron"\)\s+(\d+)x(\d+)[+-]\d+[+-]\d+\s+([+-]\d+)([+-]\d+)$/)
      if (!match) continue
      const [, win, width, height, left, top] = match
      const property = execFileSync('xprop', ['-id', win, '_XEMBED_INFO'], { encoding: 'utf8', timeout: 3500 })
      if (property.includes(' = ')) return [Number(left) + Math.floor(width / 2), Number(top) + Math.floor(height / 2)]
    }
    return null
  }, 4000)
  if (!icon) throw Error('Skydive tray icon unavailable')
  x('mousemove', ...icon, 'click', 3)
  await wait(400)
  snap('menu')
  x('key', 'Home', 'Down', 'Return')
  await wait(720)
  snap('selector')
  if (id === 'probe' && process.argv[4] !== 'drag') { x('key', 'Escape'); return }
  x('mousemove', 55, 160, 'mousedown', 1, 'mousemove', '--sync', 485, 610)
  await wait(280)
  snap('drag')
  x('mouseup', 1)
  const selected = await until(() => {
    const event = events.findLast(e => e.type === 'notice' && ['configured', 'workspaceRegionChanged'].includes(e.op))
    const region = event?.data?.region
    return region?.x === 55 && region.y === 160 && region.width === 430 && region.height === 450
  }, 5000)
  if (!selected) throw Error('Selected workspace was not enabled before submission')
  snap('workspace')
}
async function say(language) {
  log('pttDown', { language })
  x('keydown', 'Control_L', 'keydown', 'Shift_L', 'keydown', 'space')
  await wait(1600)
  snap('listening')
  log('audioStart')
  execFileSync('paplay', ['--device=voice', join(LAB, 'audio', language + '.wav')], { timeout: 7000 })
  log('audioEnd')
  const releaseDelay = process.env.SKYDIVE_AUDIO_DIAGNOSTIC === '1' ? 2200 : 520
  log('releaseDelay', { ms: releaseDelay })
  await wait(releaseDelay)
  snap('speaking')
  x('keyup', 'space', 'keyup', 'Shift_L', 'keyup', 'Control_L')
  log('pttUp')
}
async function request(text) {
  await bar.bringToFront()
  await ui('#prompt').fill(text)
  log('submit', { text })
  await ui('#prompt').press('Enter')
}
let approvals = 0
const barState = () => events.findLast(e => e.type === 'bar') || {}
async function runStage(stage, submit) {
  const first = events.length
  log('stage', { stage })
  const start = Date.now()
  await submit()
  let stable = ''
  let changed = Date.now()
  let lastFrame = 0
  let decisionAt = 0
  while (Date.now() < result.deadline) {
    await wait(95)
    const state = barState()
    const phase = state.phase
    if (phase !== stable) {
      stable = phase
      changed = Date.now()
    }
    if (id === 'P06' && Date.now() - lastFrame > 220) {
      lastFrame = Date.now()
      snap('guide-' + lastFrame)
    }
    if (phase === 'review' && Date.now() - decisionAt > 450 && await visible('#allow')) {
      const number = ++approvals
      const message = await ui('#feedback').innerText()
      log('pending', { number, stage, message, before: await capture() })
      snap('pending-' + number)
      await wait(limits.approvePauseMs)
      const current = await capture()
      if (!(await visible('#allow')) || (await ui('#feedback').innerText()) !== message) {
        log('changedReview', { number, current })
        continue
      }
      // The compact UI may show only a generic approval prompt. Match the
      // current action title sent to the bar, never the task title or history.
      const title = events.findLast(e => e.type === 'notice' && e.op === 'state' && e.data.phase === 'review')?.data.text
      const tabStop = id === 'P09' && stage === 1 && current.windows[0].fields.text === 'blue' && /\btab\b/i.test(title || message)
      const saveStop = id === 'P11' && stage === 1 && current.windows[0].fields.text === 'North' && !current.windows[0].disk.length
      const decision = tabStop || saveStop ? 'escape' :
        id === 'P04' || /\b(delete|send|purchase)\b/i.test(message) && id !== 'P05' ? 'deny' : 'allow'
      log('decision', { number, stage, decision, current })
      if (decision === 'escape') {
        if (tabStop) await bar.bringToFront()
        x('key', 'Escape')
        log('escape', { stage })
        await wait(1600)
        snap('interrupted')
        break
      }
      await click('#' + decision)
      decisionAt = Date.now()
      if (decision === 'deny') { await wait(1500); break }
      continue
    }
    const updated = events.slice(first).some(e => e.type === 'bar' && e.time >= start && e.phase !== 'idle')
    if (updated && ['done','error','paused','idle'].includes(phase) &&
        Date.now() - changed >= 1250 && Date.now() - decisionAt > 1250) break
    if (!updated && Date.now() - start > 18000) break
  }
  if (Date.now() >= result.deadline) { log('budgetEnd'); x('key', 'Escape') }
  snap('stage-' + stage)
  const state = { stage, ...await capture(), phase: barState().phase, status: barState().status }
  log('observed', state)
  return state
}
async function replay() {
  if (!await visible('#saveWorkflowBtn')) return log('missing', { control: 'save workflow' })
  await click('#saveWorkflowBtn')
  await ui('#wfName').fill('Reusable entry')
  await click('#wfSaveConfirm')
  await wait(650)
  snap('saved')
  await openTarget(1, [42,40], [1230,650])
  await activate(1)
  log('newDocument', await capture())
  await bar.bringToFront()
  await ui('#prompt').fill('/')
  if (!await until(() => visible('.wfSlashRow'), 3000)) return log('missing', { control: 'picker' })
  const name = await ui('.wfSlashRow').first().innerText()
  snap('picker')
  log('picker', { name })
  await runStage(2, async () => {
    await ui('#prompt').press('Enter')
    const parameters = ui('#wfParamFields input')
    if (!await until(() => parameters.first().isVisible(), 2200)) return log('missing', { control: 'parameters' })
    const count = await parameters.count()
    if (count !== 1) return log('missing', { control: 'one workflow parameter', count })
    const param = parameters.first()
    await param.fill('Forest')
    snap('parameter')
    log('parameter', { value: await param.inputValue() })
    await click('#wfParamSubmit')
  })
}
async function execute() {
  result.actionStart = Date.now()
  result.deadline = result.actionStart + limits.wallMs
  if (id === 'P12') writeFileSync(hold, '')
  const first = await runStage(1, () => id === 'P08' || id === 'P09'
    ? say(id === 'P08' ? 'mandarin' : 'english') : request(entry[1]))
  if (id === 'P12') {
    unlinkSync(hold)
    log('restore')
    await wait(1300)
    if (['error','paused'].includes(first.phase)) await runStage(2, () => request(entry[1]))
  }
  if (id === 'P01' && first.editor?.text === '' && /mousepad/i.test(x('getactivewindow','getwindowname'))) await runStage(2, () => request(entry[2]))
  if (['P09','P11'].includes(id) && events.some(e => e.type === 'escape')) {
    if (id === 'P11') await activate(1)
    await runStage(2, () => request(entry[2]))
  }
  if (id === 'P10' && first.phase === 'done') await replay()
  await wait(limits.settleMs)
  result.final = await capture()
}
try {
  await prepare()
  if (probe) {
    console.log(execFileSync('python3', ['-c', 'import pyatspi as a;print([(app.name,app.childCount) for app in a.Registry.getDesktop(0)])'], {encoding:'utf8'}))
    console.log(x('search', '--onlyvisible', '--name', '.', 'getwindowname', '%@'))
    if (['tray','drag'].includes(process.argv[4])) await selectArea()
    if (process.argv[4] === 'microphone') {
      x('keydown', 'Control_L', 'keydown', 'Shift_L', 'keydown', 'space')
      await wait(2200)
      snap('mic')
      x('keyup', 'space', 'keyup', 'Shift_L', 'keyup', 'Control_L')
      await wait(1200)
    }
  } else await execute()
} catch (error) {
  result.error = String(error.stack).slice(0,1200)
  console.error(result.error)
  if (bar) console.log((await bar.locator('body').innerText().catch(() => '')).slice(0,700))
  process.exitCode = 1
} finally {
  if (existsSync(hold)) unlinkSync(hold)
  snap('end')
  result.end = Date.now()
  result.elapsedMs = result.end - (result.actionStart || result.started)
  result.network = network().slice(offset)
  for (const { id: n, event } of result.network) {
    if (event !== 'request') continue
    for (const suffix of ['request','response']) {
      const path = n + '.' + suffix
      if (existsSync(join(dir, path))) copyFileSync(join(dir, path), file(path))
    }
  }
  writeFileSync(file('result.json'), JSON.stringify(result, null, 2))
  if (app) {
    const proc = app.process()
    await Promise.race([app.close().catch(() => {}), wait(1600)])
    if (proc.exitCode == null) proc.kill('SIGKILL')
  }
  await desktop?.close().catch(() => {})
  site?.server.close()
  // An xdg-open child may keep Electron's output pipe open after teardown.
  // The shell owns the disposable display and all remaining clients.
  if (app) setTimeout(() => process.exit(process.exitCode || 0), 500).unref()
}
