import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { once } from 'node:events'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { root } from '../tools/stage-app.mjs'
import { start } from '../tools/demo.mjs'

test('ui/app.mjs and ui/style.css bundle cleanly for browser with zero node:* imports', async () => {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['ui/app.mjs', 'ui/style.css'],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
    outdir: 'out/check-ui-integration',
  })
  assert.equal(result.errors.length, 0)
  for (const input of Object.keys(result.metafile.inputs)) {
    assert.equal(input.startsWith('node:'), false, `Unexpected Node import in UI bundle: ${input}`)
  }
})

test('Single-Row Spotlight, / workflow popover, and tab-less 5-item Settings render cleanly across locales', async (t) => {
  const chrome = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ]
    .filter(Boolean)
    .find(existsSync)
  if (!chrome) {
    t.skip('Chromium not installed locally')
    return
  }

  const server = start(0)
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ executablePath: chrome })
  t.after(() => browser.close())

  for (const locale of ['zh-CN', 'en-US', 'es', 'pt-BR']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 680 }, locale })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript(() => {
      let savedWorkflows = [
        {
          id: 'wf-weekly',
          name: '整理周报',
          description: '汇总本周进度',
          scope: 'desktop',
          params: [],
          steps: [{ action: { name: 'click', x: 300, y: 300 } }],
          updatedAt: '2026-12-30T00:00:00.000Z',
        },
      ]
      window.sky = {
        listen: () => () => {},
        audio: () => {},
        reply: () => {},
        call: async (op, data) => {
          if (op === 'boot') {
            return {
              platform: 'darwin',
              macOnboarding: false,
              voice: true,
              canInstallVoice: true,
              speechPack: 'zh-en',
              speechPacks: [{ id: 'zh-en', installed: true, active: true, bundled: true, bytes: 180_000_000 }],
              defaultVisionSlot: 'gemini',
              gemini: { model: 'gemini-helium', endpoint: 'https://generativelanguage.googleapis.com' },
              displays: [{ id: '1', primary: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
              connection: { canPersist: true, source: 'saved', unreadable: false, hasSaved: true },
              settings: { mode: 'vision', desktop: true, guide: false, speed: 'fast', askPolicy: 'smart' },
              shortcuts: {
                supported: true,
                globalPttSupported: true,
                globalPttEnabled: true,
                active: { toggle: 'CommandOrControl+Space', globalPtt: 'CommandOrControl+Shift+Space' },
                defaults: { toggle: 'CommandOrControl+Space', globalPtt: 'CommandOrControl+Shift+Space' },
                status: {},
              },
              capsule: { mode: 'panel', popoverDirection: 'down' },
              updater: { version: '0.6.7', phase: 'idle' },
            }
          }
          if (op === 'workflowList') return savedWorkflows
          if (op === 'workflowDelete') {
            savedWorkflows = savedWorkflows.filter((w) => w.id !== data)
            return { removed: true, workflows: savedWorkflows }
          }
          if (op === 'tray') return { openAtLogin: false, canOpenAtLogin: true }
          if (op === 'capsuleMode') return { mode: data?.mode || 'panel' }
          return {}
        },
      }
    })

    await page.goto(`${origin}/ui/index.html?lang=${locale}`)
    await page.waitForSelector('body[data-ready=yes]')

    // Zero .deskbar or 2nd-level tools menu
    assert.equal(await page.locator('.deskbar').count(), 0)
    assert.equal(await page.locator('#panelToolsMenu').count(), 0)
    assert.equal(await page.locator('#deskConnectAiBtn').count(), 0)
    assert.equal(await page.locator('#panel').isVisible(), true)

    // Typing / opens minimal workflow popover
    await page.locator('#prompt').fill('/')
    assert.equal(await page.locator('#wfPopover').isVisible(), true)
    assert.equal(await page.locator('#wfSlashList .wfSlashRow').count(), 1)
    await page.locator('#prompt').fill('')

    // Tab-less single-page 5-item Settings
    await page.locator('#config').click()
    assert.equal(await page.locator('#settings').isVisible(), true)
    assert.equal(await page.locator('#settings [role=tablist]').count(), 0)
    assert.equal(await page.locator('#settings .settingsCard').count(), 5)
    assert.equal(await page.locator('#settings [data-shortcut-slot]').count(), 2)
    assert.equal(await page.locator('#safetySegment [data-safety]').count(), 3)
    assert.equal(await page.locator('#openAtLogin').isVisible(), true)

    assert.deepEqual(errors, [])
    await page.close()
  }
})
