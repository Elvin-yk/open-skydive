// Exercise the installed UI with a disposable profile, no real key, mic, desktop capture or model request.
import { _electron } from 'playwright-core'
import { join } from 'node:path'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const profile = await mkdtemp(join(tmpdir(), 'valen-skydive-connect-'))
const exe = process.env.SKYDIVE_TEST_EXECUTABLE
const flags = [
  '--user-data-dir=' + profile,
  '--lang=en-US',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--use-fake-device-for-media-stream',
]
const localeEnv = process.platform === 'linux' ? { LANG: 'C', LC_ALL: 'C', LANGUAGE: 'en_US:en' } : {}
if (process.platform === 'linux') flags.push('--password-store=basic')
if (process.platform === 'darwin') flags.push('--use-mock-keychain')
if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')

const CLEAN_ENV = {
  BASE_URL: '',
  AUTH_TOKEN: '',
  OPENAI_BASE_URL: '',
  OPENAI_API_KEY: '',
  SKYDIVE_PROVIDER: '',
  SKYDIVE_MODEL: '',
  DEEPSEEK_API_KEY: '',
  GEMINI_API_KEY: '',
  GEMINI_MODEL: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_MODEL: '',
  CHAT_BASE_URL: '',
  CHAT_API_KEY: '',
  CHAT_MODEL: '',
  OPENROUTER_API_KEY: '',
  OPENROUTER_MODEL: '',
  SKYDIVE_CODEX_ENABLED: '',
  SKYDIVE_CODEX_MODEL: '',
  VALEN_API_KEY: '',
}

let app
try {
  const launch = (env = {}) =>
    _electron.launch({
      env: { ...process.env, ...localeEnv, ...CLEAN_ENV, ...env },
      executablePath: exe || createRequire(import.meta.url)('electron'),
      args: exe ? flags : [...flags, '.'],
      timeout: 30000,
    })

  app = await launch()
  const p = await app.firstWindow()
  p.setDefaultTimeout(6500)
  const $ = (s) => p.locator('#' + s)
  const boot = () => p.evaluate(() => window.sky.call('boot'))
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.waitForSelector('body[data-ready=yes]')
  assert.equal(await p.locator('html').getAttribute('lang'), 'en')
  assert(await $('launch').isVisible())
  assert.equal(await p.locator('#workflowsBtn').count(), 0)
  assert.equal(await p.locator('#launchSettings').count(), 0)

  const mac = process.platform === 'darwin'
  if (mac) {
    assert(await $('welcome').isVisible())
    assert.equal(await $('wizStepTab1').getAttribute('aria-current'), 'step')
    await app.evaluate(({ systemPreferences }) => {
      systemPreferences.isTrustedAccessibilityClient = () => globalThis.granted === true
      systemPreferences.getMediaAccessStatus = (kind) =>
        kind === 'screen' && globalThis.granted ? 'granted' : 'not-determined'
      systemPreferences.askForMediaAccess = () => {
        throw Error('Unexpected microphone request')
      }
    })
    await p.reload()
    await p.waitForSelector('body[data-ready=yes]')
    assert.equal(await $('wizAccBtn').getAttribute('data-ready'), 'no')
    assert.equal(await $('wizScreenBtn').getAttribute('data-ready'), 'no')
    await app.evaluate(() => {
      globalThis.granted = true
    })
    await $('wizRecheckPerm').click()
    await p.waitForFunction(() => document.getElementById('wizAccBtn')?.dataset.ready === 'yes')
    assert.equal(await $('wizScreenBtn').getAttribute('data-ready'), 'yes')
    await $('wizStepTab2').click()
    assert.equal(await $('wizStepTab2').getAttribute('aria-current'), 'step')
  } else {
    assert(await $('welcome').isVisible())
    await $('wizStepTab2').click()
  }

  for (const id of ['launchApiKey', 'launchCodex']) assert(await $(id).isVisible())
  assert.equal(await $('launchApiKey').getAttribute('aria-pressed'), 'true')
  for (const id of [
    'launchOpenAI',
    'launchAnthropic',
    'launchGemini',
    'launchDeepSeek',
    'launchKimi',
    'launchGlm',
    'launchDoubao',
    'launchOpenRouter',
    'launchLocal',
    'launchLmStudio',
    'launchCustom',
  ])
    assert(await $(id).isVisible())

  assert(await $('launchKey').isVisible())
  assert.equal(await $('launchOpenAI').getAttribute('aria-pressed'), 'true')
  assert.equal(await $('launchModelId').inputValue(), 'gpt-6.1-terra')
  assert.equal(await $('launchBaseUrl').inputValue(), 'https://api.openai.com/v1/responses')
  assert.equal(await $('launchKey').getAttribute('type'), 'password')
  assert(await $('launchSaveApiKey').isDisabled())
  assert(await $('launchTest').isDisabled())

  // Desktop mode without a configured model must be rejected by main process
  const rejectedDesktop = await p.evaluate(() =>
    window.sky.call('configure', { desktop: true, mode: 'local' }),
  )
  assert.ok(rejectedDesktop?.error)

  await app.evaluate(({ shell }) => {
    globalThis.testOriginalFetch = globalThis.fetch
    globalThis.testOriginalOpenExternal = shell.openExternal
    shell.openExternal = async (url) => {
      globalThis.testKeyUrl = url
    }
    globalThis.testFetchCount = 0
    globalThis.fetch = async (url, init) => {
      globalThis.testFetchCount++
      const body = JSON.parse(init.body)
      if (url.href === 'https://api.openai.com/v1/responses') {
        if (
          body.model !== 'gpt-6.1-terra' ||
          !body.input[0]?.content[1]?.image_url ||
          !['Bearer local-openai-only', 'Bearer sk-ambiguous-test-key'].includes(init.headers.Authorization)
        )
          throw Error('Unexpected OpenAI request')
        return Response.json({
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: '{"color":"blue"}' }] }],
        })
      }
      if (url.href === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-carbon:generateContent') {
        if (
          init.headers['x-goog-api-key'] !== 'AIzaLocalGeminiTestKey123' ||
          body.contents?.[0]?.parts?.[1]?.inlineData?.mimeType !== 'image/png'
        )
          throw Error('Expected Gemini visual request')
        return Response.json({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"color":"blue"}' }] } }],
        })
      }
      if (url.href !== 'https://api.deepseek.com/chat/completions') throw Error('Unexpected host')
      if (body.model !== 'deepseek-flash' || body.messages[0].content[1]?.type !== 'image_url')
        throw Error('Expected DeepSeek visual request')
      if (init.headers.Authorization !== 'Bearer local-setup-only') return new Response(null, { status: 401 })
      return Response.json({
        choices: [{ message: { content: '{"color":"blue"}' }, finish_reason: 'stop' }],
      })
    }
  })

  try {
    await $('launchCreateKey').click()
    assert.equal(await app.evaluate(() => globalThis.testKeyUrl), 'https://platform.openai.com/api-keys')

    // Shared sk- prefix requires explicit provider confirmation before any probe is sent
    await $('launchKey').fill('sk-ambiguous-test-key')
    assert(await $('launchKeyDetect').isVisible())
    assert.match(await $('launchKeyDetect').innerText(), /api\.openai\.com/)
    assert.match(await $('launchKeyDetect').innerText(), /api\.deepseek\.com/)
    assert(await $('launchTest').isDisabled())
    assert(await $('launchSaveApiKey').isDisabled())
    assert.equal(await app.evaluate(() => globalThis.testFetchCount), 0)
    await $('launchKeyDetect').locator('button', { hasText: 'OpenAI' }).click()
    assert(await $('launchTest').isEnabled())

    await $('launchKey').fill('sk-second-ambiguous-key')
    assert(await $('launchTest').isDisabled())
    assert.equal(await app.evaluate(() => globalThis.testFetchCount), 0)

    await $('launchKey').fill('sk-ambiguous-test-key')
    await $('launchKeyDetect').locator('button', { hasText: 'OpenAI' }).click()
    await $('launchTest').click()
    await p.waitForFunction(() => !document.querySelector('#launchTest').disabled)
    assert.match(await $('launchTestResult').innerText(), /Vision test passed|图片测试通过/)

    // AIza prefix suggests Gemini
    const countBeforeGemini = await app.evaluate(() => globalThis.testFetchCount)
    await $('launchOpenAI').click()
    await $('launchKey').fill('AIzaLocalGeminiTestKey123')
    assert(await $('launchKeyDetect').isVisible())
    assert(await $('launchTest').isDisabled())
    assert.equal(await app.evaluate(() => globalThis.testFetchCount), countBeforeGemini)
    await $('launchKeyDetect').locator('button', { hasText: 'Gemini' }).click()
    assert.equal(await $('launchGemini').getAttribute('aria-pressed'), 'true')
    await $('launchPresets').getByText('gemini-4-carbon').click()
    await $('launchTest').click()
    await p.waitForFunction(() => !document.querySelector('#launchTest').disabled)
    assert.match(await $('launchTestResult').innerText(), /Vision test passed|图片测试通过/)

    // DeepSeek 401 vs 200
    await $('launchDeepSeek').click()
    await $('launchKey').fill('local-invalid-key')
    await $('launchTest').click()
    await p.waitForFunction(() => document.querySelector('#launchTestResult').dataset.error === 'yes')
    assert.match(await $('launchTestResult').innerText(), /rejected this key|拒绝了这个密钥/)
    await $('launchKey').fill('local-setup-only')
    await $('launchTest').click()
    await p.waitForFunction(() => !document.querySelector('#launchTest').disabled)
    assert.match(await $('launchTestResult').innerText(), /Vision test passed|图片测试通过/)
  } finally {
    await app.evaluate(({ shell }) => {
      globalThis.fetch = globalThis.testOriginalFetch
      shell.openExternal = globalThis.testOriginalOpenExternal
      delete globalThis.testOriginalFetch
      delete globalThis.testOriginalOpenExternal
      delete globalThis.testKeyUrl
      delete globalThis.testFetchCount
    })
  }

  // Test 5-item Settings model editor (proxy + local Ollama vision verification + secret isolation)
  const demo = 'local-test-value-000'
  await p.bringToFront()
  await p.evaluate(async () => {
    await window.sky.call('saveConnection', {
      provider: 'gemini', model: 'gemini-helium', token: 'AIzaLifecycleTestKey99', persist: false,
    })
    await window.sky.call('configure', { desktop: true, mode: 'vision', dryRun: true })
  })
  await p.waitForSelector('body.desktop #prompt')
  await $('config').click()
  assert(await $('settings').isVisible())
  assert(await $('modelEditor').isVisible())

  await $('provider').selectOption('proxy')
  await $('apiProtocol').selectOption('responses')
  await $('settingsPresetPills').getByText('Custom').click()
  await $('modelId').fill('custom-vision')
  await $('apiKey').fill('sk-proxy-first-key')
  assert(await $('providerKeyDetect').isVisible())
  assert(await $('testConnection').isDisabled())
  await $('baseUrl').fill('https://custom.invalid/v1')
  assert.equal(await $('apiKey').inputValue(), '')
  await $('apiKey').fill(demo)
  if (await $('persistRow').isVisible()) await $('persist').uncheck()
  await $('saveConnection').click()
  await p.waitForFunction(() => document.getElementById('modelEditor').hidden)
  const afterProxy = await boot()
  assert.equal(afterProxy.connection.source, 'session')
  assert(!JSON.stringify(afterProxy).includes(demo))
  assert(!(await readdir(profile)).includes('connection.json'))

  // Local Ollama requires image vision probe before saving
  await $('switchModelBtn').click()
  assert(await $('modelEditor').isVisible())
  await app.evaluate(() => {
    globalThis.testOriginalFetch = globalThis.fetch
    globalThis.fetch = async (_url, init) => {
      const { model, messages } = JSON.parse(init.body)
      if (!messages[0].content[1]?.image_url?.url?.startsWith('data:image/png;')) throw Error('Missing test image')
      const content = model === 'text-only' ? 'No image' : '{"color":"blue"}'
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
    }
  })
  try {
    await $('provider').selectOption('ollama')
    assert(await $('saveConnection').isDisabled())
    const remoteSave = await p.evaluate(() =>
      window.sky.call('saveConnection', {
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        token: '',
        model: 'qwen2.5vl:7b',
      }),
    )
    assert.match(remoteSave.error, /image before saving/)
    await $('settingsPresetPills').getByText('Custom').click()
    await $('modelId').fill('text-only')
    await $('testConnection').click()
    await p.waitForFunction(() => !document.getElementById('testConnection').disabled)
    assert(await $('saveConnection').isDisabled())
    await $('modelId').fill('qwen2.5vl:7b')
    await $('testConnection').click()
    await p.waitForFunction(() => !document.getElementById('testConnection').disabled)
    assert(await $('saveConnection').isEnabled())
    if (await $('persistRow').isVisible()) await $('persist').uncheck()
    await $('saveConnection').click()
    await p.waitForFunction(() => document.getElementById('modelEditor').hidden)
    const localState = await boot()
    assert.equal(localState.defaultVisionSlot, 'chat')
    assert.equal(localState.chat.local, true)
  } finally {
    await app.evaluate(() => {
      globalThis.fetch = globalThis.testOriginalFetch
      delete globalThis.testOriginalFetch
    })
  }
  if (await $('settings').isVisible()) await $('closeSettings').click()

  // Return to onboarding Step 2: verify clean connected card ("✓ Connected" + "Change model") & cancel switch
  await p.evaluate(async () => {
    await window.sky.call('clearConnection')
  })
  await p.reload()
  await p.waitForSelector('body[data-ready=yes]')
  await $('wizStepTab2').click()
  await $('launchCustom').click()
  await $('launchBaseUrl').fill('https://example.invalid/vision/v1/chat/completions')
  await $('launchPresets').getByText('Custom').click()
  await $('launchModelId').fill('deepseek-v4.1-flash-1017')
  await $('launchKey').fill(demo)
  if (await $('launchPersist').isChecked()) await $('launchPersist').uncheck()
  await $('launchSaveApiKey').click()
  await $('wizardStep3').waitFor()
  assert.equal(await $('wizFinishDesktop').isEnabled(), true)

  await $('wizStepTab2').click()
  assert(await $('launchConnected').isVisible())
  await $('launchSwitchConnection').click()
  assert(await $('launchCredentials').isVisible())
  assert(await $('launchCancelSwitch').isVisible())
  await $('launchCancelSwitch').click()
  assert(await $('launchCredentials').isHidden())
  assert(await $('launchConnected').isVisible())
  assert.equal((await boot()).defaultVisionSlot, 'chat')
  assert.deepEqual(errors, [])

  console.log('Session-only setup, URL validation, 5-item Settings model editor, and secret isolation passed')
} finally {
  await app?.close()
  await rm(profile, { force: true, recursive: true })
}

const { runRealElectronUxVerification } = await import('./verify-electron-ux.mjs')
await runRealElectronUxVerification()
console.log('Real Electron window lifecycle, dirty-profile upgrade matrix, and 1040x760/1000x720 geometry passed')
