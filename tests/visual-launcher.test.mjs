import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { gameControls, geminiTransport, launcherConfig } from '../tools/visual/launcher.mjs'
import { visualPlanner } from '../tools/visual/plan.mjs'
import { runVisualTask } from '../tools/visual/runner.mjs'

const arena = 'https://arena.realtimeagents.org'
const run = arena + '/run/0123456789abcdef'
const original = 'https://arena.3-139-227-116.sslip.io/arena/run/0123456789abcdef'

test('the launcher collects both planning and verification through its Gemini proxy', async (t) => {
  const toml = launcherConfig('profile with spaces')
  assert.match(toml, /"\{prompt_file\}"/)
  assert.match(
    toml,
    /trajectory = true\s+\[usage_proxy\]\s+SKYDIVE_GEMINI_PROXY = "https:\/\/generativelanguage\.googleapis\.com"/,
  )
  assert.doesNotMatch(toml, /usage_file|GEMINI_API_KEY/)
  for (const proxy of [undefined, 'https://example.com/SKYDIVE_GEMINI_PROXY', 'http://127.0.0.1:80'])
    assert.throws(() => geminiTransport(proxy), /usage_proxy/)

  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ path: req.url, key: req.headers['x-goog-api-key'], body: JSON.parse(body) })
    const text = JSON.stringify(requests.length === 1 ? { actions: [{ name: 'done' }] } : { complete: true })
    res.end(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const plan = visualPlanner({
    config: { geminiKey: 'fixture-key' },
    slot: 'gemini',
    send: geminiTransport(`http://127.0.0.1:${server.address().port}/SKYDIVE_GEMINI_PROXY`),
  })
  const goal = 'Read the visible text.\nKeep the view unchanged.'
  const input = { context: { goal }, image: 'data:image/jpeg;base64,AA==', signal: AbortSignal.timeout(5000) }
  assert.equal((await plan(input)).steps[0].name, 'done')
  assert.equal((await plan({ ...input, checking: true })).complete, true)
  assert.equal(requests.length, 2)
  for (const { path, key, body } of requests) {
    assert.equal(path, '/SKYDIVE_GEMINI_PROXY/v1beta/models/gemini-helium:generateContent')
    assert.equal(key, 'fixture-key')
    assert.doesNotMatch(JSON.stringify(body), /fixture-key/)
    assert.ok(body.contents.at(-1).parts.at(-1).inlineData)
  }
  assert.ok(requests[0].body.systemInstruction.parts[0].text.endsWith(goal))
  assert.equal(JSON.parse(requests[1].body.contents[0].parts[0].text).goal, goal)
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
