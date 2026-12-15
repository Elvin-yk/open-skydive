import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_IMAGE_WINDOW,
  chatThinkingOptions,
  extractChatContent,
  isDeepSeekFlash,
  loadConfig,
  modelMenu,
  selectModel,
} from '../desktop/config.mjs'
import { textPlan } from '../desktop/text-model.mjs'
import { boundFrames, infer, inferChat } from '../desktop/vision.mjs'
import { Activity } from '../src/activity.mjs'
import { needsReview } from '../src/actions.mjs'
import { Session, defaults } from '../src/session.mjs'

const dashBase = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
const sampleLabels = [{ text: 'Save note', x: 259, y: 658, width: 99, height: 23 }]
const baseTask = { goal: 'Click Save note', config: defaults, history: [], memory: [], rounds: 1 }

test('DashScope URL normalization and deepseek-v4.1-flash-1214 model matching', () => {
  assert.equal(isDeepSeekFlash('deepseek-v4.1-flash'), true)
  assert.equal(isDeepSeekFlash('deepseek-v4.1-flash-1214'), true)
  assert.equal(isDeepSeekFlash('deepseek-v4.1-flash-1017'), true)
  assert.equal(isDeepSeekFlash('gpt-6-luna'), false)

  for (const url of [
    dashBase,
    dashBase + '/',
    'https://dashscope.aliyuncs.com/compatible-mode',
  ]) {
    const cfg = loadConfig('/missing', {
      BASE_URL: url,
      AUTH_TOKEN: 'ds-secret',
      SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    })
    assert.equal(
      cfg.chatCompletions.href,
      'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    )
    assert.equal(cfg.model, 'deepseek-v4.1-flash-1214')
    assert.equal(cfg.textOnly, true)
    assert.equal(cfg.visionApi, 'chat')
    assert.equal(cfg.maxFrames, 1)
  }

  // Same model can expose OCR (primary) and native Vision (alternate) explicitly without silent fallback.
  const dual = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-secret',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_ALTERNATE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_ALTERNATE_MODE: 'vision',
  })
  assert.equal(selectModel(dual, 'primary').textOnly, true)
  assert.equal(selectModel(dual, 'alternate').textOnly, false)
  assert.equal(selectModel(dual, 'alternate').visionApi, 'chat')
  assert.deepEqual(modelMenu(dual), {
    model: 'deepseek-v4.1-flash-1214',
    textOnly: true,
    vision: true,
    endpoint: 'https://dashscope.aliyuncs.com',
    alternate: { model: 'deepseek-v4.1-flash-1214', textOnly: false },
  })
})

test('DashScope thinking=disabled vs reasoning_effort=low A/B payloads on OCR text route', async () => {
  // 1) Default / disabled thinking: sends thinking: { type: 'disabled' } and does NOT send reasoning_effort: 'none'
  const disabledCfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_THINKING: 'disabled',
  })
  assert.deepEqual(chatThinkingOptions(disabledCfg), {
    thinkingEnabled: false,
    extra: { thinking: { type: 'disabled' } },
  })
  let sentBody
  let sentUrl
  const disabledActions = await textPlan(
    disabledCfg,
    baseTask,
    sampleLabels,
    new AbortController().signal,
    async (url, options) => {
      sentUrl = url.href
      sentBody = JSON.parse(options.body)
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"click","target":"t0"}]}' } }],
      })
    },
  )
  assert.equal(sentUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(sentBody.model, 'deepseek-v4.1-flash-1214')
  assert.deepEqual(sentBody.thinking, { type: 'disabled' })
  assert.equal('reasoning_effort' in sentBody, false)
  assert.equal(sentBody.temperature, 0)
  assert.equal(sentBody.max_tokens, 1400)
  assert.deepEqual(sentBody.response_format, { type: 'json_object' })
  assert.equal(disabledActions[0].x, 259)

  // 2) Low reasoning effort: sends reasoning_effort: 'low', omits thinking.disabled and temperature, raises max_tokens
  const lowCfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_EFFORT: 'low',
  })
  assert.deepEqual(chatThinkingOptions(lowCfg), {
    thinkingEnabled: true,
    extra: { reasoning_effort: 'low' },
  })
  let lowBody
  await textPlan(
    lowCfg,
    baseTask,
    sampleLabels,
    new AbortController().signal,
    async (_url, options) => {
      lowBody = JSON.parse(options.body)
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              reasoning_content: 'Locate Save note at t0.',
              content: '{"actions":[{"name":"click","target":"t0"}]}',
            },
          },
        ],
      })
    },
  )
  assert.equal(lowBody.reasoning_effort, 'low')
  assert.equal('thinking' in lowBody, false)
  assert.equal('temperature' in lowBody, false)
  assert.equal(lowBody.max_tokens, 2400)
})

test('reasoning_content handling, <think> stripping, reasoning_tokens accounting, and truncation retry', async () => {
  assert.equal(
    extractChatContent({ content: '<think>step 1</think>{"actions":[{"name":"done","text":"OK"}]}' }),
    '{"actions":[{"name":"done","text":"OK"}]}',
  )
  assert.throws(
    () => extractChatContent({ reasoning_content: 'only thought, no answer', content: '   ' }),
    /思考内容/,
  )

  const cfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_THINKING: 'enabled',
    SKYDIVE_EFFORT: 'low',
  })
  const activity = new Activity()
  const maxTokensSeen = []
  const actions = await textPlan(
    cfg,
    { ...baseTask, activity },
    sampleLabels,
    new AbortController().signal,
    async (_url, options) => {
      const body = JSON.parse(options.body)
      maxTokensSeen.push(body.max_tokens)
      if (maxTokensSeen.length === 1) {
        return Response.json({
          usage: {
            prompt_tokens: 100,
            completion_tokens: 2400,
            completion_tokens_details: { reasoning_tokens: 2400 },
          },
          choices: [{ finish_reason: 'length', message: { reasoning_content: 'long thought...', content: '' } }],
        })
      }
      return Response.json({
        usage: {
          prompt_tokens: 100,
          completion_tokens: 60,
          completion_tokens_details: { reasoning_tokens: 40 },
        },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              reasoning_content: 'concise thought',
              content: '{"actions":[{"name":"click","target":"t0"}]}',
            },
          },
        ],
      })
    },
  )
  assert.deepEqual(maxTokensSeen, [2400, 4800])
  assert.equal(actions[0].x, 259)
  assert.deepEqual(activity.report().tokens, {
    input: 200,
    output: 2460,
    reasoning: 2440,
    total: 2660,
  })
})

test('DashScope native vision mode sends image_url over /chat/completions and protects error body', async () => {
  const cfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-vision-secret',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_DEEPSEEK_MODE: 'vision',
    SKYDIVE_EFFORT: 'low',
  })
  assert.equal(cfg.textOnly, false)
  assert.equal(cfg.visionApi, 'chat')

  let seenUrl
  let seenBody
  const actions = await infer(
    cfg,
    baseTask,
    'data:image/jpeg;base64,FRAME1',
    new AbortController().signal,
    async (url, options) => {
      seenUrl = url.href
      seenBody = JSON.parse(options.body)
      return Response.json({
        usage: { prompt_tokens: 500, completion_tokens: 30 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              reasoning_content: 'Button is at 260,660',
              content: '{"actions":[{"name":"click","x":260,"y":660}]}',
            },
          },
        ],
      })
    },
  )
  assert.equal(seenUrl, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(seenBody.model, 'deepseek-v4.1-flash-1214')
  assert.equal(seenBody.reasoning_effort, 'low')
  assert.deepEqual(seenBody.messages[1].content[0], {
    type: 'image_url',
    image_url: { url: 'data:image/jpeg;base64,FRAME1' },
  })
  assert.equal(seenBody.messages[1].content[1].type, 'text')
  assert.deepEqual(actions, [{ name: 'click', x: 260, y: 660 }])

  // Error bodies must never leak secrets.
  await assert.rejects(
    inferChat(
      cfg,
      baseTask,
      'data:image/jpeg;base64,FRAME1',
      new AbortController().signal,
      async () => new Response('ds-vision-secret invalid', { status: 401 }),
    ),
    (e) => e.message.includes('401') && !e.message.includes('ds-vision-secret'),
  )
})

test('bounded frame window hard-caps at 250 images and deduplicates consecutive identical frames', async () => {
  assert.equal(MAX_IMAGE_WINDOW, 250)

  // Consecutive identical frames collapse without losing later unique frames.
  assert.deepEqual(boundFrames(['a', 'a', 'b', 'b', 'b', 'c'], 4), ['a', 'b', 'c'])

  // 320 unique frames with SKYDIVE_MAX_FRAMES=999 must strictly clamp to newest 250.
  const cfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_DEEPSEEK_MODE: 'vision',
    SKYDIVE_MAX_FRAMES: '999',
  })
  assert.equal(cfg.maxFrames, 250)

  const frames320 = Array.from({ length: 320 }, (_, i) => `data:image/jpeg;base64,F${i}`)
  let imageParts = []
  let systemPrompt = ''
  await infer(
    cfg,
    baseTask,
    frames320,
    new AbortController().signal,
    async (_url, options) => {
      const body = JSON.parse(options.body)
      systemPrompt = body.messages[0].content
      imageParts = body.messages[1].content.filter((c) => c.type === 'image_url')
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"done","text":"OK"}]}' } }],
      })
    },
  )
  assert.equal(imageParts.length, 250)
  assert.equal(imageParts[0].image_url.url, 'data:image/jpeg;base64,F70')
  assert.equal(imageParts[249].image_url.url, 'data:image/jpeg;base64,F319')
  assert.match(systemPrompt, /Multiple chronological screenshots/)

  // Small window (e.g. 4 frames) retains strictly the latest 4.
  const smallCfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_DEEPSEEK_MODE: 'vision',
    SKYDIVE_MAX_FRAMES: '4',
    SKYDIVE_JSON_FORMAT: '0',
  })
  assert.equal(smallCfg.maxFrames, 4)
  assert.equal(smallCfg.jsonFormat, false)
  let smallBody
  await infer(
    smallCfg,
    baseTask,
    frames320.slice(0, 10),
    new AbortController().signal,
    async (_url, options) => {
      smallBody = JSON.parse(options.body)
      return Response.json({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"done","text":"OK"}]}' } }],
      })
    },
  )
  const smallImages = smallBody.messages[1].content.filter((c) => c.type === 'image_url')
  assert.equal(smallImages.length, 4)
  assert.equal(smallImages[0].image_url.url, 'data:image/jpeg;base64,F6')
  assert.equal(smallImages[3].image_url.url, 'data:image/jpeg;base64,F9')
  assert.equal('response_format' in smallBody, false)
})

test('closed-loop vision-chat session re-observes after action and resets frame window on takeover', async () => {
  const cfg = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_DEEPSEEK_MODE: 'vision',
    SKYDIVE_MAX_FRAMES: '3',
    SKYDIVE_EFFORT: 'low',
  })
  let round = 0
  let frames = []
  const performed = []
  const seenCounts = []
  const session = new Session(
    {
      async plan(task, signal) {
        round++
        frames = boundFrames([...frames, `data:image/jpeg;base64,STATE_${round}`], cfg.maxFrames)
        return infer(cfg, task, frames, signal, async (_url, options) => {
          const body = JSON.parse(options.body)
          seenCounts.push(body.messages[1].content.filter((c) => c.type === 'image_url').length)
          if (round === 1) {
            return Response.json({
              usage: { prompt_tokens: 400, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 15 } },
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    reasoning_content: 'First click button',
                    content: '{"actions":[{"name":"click","x":260,"y":658}]}',
                  },
                },
              ],
            })
          }
          return Response.json({
            usage: { prompt_tokens: 480, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 8 } },
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  reasoning_content: 'Verified updated frame',
                  content: '{"actions":[{"name":"done","text":"Verified saved"}]}',
                },
              },
            ],
          })
        })
      },
      async perform(a) {
        performed.push(a)
      },
    },
    () => {},
  )
  session.config = { ...defaults, mode: 'vision' }
  await session.submit('Save and verify')
  assert.equal(session.state.phase, 'done')
  assert.equal(session.state.text, 'Verified saved')
  assert.deepEqual(performed, [{ name: 'click', x: 260, y: 658 }])
  assert.deepEqual(seenCounts, [1, 2])
  assert.deepEqual(session.state.report.tokens, { input: 880, output: 50, reasoning: 23, total: 930 })
})

test('SKYDIVE_AUTONOMOUS only activates on a private Xvfb display and still obeys physical takeover', async () => {
  const safe = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
  })
  assert.equal(safe.autoApprove, false)
  assert.equal(needsReview({ name: 'type', text: '天空42' }, { desktop: true, fastClicks: true, autoApprove: safe.autoApprove }), true)

  // Must stay disabled on a real desktop (missing or mismatched SKYDIVE_PRIVATE_XVFB).
  for (const env of [
    { SKYDIVE_AUTONOMOUS: '1' },
    { SKYDIVE_AUTONOMOUS: '1', DISPLAY: ':0' },
    { SKYDIVE_AUTONOMOUS: '1', DISPLAY: ':0', SKYDIVE_PRIVATE_XVFB: ':99' },
  ]) {
    const blocked = loadConfig('/missing', {
      BASE_URL: dashBase,
      AUTH_TOKEN: 'ds-key',
      SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
      ...env,
    })
    assert.equal(blocked.autoApprove, false)
  }

  const auto = loadConfig('/missing', {
    BASE_URL: dashBase,
    AUTH_TOKEN: 'ds-key',
    SKYDIVE_MODEL: 'deepseek-v4.1-flash-1214',
    SKYDIVE_AUTONOMOUS: '1',
    DISPLAY: ':99',
    SKYDIVE_PRIVATE_XVFB: ':99',
  })
  assert.equal(auto.autoApprove, true)
  assert.equal(needsReview({ name: 'type', text: '天空42' }, { desktop: true, autoApprove: true }), false)
  assert.equal(needsReview({ name: 'click', x: 500, y: 500 }, { desktop: true, autoApprove: true }), false)

  // Even in autonomous mode, takeOver() cancels queued actions with zero residue.
  const executed = []
  const session = new Session(
    {
      async perform(a) {
        executed.push(a)
      },
    },
    () => {},
  )
  session.config = { ...defaults, desktop: true, autoApprove: true }
  const run = session.submit('wait 2000; click 500,500; type 天空42')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(session.state.phase, 'running')
  session.takeOver('physical mouse moved')
  await run
  assert.equal(session.state.phase, 'paused')
  assert.deepEqual(executed, [])
})
