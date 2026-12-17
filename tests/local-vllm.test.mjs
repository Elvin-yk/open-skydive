import test from 'node:test'
import assert from 'node:assert/strict'
import { defaultVisionSlot, loadConfig, modelMenu, selectModel } from '../desktop/config.mjs'
import { planDeepSeek } from '../desktop/deepseek-vision.mjs'
import { planChatVision } from '../desktop/chat-vision.mjs'
import { isDeepSeekTextModel } from '../desktop/text-model.mjs'
import { runDoctor } from '../desktop/doctor.mjs'
import { openX11 } from '../desktop/x11.mjs'

const IMAGE = 'data:image/jpeg;base64,AAAA'
const TASK = { config: { speed: 'fast' }, goal: 'Click Save', history: [], memory: [], rounds: 1 }

test('DEEPSEEK_BASE_URL allows keyless loopback/private vLLM and selects deepseek as default vision slot', () => {
  const local = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:8000/v1',
    DEEPSEEK_MODEL: 'DeepSeek-V4.1-Flash-1214',
    VALEN_DISABLED: '1',
  })
  assert.equal(defaultVisionSlot(local), 'deepseek')
  const selected = selectModel(local, 'deepseek')
  assert.equal(selected.model, 'DeepSeek-V4.1-Flash-1214')
  assert.equal(selected.deepseekKey, '')
  assert.equal(selected.deepseekUrl.href, 'http://127.0.0.1:8000/v1/chat/completions')
  assert.equal(selected.textOnly, false)
  const menu = modelMenu(local)
  assert.equal(menu.deepseek.model, 'DeepSeek-V4.1-Flash-1214')
  assert.equal(menu.deepseek.endpoint, 'http://127.0.0.1:8000')
  assert.equal(menu.deepseek.local, true)

  const vpc = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: 'http://172.16.0.27:18000/v1',
    DEEPSEEK_MODEL: 'DeepSeek-V4.1-Flash-1214',
  })
  assert.equal(defaultVisionSlot(vpc), 'deepseek')
  assert.equal(selectModel(vpc, 'deepseek').deepseekUrl.href, 'http://172.16.0.27:18000/v1/chat/completions')
  assert.equal(modelMenu(vpc).deepseek.local, false)

  // Public custom DeepSeek URL still requires DEEPSEEK_API_KEY.
  const remoteNoKey = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    DEEPSEEK_MODEL: 'deepseek-v4.1-flash-1214',
  })
  assert.equal(defaultVisionSlot(remoteNoKey), null)
  assert.throws(() => selectModel(remoteNoKey, 'deepseek'), /未配置/)

  const remoteWithKey = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    DEEPSEEK_MODEL: 'deepseek-v4.1-flash-1214',
    DEEPSEEK_API_KEY: 'sk-dashscope',
  })
  assert.equal(defaultVisionSlot(remoteWithKey), 'deepseek')
  assert.equal(
    selectModel(remoteWithKey, 'deepseek').deepseekUrl.href,
    'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  )
})

test('planDeepSeek sends chat_template_kwargs.thinking=false and streams vLLM SSE chunks cleanly', async () => {
  const provider = selectModel(
    loadConfig('/missing', {
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:8000/v1',
      DEEPSEEK_MODEL: 'DeepSeek-V4.1-Flash-1214',
    }),
    'deepseek',
  )
  let seen
  const streamed = []
  const chunks = [
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"{\\"actions\\":[{\\"name\\":\\"click\\",\\"x\\":500,\\"y\\":600}"},"finish_reason":null}]}\n\n',
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"]}"},"finish_reason":"stop"}]}\n\n',
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":210,"completion_tokens":14,"total_tokens":224}}\n\n',
    'data: [DONE]\n\n',
  ]
  const actions = await planDeepSeek(
    provider,
    { ...TASK, onStreamAction: (candidate, index) => streamed.push({ candidate, index }) },
    IMAGE,
    new AbortController().signal,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const c of chunks) controller.enqueue(Buffer.from(c))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
      )
    },
  )
  assert.equal(seen.url, 'http://127.0.0.1:8000/v1/chat/completions')
  assert.equal(seen.headers.Authorization, undefined)
  assert.equal(seen.body.model, 'DeepSeek-V4.1-Flash-1214')
  assert.equal(seen.body.stream, true)
  assert.deepEqual(seen.body.thinking, { type: 'disabled' })
  assert.deepEqual(seen.body.chat_template_kwargs, { thinking: false })
  assert.deepEqual(streamed, [{ candidate: { name: 'click', x: 500, y: 600 }, index: 0 }])
  assert.deepEqual(actions, [{ name: 'click', x: 500, y: 600 }])
})

test('planDeepSeek omits chat_template_kwargs on public endpoints and enforces API key', async () => {
  let seen
  await planDeepSeek(
    {
      deepseekUrl: new URL('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'),
      deepseekKey: 'sk-test',
      model: 'deepseek-v4.1-flash-1214',
    },
    TASK,
    IMAGE,
    new AbortController().signal,
    async (url, init) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) }
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"done","text":"ok"}]}' } }],
      })
    },
  )
  assert.equal(seen.url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(seen.headers.Authorization, 'Bearer sk-test')
  assert.equal(seen.body.chat_template_kwargs, undefined)
  await assert.rejects(
    planDeepSeek(
      { deepseekUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions', model: 'deepseek-v4.1-flash-1214' },
      TASK,
      IMAGE,
      new AbortController().signal,
      async () => {
        throw Error('should not send')
      },
    ),
    /密钥/,
  )
})

test('isDeepSeekTextModel matches mixed-case DeepSeek-V4.1-Flash-1214 and chat-vision disables thinking on local vLLM', async () => {
  assert.equal(isDeepSeekTextModel('DeepSeek-V4.1-Flash-1214'), true)
  assert.equal(isDeepSeekTextModel('deepseek-v4.1-flash-1214'), true)
  assert.equal(isDeepSeekTextModel('deepseek-v4.1-flash'), true)
  assert.equal(isDeepSeekTextModel('qwen2.5vl'), false)

  let seen
  const actions = await planChatVision(
    { chatUrl: 'http://127.0.0.1:8000/v1/chat/completions', model: 'DeepSeek-V4.1-Flash-1214', chatKey: '' },
    { goal: 'Click Save', config: { desktop: true }, history: [], memory: [], rounds: 1 },
    IMAGE,
    new AbortController().signal,
    async (_url, init) => {
      seen = JSON.parse(init.body)
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"click","x":410,"y":520}]}' } }],
      })
    },
  )
  assert.deepEqual(seen.thinking, { type: 'disabled' })
  assert.deepEqual(seen.chat_template_kwargs, { thinking: false })
  assert.deepEqual(actions, [{ name: 'click', x: 410, y: 520 }])
})

test('runDoctor reports local keyless DeepSeek Vision and openX11 exposes composited()', async () => {
  const cfg = loadConfig('/missing', {
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:8000/v1',
    DEEPSEEK_MODEL: 'DeepSeek-V4.1-Flash-1214',
    VALEN_DISABLED: '1',
  })
  const report = await runDoctor({
    platform: 'linux',
    nodeVersion: '24.24.0',
    env: { DISPLAY: ':99' },
    config: cfg,
    exec: async () => {
      throw Error('no tesseract')
    },
    checkVoice: () => false,
  })
  const models = report.checks.find((c) => c.id === 'models')
  assert.equal(models.status, 'ok')
  assert.match(models.detail, /DeepSeek Vision \(DeepSeek-V4\.1-Flash-1214 @ http:\/\/127\.0\.0\.1:8000\)/)

  const driver = openX11(
    { clipboard: {} },
    { scaleFactor: 1 },
    {
      close() {},
      flush() {},
      composited: () => false,
      scanCode: () => 0,
      foreground: () => 0,
      activate() {},
      pointer: () => ({ x: 0, y: 0, buttons: 0 }),
      keymap: () => Buffer.alloc(32),
      move() {},
      button() {},
      key() {},
    },
  )
  assert.equal(driver.composited(), false)
  driver.close()
})
