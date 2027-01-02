import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import sharp from 'sharp'
import { chromium } from 'playwright-core'
import { axTarget, createAxContext } from '../src/actions.mjs'
import { detectAxWaitWakeup, diffAxObservations, readbackAxAction } from '../src/ax-state.mjs'
import { createCdpAxCollector } from '../tools/visual/ax-cdp.mjs'
import { decodePlan } from '../tools/visual/plan.mjs'
import { runVisualTask } from '../tools/visual/runner.mjs'

test('createCdpAxCollector reads painted controls only and omits clipped, offscreen and unpainted text', async () => {
  const html = `<!doctype html><html><body style="margin:0;font-family:sans-serif">
    <main aria-label="Main Form" style="padding:20px">
      <label><input type="checkbox" id="turbo" /> Enable Turbo</label>
      <input type="password" id="pw" value="secret123" style="display:block;margin-top:12px" />
      <button id="submit" style="margin-top:12px">Submit</button>
    </main>
    <div style="height:30px;overflow:hidden"><div style="height:60px"></div><button>Clipped detail</button></div>
    <div style="position:relative;height:34px"><button>Occluded detail</button><div style="position:absolute;inset:0;background:white"></div></div>
    <button aria-label="Unpainted ARIA label">Painted text</button>
    <button style="pointer-events:none">Inert control</button>
    <div role="status" style="color:transparent">Invisible cue</div>
    <div role="status" style="color:white;background:white">Same ink and background</div>
    <div role="status" style="filter:opacity(0)">Filtered message</div>
    <div role="status" style="mask-image:linear-gradient(transparent,transparent)">Masked message</div>
    <div style="height:1000px"></div>
    <div role="status" id="status">Far status</div>
    <button id="far">Far Below Button</button>
  </body></html>`
  const canvasHtml = `<!doctype html><html><body style="margin:0"><canvas width="800" height="600"></canvas></body></html>`

  const server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(req.url === '/canvas' ? canvasHtml : html)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const port = server.address().port
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 600 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${port}/`)

    const collector = createCdpAxCollector(page)
    try {
      const obs = await collector.snapshot()
      assert.ok(obs && obs.candidates.length >= 3)
      const turbo = obs.candidates.find((c) => c.role === 'checkbox' && c.name === 'Enable Turbo')
      assert.ok(turbo)
      assert.equal(turbo.checked, false)
      for (const secret of ['Main Form', 'Far status', 'Far Below Button', 'Clipped detail', 'Occluded detail',
        'Invisible cue', 'Same ink and background', 'Filtered message', 'Masked message', 'Unpainted ARIA label', 'secret123']) {
        assert.ok(!JSON.stringify(obs).includes(secret), secret)
      }
      assert.ok(obs.candidates.some((candidate) => candidate.name === 'Painted text'))
      assert.equal(turbo.offscreen, undefined)

      assert.ok(!obs.candidates.some((candidate) => candidate.role === 'password' || candidate.name === 'Inert control'))

      // decodePlan resolves target ID through modelAction() with axTarget symbol
      const axCtx = createAxContext(obs)
      const plan = decodePlan(
        JSON.stringify({ check: 'ok', memory: 'm', actions: [{ name: 'click', target: turbo.id }] }),
        undefined,
        { width: 1000, height: 600 },
        axCtx,
      )
      assert.equal(plan.steps.length, 1)
      assert.equal(plan.steps[0].name, 'click')
      assert.equal(plan.steps[0][axTarget]?.id, turbo.id)
      assert.equal(plan.steps[0].x, turbo.x)
      assert.equal(plan.steps[0].y, turbo.y)
      await page.locator('#submit').evaluate((button) => button.replaceWith(button.cloneNode(true)))
      const rebuilt = await collector.snapshot()
      const originalSubmit = obs.candidates.find((candidate) => candidate.name === 'Submit')
      const rebuiltSubmit = rebuilt.candidates.find((candidate) => candidate.name === 'Submit')
      assert.equal(rebuiltSubmit.id, originalSubmit.id)
      assert.notEqual(rebuilt.bindings[rebuiltSubmit.id].node, obs.bindings[originalSubmit.id].node)
      await page.locator('#submit').evaluate((button) => { button.textContent = 'Cancel' })
      const renamed = await collector.snapshot()
      assert.ok(!renamed.candidates.some((candidate) => candidate.id === originalSubmit.id))

      await page.locator('#status').evaluate((node) => { node.textContent = 'Changed outside view' })
      const changedHidden = await collector.snapshot()
      assert.deepEqual(changedHidden.candidates, renamed.candidates)
      assert.deepEqual(detectAxWaitWakeup(renamed, changedHidden), { woke: false })
      await page.locator('#far').scrollIntoViewIfNeeded()
      const scrolled = await collector.snapshot()
      assert.ok(scrolled.candidates.some((candidate) => candidate.name === 'Changed outside view'))
      assert.ok(scrolled.candidates.some((candidate) => candidate.name === 'Far Below Button'))
      assert.equal(detectAxWaitWakeup(changedHidden, scrolled).woke, true)

      // Sparse 0-control canvas page -> diffAxObservations returns { mode: 'sparse', count: 0 }
      await page.goto(`http://127.0.0.1:${port}/canvas`)
      const canvasObs = await collector.snapshot()
      const delta = diffAxObservations(obs, canvasObs)
      assert.deepEqual(delta, { mode: 'sparse', count: 0 })
    } finally {
      await collector.close()
    }
  } finally {
    await browser.close()
    server.close()
  }
})

test('runVisualTask uses CDP AX target clicks, emits uiControlsDelta + lastActionReadback, and wakes wait on AX status delta', async () => {
  const html = `<!doctype html><html><body style="margin:0;font-family:sans-serif;padding:24px">
    <div id="clock" role="status">12:00:00</div>
    <label style="display:block;margin-top:12px">
      <input type="checkbox" id="opt" />
      Approve Dispatch
    </label>
    <div id="banner" role="status" style="margin-top:16px">WAITING</div>
    <script>
      let s = 0;
      setInterval(() => {
        s++;
        document.getElementById('clock').textContent = '12:00:' + String(s % 60).padStart(2, '0');
      }, 120);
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
    const context = await browser.newContext({ viewport: { width: 1200, height: 700 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${port}/`)

    let call = 0
    let hookError = null
    const seenContexts = []
    const seenSystemPrompts = []
    const fakeSend = async (_url, init) => {
      try {
      const body = JSON.parse(init.body)
      const sys = String(body.messages?.[0]?.content || '')
      if (sys.includes('blind visual auditor')) {
        return new Response(
          JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ complete: true }) } }] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      seenSystemPrompts.push(sys)
      const ctx = JSON.parse(body.messages.at(-1).content[0].text)
      seenContexts.push(ctx)
      call++
      let plan
      if (call === 1) {
        assert.ok(Array.isArray(ctx.uiControls) && ctx.uiControls.length >= 1)
        const opt = ctx.uiControls.find((c) => c.role === 'checkbox' && c.name === 'Approve Dispatch')
        assert.ok(opt)
        plan = { check: 'found checkbox', memory: 'click opt', actions: [{ name: 'click', target: opt.id }] }
      } else if (call === 2) {
        // Post-action readback confirms checkbox toggled deterministically
        assert.equal(ctx.lastActionReadback?.status, 'changed')
        assert.ok(ctx.lastActionReadback?.changes?.includes('checked: false -> true'))
        assert.ok(ctx.uiControlsDelta)
        // Trigger banner update right after wait starts so test is deterministic under slow CI load.
        setTimeout(() => {
          void page.evaluate(() => {
            const el = document.getElementById('banner')
            if (el) el.textContent = 'READY TO SHIP'
          }).catch(() => {})
        }, 350)
        // Watch the region containing the visible banner.
        plan = {
          check: 'checked, waiting for status banner',
          memory: 'wait for READY TO SHIP',
          actions: [{ name: 'wait', watchUntil: 'READY TO SHIP', region: [0, 80, 1000, 170], timeoutMs: 4000 }],
        }
      } else {
        // Woken early by AX status delta (not 4000ms timeout!)
        assert.ok(ctx.waitWakeup?.reason === 'ax_delta' || ctx.feedback?.reason === 'change')
        assert.ok((ctx.waitWakeup ?? ctx.feedback).elapsedMs < 3000)
        plan = { check: 'banner updated', memory: 'done', actions: [{ name: 'done', text: 'READY TO SHIP' }] }
      }
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
      } catch (err) {
        hookError ??= err
        throw err
      }
    }

    const res = await runVisualTask({
      page,
      ax: true,
      goal: 'Check Approve Dispatch and wait until READY TO SHIP appears.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'gpt-6.1-terra-azure' },
      slot: 'chat',
      send: fakeSend,
      signal: AbortSignal.timeout(15000),
    })

    if (hookError) throw hookError
    assert.equal(res.phase, 'done', `Unexpected phase=${res.phase} reason=${res.reason}`)
    assert.equal(seenContexts.length, 3)
    // System prompt must stay 100% immutable across all turns (KV-cache invariant)
    assert.equal(seenSystemPrompts[0], seenSystemPrompts[1])
    assert.equal(seenSystemPrompts[1], seenSystemPrompts[2])
    assert.ok(seenSystemPrompts[0].includes('uiControls'))
    assert.equal(seenSystemPrompts[0].includes('do not chain typing'), false)
  } finally {
    await browser.close()
    server.close()
  }
})

test('createCdpAxCollector reads cross-origin OOPIF iframes with viewport offsets and decodePlan strips redundant usePixels coords + slices at AX click', async () => {
  const childHtml = `<!doctype html><html><body style="margin:0"><button id="innerBtn" style="margin:20px;width:120px;height:40px">Cross Origin Action</button></body></html>`
  const childServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(childHtml)
  })
  await new Promise((ok) => childServer.listen(0, '127.0.0.1', ok))
  const childPort = childServer.address().port

  const parentHtml = `<!doctype html><html><body style="margin:0">
    <div style="padding:100px 0 0 200px">
      <iframe id="frame" src="http://localhost:${childPort}/" style="width:400px;height:200px;border:0"></iframe>
    </div>
  </body></html>`
  const parentServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(parentHtml)
  })
  await new Promise((ok) => parentServer.listen(0, '127.0.0.1', ok))
  const parentPort = parentServer.address().port

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 600 } })
    const page = await context.newPage()
    await page.goto(`http://127.0.0.1:${parentPort}/`, { waitUntil: 'networkidle' })

    const collector = createCdpAxCollector(page)
    try {
      const obs = await collector.snapshot()
      const inner = obs?.candidates?.find((c) => c.role === 'button' && c.name === 'Cross Origin Action')
      assert.ok(inner, 'Expected button inside cross-origin OOPIF iframe to be discovered')
      // iframe starts at (200,100), button margin 20 + half size (60,20) => center ~(280,140) on 1000x600 => ~(280, 233)
      assert.ok(inner.x >= 260 && inner.x <= 300, `Unexpected OOPIF x=${inner.x}`)
      assert.ok(inner.y >= 210 && inner.y <= 260, `Unexpected OOPIF y=${inner.y}`)

      // Redundant pixel coords under usePixels=true must resolve cleanly;
      // AX click may chain optional primary+a + type, then slice off any trailing action.
      const axCtx = createAxContext(obs)
      const plan = decodePlan(
        JSON.stringify({
          check: 'ok',
          memory: 'm',
          actions: [
            { name: 'click', target: inner.id, x: 999, y: 555 },
            { name: 'key', key: 'primary+a' },
            { name: 'type', text: 'hello' },
            { name: 'click', x: 500, y: 500 },
          ],
        }),
        undefined,
        { width: 1000, height: 600 },
        axCtx,
      )
      assert.equal(plan.steps.length, 3)
      assert.equal(plan.steps[0][axTarget]?.id, inner.id)
      assert.equal(plan.steps[0].x, inner.x)
      assert.equal(plan.steps[0].y, inner.y)
      assert.equal(plan.steps[1].key, 'primary+a')
      assert.equal(plan.steps[2].text, 'hello')
    } finally {
      await collector.close()
    }
  } finally {
    await browser.close()
    parentServer.close()
    childServer.close()
  }
})

test('unchanged presentation preserves the active observations and wait state', async () => {
  const html = `<!doctype html><body style="margin:0;padding:10px;font:16px monospace">
    <div role="status" style="position:relative;width:300px">
      <span id="covered">ABC123</span><span style="position:absolute;inset:-2px;background:white">Public</span>
    </div>
    <div style="position:relative;width:300px">
      <button style="width:300px;text-align:left;font:inherit">Public control label <span id="suffix">ABC123</span></button>
      <div style="position:absolute;inset:0 0 0 168px;z-index:2;background:white"></div>
    </div>
    <div role="switch" id="custom" style="width:180px;cursor:pointer"><span>Visible action</span></div>
    <div role="status" id="status">Visible state</div>
    <p>Visible document text</p>
    <script>
      document.getElementById('custom').onclick = () => {
        document.querySelector('p').textContent = 'Visible action clicked';
      }
    </script>
  </body>`
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(html)
  })
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
    await page.goto('http://127.0.0.1:' + server.address().port)
    await page.locator('#suffix').first().waitFor({ state: 'attached' })
    const collector = createCdpAxCollector(page)
    const before = await collector.snapshot()
    const pixels = await page.screenshot()
    assert.ok(before.candidates.some(({ name }) => name === 'Visible state'))
    assert.ok(before.candidates.some(({ name, role }) => name === 'Visible action' && role === 'checkbox'))
    assert.ok(before.visibleText.includes('Visible document text'))
    assert.doesNotMatch(JSON.stringify(before), /ABC123/)
    const prompts = []
    const logs = []
    const context = page.context()
    const openSession = context.newCDPSession.bind(context)
    let snapshots = 0
    context.newCDPSession = async (target) => {
      const session = await openSession(target)
      const send = session.send.bind(session)
      session.send = (method, params) => {
        if (method === 'DOMSnapshot.captureSnapshot') snapshots++
        return send(method, params)
      }
      return session
    }
    let mutation
    let targetId, observedAtSecondPlan, unchangedPixels
    const result = await runVisualTask({
      page,
      ax: true,
      goal: 'Observe the public view and wait for any change.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'gpt-6.1-terra' },
      slot: 'chat',
      signal: AbortSignal.timeout(8000),
      log(kind, info) {
        if (kind === 'watch') logs.push(info)
      },
      async send(_url, init) {
        const body = JSON.parse(init.body)
        prompts.push(body)
        let actions
        if (prompts.length === 1) {
          const request = JSON.parse(body.messages.at(-1).content[0].text)
          targetId = request.uiControls.find(({ name, role }) => name === 'Visible action' && role === 'checkbox')?.id
          assert.ok(targetId)
          actions = [{ name: 'wait', watchUntil: 'visible change', region: [0, 0, 800, 180], timeoutMs: 1000 }]
          mutation = new Promise((resolve, reject) => setTimeout(() => {
            page.evaluate(() => {
              document.getElementById('covered').textContent = 'XYZ789'
              document.getElementById('suffix').textContent = 'XYZ789'
              document.getElementById('status').setAttribute('aria-label', 'Private metadata')
              document.getElementById('status').setAttribute('role', 'link')
              document.getElementById('status').setAttribute('aria-hidden', 'true')
            }).then(resolve, reject)
          }, 300))
        } else if (prompts.length === 2) {
          observedAtSecondPlan = snapshots
          unchangedPixels = await sharp(await page.screenshot()).raw().toBuffer()
          actions = [{ name: 'click', target: targetId }]
        } else {
          actions = [{ name: 'blocked', text: 'Observed updated document' }]
        }
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ actions }) } }] })
      },
    })
    await mutation
    const originalPixels = await sharp(pixels).raw().toBuffer()
    assert.ok(unchangedPixels?.equals(originalPixels), 'Only the click should change rendered pixels')
    assert.equal(observedAtSecondPlan, 1)
    assert.equal(snapshots, 3, 'Initial observation, private dispatch recheck, then changed view')
    assert.equal(result.phase, 'blocked')
    assert.equal(result.inputs, 1)
    assert.equal(await page.locator('p').textContent(), 'Visible action clicked')
    assert.equal(logs[0]?.reason, 'timeout')
    const observed = prompts.map((body) => JSON.parse(body.messages.at(-1).content[0].text))
    assert.ok(observed.every((context) => !/ABC123|XYZ789|Private metadata|ax_delta/.test(JSON.stringify(context))))
    assert.doesNotMatch(JSON.stringify(observed[1]), /"link"/)
    assert.ok(observed[1].uiControlsDelta == null || observed[1].uiControlsDelta.unchanged === true)
    assert.ok(observed[2].visibleText?.added?.includes('Visible action clicked') ||
      observed[2].visibleText?.lines?.includes('Visible action clicked'))
    await collector.close()
  } finally {
    await browser.close()
    server.close()
  }
})

test('AX dispatch rechecks a repainted button by visible identity and rejects a covered replacement', async (t) => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } })
  await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: '<button>Reserve</button>' }))
  for (const covered of [false, true]) {
    await page.goto('http://127.0.0.1/')
    const before = await page.screenshot()
    let target, identical, nextPrompt
    const result = await runVisualTask({
      page,
      ax: true,
      goal: 'Click Reserve.',
      config: { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', chatKey: '', chatModel: 'gpt-6.1-terra' },
      slot: 'chat',
      signal: AbortSignal.timeout(8000),
      async send(_url, init) {
        let actions = [{ name: 'blocked', text: 'End of test' }]
        const request = JSON.parse(JSON.parse(init.body).messages.at(-1).content[0].text)
        if (!target) {
          target = request.uiControls.find((control) => control.name === 'Reserve').id
          actions = [{ name: 'click', target }]
        } else {
          nextPrompt = request
        }
        return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ actions }) } }] })
      },
      async synchronize() {
        await page.evaluate((covered) => {
          const button = document.querySelector('button')
          const replacement = button.cloneNode(true)
          replacement.onclick = () => { replacement.textContent = 'Reserved' }
          button.replaceWith(replacement)
          if (covered) {
            const shield = document.createElement('div')
            shield.style.cssText = 'position:fixed;inset:0'
            document.body.append(shield)
          }
        }, covered)
        identical = before.equals(await page.screenshot())
      },
    })
    assert.ok(identical, 'The replacement must not change a pixel')
    assert.equal(result.phase, 'blocked', result.reason)
    assert.equal(result.inputs, covered ? 0 : 1)
    if (covered) assert.equal(nextPrompt.uiControlsDelta?.unchanged, true, 'Keep the private recheck out of the next plan')
    assert.equal(await page.locator('button').textContent(), covered ? 'Reserve' : 'Reserved')
  }
})
