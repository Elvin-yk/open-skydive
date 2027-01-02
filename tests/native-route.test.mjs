import assert from 'node:assert/strict'
import { devNull } from 'node:os'
import test from 'node:test'
import { loadConfig, selectModel } from '../desktop/config.mjs'
import { executionSettings, nativePlanner } from '../desktop/native-route.mjs'
import { needsReview } from '../src/actions.mjs'
import { canCountdown } from '../src/session.mjs'

const config = loadConfig(devNull, {
  DEEPSEEK_API_KEY: 'key-deepseek',
  GEMINI_API_KEY: 'key-gemini',
  BASE_URL: 'https://proxy.invalid',
  AUTH_TOKEN: 'key-proxy',
  SKYDIVE_MODEL: 'image-a',
  ANTHROPIC_API_KEY: 'key-anthropic',
  CHAT_BASE_URL: 'https://chat.invalid',
  CHAT_API_KEY: 'key-chat',
  VALEN_API_URL: 'https://valen.invalid',
  VALEN_API_KEY: 'key-valen',
})
const desktop = { mode: 'vision', desktop: true }
const task = { goal: 'Click Settings', history: [], memory: [], rounds: 1, config: desktop }
const image = 'data:image/jpeg;base64,QUJDRA=='
const click = { name: 'click', x: 431, y: 729 }
const done = { name: 'done', text: 'Done' }
const signal = new AbortController().signal

test('native vision welds single-brain fast execution with Turbo default approval', () => {
  const cfg = executionSettings(desktop, config)
  assert.equal(cfg.modelSlot, 'deepseek')
  assert.equal(cfg.brain, 'single')
  assert.equal(cfg.speed, 'fast')
  assert.equal(cfg.askPolicy, 'turbo')
  assert.equal(cfg.autoOrdinary, true)
  assert.equal(cfg.incremental, false)
  assert.equal(cfg.continuous, false)
  assert.equal(cfg.prelocate, false)
  assert.equal(cfg.localOcr, false)
  assert.equal(cfg.verifyGoal, false)
  assert.equal(cfg.turbo, true)
  assert.equal(cfg.fastClicks, false)
  assert.equal(cfg.taskReview, false)
  assert.equal(cfg.countdown, false)
  assert.equal(needsReview(click, cfg), true)
  assert.equal(canCountdown(click, cfg), false)
})

test('missing keys never select a hosted endpoint, and text-only or local profiles cannot become native', () => {
  const empty = loadConfig(devNull, {})
  assert.throws(() => executionSettings(desktop, empty), /未配置/)
  assert.equal(executionSettings({ ...desktop, modelSlot: 'valen' }, empty).modelSlot, 'valen')
  assert.throws(() => executionSettings({ ...desktop, modelSlot: 'primary' }, empty), /未配置/)
  assert.throws(() => executionSettings({ ...desktop, mode: 'live' }, config), /未知/)
  assert.throws(() => nativePlanner('unknown', config), /原生视觉/)
  assert.throws(() => nativePlanner('chat', null), /原生视觉/)
  const text = loadConfig(devNull, { BASE_URL: 'https://text.invalid', AUTH_TOKEN: 'key-text' })
  assert.throws(() => nativePlanner('primary', selectModel(text)), /原生视觉/)
  const cfg = executionSettings({ ...desktop, modelSlot: 'primary' }, text)
  assert.equal(cfg.brain, 'single')
  assert.equal(cfg.localOcr, true)
  assert.equal(cfg.speed, 'normal')
  const local = executionSettings({ ...desktop, mode: 'local' }, empty)
  assert.equal(local.brain, 'single')
  assert.equal(local.reviseGoal, false)
})

test('every native planner sends an image to only the selected endpoint with its own credential', async (t) => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const { pathname } = new URL(url)
    const headers = new Headers(request.headers)
    requests.push({ url: String(url), headers, body: JSON.parse(request.body) })
    const text = JSON.stringify({ actions: [done] })
    if (pathname === '/v1/responses')
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
      })
    if (pathname === '/v1/messages') return Response.json({ content: [{ type: 'text', text }] })
    if (pathname.startsWith('/v1beta/models/'))
      return Response.json({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }],
      })
    if (pathname === '/v1/decisions') return Response.json({ answers: [] })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: text } }] })
  })
  for (const [slot, url, credential] of [
    ['primary', 'https://proxy.invalid/v1/responses', 'key-proxy'],
    ['deepseek', 'https://api.deepseek.com/chat/completions', 'key-deepseek'],
    ['gemini', 'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:streamGenerateContent?alt=sse', 'key-gemini'],
    ['chat', 'https://chat.invalid/v1/chat/completions', 'key-chat'],
    ['anthropic', 'https://api.anthropic.com/v1/messages', 'key-anthropic'],
    ['valen', 'https://valen.invalid/v1/decisions', 'key-valen'],
  ]) {
    const cfg = executionSettings({ ...desktop, modelSlot: slot }, config)
    assert.equal(cfg.brain, 'single')
    assert.equal(cfg.modelSlot, slot)
    const provider = selectModel(config, cfg.modelSlot)
    const run = nativePlanner(cfg.modelSlot, provider)
    const [result] = await run({ ...task, config: cfg, onStreamAction() {} }, image, signal)
    assert.equal(result.name, 'done')
    assert.equal(requests.length, 1)
    const sent = requests.pop()
    assert.equal(sent.url, url)
    assert.equal(
      sent.headers.get('authorization'),
      slot === 'anthropic' || slot === 'gemini' ? null : 'Bearer ' + credential,
    )
    assert.equal(sent.headers.get('x-api-key'), slot === 'anthropic' ? credential : null)
    assert.equal(sent.headers.get('x-goog-api-key'), slot === 'gemini' ? credential : null)
    if (slot !== 'gemini') assert.equal(sent.body.model, provider.model)
    assert.equal(sent.body.stream, slot !== 'valen' && slot !== 'gemini' ? true : undefined)
    assert.match(JSON.stringify(sent.body), /QUJDRA==/)
    assert.doesNotMatch(JSON.stringify(sent.body), /key-(proxy|deepseek|gemini|anthropic|chat|valen)/)
  }
})

test('Chat and Primary Responses use the dimensions of each submitted screenshot', async (t) => {
  const frames = new Map([
    [image, { width: 1146, height: 553 }],
    ['data:image/jpeg;base64,AAAA', { width: 1196, height: 658 }],
  ])
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const parsed = JSON.parse(request.body)
    if (String(url).endsWith('/v1/responses')) {
      assert.match(parsed.instructions, /1440 pixels wide and 900 pixels tall/)
      assert.equal(parsed.input[0].content[1].detail, 'high')
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ actions: [click] }) }] }],
      })
    }
    const { messages } = parsed
    const [, frame] = messages[1].content
    const { width, height } = frames.get(frame.image_url.url)
    assert.ok(messages[0].content.includes(`${width} pixels wide and ${height} pixels tall`))
    assert.match(messages[0].content, /Do not return raw pixel coordinates/)
    return Response.json({ choices: [{
      finish_reason: 'stop', message: { content: JSON.stringify({ actions: [click] }) },
    }] })
  })
  const chatPlanner = nativePlanner('chat', selectModel(config, 'chat'), (frame) => frames.get(frame))
  for (const frame of frames.keys()) {
    assert.deepEqual(await chatPlanner(task, frame, signal), [click])
  }
  const primaryPlanner = nativePlanner('primary', selectModel(config, 'primary'), () => ({ width: 1440, height: 900 }))
  assert.deepEqual(await primaryPlanner(task, image, signal), [click])
})

test('executionSettings supports cross-platform axTree and enables localAx by default on supported desktop platforms', () => {
  const darwin = { platform: 'darwin', env: {} }
  const win32 = { platform: 'win32', env: {} }
  const linux = { platform: 'linux', env: {} }
  const visionCfg = loadConfig('/missing', {
    OPENAI_API_KEY: 'key-openai',
    SKYDIVE_MODEL: 'gpt-6.1-terra',
    DEEPSEEK_API_KEY: 'key-ds',
    GEMINI_API_KEY: 'key-gem',
    ANTHROPIC_API_KEY: 'key-ant',
    CHAT_BASE_URL: 'http://127.0.0.1:8080/v1',
    CHAT_MODEL: 'local-vl',
  })

  const def = executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary' }, visionCfg, darwin)
  assert.equal(def.axTree, true)
  assert.equal(def.localAx, true)

  const optOut = executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', axTree: false }, visionCfg, darwin)
  assert.equal(optOut.axTree, false)
  assert.equal(optOut.localAx, true)

  for (const rt of [darwin, win32, linux]) {
    for (const modelSlot of ['primary', 'deepseek', 'gemini', 'anthropic', 'chat']) {
      const s = executionSettings(
        { desktop: true, mode: 'vision', modelSlot, axTree: true, localAx: false, askPolicy: 'smart' },
        visionCfg,
        rt,
      )
      assert.equal(s.axTree, true, `${rt.platform}/${modelSlot}`)
      assert.equal(s.localAx, false, `${rt.platform}/${modelSlot}`)
      assert.equal(s.speed, 'fast', modelSlot)
      assert.equal(s.askPolicy, 'smart', modelSlot)
    }
  }

  const guideAx = executionSettings(
    { desktop: true, mode: 'vision', modelSlot: 'primary', guide: true, axTree: true },
    visionCfg,
    darwin,
  )
  assert.equal(guideAx.axTree, true)
  assert.equal(guideAx.localAx, false)
  assert.equal(guideAx.guide, true)

  const textCfg = loadConfig('/missing', { BASE_URL: 'https://proxy.invalid', AUTH_TOKEN: 'tok', SKYDIVE_MODEL: 'deepseek-v4.1-flash' })
  for (const [label, opts, cfg, rt] of [
    ['env-disabled-darwin', { desktop: true, mode: 'vision', modelSlot: 'primary', axTree: true, localAx: true }, visionCfg, { platform: 'darwin', env: { SKYDIVE_AX_TREE: '0' } }],
    ['unsupported-os', { desktop: true, mode: 'vision', modelSlot: 'primary', axTree: true, localAx: true }, visionCfg, { platform: 'freebsd', env: {} }],
    ['canvas', { desktop: false, mode: 'vision', modelSlot: 'primary', axTree: true, localAx: true }, visionCfg, darwin],
    ['local', { desktop: true, mode: 'local', axTree: true }, visionCfg, darwin],
    ['valen', { desktop: true, mode: 'vision', modelSlot: 'valen', axTree: true }, visionCfg, darwin],
    ['textOnly-ocr', { desktop: true, mode: 'vision', modelSlot: 'primary', axTree: true }, textCfg, darwin],
  ]) {
    const out = executionSettings(opts, cfg, rt)
    assert.equal(out.axTree, false, label)
    if (['env-disabled-darwin', 'unsupported-os', 'canvas'].includes(label)) {
      assert.equal(out.localAx, false, label)
    }
  }
})

test('executionSettings defaults to Turbo 3-gear policy (turbo, always, guide) while enforcing guide/dryRun safety boundaries', () => {
  const visionCfg = loadConfig('/missing', { OPENAI_API_KEY: 'key-openai', SKYDIVE_MODEL: 'gpt-6.1-terra' })
  const fresh = executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary' }, visionCfg)
  assert.equal(fresh.askPolicy, 'turbo')
  assert.equal(fresh.autoOrdinary, true)
  assert.equal(fresh.turbo, true)

  const always = executionSettings(
    { desktop: true, mode: 'vision', modelSlot: 'primary', askPolicy: 'always', autoOrdinary: true, turbo: true },
    visionCfg,
  )
  assert.equal(always.askPolicy, 'always')
  assert.equal(always.turbo, false)
  assert.equal(always.autoOrdinary, false)

  const guide = executionSettings(
    { desktop: true, mode: 'vision', modelSlot: 'primary', askPolicy: 'turbo', guide: true },
    visionCfg,
  )
  assert.equal(guide.guide, true)
  assert.equal(guide.turbo, false)
  assert.equal(guide.autoOrdinary, false)

  const dry = executionSettings(
    { desktop: true, mode: 'vision', modelSlot: 'primary', askPolicy: 'turbo', dryRun: true },
    visionCfg,
  )
  assert.equal(dry.dryRun, true)
  assert.equal(dry.turbo, false)

  assert.equal(
    executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', autoOrdinary: 'off' }, visionCfg).askPolicy,
    'always',
  )
  assert.equal(
    executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', askPolicy: 'turbo' }, visionCfg).turbo,
    true,
  )
  assert.throws(
    () => executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', askPolicy: 'yolo' }, visionCfg),
    /未知的审批策略/,
  )
})

test('executionSettings enables reviseGoal only on live vision (disabled on guide, dryRun, or local)', () => {
  const visionCfg = loadConfig('/missing', { OPENAI_API_KEY: 'key-openai', SKYDIVE_MODEL: 'gpt-6.1-terra' })
  assert.equal(executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary' }, visionCfg).reviseGoal, true)
  assert.equal(executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', guide: true }, visionCfg).reviseGoal, false)
  assert.equal(executionSettings({ desktop: true, mode: 'vision', modelSlot: 'primary', dryRun: true }, visionCfg).reviseGoal, false)
  assert.equal(executionSettings({ desktop: true, mode: 'local' }, visionCfg).reviseGoal, false)
})
