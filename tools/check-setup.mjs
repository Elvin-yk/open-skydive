import { openPractice } from './launch-practice.mjs'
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
// Tests never need access to a real macOS Keychain or host Linux keyring.
if (process.platform === 'darwin') flags.push('--use-mock-keychain')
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
    executablePath: exe || createRequire(import.meta.url)('electron'),
    args: exe ? flags : [...flags, '.'],
    env: launchEnv,
    timeout: 30000,
  })
  const p = await app.firstWindow()
  p.setDefaultTimeout(6500)
  const $ = (s) => p.locator('#' + s)
  const boot = () => p.evaluate(() => window.sky.call('boot'))
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.waitForSelector('body[data-ready=yes]')
  assert(await $('launch').isVisible())
  for (const id of ['launchDeepSeek', 'launchOpenAI', 'launchCustom']) assert(await $(id).isVisible())
  assert.equal(await $('brainSingle').getAttribute('aria-pressed'), 'true')
  assert.equal(await $('launchPrelocate').isChecked(), false)
  if (!(await boot()).defaultVisionSlot) {
    assert(await $('launchKey').isVisible())
    assert(await $('launchStart').isDisabled())
    assert(await $('launchTest').isDisabled())
    await app.evaluate(({ shell }) => {
      globalThis.testOriginalFetch = globalThis.fetch
      globalThis.testOriginalOpenExternal = shell.openExternal
      shell.openExternal = async (url) => { globalThis.testKeyUrl = url }
      globalThis.fetch = async (url, init) => {
        if (url.href !== 'https://api.deepseek.com/chat/completions') throw Error('Unexpected host')
        const body = JSON.parse(init.body)
        if (body.model !== 'deepseek-flash' || body.messages[0].content[1]?.type !== 'image_url')
          throw Error('Expected DeepSeek visual request')
        if (init.headers.Authorization !== 'Bearer local-setup-only') return new Response(null, { status: 401 })
        return Response.json({
          choices: [{ message: { content: '{"color":"blue"}' }, finish_reason: 'stop' }],
        })
      }
    })
    try {
      await $('launchDeepSeekKeys').click()
      assert.equal(await app.evaluate(() => globalThis.testKeyUrl), 'https://platform.deepseek.com/api_keys')
      await $('launchKey').fill('local-invalid-key')
      await $('launchTest').click()
      await p.waitForFunction(() => document.querySelector('#launchTestResult').dataset.error === 'yes')
      assert.match(await $('launchTestResult').innerText(), /拒绝了这个密钥|provider rejected this key/)
      assert.equal(await $('launchKey').inputValue(), 'local-invalid-key')
      await $('launchKey').fill('local-setup-only')
      assert(await $('launchTestResult').isHidden())
      await $('launchTest').click()
      await p.waitForFunction(() => !document.querySelector('#launchTest').disabled)
      assert.match(await $('launchTestResult').innerText(), /图片测试通过|Image test passed/)
      assert.equal((await boot()).connection.source, 'default')
      assert.equal((await boot()).settings.desktop, false)
    } finally {
      await app.evaluate(({ shell }) => {
        globalThis.fetch = globalThis.testOriginalFetch
        shell.openExternal = globalThis.testOriginalOpenExternal
        delete globalThis.testOriginalFetch
        delete globalThis.testOriginalOpenExternal
        delete globalThis.testKeyUrl
      })
    }
    await $('launchOpenAI').click()
    assert(await $('launchTestResult').isHidden())
    assert.equal(await $('launchKey').inputValue(), '')
    assert.equal(await $('provider').inputValue(), 'openai')
    assert(await $('openaiModel').isVisible())
    assert.equal(await $('openaiModel').inputValue(), 'gpt-6.1-terra')
    assert(await $('createProviderKey').isVisible())
    assert.equal(await $('apiKey').getAttribute('type'), 'password')
    assert(await $('modelId').isHidden())
    await $('closeSettings').click()
  }
  await openPractice(p)
  // Keep the real pointer stationary. A simulated mouse can snap back to
  // the OS pointer and correctly trigger takeover mid-command on macOS.
  await p.bringToFront()
  const before = await boot()
  await $('runDemo').evaluate((button) => button.click())
  await p.waitForFunction(() => document.querySelector('#feedback').dataset.phase === 'done').catch(async (error) => {
    throw Error('The offline demo did not finish: ' + await $('status').textContent(), { cause: error })
  })
  assert.equal(await $('title').inputValue(), 'Golden Hour')
  assert.equal(await $('ink').locator('ellipse').count(), 1)
  await $('guideDesktop').click()
  assert.equal(await $('mode').inputValue(), 'local')
  assert.equal(await $('guide').isChecked(), true)
  assert.equal(await $('target').inputValue(), 'desktop')
  assert.equal((await boot()).settings.desktop, false)
  await $('closeSettings').click()
  if (!before.voice) {
    assert(await $('setupVoice').isVisible())
    await $('setupVoice').click()
    assert(await $('voiceBox').isVisible())
    if (before.canInstallVoice) {
      assert(await $('downloadVoice').isEnabled())
      assert.match(await $('voiceNote').innerText(), /134 MB/)
    }
    await $('closeSettings').click()
  }
  await $('connection').click()
  assert.equal(await $('modelHelp').evaluate((node) => node.open), true)
  await $('closeSettings').click()
  assert.equal(before.connection.source, 'default')
  await $('config').click()
  await $('modelHelp').locator('summary').click()
  await $('provider').selectOption('ollama')
  assert.match(await $('testNote').innerText(), /内网 IP|private IP/)
  assert.match(await $('testNote').innerText(), /明文传输|unencrypted/)
  await $('provider').selectOption('proxy')
  const demo = 'local-test-value-000'
  assert.equal(await $('apiProtocol').inputValue(), 'responses')
  await $('modelId').fill('deepseek-v4.1-flash')
  await $('baseUrl').fill('http://not-local.invalid')
  await $('apiKey').fill(demo)
  await $('testConnection').click()
  await $('connectionError').waitFor()
  assert.equal((await boot()).connection.source, 'default')
  assert.equal(await $('apiKey').inputValue(), demo)
  await $('saveConnection').click()
  await $('connectionError').waitFor()
  assert.equal((await boot()).connection.source, 'default')
  assert.equal(await $('apiKey').inputValue(), '')
  // Stub the main-process transport. Never contact an external service.
  await app.evaluate(() => {
    globalThis.testOriginalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: 'OK' } }],
      })
  })
  try {
    await $('baseUrl').fill('http://127.0.0.1:1/v1')
    await $('apiKey').fill(demo)
    await $('testConnection').click()
    await p.waitForFunction(() => !document.querySelector('#testConnection').disabled)
    assert(await $('testResult').isVisible())
    assert.match(await $('testResult').innerText(), /主模型已回复|primary model replied/)
    assert.equal(await $('apiKey').inputValue(), demo)
    assert.equal((await boot()).connection.source, 'default')
    assert.equal((await boot()).mode, 'local')
    await $('baseUrl').fill('https://example.invalid/v1')
    assert.equal(await $('apiKey').inputValue(), '')
    assert(await $('testResult').isHidden())
  } finally {
    await app.evaluate(() => {
      globalThis.fetch = globalThis.testOriginalFetch
      delete globalThis.testOriginalFetch
    })
  }
  await $('secondModel').fill('example-vision')
  if (process.env.SKYDIVE_SCREENSHOTS) {
    await $('settings').screenshot({ path: join(process.env.SKYDIVE_SCREENSHOTS, 'setup.png') })
  }
  await $('apiKey').fill(demo)
  await $('saveConnection').click()
  await p.waitForFunction(() => document.getElementById('mode').value === 'alternate')
  const after = await boot()
  assert.equal(after.connection.source, 'session')
  assert.equal(after.mode, 'local')
  assert(!JSON.stringify(after).includes(demo))
  assert.equal(after.alternate.model, 'example-vision')
  assert.equal(after.defaultVisionSlot, 'alternate')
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
  {
    await $('modelHelp').locator('summary').click()
    await $('provider').selectOption('openai')
    await $('openaiModel').selectOption('')
    assert(await $('modelId').isVisible())
    await $('modelId').fill('example-vision')
    await $('apiKey').fill(demo)
    await app.evaluate(() => {
      globalThis.testOriginalFetch = globalThis.fetch
      globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body)
        if (url.href !== 'https://api.openai.com/v1/responses' || !body.input[0]?.content[1]?.image_url)
          throw Error('Unexpected test transport')
        if (body.model === 'example-vision') return new Response(null, { status: 404 })
        if (body.model !== 'gpt-6-luna') throw Error('Unexpected preset')
        return Response.json({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: '{"color":"blue"}' }] }],
        })
      }
    })
    try {
      await $('testConnection').click()
      await p.waitForFunction(() => document.querySelector('#testResult').dataset.error === 'yes')
      assert.match(await $('testResult').innerText(), /模型不存在|model is unavailable/)
      await $('openaiModel').selectOption('gpt-6-luna')
      assert(await $('modelId').isHidden())
      assert(await $('testResult').isHidden())
      assert.equal(await $('apiKey').inputValue(), demo)
      await $('testConnection').click()
      await p.waitForFunction(() => !document.querySelector('#testConnection').disabled)
      assert.match(await $('testResult').innerText(), /图片测试通过|Image test passed/)
      assert.equal((await boot()).connection.source, 'default')
      await $('saveConnection').click()
      await p.waitForFunction(() => document.getElementById('mode').value === 'vision')
      const state = await boot()
      assert.equal(state.connection.source, 'session')
      assert.equal(state.mode, 'local')
      assert.equal(state.model, 'gpt-6-luna')
      assert(!JSON.stringify(state).includes(demo))
      assert.equal(await $('apiKey').inputValue(), '')
      assert.match(await $('notice').innerText(), /api\.openai\.com/)
    } finally {
      await app.evaluate(() => {
        globalThis.fetch = globalThis.testOriginalFetch
        delete globalThis.testOriginalFetch
      })
    }
    await $('modelHelp').locator('summary').click()
    await $('clearConnection').click()
    await p.waitForFunction(() => document.querySelector('#mode').value === 'local')
  }
  {
    const provider = 'deepseek',
      model = 'deepseek-flash'
    await $('modelHelp').locator('summary').click()
    await $('provider').selectOption(provider)
    assert.equal(await $('modelId').inputValue(), model)
    assert.equal(await $('modelId').isEditable(), false)
    assert.equal(await $('baseUrl').isVisible(), false)
    await $('apiKey').fill(demo)
    await $('saveConnection').click()
    await p.waitForFunction((k) => document.getElementById('mode').value === k, provider)
    const state = await boot()
    assert.equal(state.mode, 'local')
    assert.equal(state[provider].model, model)
    assert(!JSON.stringify(state).includes(demo))
    assert.equal(await $('apiKey').inputValue(), '')
    assert((await $('notice').innerText()).includes('api.deepseek.com'))
    assert.equal(await $('speed').inputValue(), 'fast')
    assert(await $('incremental').isChecked())
    assert(await $('continuous').isChecked())
    await $('brain').selectOption('dual')
    await $('apply').click()
    await p.waitForFunction(() => document.getElementById('model').textContent === 'deepseek-flash')
    const settings = (await boot()).settings
    assert.equal(settings.modelSlot, 'deepseek')
    assert.equal(settings.brain, 'dual')
    assert.equal(settings.continuous, true)
    await $('config').click()
    await $('modelHelp').locator('summary').click()
    await $('clearConnection').click()
    await p.waitForFunction(() => document.querySelector('#mode').value === 'local')
  }
  await $('closeSettings').click()
  await $('home').click()
  await $('launchCustom').click()
  assert.equal(await $('provider').inputValue(), 'proxy')
  assert(await $('baseUrl').evaluate((node) => node === document.activeElement))
  assert(await $('openaiModel').isHidden())
  await $('apiProtocol').selectOption('chat')
  assert.match(await $('testNote').innerText(), /明文传输|unencrypted/)
  assert(await $('secondModel').isHidden())
  await $('baseUrl').fill('https://example.invalid/vision')
  await $('modelId').fill('deepseek-v4.1-flash-1017')
  await $('apiKey').fill(demo)
  await app.evaluate(() => {
    globalThis.testOriginalFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => {
      const body = JSON.parse(init.body)
      if (
        url.href !== 'https://example.invalid/vision/v1/chat/completions' ||
        body.model !== 'deepseek-v4.1-flash-1017' ||
        body.messages[0]?.content[1]?.type !== 'image_url'
      ) throw Error('Expected the Chat Completions vision probe')
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"color":"blue"}' } }],
      })
    }
  })
  try {
    await $('testConnection').click()
    await p.waitForFunction(() => !document.querySelector('#testConnection').disabled)
    assert.match(await $('testResult').innerText(), /图片测试通过|Image test passed/)
  } finally {
    await app.evaluate(() => {
      globalThis.fetch = globalThis.testOriginalFetch
      delete globalThis.testOriginalFetch
    })
  }
  await $('saveConnection').click()
  await p.waitForFunction(() => document.getElementById('mode').value === 'chat')
  const custom = await boot()
  assert.equal(custom.defaultVisionSlot, 'chat')
  assert.equal(custom.settings.desktop, false)
  assert(!JSON.stringify(custom).includes(demo))
  await $('closeSettings').click()
  for (const [id, provider] of [['launchDeepSeek', 'deepseek'], ['launchOpenAI', 'openai'], ['launchCustom', 'proxy']]) {
    await $(id).click()
    assert.equal(await $('provider').inputValue(), provider)
    await $('closeSettings').click()
  }
  assert.deepEqual(errors, [])
  console.log('Session-only setup, URL validation, model consent, secret isolation and restore passed')
} finally {
  await app?.close()
  await rm(profile, { force: true, recursive: true })
}
