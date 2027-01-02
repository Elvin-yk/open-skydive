import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { json } from 'node:stream/consumers'
import { planLocal } from '../src/local.mjs'

// Exercise the normal desktop routes on a private display. The vision and OCR
// providers point at loopback even if the developer has a configured .env.
export const offlineEnv = {
  ...process.env,
  OPENAI_API_KEY: '',
  DEEPSEEK_API_KEY: '',
  GEMINI_API_KEY: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_BASE_URL: '',
  CHAT_BASE_URL: 'http://127.0.0.1:1/v1',
  CHAT_MODEL: 'fixture-vision',
  CHAT_API_KEY: '',
  BASE_URL: 'http://127.0.0.1:1/v1',
  AUTH_TOKEN: 'fixture-only',
  SKYDIVE_MODEL: 'deepseek-v4.1-flash',
  SKYDIVE_PROVIDER: '',
  SKYDIVE_CODEX_ENABLED: '0',
  SKYDIVE_CLI_PROVIDER: '',
  SKYDIVE_OCR_LANG: 'eng',
  VALEN_DISABLED: '1',
  SKYDIVE_AX_TREE: '0',
  SKYDIVE_WS_HUB: '',
  SKYDIVE_UI_CARD_URL: '',
}

// Feed one step of the offline grammar through the real model transport.
// The application must still locate labels, request approval and dispatch input.
export async function fixtureModel({ observeOnly = false } = {}) {
  const requests = []
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') return response.writeHead(404).end()
    try {
      const { messages } = await json(request)
      const content = messages.at(-1).content
      if (Array.isArray(content)) assert.match(content[1].image_url.url, /^data:image\//)
      const { currentRequest, completedActions, step } = JSON.parse(Array.isArray(content) ? content[0].text : content)
      // Dialogue turns omit completedActions. The fixture emits exactly one action per round.
      requests.push(currentRequest)
      const next = observeOnly ? { name: 'done', text: 'Received' } : planLocal(currentRequest)[completedActions?.length ?? step - 1]
      const actions = [next.name === 'locate' ? { name: next.gesture, label: next.label } : next]
      response.setHeader('Content-Type', 'application/json')
      response.end(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ actions }) }, finish_reason: 'stop' }] }),
      )
    } catch (error) {
      console.error('Fixture planning failed', error.message)
      response.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  server.unref()
  const url = 'http://127.0.0.1:' + server.address().port + '/v1'
  return { requests, env: { ...offlineEnv, CHAT_BASE_URL: url, BASE_URL: url }, close: () => server.close() }
}

export async function configureDesktop(app, page, { crop, ocr, guide = false, dryRun = false, live = false } = {}) {
  await page.waitForSelector('body[data-ready=yes]')
  const region =
    crop &&
    (await app.evaluate(({ screen }, crop) => {
      const { id, scaleFactor, bounds } = screen.getPrimaryDisplay()
      return { ...crop, displayId: id, scale: scaleFactor, screenWidth: bounds.width, screenHeight: bounds.height }
    }, crop))
  const settings = await page.evaluate(
    async ({ region, ocr, guide, dryRun, live }) => {
      const result = await window.sky.call('configure', {
        desktop: true,
        mode: 'vision',
        modelSlot: live ? undefined : ocr ? 'primary' : 'chat',
        dryRun,
        region,
        guide,
        askPolicy: 'always',
      })
      if (result?.error) throw Error(result.error)
      return (await window.sky.call('boot')).settings
    },
    { region, ocr, guide, dryRun, live },
  )
  assert.equal(settings.desktop, true)
  assert.equal(settings.askPolicy, 'always')
  assert.equal(settings.guide, guide)
  if (ocr) assert.equal(settings.localOcr, true)
  if (crop) assert.deepEqual(settings.region, region)
  assert.equal(settings.dryRun, dryRun)
  await page.waitForSelector('body.desktop #prompt')
  return settings
}

// Wait until a cold CPU decoder can consume a non-looping audio fixture.
export async function waitForSpeech(page) {
  await page.waitForFunction(async () => {
    const { speechState } = await window.sky.call('installVoice', 'watch')
    return speechState === 'warm'
  }, null, { timeout: 60000, polling: 200 })
}

// A valid SVG can still be behind the target window on X11. Check both its
// center and the painted lower edge on the composited, unscaled display.
export async function checkDesktopMark(app, target) {
  const overlay = app.windows().find((w) => w.url().includes('overlay.html'))
  const mark = overlay.locator('ellipse, rect').first()
  await mark.waitFor({ state: 'visible', timeout: 3000 })
  const { x, y, bottom, rgb } = await mark.evaluate((node) => {
    const box = node.getBoundingClientRect()
    return {
      x: window.screenX + box.left + box.width / 2,
      y: window.screenY + box.top + box.height / 2,
      bottom: window.screenY + box.bottom,
      rgb: getComputedStyle(node).stroke.match(/\d+/g).map(Number),
    }
  })
  const centered = await target.evaluate(
    (node, { x, y }) => {
      const box = node.getBoundingClientRect()
      x -= window.screenX
      y -= window.screenY + window.outerHeight - window.innerHeight
      return x >= box.left && x < box.right && y >= box.top && y < box.bottom
    },
    { x, y },
  )
  assert.ok(centered, 'Marker missed the target control')
  await overlay.waitForTimeout(240)
  const painted = await app.evaluate(
    async ({ desktopCapturer, screen }, { x, bottom, rgb }) => {
      const [source] = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: screen.getPrimaryDisplay().size,
      })
      const edge = source.thumbnail.crop({ x: Math.round(x) - 3, y: Math.round(bottom) - 3, width: 7, height: 7 })
      // NativeImage stores X11 pixels in BGRA order.
      return edge.toBitmap().includes(Buffer.from(rgb.reverse()))
    },
    { x, bottom, rgb },
  )
  assert.ok(painted, 'Marker is obscured. Run a window manager and compositor on the private display.')
}
