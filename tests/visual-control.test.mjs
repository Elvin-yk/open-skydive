import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { decodePlan, extractCachedTokens, extractJsonObject, InvalidPlan, visualPlanner } from '../tools/visual/plan.mjs'
import { batchBoundary, buildRoiComparison, changed, createFrameSampler, createWatch, encode, sample } from '../tools/visual/view.mjs'
import { runVisualTask } from '../tools/visual/runner.mjs'

test('extractJsonObject and decodePlan handle fences, edge pixels, action prefixes and live inputs', () => {
  const fenced = '```json\n{"check":"Premise met, nothing to preserve, button focused.","memory":"step 1","actions":[{"name":"click","x":1152,"y":720},{"name":"type","text":"ok"},{"name":"done","text":"early"}]}\n```'
  const obj = extractJsonObject(fenced)
  assert.equal(obj.actions.length, 3)

  const webPlan = decodePlan(fenced, undefined, { width: 1152, height: 720 })
  // Trailing done after concrete inputs is stripped so inputs execute and re-observe first; edge 1152x720 clamps cleanly to 1000x1000.
  assert.equal(webPlan.steps.length, 2)
  assert.deepEqual(webPlan.steps[0], { name: 'click', x: 1000, y: 1000 })
  assert.deepEqual(webPlan.steps[1], { name: 'type', text: 'ok' })
  assert.equal(webPlan.memory, 'step 1')
  assert.equal(webPlan.check, 'Premise met, nothing to preserve, button focused.')
  assert.deepEqual(Object.keys(JSON.parse(webPlan.assistantText)), ['check', 'memory', 'actions'])

  // Over-long Web plan (>6) slices cleanly without stranding a click before its type.
  const longWeb = JSON.stringify({
    actions: [
      { name: 'click', x: 100, y: 100 },
      { name: 'type', text: 'a' },
      { name: 'click', x: 100, y: 200 },
      { name: 'type', text: 'b' },
      { name: 'click', x: 100, y: 300 },
      { name: 'click', x: 100, y: 400 },
      { name: 'type', text: 'c' },
    ],
  })
  const sliced = decodePlan(longWeb)
  assert.equal(sliced.steps.length, 5)

  // End a live batch at the first pointer action, regardless of the preceding keys.
  const controls = new Set(['ArrowLeft', 'a'])
  const live = decodePlan(
    JSON.stringify({ actions: [
      { name: 'key', key: 'ArrowLeft' },
      { name: 'key', key: 'a' },
      { name: 'click', x: 300, y: 500 },
      { name: 'click', x: 400, y: 500 },
    ] }),
    controls,
  )
  assert.deepEqual(live.steps, [
    { name: 'key', key: 'left' },
    { name: 'type', text: 'a' },
    { name: 'click', x: 300, y: 500 },
  ])

  const manyKeys = decodePlan(
    JSON.stringify({ actions: Array.from({ length: 13 }, () => ({ name: 'key', key: 'ArrowLeft' })) }),
    controls,
  )
  assert.equal(manyKeys.steps.length, 10)

  assert.deepEqual(
    decodePlan(
      JSON.stringify({ actions: [{ name: 'press', key: 'ArrowLeft' }, { name: 'ArrowUp' }, { name: 'key', text: 'right' }] }),
      new Set(['ArrowLeft', 'ArrowUp', 'ArrowRight']),
    ).steps,
    [{ name: 'key', key: 'left' }, { name: 'key', key: 'up' }, { name: 'key', key: 'right' }],
  )
  assert.deepEqual(
    decodePlan(JSON.stringify({ actions: [{ name: 'scroll', x: 500, y: 500, dy: 2400 }, { name: 'scroll', x: 500, y: 500, dy: 0 }] })).steps,
    [{ name: 'scroll', x: 500, y: 500, dy: 1000 }, { name: 'scroll', x: 500, y: 500, dy: 320 }],
  )
  assert.throws(() => decodePlan(JSON.stringify({ actions: [{ name: 'tap', x: 100, y: 100 }] })), InvalidPlan)

  // Continuous real-time inputConstraints forbid standalone wait so live scenes never stall.
  assert.throws(
    () => decodePlan(JSON.stringify({ actions: [{ name: 'wait', region: [0, 0, 500, 500], timeoutMs: 2000 }] }), controls),
    /wait is unavailable/,
  )
})

test('visualPlanner enforces fixed per-model reasoning configs and folds multi-turn screenshots to <=2 images across Chat and Gemini', async () => {
  const sampleTurns = [
    { userText: '{"turn":1}', assistantText: '{"check":"c1","memory":"m1","actions":[{"name":"click","x":10,"y":10}]}' },
    {
      userText: '{"turn":2}',
      image: 'data:image/jpeg;base64,AA==',
      assistantText: '{"check":"c2","memory":"m2","actions":[{"name":"click","x":20,"y":20}]}',
    },
  ]

  // 1. DeepSeek: SSE streaming json_object with thinking.type === 'disabled', onEarlyStep callback, append-only history, <=2 images
  let dsBody, earlyStep
  const dsPlan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'deepseek-v4.1-flash-1214-official' },
    slot: 'chat',
    send: async (_url, init) => {
      dsBody = JSON.parse(init.body)
      const sse = [
        'data: ' + JSON.stringify({ choices: [{ delta: { content: '{"check":"ok","memory":"m3","actions":[{"name":"click","x":576,"y":360}' } }] }),
        'data: ' + JSON.stringify({ choices: [{ delta: { content: ']}' } }] }),
        'data: [DONE]',
      ].join('\n') + '\n'
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    },
  })
  const dsRes = await dsPlan({
    context: { turn: 3, goal: 'Test DS', elapsedMs: 500 },
    turns: sampleTurns,
    image: 'data:image/jpeg;base64,AA==',
    size: { width: 1152, height: 720 },
    signal: AbortSignal.timeout(5000),
    onEarlyStep: (s) => {
      earlyStep = s
    },
  })
  assert.deepEqual(dsBody.thinking, { type: 'disabled' })
  assert.equal(dsBody.reasoning_effort, undefined)
  assert.deepEqual(dsBody.response_format, { type: 'json_object' })
  assert.equal(dsBody.stream, true)
  assert.deepEqual(
    dsBody.messages.map((m) => m.role),
    ['system', 'user', 'assistant', 'user', 'assistant', 'user'],
  )
  assert.deepEqual(earlyStep, { name: 'click', x: 500, y: 500 })
  assert.deepEqual(dsRes.steps, [{ name: 'click', x: 500, y: 500 }])
  assert.equal(dsRes.memory, 'm3')
  const dsImages = dsBody.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url') : []))
  assert.equal(dsImages.length, 2)

  // 2. Gemini: fixed MINIMAL thinking, alternating user/model multi-turn contents, <=2 inlineData images
  let gemBody
  const gemPlan = visualPlanner({
    config: { geminiKey: 'test-key', geminiModel: 'gemini-helium' },
    slot: 'gemini',
    send: async (_url, init) => {
      gemBody = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ text: '{"check":"ok","memory":"m","actions":[{"name":"click","x":500,"y":500}]}' }] },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  })
  await gemPlan({
    context: { turn: 3, goal: 'Test Gemini', elapsedMs: 500 },
    turns: sampleTurns,
    image: 'data:image/jpeg;base64,AA==',
    size: { width: 1152, height: 720 },
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(gemBody.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL')
  assert.deepEqual(
    gemBody.contents.map((c) => c.role),
    ['user', 'model', 'user', 'model', 'user'],
  )
  const gemImages = gemBody.contents.flatMap((c) => c.parts.filter((p) => p.inlineData))
  assert.equal(gemImages.length, 2)
})

test('visualPlanner retries transient HTTP 500 responses before succeeding', async () => {
  let calls = 0
  const plan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'deepseek-v4.1-flash-1214-official' },
    slot: 'chat',
    send: async () => {
      if (++calls === 1) return new Response(JSON.stringify({ error: { message: 'upstream error' } }), { status: 500 })
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"click","x":576,"y":360}],"memory":"ok"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    },
  })
  const out = await plan({
    context: { goal: 'Click center', elapsedMs: 100 },
    image: 'data:image/jpeg;base64,AA==',
    size: { width: 1152, height: 720 },
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(calls, 2)
  assert.deepEqual(out.steps, [{ name: 'click', x: 500, y: 500 }])
})

test('runVisualTask executes Step 0 on live animated background, halts mid-batch on dropdown shift, escapes repeats, and audits completion blindly', async () => {
  const html = `<!doctype html><html><body style="margin:0;font-family:sans-serif;background:#fff">
    <canvas id="video" width="700" height="500" style="position:fixed;left:0;top:0"></canvas>
    <div style="margin-left:740px;padding:24px">
      <button id="drop" onclick="document.getElementById('extra').style.display='block'">Open Dropdown</button>
      <div id="extra" style="display:none;height:140px;background:#eef">Inserted Contact Block</div>
      <input id="field" value="" style="display:block;margin-top:16px;padding:10px;width:220px" />
      <button id="save" onclick="document.getElementById('status').textContent='SAVED:'+document.getElementById('field').value" style="margin-top:16px;padding:10px 20px">Save</button>
      <div id="status" style="margin-top:20px;font-size:20px">PENDING</div>
    </div>
    <script>
      const ctx = document.getElementById('video').getContext('2d');
      let tick = 0;
      window.setVideo = (c) => {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 700, 600);
      };
      window.setVideo('#111');
    </script>
  </body></html>`

  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(html)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const port = server.address().port
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${port}/`)

    // Verify sample/encode & batchBoundary
    const f1 = await sample(page, () => {})
    await page.evaluate(() => window.setVideo('#eee'))
    const f2 = await sample(page, () => {})
    // Left half animated (>25% of screen), yet Step 0 in runner must still dispatch!
    assert.ok(changed(f1, f2) > 0.25)
    await page.evaluate(() => {
      let t = 0
      setInterval(() => window.setVideo(++t % 2 ? '#111' : '#eee'), 90)
    })
    const enc = await encode(f1)
    assert.deepEqual(enc.size, { width: 1152, height: 720 })
    const roi = await buildRoiComparison(f1, f2, [{ x: 800, y: 200 }])
    assert.ok(roi && roi.image.startsWith('data:image/jpeg;base64,'))
    assert.ok(roi.image.length < enc.image.length * 0.65)
    assert.equal(batchBoundary(f1, f1, f1, { name: 'click', x: 800, y: 200 }), undefined)

    const box = async (id) => {
      const b = await page.locator('#' + id).boundingBox()
      return {
        x: Math.round(((b.x + b.width / 2) / 1440) * 1152),
        y: Math.round(((b.y + b.height / 2) / 900) * 720),
      }
    }
    const dropPt = await box('drop')
    const oldFieldPt = await box('field')

    let call = 0
    let prevPrefixJson = []
    const seenImageCounts = []
    const seenTemperatures = []
    const seenVerifierBodies = []
    const fakeSend = async (_url, init) => {
      const body = JSON.parse(init.body)
      for (const msg of body.messages) {
        if (Array.isArray(msg.content)) {
          for (const part of msg.content) {
            assert.ok(part.type === 'text' || part.type === 'image_url', `invalid content part type: ${JSON.stringify(part)}`)
          }
        }
      }
      // Terra (non-DeepSeek Chat) must carry global fixed reasoning_effort: 'low'
      assert.equal(body.reasoning_effort, 'low')
      seenTemperatures.push(body.temperature)
      const isVerifier = body.system_instruction
        ? false
        : String(body.messages?.[0]?.content || '').includes('blind visual auditor')
      if (isVerifier) {
        seenVerifierBodies.push(body.messages.at(-1).content[0].text)
        const ok = (await page.locator('#status').textContent()) === 'SAVED:READY'
        const reply = ok ? { complete: true } : { complete: false, missing: 'Status is still PENDING, click Save' }
        return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(reply) } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      // Append-Only Prefix KV-cache invariant: every prior message (system + all past user/assistant turns)
      // must remain 100% byte-for-byte identical without retroactive image stripping or edits!
      for (let i = 0; i < prevPrefixJson.length; i++) {
        assert.equal(JSON.stringify(body.messages[i]), prevPrefixJson[i], `KV-cache prefix mutated at message[${i}]`)
      }
      prevPrefixJson = body.messages.slice(0, -1).map((m) => JSON.stringify(m))

      // Historical turns pin only the initial frame on turn 1 (<=1 image); current user message contains 1 image normally or 2 (with 1:1 ROI crop) on subtle/no-op/watch turns.
      const historyImages = body.messages
        .slice(0, -1)
        .flatMap((m) => (Array.isArray(m.content) ? m.content.filter((p) => p.type === 'image_url') : []))
      assert.equal(historyImages.length, call === 0 ? 0 : 1)
      const currentImages = body.messages.at(-1).content.filter((p) => p.type === 'image_url')
      assert.ok(currentImages.length >= 1 && currentImages.length <= 2)
      seenImageCounts.push(currentImages.length)
      call++
      let plan
      if (call === 1) {
        // Click 1 opens #extra and shifts #field down by 140px -> Click 2 at oldFieldPt MUST be held by batchBoundary!
        plan = {
          actions: [
            { name: 'click', x: dropPt.x, y: dropPt.y },
            { name: 'click', x: oldFieldPt.x, y: oldFieldPt.y },
            { name: 'type', text: 'WRONG' },
          ],
          memory: 'opened dropdown',
        }
      } else if (call === 2) {
        // Premature done -> blind verifier rejects with specific missing feedback
        plan = { actions: [{ name: 'done', text: 'I claim everything is saved!' }], memory: 'opened dropdown' }
      } else if (call === 3) {
        // Test repeat-loop guard: click empty white corner twice -> 2nd must be blocked & forbid spot!
        plan = { actions: [{ name: 'click', x: 1120, y: 20 }], memory: 'noop click 1' }
      } else if (call === 4) {
        plan = { actions: [{ name: 'click', x: 1120, y: 20 }], memory: 'noop click 2' }
      } else if (call === 5) {
        // Verify append-only multi-turn history & adaptive 2-image ROI attachment after !lastProgressed click
        assert.ok(body.messages.length >= 7)
        const userCtx = JSON.parse(body.messages.at(-1).content[0].text)
        assert.equal(userCtx.memory, undefined)
        assert.equal(userCtx.feedback?.repeated, true)
        assert.ok(userCtx.feedback?.forbiddenSpots?.length >= 1)
        // Now fill the shifted field and click Save in one batch!
        const newFieldPt = await box('field')
        const savePt = await box('save')
        plan = {
          actions: [
            { name: 'click', x: newFieldPt.x, y: newFieldPt.y },
            { name: 'type', text: 'READY' },
            { name: 'click', x: savePt.x, y: savePt.y },
          ],
          memory: 'filled READY and saved',
        }
      } else {
        plan = { actions: [{ name: 'done', text: 'Saved READY' }], memory: 'done' }
      }
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const events = []
    const res = await runVisualTask({
      page,
      goal: 'Open dropdown, enter READY, and click Save.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'gpt-6.1-terra-azure' },
      slot: 'chat',
      send: fakeSend,
      signal: AbortSignal.timeout(15000),
      log: (kind, details) => events.push({ kind, ...details }),
    })

    assert.equal(res.phase, 'done', `Unexpected phase=${res.phase} reason=${res.reason}`)
    const statusText = await page.locator('#status').textContent()
    assert.equal(statusText, 'SAVED:READY')
    // Verify batchBoundary stopped call 1 after dispatching only 1 action (never typed WRONG!)
    const staleEvent = events.find((e) => e.kind === 'stale')
    assert.ok(staleEvent)
    assert.equal(staleEvent.dispatched, 1)
    // Verify blind auditor did NOT receive planner's claim string
    assert.ok(!seenVerifierBodies[0].includes('I claim everything is saved'))
    // Verify temperature bumped > 0 after rejected completion
    assert.ok(seenTemperatures.some((t) => t > 0))
    // Verify adaptive image gating sent 1 image on clear transitions and 2 images (with ROI crop) after !lastProgressed
    assert.ok(seenImageCounts.includes(1) && seenImageCounts.includes(2), `Expected both 1-img and 2-img turns: ${seenImageCounts}`)
  } finally {
    await browser.close()
    server.close()
  }
})

test('runVisualTask permits multi-checkout same-coordinate clicks while catching strict A<->B toggles without fatal error', async () => {
  const html = `<!doctype html><html><body style="margin:0;font-family:sans-serif;background:#fff">
    <div style="padding:30px">
      <div id="title" style="font-size:24px">Checkout Week 1</div>
      <input id="card" value="" style="display:block;margin-top:16px;padding:10px;width:240px" />
      <label style="display:block;margin-top:12px"><input type="checkbox" id="robot" onchange="const b=document.getElementById('continue');b.style.background=this.checked?'#1f4d3d':'#e0e0e0';b.style.color=this.checked?'#fff':'#444'" /> I am human</label>
      <button id="continue" onclick="window.nextStep()" style="margin-top:16px;padding:10px 24px;background:#e0e0e0;color:#444;border:none;font-weight:bold">Continue</button>
      <button id="toggle" onclick="window.toggleModal()" style="margin-top:16px;margin-left:16px;padding:10px 24px">Menu</button>
      <div id="modal" style="display:none;margin-top:16px;padding:20px;background:#dde">
        <button id="closeModal" onclick="window.toggleModal()">Close</button>
      </div>
    </div>
    <script>
      let step = 1;
      window.nextStep = () => {
        step++;
        document.getElementById('card').value = '';
        const r = document.getElementById('robot');
        r.checked = false;
        const b = document.getElementById('continue');
        b.style.background = '#e0e0e0';
        b.style.color = '#444';
        document.getElementById('title').textContent = step === 2 ? 'Checkout Week 2' : 'Confirmed Both Weeks';
      };
      window.toggleModal = () => {
        const m = document.getElementById('modal');
        m.style.display = m.style.display === 'none' ? 'block' : 'none';
      };
    </script>
  </body></html>`
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(html)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const port = server.address().port
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${port}/`)
    const box = async (id) => {
      const b = await page.locator('#' + id).boundingBox()
      return {
        x: Math.round(((b.x + b.width / 2) / 1440) * 1152),
        y: Math.round(((b.y + b.height / 2) / 900) * 720),
      }
    }
    const cardPt = await box('card')
    const robotPt = await box('robot')
    const contPt = await box('continue')
    const menuPt = await box('toggle')

    let turn = 0
    const fakeSend = async (_url, init) => {
      const body = JSON.parse(init.body)
      const isVerifier = String(body.messages?.[0]?.content || '').includes('blind visual auditor')
      if (isVerifier) {
        const ok = (await page.locator('#title').textContent()) === 'Confirmed Both Weeks'
        return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ complete: ok }) } }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      turn++
      let actions
      if (turn === 1) {
        // Checking #robot inverts #continue from #e0e0e0/#444 to #1f4d3d/#fff in-place -> sameLabel MUST allow clicking #continue in the same batch!
        actions = [
          { name: 'click', x: cardPt.x, y: cardPt.y },
          { name: 'type', text: '4111' },
          { name: 'click', x: robotPt.x, y: robotPt.y },
          { name: 'click', x: contPt.x, y: contPt.y },
        ]
      } else if (turn === 2) {
        // Week 2 checkout uses IDENTICAL coordinates for card, robot & Continue -> must NOT be blocked!
        actions = [
          { name: 'click', x: cardPt.x, y: cardPt.y },
          { name: 'type', text: '4111' },
          { name: 'click', x: robotPt.x, y: robotPt.y },
          { name: 'click', x: contPt.x, y: contPt.y },
        ]
      } else if (turn === 3 || turn === 5) {
        actions = [{ name: 'click', x: menuPt.x, y: menuPt.y }]
      } else if (turn === 4 || turn === 6) {
        const closePt = await box('closeModal')
        actions = [{ name: 'click', x: closePt.x, y: closePt.y }]
      } else {
        actions = [{ name: 'done', text: 'Both weeks paid' }]
      }
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ actions, memory: 'ok' }) } }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const events = []
    const res = await runVisualTask({
      page,
      goal: 'Pay for both weeks.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'deepseek-v4.1-flash-1214-official' },
      slot: 'chat',
      send: fakeSend,
      signal: AbortSignal.timeout(15000),
      log: (kind, details) => events.push({ kind, ...details }),
    })

    assert.equal(res.phase, 'done')
    assert.equal(await page.locator('#title').textContent(), 'Confirmed Both Weeks')
    const repeats = events.filter((e) => e.kind === 'repeat')
    const stales = events.filter((e) => e.kind === 'stale')
    // Both 4-step checkouts executed cleanly without false stale target on button enable!
    assert.equal(stales.length, 0)
    // Turn 2 (Week 2 checkout) had 0 repeat blocks; Turn 6 (A->B->A->B modal toggle) caught cycle=true!
    assert.equal(repeats.length, 1)
    assert.equal(repeats[0].cycle, true)
  } finally {
    await browser.close()
    server.close()
  }
})

test('createWatch supports padded safety rings with video flicker masking and quiet heartbeat rechecks', async () => {
  const W = 288,
    H = 180
  const makeFrame = (mutate) => {
    const pixels = new Uint8Array(W * H).fill(100)
    if (mutate) mutate(pixels)
    return { pixels }
  }
  const watch = createWatch()

  // 1. Quiet screen wakes at first heartbeatSchedule slice with reason === 'recheck'
  const base = makeFrame()
  const quietOut = await watch(
    base,
    { name: 'wait', region: [400, 400, 500, 500], timeoutMs: 2000 },
    async () => base,
    AbortSignal.timeout(3000),
    { padMargin: 42, heartbeatSchedule: [120, 400] },
  )
  assert.equal(quietOut.reason, 'recheck')

  // 2. Flickering pixels in padded outer ring at tick 1 are masked out; static pixel changing at tick 2 wakes immediately with 'change'
  let tick = 0
  const ringOut = await watch(
    base,
    { name: 'wait', region: [400, 400, 500, 500], timeoutMs: 2000 },
    async () => {
      tick++
      return makeFrame((px) => {
        // Left padded strip x in [365..395] (~px 105..113) flickers continuously every tick (>3.5% of padded area)
        for (let y = 72; y < 92; y++) {
          for (let x = 105; x < 114; x++) px[y * W + x] = tick % 2 ? 220 : 100
        }
        // At tick 3, a static label 20 units below nominal box (y ~ 520 -> py 94..95) changes away from the masked video block
        if (tick >= 3) {
          for (let y = 94; y <= 95; y++) {
            for (let x = 122; x < 130; x++) px[y * W + x] = 200
          }
        }
      })
    },
    AbortSignal.timeout(3000),
    { padMargin: 42, heartbeatSchedule: [1500] },
  )
  assert.equal(ringOut.reason, 'change')
  assert.ok(tick >= 3)
})

test('visualPlanner adapts temperature, thinking, and coordinates for Kimi, Doubao, GLM, and Claude 5.6', async () => {
  const img = 'data:image/jpeg;base64,AA=='
  const size = { width: 1152, height: 720 }

  // 1. Kimi: omits temperature when 0, caps retry temperature to 0.6, sets thinking.disabled, uses 1152x720 pixels
  const kimiBodies = []
  const kimiPlan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'kimi-k3.2-flash-official' },
    slot: 'chat',
    send: async (_url, init) => {
      kimiBodies.push(JSON.parse(init.body))
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"check":"ok","memory":"m","actions":[{"name":"click","x":864,"y":540}]}' } }] })
    },
  })
  const kimiRes = await kimiPlan({ context: { goal: 'Click', elapsedMs: 100 }, image: img, size, signal: AbortSignal.timeout(5000) })
  await kimiPlan({ context: { goal: 'Click', elapsedMs: 200 }, image: img, size, temperature: 0.35, signal: AbortSignal.timeout(5000) })
  assert.equal(Object.hasOwn(kimiBodies[0], 'temperature'), false)
  assert.equal(kimiBodies[1].temperature, 0.6)
  assert.deepEqual(kimiBodies[0].thinking, { type: 'disabled' })
  assert.equal(kimiRes.usePixels, true)
  assert.deepEqual(kimiRes.steps, [{ name: 'click', x: 750, y: 750 }])

  // 2. Doubao: uses 0..1000 normalized coordinates (usePixels === false) + thinking.disabled
  let doubaoBody
  const doubaoPlan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'doubao-seed-2-1-lite-260915-3rd' },
    slot: 'chat',
    send: async (_url, init) => {
      doubaoBody = JSON.parse(init.body)
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"check":"ok","memory":"m","actions":[{"name":"click","x":750,"y":750}]}' } }] })
    },
  })
  const doubaoRes = await doubaoPlan({ context: { goal: 'Click', elapsedMs: 100 }, image: img, size, signal: AbortSignal.timeout(5000) })
  assert.deepEqual(doubaoBody.thinking, { type: 'disabled' })
  assert.equal(doubaoRes.usePixels, false)
  assert.match(doubaoBody.messages[0].content, /0\.\.1000/)
  assert.deepEqual(doubaoRes.steps, [{ name: 'click', x: 750, y: 750 }])

  // 3. GLM: uses reasoning_effort 'none' + 1152x720 pixels
  let glmBody
  const glmPlan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'glm-5.3-flash-3rd' },
    slot: 'chat',
    send: async (_url, init) => {
      glmBody = JSON.parse(init.body)
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"check":"ok","memory":"m","actions":[{"name":"click","x":864,"y":540}]}' } }] })
    },
  })
  const glmRes = await glmPlan({ context: { goal: 'Click', elapsedMs: 100 }, image: img, size, signal: AbortSignal.timeout(5000) })
  assert.equal(glmBody.reasoning_effort, 'none')
  assert.equal(glmRes.usePixels, true)
  assert.deepEqual(glmRes.steps, [{ name: 'click', x: 750, y: 750 }])

  // 4. Claude 5.6 via compatible chat gateway: never sends thinking.disabled or reasoning_effort 'none', uses 1152x720 pixels,
  //    and attaches explicit ephemeral cache_control breakpoints on system + last historical assistant turn.
  const claudeBodies = []
  const claudePlan = visualPlanner({
    config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'claude-sonnet-5-6-official' },
    slot: 'chat',
    send: async (_url, init) => {
      claudeBodies.push(JSON.parse(init.body))
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"check":"ok","memory":"m","actions":[{"name":"click","x":864,"y":540}]}' } }] })
    },
  })
  const claudeRes = await claudePlan({
    context: { goal: 'Click', elapsedMs: 100 },
    turns: [{ userText: '{"turn":1}', assistantText: '{"check":"c1","memory":"m1","actions":[{"name":"click","x":10,"y":10}]}' }],
    image: img,
    size,
    signal: AbortSignal.timeout(5000),
  })
  const claudeBody = claudeBodies[0]
  assert.equal(claudeBody.thinking, undefined)
  assert.equal(claudeBody.reasoning_effort, undefined)
  assert.equal(claudeRes.usePixels, true)
  assert.deepEqual(claudeRes.steps, [{ name: 'click', x: 750, y: 750 }])
  assert.deepEqual(claudeBody.messages[0].content[0].cache_control, { type: 'ephemeral' })
  assert.deepEqual(claudeBody.messages[2].content[0].cache_control, { type: 'ephemeral' })

  // 5. Unified cached token extraction across Gemini, OpenAI, DeepSeek, and Anthropic
  assert.equal(extractCachedTokens({ usageMetadata: { cachedContentTokenCount: 1536 } }), 1536)
  assert.equal(extractCachedTokens({ usage: { prompt_tokens_details: { cached_tokens: 1024 } } }), 1024)
  assert.equal(extractCachedTokens({ usage: { prompt_cache_hit_tokens: 512 } }), 512)
  assert.equal(extractCachedTokens({ usage: { cache_read_input_tokens: 2048 } }), 2048)
  assert.equal(extractCachedTokens({}), 0)
})

test('runVisualTask can revisit one control after two observed waits, while a no-op repeat is blocked', async () => {
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(`<!doctype html><button id="button">Check door</button>
      <div role="status" style="position:absolute;top:150px;left:100px;width:180px;height:80px">Stand by</div>
      <script>
        let phase = 0
        let clicks = 0
        const cue = document.querySelector('[role=status]')
        window.advance = () => setTimeout(() => {
          cue.textContent = ++phase === 1 ? 'Prepare to open' : 'Door is ready'
          cue.style.background = phase === 1 ? 'orange' : 'green'
        }, 700)
        button.onclick = () => {
          button.blur()
          clicks++
          if (phase === 2) cue.textContent = 'Checked after the cue'
        }
        window.clicks = () => clicks
      </script>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.goto(`http://127.0.0.1:${server.address().port}/`)
    let turn = 0
    let target
    const events = []
    const result = await runVisualTask({
      page,
      ax: true,
      goal: 'Check the door again once the second cue appears.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatModel: 'gpt-6.1-terra-azure' },
      slot: 'chat',
      signal: AbortSignal.timeout(18000),
      log: (kind, details) => events.push({ kind, ...details }),
      async send(_url, init) {
        const body = JSON.parse(init.body)
        const input = JSON.parse(body.messages.at(-1).content[0].text)
        let reply
        if (body.messages[0].content.includes('blind visual auditor')) {
          reply = { complete: (await page.getByRole('status').textContent()) === 'Checked after the cue' }
        } else {
          turn++
          target ??= input.uiControls?.find((c) => c.name === 'Check door')?.id
          assert.ok(target)
          if (turn === 3 || turn === 4) {
            if (turn === 3) assert.equal(input.feedback.repeated, true)
            await page.evaluate(() => window.advance())
            reply = { actions: [{ name: 'wait', watchUntil: 'Door cue', region: [75, 115, 240, 190], timeoutMs: 1600 }] }
          } else if (turn <= 5) {
            reply = { actions: [{ name: 'click', target }] }
          } else {
            reply = { actions: [{ name: 'done', text: 'Checked after the cue' }] }
          }
        }
        return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] })
      },
    })
    assert.equal(result.phase, 'done', result.reason)
    assert.equal(await page.evaluate(() => window.clicks()), 2)
    assert.equal(events.filter(({ kind }) => kind === 'repeat').length, 1)
    assert.equal(events.filter(({ kind, reason }) => kind === 'watch' && ['change', 'ax_delta'].includes(reason)).length, 2)
  } finally {
    await browser.close()
    server.close()
  }
})

test('frame sampler shares an in-flight observation and reuses encoding only for identical pixels', async () => {
  const sharp = (await import('sharp')).default
  const image = (background) => sharp({ create: { width: 120, height: 90, channels: 3, background } }).png().toBuffer()
  const [a, b] = await Promise.all([image('#ffffff'), image('#321fc0')])
  const frames = [a, Buffer.from(a), b]
  let screenshots = 0
  const page = { async screenshot() { return frames[screenshots++] } }
  const capture = createFrameSampler(page, () => {})
  const [first, concurrent] = await Promise.all([capture(), capture()])
  assert.equal(screenshots, 1)
  assert.equal(first, concurrent)
  const unchanged = await capture()
  assert.equal(screenshots, 2)
  assert.equal(first, unchanged)
  assert.equal(encode(first), encode(unchanged))
  assert.equal(await buildRoiComparison(first, unchanged), null)
  const next = await capture()
  assert.equal(screenshots, 3)
  assert.notEqual(next, first)
  assert.notEqual((await encode(next)).image, (await encode(first)).image)
  assert.ok(await buildRoiComparison(first, next))
})
