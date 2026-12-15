// Exercise the installed UI with a disposable profile, no real key, mic, desktop capture or model request.
import { _electron } from 'playwright-core'
import { join } from 'node:path'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const profile = await mkdtemp(join(tmpdir(), 'open-skydive-connect-'))
const exe = process.env.SKYDIVE_TEST_EXECUTABLE
const flags = [
  '--user-data-dir=' + profile,
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--use-fake-device-for-media-stream',
]
// Tests never need access to a real macOS Keychain or Linux GNOME Keyring.
if (process.platform === 'darwin') flags.push('--use-mock-keychain')
if (process.platform === 'linux') flags.push('--password-store=basic')
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
const env = { ...process.env }
if (process.platform === 'linux') {
  delete env.DBUS_SESSION_BUS_ADDRESS
  delete env.GNOME_KEYRING_CONTROL
}
let app
try {
  app = await _electron.launch({
    executablePath: exe || createRequire(import.meta.url)('electron'),
    args: exe ? flags : [...flags, '.'],
    env,
    timeout: 30000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(6500)
  const $ = (s) => p.locator('#' + s)
  const boot = () => p.evaluate(() => window.sky.call('boot'))
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.waitForSelector('body[data-ready=yes]')
  const before = await boot()
  assert.equal(before.connection.source, 'default')
  await $('config').click()
  await $('modelHelp').locator('summary').click()
  await $('provider').selectOption('proxy')
  const demo = 'local-test-value-000'
  await $('baseUrl').fill('http://not-local.invalid')
  await $('apiKey').fill(demo)
  await $('saveConnection').click()
  await $('connectionError').waitFor()
  assert.equal((await boot()).connection.source, 'default')
  assert.equal(await $('apiKey').inputValue(), '')
  await $('baseUrl').fill('https://example.invalid/v1')
  await $('secondModel').fill('example-vision')
  if (process.env.SKYDIVE_SCREENSHOTS) {
    await $('settings').screenshot({ path: join(process.env.SKYDIVE_SCREENSHOTS, 'setup.png') })
  }
  await $('apiKey').fill(demo)
  await $('saveConnection').click()
  await p.waitForFunction(() => document.getElementById('mode').value === 'vision')
  const after = await boot()
  assert.equal(after.connection.source, 'session')
  assert.equal(after.mode, 'local')
  assert(!JSON.stringify(after).includes(demo))
  assert.equal(after.alternate.model, 'example-vision')
  assert.equal(after.live, false)
  assert.equal(await $('apiKey').inputValue(), '')
  assert(!(await readdir(profile)).includes('connection.json'))
  await $('mode').selectOption('alternate')
  assert((await $('notice').innerText()).includes('example.invalid'))
  await $('apply').click()
  await p.waitForFunction(() => document.querySelector('#model').innerText === 'example-vision')
  await $('config').click()
  await $('modelHelp').locator('summary').click()
  await $('clearConnection').click()
  await p.waitForFunction(() => document.querySelector('#mode').value === 'local')
  const afterClear = await boot()
  assert.equal(afterClear.connection.source, 'default')
  assert.equal(afterClear.mode, 'local')
  assert.equal(before.model, afterClear.model)
  assert.equal(before.vision, afterClear.vision)
  assert.deepEqual(errors, [])
  console.log('Session-only setup, URL validation, model consent, secret isolation and restore passed')
} finally {
  await app?.close()
  await rm(profile, { force: true, recursive: true })
}
