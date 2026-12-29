import { openPractice } from './launch-practice.mjs'
import { checkedWorkflowResult } from './workflow-smoke-result.mjs'
// Runs in the practice canvas. Does not grant desktop control or read a real mic.
import { _electron } from 'playwright-core'
import { join, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const userData = await mkdtemp(join(tmpdir(), 'open-skydive-test-'))
const flags = [
  '--user-data-dir=' + userData,
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--use-fake-device-for-media-stream',
]
const wav = process.env.SKYDIVE_TEST_WAV
if (wav) flags.push('--use-file-for-fake-audio-capture=' + resolve(wav) + '%noloop')
// Tests never need access to a real macOS Keychain.
if (process.platform === 'darwin') flags.push('--use-mock-keychain')
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
const app = await _electron.launch({
  executablePath: process.env.SKYDIVE_TEST_EXECUTABLE || createRequire(import.meta.url)('electron'),
  args: process.env.SKYDIVE_TEST_EXECUTABLE ? flags : [...flags, '.'],
  chromiumSandbox: process.env.SKYDIVE_TEST_SANDBOX === '1',
  timeout: 30000,
})
const screenshots = process.env.SKYDIVE_SCREENSHOTS
const errors = []
app.on('console', (msg) => {
  if (/^timing [a-zA-Z]+ [0-9]+$/.test(msg.text())) console.log(msg.text())
})
try {
  const page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(e.message))
  const $ = (s) => page.locator(s)
  const take = async (name) => {
    if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png') })
  }
  const wait = async (phase, ms = 6500) => {
    await page.waitForFunction(
      (expected) => {
        const current = document.querySelector('#feedback').dataset.phase
        return current === 'error' || current === expected
      },
      phase,
      { timeout: ms },
    )
    if ((await $('#feedback').getAttribute('data-phase')) === 'error')
      throw Error(await $('#status').textContent())
  }
  const submit = async (text) => {
    await $('#prompt').fill(text)
    await $('#prompt').press('Enter')
  }
  await page.waitForSelector('body[data-ready=yes]')
  await take('launch')
  await openPractice(page)
  // Keep the real pointer stationary. A simulated mouse can snap back to
  // the OS pointer and correctly trigger takeover mid-command on macOS.
  await page.bringToFront()
  assert.equal(await page.evaluate(() => window.process?.env), undefined)
  // Exercise the real preload and main-process handlers, including recorder suspension.
  const shortcuts = (op, data) => page.evaluate(([op, data]) => window.sky.call(op, data), [op, data])
  const initial = await shortcuts('getShortcuts')
  assert.equal(initial.shortcuts.globalPttEnabled, false)
  assert.equal(await shortcuts('setShortcutRecording', true), true)
  assert.equal(await shortcuts('setShortcutRecording', false), false)
  const changed = await shortcuts('setShortcuts', {
    globalPttEnabled: true,
    shortcuts: { globalPtt: 'Alt+Shift+V' },
  })
  assert.equal(changed.ok, true)
  assert.equal(changed.status.globalPttEnabled, initial.globalPtt.supported)
  assert.equal((await shortcuts('getShortcuts')).shortcuts.values.globalPtt, 'Alt+Shift+V')
  const reset = await shortcuts('resetShortcuts')
  assert.equal(reset.ok, true)
  assert.equal(reset.status.globalPttEnabled, false)
  assert.deepEqual(reset.status.values, initial.shortcuts.defaults)
  console.log('Desktop shortcut recording, update and reset passed')
  await take('studio')
  await submit('wait 120')
  await wait('done')
  if (!(await $('#panelToolsMenu').evaluate((d) => d.open))) {
    await $('#panelToolsMenu summary').click()
  }
  await $('#narrowCapsule').click()
  assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'capsule')
  await $('.skydive-capsule-root .skydive-capsule-expand').click()
  assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'panel')
  console.log('Desktop command dock and capsule toggle passed')
  const workflow = async (op, data) => checkedWorkflowResult(op, await shortcuts(op, data))
  const saved = await workflow('workflowSave', {
    version: 1,
    name: 'Poster title',
    scope: 'canvas',
    params: [{ name: 'title', label: 'Title', defaultValue: '', required: true }],
    steps: [{ name: 'type', target: 'title', text: '{{title}}' }],
  })
  assert.equal((await workflow('workflowList'))[0].id, saved.id)
  await submit('run workflow Poster title')
  const parameter = $('#wfParamFields input')
  await parameter.fill('Green Valley', { timeout: 5000 })
  await $('#wfParamSubmit').click()
  await wait('done', 7000)
  assert.doesNotMatch(await workflow('workflowExport', saved.id), /Blue Horizon|Green Valley/i)
  assert.equal((await workflow('workflowDelete', saved.id)).removed, true)
  console.log('Desktop workflow recording, parameter prompt and replay passed')
  if (wav) {
    await $('#mic').click()
    await wait('done', 18000)
    if ((await $('#mic').getAttribute('aria-pressed')) === 'true') await $('#mic').click()
    assert.equal(await $('#mic').getAttribute('aria-pressed'), 'false')
    await take('voice-result')
    console.log('Audio fixture → microphone worklet → local ASR passed')
  }
  if (process.env.SKYDIVE_TEST_SWITCH === '1') {
    // Inspect consent and switch twice without making any model request.
    await $('#config').click()
    await $('#tabModels').click()
    await $('#mode').selectOption('alternate')
    assert.match(await $('#notice').innerText(), /screenshot|截图/)
    await $('#closeSettings').click()
    await $('#config').click()
    await $('#tabModels').click()
    assert.equal(await $('#mode').inputValue(), 'alternate')
    await $('#mode').selectOption('vision')
    assert.match(await $('#notice').innerText(), /No images|不发送图片/)
    await $('#closeSettings').click()
    console.log('Model switching and per-mode screen consent passed')
  }
  assert.deepEqual(errors, [])
} catch (e) {
  const p = app.windows()[0]
  if (p)
    console.error(
      'Last state:',
      await p.evaluate(() => ({
        phase: document.querySelector('#feedback')?.dataset.phase,
        status: document.querySelector('#status')?.textContent?.slice(0, 120),
        mic: document.querySelector('#mic')?.title,
      })),
    )
  throw e
} finally {
  await app.close()
  await rm(userData, { recursive: true, force: true })
}
