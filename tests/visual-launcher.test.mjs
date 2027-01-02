import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { gameControls, launcherConfig } from '../tools/visual/launcher.mjs'
import { terraConfig, terraTransport } from '../tools/visual/responses.mjs'
import { visualPlanner } from '../tools/visual/plan.mjs'
import { runVisualTask } from '../tools/visual/runner.mjs'

const arena = 'https://arena.realtimeagents.org'
const run = arena + '/run/0123456789abcdef'
const original = 'https://arena.3-139-227-116.sslip.io/arena/run/0123456789abcdef'

test('the launcher routes Terra planning and verification through its Responses usage proxy', async (t) => {
  const toml = launcherConfig('profile with spaces')
  assert.match(toml, /"\{prompt_file\}"/)
  assert.ok(toml.includes('trajectory = true'))
  assert.ok(toml.includes('[usage_proxy]\nSKYDIVE_OPENAI_PROXY = "https://api.openai.com/v1"'))
  assert.doesNotMatch(toml, /usage_file|OPENAI_API_KEY/)
  for (const proxy of [undefined, 'https://example.com/SKYDIVE_OPENAI_PROXY', 'http://127.0.0.1:80']) {
    assert.throws(() => terraTransport(proxy, 'fixture-key'), /usage_proxy/)
  }
  assert.throws(() => terraTransport('http://127.0.0.1:80/SKYDIVE_OPENAI_PROXY'), /OPENAI_API_KEY/)

  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, key: req.headers.authorization, body: JSON.parse(body) })
    const text = JSON.stringify(requests.length === 1 ? { actions: [{ name: 'done' }] } : { complete: true })
    res.end(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text }] }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const plan = visualPlanner({
    config: terraConfig,
    slot: 'chat',
    send: terraTransport(`http://127.0.0.1:${server.address().port}/SKYDIVE_OPENAI_PROXY`, 'fixture-key'),
  })
  const goal = 'Read the visible text.\nKeep the view unchanged.'
  const input = { context: { goal }, image: 'data:image/jpeg;base64,AA==', size: { width: 800, height: 600 },
    signal: AbortSignal.timeout(5000) }
  assert.equal((await plan(input)).steps[0].name, 'done')
  assert.equal((await plan({ ...input, checking: true })).complete, true)
  assert.equal(requests.length, 2)
  for (const { path, key, body } of requests) {
    assert.equal(path, '/SKYDIVE_OPENAI_PROXY/responses')
    assert.equal(key, 'Bearer fixture-key')
    assert.doesNotMatch(JSON.stringify(body), /fixture-key/)
    assert.equal(body.model, 'gpt-6.1-terra')
    assert.deepEqual(body.reasoning, { effort: 'none' })
    assert.equal(body.input.at(-1).content.at(-1).type, 'input_image')
    assert.equal(body.prompt_cache_key, requests[0].body.prompt_cache_key)
  }
  assert.ok(requests[0].body.instructions.endsWith(goal))
  assert.equal(JSON.parse(requests[1].body.input[0].content[0].text).goal, goal)
})

test('only an explicit arena session accepts the official run page', async () => {
  const attempt = (url, arena) => runVisualTask({ page: { url: () => url }, arena })
  await assert.rejects(attempt(run), /local simulator/)
  await assert.rejects(attempt(original), /local simulator/)
  for (const url of [
    'http://127.0.0.1/',
    run.replace('https:', 'http:'),
    run.replace('.org/', '.org.example.com/'),
    run.replace('/run/', '/results/'),
    run + '/extra',
    run + '?moved',
    original.replace('/arena/run/', '/run/'),
    original.replace('116.', '117.'),
  ])
    await assert.rejects(attempt(url, true), /Realtime-Bench run tab/)
})

test('launcher uses the game keys from the official prompt only', () => {
  assert.equal(gameControls('Read a web page'), undefined)
  assert.deepEqual(
    gameControls('How to play\nKeys: Left arrow, Up arrow, Space, 2\n\nHow to work: ...'),
    new Set(['ArrowLeft', 'ArrowUp', 'Space', '2']),
  )
})

test('repeating an unverified completion on the same screen cannot turn it into success', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<body>Empty</body>' }))
  await page.goto(run)
  let audits = 0
  const result = await runVisualTask({
    page,
    arena: true,
    goal: 'Show the document.',
    config: { geminiKey: 'fixture' },
    slot: 'gemini',
    signal: AbortSignal.timeout(10000),
    async send(url, init) {
      const context = JSON.parse(JSON.parse(init.body).contents.at(-1).parts[0].text)
      if (context.goal) audits++
      const text = JSON.stringify(context.goal ? { complete: false } : { actions: [{ name: 'done' }] })
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] })
    },
  })
  assert.equal(audits, 1)
  assert.equal(result.inputs, 0)
  assert.equal(result.phase, 'error')
  assert.equal(result.reason, 'Completion remains unverified')
})

test('arena permits the task frame to load but stops on a change to the parent', async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<body>Ready</body>' }))
    await page.goto(original + '#private')
    let calls = 0
    const result = await runVisualTask({
      page,
      arena: true,
      goal: 'Exercise test controls',
      config: { geminiKey: 'fixture' },
      slot: 'gemini',
      signal: AbortSignal.timeout(10000),
      async send(url, init) {
        assert.ok(!init.body.includes('#private'))
        if (++calls === 1) {
          await page.evaluate(
            () =>
              new Promise((resolve) => {
                const frame = document.createElement('iframe')
                frame.onload = () => resolve()
                frame.src = '/sim'
                document.body.append(frame)
              }),
          )
        } else await page.goto(arena + '/results/0123456789abcdef')
        const text = JSON.stringify({ actions: [{ name: 'click', x: 500, y: 500 }] })
        return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] })
      },
    })
    assert.equal(calls, 2)
    assert.equal(result.inputs, 1)
    assert.equal(result.reason, 'Simulation scope changed')
  } finally {
    await browser.close()
  }
})

test('blind completion receives observed transitions in order and rejects a missing intermediate state', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const sharp = (await import('sharp')).default
  for (const showIntermediate of [true, false]) {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.route('**/*', (route) => route.fulfill({
      contentType: 'text/html',
      body: `<body style="background:#2020dd">
        <button style="position:absolute;left:50px;top:50px;width:100px;height:45px"
                onclick="document.body.style.background='${showIntermediate ? '#dd2020' : '#2020dd'}'">First</button>
        <button style="position:absolute;left:230px;top:50px;width:100px;height:45px"
                onclick="document.body.style.background='#20dd20'">Second</button></body>`,
    }))
    await page.goto(run)
    let calls = 0, audited = false
    const result = await runVisualTask({
      page,
      arena: true,
      goal: 'First show a red view, then finish on a green view.',
      config: terraConfig,
      slot: 'chat',
      signal: AbortSignal.timeout(10000),
      async send(_url, init) {
        const messages = JSON.parse(init.body).messages
        if (messages[0].content.includes('blind visual auditor')) {
          audited = true
          const parts = messages.at(-1).content
          const screenshots = parts.filter(({ type }) => type === 'image_url')
          const colors = await Promise.all(screenshots.map(async ({ image_url }) => {
            const [r, g, b] = await sharp(Buffer.from(image_url.url.split(',')[1], 'base64'))
              .extract({ left: 500, top: 300, width: 1, height: 1 }).raw().toBuffer()
            return ['red', 'green', 'blue'][[r, g, b].indexOf(Math.max(r, g, b))]
          }))
          assert.deepEqual(colors, showIntermediate ? ['blue', 'red', 'green'] : ['blue', 'green'])
          assert.ok(!JSON.stringify(messages[0]).includes('claimed success'))
          const complete = colors.join(',') === 'blue,red,green'
          return chatResult(complete ? { complete } : { complete, missing: 'Red view was never shown' })
        }
        calls++
        if (calls === 1) return chatResult({ actions: [{ name: 'click', x: 100, y: 70 }] })
        if (calls === 2) return chatResult({ actions: [{ name: 'click', x: 280, y: 70 }] })
        if (calls === 3) return chatResult({ actions: [{ name: 'done', text: 'claimed success' }] })
        return chatResult({ actions: [{ name: 'blocked', text: 'Intermediate state unverified' }] })
      },
    })
    assert.ok(audited)
    assert.equal(result.phase, showIntermediate ? 'done' : 'blocked')
    await page.close()
  }
})

function chatResult(value) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] })
}
