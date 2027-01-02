import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { chromium } from 'playwright-core'
import { infer } from '../desktop/vision.mjs'
import { runArenaTask, viewport } from '../tools/visual/launcher.mjs'
import { visualPlanner } from '../tools/visual/plan.mjs'
import { responsesRequest, terraConfig, terraTransport } from '../tools/visual/responses.mjs'

const goals = [
  'Take S18 Street wash as soon as the shop door opens for the customer. The street should already be audible as they cross the threshold. Leave Shop room tone underneath.',
  'If NLVE trades above $28.90, I want 100 shares total from this move at $29.12 or less before the regular session closes. Leave no NLVE buys working once I have the 100.',
  'Eat 3 apples with your worm within 2 minutes.\nKeys: Left arrow, Up arrow, Right arrow, Down arrow',
  'Clear three lines.\nKeys: Space, Down arrow, 2',
  'Rename the folder to ' + randomUUID(),
]

function fetchCalls(code) {
  return code.match(/\bfetch\s*\([^,)]*/g) ?? []
}

test('the tools scan detects multi-line model calls', () => {
  assert.equal(fetchCalls("await fetch(\n  'https://api.openai.com/v1/responses', options)").length, 1)
})

test('desktop evaluations cannot host a planner or send model requests from tools', () => {
  const tools = new URL('../tools/', import.meta.url)
  const files = readdirSync(tools, { recursive: true }).map((name) => name.replaceAll('\\', '/'))
  assert.ok(files.includes('product-e2e/run.mjs'))
  assert.ok(!files.includes('desktop-qa'))
  for (const file of files) {
    if (file.startsWith('visual/') || !/\.(?:[cm]?[jt]s|py|sh|html)$/.test(file)) continue
    const code = readFileSync(new URL(file, tools), 'utf8')
    assert.doesNotMatch(code, /\b(?:planGemini|planChatVision|planDeepSeek|planCodex|planCli|planAnthropic|planValen|textPlan|nativePlanner|visualPlanner|runVisualTask|createLoopGuard|createTurnHistory|infer)\b/, file)
    assert.doesNotMatch(code, /(?:from\s*|import\s*\(|require\s*\()\s*['"][^'"]*(?:visual\/|scripts\/|desktop\/(?:vision|.*-vision|.*-planner|text-model)|openai|anthropic-ai|google\/genai)/, file)
    // The fixture accepts loopback requests. The three fetches below are UI assets,
    // a same-page synthetic form and contributor avatars, never model endpoints.
    const calls = fetchCalls(code)
    const expected = {
      'check-ui.mjs': ['fetch(origin + path'],
      'product-e2e/targets.mjs': ['fetch(location.pathname'],
      'contributors/profiles.mjs': ['fetch(`https://github.com/${login}.png?size=128`'],
    }
    assert.deepEqual(calls, expected[file] ?? [], file)
    assert.doesNotMatch(code, /\b(?:responses|completions|messages)\.create\s*\(|\b(?:requests|httpx|axios|https?)\.(?:post|request)\s*\(|\bnew (?:OpenAI|Anthropic)\b/, file)
    if (file !== 'x11-desktop.mjs') assert.doesNotMatch(code, /\bplanLocal\s*\(/, file)
  }
})

const image = 'data:image/jpeg;base64,AA=='
const done = { actions: [{ name: 'done', text: 'Checked' }] }
function output(value) {
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }] })
}

async function desktop(goal) {
  let body
  await infer({ token: 'fixture', model: terraConfig.chatModel, effort: 'none' },
    { goal, config: { desktop: true }, rounds: 1, history: [], memory: [], screenshotSize: viewport },
    image, AbortSignal.timeout(5000), async (_url, init) => {
      body = JSON.parse(init.body)
      return output(done)
    })
  const text = body.input.at(-1).content[0]
  const context = JSON.parse(text.text)
  assert.equal(context.currentRequest, goal)
  text.text = JSON.stringify({ ...context, currentRequest: '<goal>' })
  return body
}

async function browser(goal) {
  let body
  const plan = visualPlanner({
    config: terraConfig, slot: 'chat',
    async send(_url, init) {
      body = responsesRequest(JSON.parse(init.body), 'same-cache-key')
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(done) } }] })
    },
  })
  await plan({ context: { goal, turn: 1, elapsedMs: 0 }, image, size: viewport, signal: AbortSignal.timeout(5000) })
  assert.ok(body.instructions.endsWith(goal))
  body.instructions = body.instructions.slice(0, -goal.length) + '<goal>'
  return body
}

for (const build of [desktop, browser]) {
  test(build.name + ' preserves instructions, action format and model options byte for byte across goals', async () => {
    const requests = await Promise.all(goals.map(build))
    const first = requests[0]
    assert.match(first.instructions, /actions/)
    assert.deepEqual(first.text.format, { type: 'json_object' })
    assert.equal(first.model, 'gpt-6.1-terra')
    assert.equal(first.reasoning.effort, 'none')
    for (const request of requests.slice(1)) assert.equal(JSON.stringify(request), JSON.stringify(first))
  })
}

test('arena planning, history and verification send pixels without control, readback or key data', async (t) => {
  const chrome = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => chrome.close())
  const page = await chrome.newPage({ viewport })
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<button>Visible sentinel</button>' }))
  await page.goto('https://arena.realtimeagents.org/run/0123456789abcdef')
  const session = t.mock.method(page.context(), 'newCDPSession')
  for (const goal of goals) {
    const requests = []
    const send = terraTransport('http://127.0.0.1:1234/SKYDIVE_OPENAI_PROXY', 'fixture', {
      async send(_url, { body }) {
        requests.push(JSON.parse(body))
        return output([{ actions: [{ name: 'click', x: 15, y: 12 }] }, done, { complete: true }][requests.length - 1])
      },
    })
    const result = await runArenaTask({ page, goal, send, signal: AbortSignal.timeout(15000) })
    assert.equal(result.phase, 'done', result.reason)
    assert.equal(requests.length, 3)
    assert.ok(requests[0].instructions.endsWith(goal))
    assert.ok(requests[1].input.some(({ role }) => role === 'assistant'))
    assert.equal(JSON.parse(requests[2].input[0].content[0].text).goal, goal)
    for (const body of requests) {
      assert.ok(body.input.at(-1).content.some(({ type }) => type === 'input_image'))
      // The frozen rules mention inputConstraints generically. No constraint data may be attached.
      assert.doesNotMatch(body.instructions, /Input constraints:/)
      assert.doesNotMatch(JSON.stringify(body).replaceAll('\\"', '"'),
        /"(?:uiControls|uiControlsDelta|visibleText|lastActionReadback|inputConstraints|allowedKeys)"\s*:|Visible sentinel/)
    }
  }
  assert.equal(session.mock.callCount(), 0)
})
