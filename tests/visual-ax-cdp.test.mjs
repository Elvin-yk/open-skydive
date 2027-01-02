import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { axTarget, createAxContext } from '../src/actions.mjs'
import { diffAxObservations, readbackAxAction } from '../src/ax-state.mjs'
import { createCdpAxCollector } from '../tools/visual/ax-cdp.mjs'
import { decodePlan } from '../tools/visual/plan.mjs'
import { runVisualTask } from '../tools/visual/runner.mjs'

test('createCdpAxCollector reads visible + offscreen controls without page JS injection and detects sparse canvas', async () => {
  const html = `<!doctype html><html><body style="margin:0;font-family:sans-serif">
    <main aria-label="Main Form" style="padding:20px">
      <label><input type="checkbox" id="turbo" /> Enable Turbo</label>
      <input type="password" id="pw" value="secret123" style="display:block;margin-top:12px" />
      <button id="submit" style="margin-top:12px">Submit</button>
    </main>
    <div style="height:1000px"></div>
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
      assert.equal(turbo.context, 'Main Form')
      assert.equal(turbo.offscreen, undefined)

      const far = obs.candidates.find((c) => c.role === 'button' && c.name === 'Far Below Button')
      assert.ok(far)
      assert.equal(far.offscreen, true)
      assert.equal(far.scrollHint, 'below')

      // Password value must never be exposed
      const pw = obs.candidates.find((c) => c.role === 'password')
      if (pw) assert.equal(pw.value, undefined)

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

      // Offscreen target must be rejected until scrolled into view
      assert.throws(() =>
        decodePlan(
          JSON.stringify({ actions: [{ name: 'click', target: far.id }] }),
          undefined,
          undefined,
          axCtx,
        ),
      )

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
        // Wait with a tiny dummy region away from #banner so only AX wakeup can fire!
        plan = {
          check: 'checked, waiting for status banner',
          memory: 'wait for READY TO SHIP',
          actions: [{ name: 'wait', watchUntil: 'READY TO SHIP', region: [900, 500, 990, 600], timeoutMs: 4000 }],
        }
      } else {
        // Woken early by AX status delta (not 4000ms timeout!)
        assert.equal(ctx.waitWakeup?.reason, 'ax_delta')
        assert.ok(ctx.waitWakeup?.elapsedMs < 3000)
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
