import { configureDesktop, offlineEnv } from './x11-desktop.mjs'
import { checkedWorkflowResult } from './workflow-smoke-result.mjs'
import { _electron } from 'playwright-core'
import { join, resolve } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const userData = await mkdtemp(join(tmpdir(), 'valen-skydive-test-'))
const flags = [
  '--user-data-dir=' + userData,
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--use-fake-device-for-media-stream',
]
const wav = process.env.SKYDIVE_TEST_WAV
if (wav) flags.push('--use-file-for-fake-audio-capture=' + resolve(wav) + '%noloop')
if (process.platform === 'darwin') flags.push('--use-mock-keychain')
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')

const app = await _electron.launch({
  env: offlineEnv,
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
  await configureDesktop(app, page, { dryRun: true })
  await page.bringToFront()
  assert.equal(await page.evaluate(() => window.process?.env), undefined)

  // Exercise the real 2-slot shortcut manager (toggle + globalPtt)
  const ipc = (op, data) => page.evaluate(([op, data]) => window.sky.call(op, data), [op, data])
  const initial = await ipc('getShortcuts')
  assert.equal(initial.shortcuts.globalPttEnabled, initial.globalPtt.supported)
  assert.deepEqual(Object.keys(initial.shortcuts.values).sort(), ['globalPtt', 'toggle'])
  assert.equal(await ipc('setShortcutRecording', true), true)
  assert.equal(await ipc('setShortcutRecording', false), false)
  const changed = await ipc('setShortcuts', {
    shortcuts: { toggle: 'Alt+Shift+Space', globalPtt: 'Alt+Shift+V' },
  })
  assert.equal(changed.ok, true)
  assert.equal((await ipc('getShortcuts')).shortcuts.values.toggle, 'Alt+Shift+Space')
  assert.equal((await ipc('getShortcuts')).shortcuts.values.globalPtt, 'Alt+Shift+V')
  const reset = await ipc('resetShortcuts')
  assert.equal(reset.ok, true)
  assert.deepEqual(reset.status.values, initial.shortcuts.defaults)
  console.log('Desktop 2-slot shortcut recording, update and reset passed')

  await take('studio')
  await submit('click 500,500')
  await wait('done')

  // Spotlight compact <-> expanded mode round-trip
  await page.evaluate(() => window.__setSpotlightMode('capsule'))
  assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'capsule')
  assert.equal(await $('#panel').getAttribute('data-spotlight-mode'), 'capsule')
  await $('#prompt').focus()
  assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'panel')
  assert.equal(await $('#panel').getAttribute('data-spotlight-mode'), 'panel')
  console.log('Desktop Spotlight compact/expand round-trip passed')

  // Dry-run drivers have no keyboard target. The X11 check replays a typed parameter.
  // Local workflow save, `/` picker, parameter prompt, replay, and 1-click delete
  const workflow = async (op, data) => checkedWorkflowResult(op, await ipc(op, data))
  const saved = await workflow('workflowSave', {
    version: 1,
    name: 'Reusable wait',
    scope: 'any',
    params: [{ name: 'title', label: 'Title', defaultValue: '', required: true }],
    steps: [{ name: 'wait', ms: 120, target: '{{title}}' }],
  })
  assert.equal((await workflow('workflowList'))[0].id, saved.id)
  await $('#prompt').fill('/Reusable')
  assert(await $('#wfPopover').isVisible())
  await $('.wfSlashRunBtn').first().click()
  const parameter = $('#wfParamFields input')
  await parameter.fill('Sample heading', { timeout: 5000 })
  await $('#wfParamSubmit').click()
  await wait('done', 7000)
  assert.equal((await workflow('workflowDelete', saved.id)).removed, true)
  console.log('Desktop `/` workflow parameter prompt, replay and 1-click delete passed')

  if (wav) {
    await $('#mic').click()
    await wait('done', 18000)
    if ((await $('#mic').getAttribute('aria-pressed')) === 'true') await $('#mic').click()
    assert.equal(await $('#mic').getAttribute('aria-pressed'), 'false')
    await take('voice-result')
    console.log('Audio fixture → microphone worklet → local ASR passed')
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
