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
              settings: { mode: 'vision', desktop: true, guide: false, speed: 'fast', askPolicy: 'turbo' },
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

    // Antigravity-style Local Permissions pill + tight single-line dropdown menu (always / turbo / guide) & zero native title tooltip
    assert.equal(await page.locator('#copyAnswerBtn').count(), 0)
    assert.equal(await page.locator('#modePill').isVisible(), true)
    assert.equal(await page.locator('#modePill').getAttribute('title'), null)
    assert.equal(await page.locator('#modePill').getAttribute('data-safety'), 'turbo')
    assert.equal(await page.locator('#modePopover').isHidden(), true)
    await page.locator('#modePill').click()
    assert.equal(await page.locator('#modePopover').isVisible(), true)
    assert.equal(await page.locator('#modePopover .modeOption').count(), 3)
    const popoverMetrics = await page.evaluate(() => {
      const pop = document.getElementById('modePopover')
      const descs = [...pop.querySelectorAll('.modeOptionDesc')].map((el) => el.offsetHeight)
      return { width: pop.offsetWidth, maxDescHeight: Math.max(...descs) }
    })
    assert.ok(popoverMetrics.width <= 350, `Expected compact max-content popover (${locale}): ${popoverMetrics.width}px`)
    assert.ok(popoverMetrics.maxDescHeight <= 22, `Expected single-line descriptions (${locale}): ${popoverMetrics.maxDescHeight}px`)
    await page.locator('#modePopover [data-mode-option="always"]').click()
    assert.equal(await page.locator('#modePopover').isHidden(), true)
    assert.equal(await page.locator('#modePill').getAttribute('data-safety'), 'always')
    await page.locator('#modePill').click()
    await page.locator('#modePopover [data-mode-option="guide"]').click()
    assert.equal(await page.locator('#modePill').getAttribute('data-safety'), 'guide')
    await page.locator('#modePill').click()
    await page.locator('#modePopover [data-mode-option="turbo"]').click()
    assert.equal(await page.locator('#modePill').getAttribute('data-safety'), 'turbo')

    // Tab-less single-page 4-item Settings (Safety card removed)
    await page.locator('#config').click()
    assert.equal(await page.locator('#settings').isVisible(), true)
    assert.equal(await page.locator('#settings [role=tablist]').count(), 0)
    assert.equal(await page.locator('#settingsItemSafety').count(), 0)
    assert.equal(await page.locator('#settings .settingsCard').count(), 4)
    assert.equal(await page.locator('#settings [data-shortcut-slot]').count(), 2)
    assert.equal(await page.locator('#openAtLogin').isVisible(), true)

    assert.deepEqual(errors, [])
    await page.close()
  }

  await t.test('the / picker keeps keyboard selection in view and opens it on Enter', async () => {
    const page = await browser.newPage()
    await page.addInitScript(() => {
      const workflows = Array.from({ length: 12 }, (_, i) => ({
        id: `plan-${i + 1}`,
        name: `Plan ${i + 1}`,
        steps: [{ name: 'type', text: '{{title}}' }],
      }))
      localStorage.setItem('skydive_workflows_v1', JSON.stringify({ version: 1, workflows }))
    })
    await page.goto(`${origin}/ui/index.html`)
    await page.waitForSelector('body[data-ready=yes]')
    await page.locator('#prompt').fill('/')
    const selected = page.locator('#wfSlashList .wfSlashRow[data-selected=yes]')
    for (const [key, name] of [
      ['ArrowDown', 'Plan 2'],
      ['ArrowUp', 'Plan 1'],
      ['ArrowUp', 'Plan 12'],
      ['ArrowDown', 'Plan 1'],
      ['ArrowUp', 'Plan 12'],
    ]) {
      await page.keyboard.press(key)
      assert.equal(await selected.locator('.wfSlashName').innerText(), name)
      const visible = await selected.evaluate((row) => {
        const list = row.parentElement.getBoundingClientRect()
        const rect = row.getBoundingClientRect()
        return rect.top >= list.top && rect.bottom <= list.bottom
      })
      assert.ok(visible, `${name} out of view after ${key}`)
      assert.equal(await page.evaluate(() => document.activeElement.id), 'prompt')
    }
    await page.keyboard.press('Enter')
    await page.locator('#wfParamView').waitFor({ state: 'visible' })
    assert.equal(await page.locator('#wfParamTitle').innerText(), 'Plan 12')
    await page.close()
  })
})
