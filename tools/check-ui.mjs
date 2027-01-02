import { chromium } from 'playwright-core'
import { start } from './demo.mjs'
import { observeWorkflowForm } from './workflow-form.mjs'
import { checkIncrementalUI } from './check-incremental-ui.mjs'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const standalone = process.env.SKYDIVE_TEST_URL || pathToFileURL(resolve('out/open-skydive.html')).href
const server = start(0)
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port

function findChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p))
}

const browser = await chromium.launch({ executablePath: findChromium() })
const failures = []

try {
  for (const path of ['/.env', '/desktop/config.mjs', '/.git/config', '/package.json', '/%2e%2e/.env']) {
    assert.equal((await fetch(origin + path)).status, 404)
  }

  const layouts = [
    [origin + '/ui/index.html', 'zh-CN', 1100, 800],
    [standalone, 'en', 1120, 820],
    [standalone, 'zh', 390, 844],
    [standalone, 'en', 390, 844],
    [standalone, 'pt-BR', 390, 844],
  ]

  async function checkWorkflowForms() {
    for (const [fixture, key] of [
      ['studio', 'agenda'],
      ['decision', 'savedDraft'],
    ]) {
      const page = await browser.newPage({ offline: true })
      try {
        for (const ext of ['html', 'js']) {
          const file = fixture + '.' + ext
          await page.route(origin + '/' + file, (route) =>
            route.fulfill({ path: resolve('tools/fixtures', file) }),
          )
        }
        await page.goto(origin + '/' + fixture + '.html')
        const check = await observeWorkflowForm(page, key)
        await check(0)
        await page.evaluate((k) => localStorage.setItem(k, 'null'), key)
        await assert.rejects(check(0), /Unexpected stored draft/)
        await page.evaluate((k) => localStorage.removeItem(k), key)
        if (fixture === 'studio') {
          await page.locator('#evening').click()
          await page.locator('input').fill('Practical Color Theory')
        } else {
          await page.locator('[name=vendor]').fill('Cedar')
          await page.locator('[name=total]').fill('387')
          await page.locator('[name=rationale]').fill('8 x 45 + 27')
        }
        await page.locator('form button').click()
        const first = await check(1)
        assert.ok(first)
        await page.locator('form input').first().press('Enter')
        assert.deepEqual(await check(2), first)
        await assert.rejects(check(1), /Unexpected form submission count/)
        await page.evaluate(() => {
          const replacement = document.createElement('form')
          replacement.addEventListener('submit', (event) => event.preventDefault())
          document.querySelector('form').replaceWith(replacement)
          replacement.requestSubmit()
        })
        assert.deepEqual(await check(3), first)
        await page.evaluate((k) => localStorage.removeItem(k), key)
        await assert.rejects(check(0), /Unexpected form submission count/)
      } finally {
        await page.close()
      }
    }
    console.log('Workflow forms reject duplicate submissions OK')
  }

  async function checkLegacyWorkflowStorage() {
    const page = await browser.newPage({ locale: 'en' })
    const key = 'skydive_workflows_v1'
    const retired = {
      id: 'legacy', name: 'Earlier practice', version: 1, scope: 'canvas',
      steps: [{ name: 'type', target: 'title', text: 'Original text' }],
    }
    const active = {
      id: 'active', name: 'Reusable wait', version: 1, scope: 'any',
      steps: [{ name: 'wait', ms: 120 }],
    }
    try {
      await page.goto(origin + '/ui/index.html')
      await page.evaluate(([key, retired, active]) => {
        localStorage.setItem(key, JSON.stringify({ version: 1, workflows: [retired, active] }))
      }, [key, retired, active])
      await page.reload()
      const prompt = page.locator('#prompt')
      await prompt.waitFor()
      await prompt.fill('/')
      assert.deepEqual(await page.locator('.wfSlashName').allTextContents(), [active.name])
      await page.locator('[data-wf-delete="active"]').click()
      await page.locator('.wfSlashRow').waitFor({ state: 'detached' })
      const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
      assert.deepEqual(stored, { version: 1, workflows: [retired] })
    } finally {
      await page.close()
    }
    console.log('Browser preview preserves earlier workflows after deletion OK')
  }

  async function checkLayout([url, lang, width, height]) {
    if (url.startsWith('file:') && !existsSync('out/open-skydive.html'))
      throw Error('Run npm run build:demo first')
    const page = await browser.newPage({ viewport: { width, height }, locale: lang })
    page.on('console', (m) => {
      if (m.type() === 'error') failures.push(m.text().slice(0, 150))
    })
    page.on('pageerror', (e) => failures.push(e.message))
    const $ = (selector) => page.locator(selector)
    // Open the downloaded file directly so a reload must use the saved language.
    await page.goto(url.startsWith('file:') ? url : url + '?lang=' + lang)
    await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert(await $('#launch').isHidden())
    assert(await $('#panel').isVisible())
    assert.equal(await $('.deskbar').count(), 0)
    assert.equal(await $('#panelToolsMenu').count(), 0)
    assert.equal(await $('#settingsTabs').count(), 0)

    if (process.env.SKYDIVE_SCREENSHOTS) {
      await page.screenshot({ path: process.env.SKYDIVE_SCREENSHOTS + '/ui-' + lang + width + '.png' })
    }
    if (url !== standalone) {
      assert.equal(
        await page.evaluate(async () => {
          const { ink } = await import('/ui/ink.mjs')
          const overlay = document.createElement('div')
          const action = { name: 'mark', shape: 'circle', width: 100, height: 100, x: 500, y: 500 }
          ink(overlay, action)
          overlay.setAttribute('data-dismissible', '')
          ink(overlay, { ...action, preview: true })
          return overlay.querySelectorAll('button').length
        }),
        0,
      )
    }

    await $('#prompt').fill('draft text')
    await $('#prompt').press('Escape')
    assert.equal(await $('#prompt').inputValue(), '')

    // Spotlight compact <-> expanded single-row bar round-trip
    await page.evaluate(() => window.__setSpotlightMode('capsule'))
    assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'capsule')
    assert.equal(await $('#panel').getAttribute('data-spotlight-mode'), 'capsule')
    assert(await $('#panel').isVisible())
    await $('#prompt').focus()
    assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'panel')
    assert.equal(await $('#panel').getAttribute('data-spotlight-mode'), 'panel')

    // `/` workflow menu empty state & close on Escape
    await $('#prompt').fill('/')
    assert(await $('#wfPopover').isVisible())
    assert(await $('#wfSlashEmpty').isVisible())
    await $('#prompt').press('Escape')
    assert(await $('#wfPopover').isHidden())
    assert.equal(await $('#prompt').inputValue(), '')

    // Inline 3-gear safety mode pill & tab-less 4-item single-page Settings
    assert(await $('#modePill').isVisible())
    assert.equal(await $('#modePill').getAttribute('data-safety'), 'turbo')
    await $('#config').press('Enter')
    const focusedId = () => page.evaluate(() => document.activeElement?.id || '')
    assert.equal(await focusedId(), 'closeSettings')
    for (const id of [
      '#settingsItemModel',
      '#settingsItemVoice',
      '#settingsItemShortcuts',
      '#settingsItemGeneral',
    ]) {
      assert(await $(id).isVisible())
    }
    assert.equal(await page.locator('#settingsItemSafety').count(), 0)
    assert.equal(await page.locator('#copyAnswerBtn').count(), 0)
    await page.keyboard.press('Escape')
    assert(await $('#settings').isHidden())
    assert.equal(await focusedId(), 'config')

    // Globe language menu
    const locales = ['en', 'es-419', 'pt-BR', 'zh-CN']
    const langBtn = $('#languageBtn')
    const langPopover = $('#languagePopover')
    await langBtn.click()
    assert(await langPopover.isVisible())
    assert.deepEqual(
      await langPopover.locator('.langOption span').allTextContents(),
      ['English', 'Español', 'Português', '中文'],
    )
    const popBox = await page.evaluate(() => {
      const b = document.getElementById('languageBtn').getBoundingClientRect()
      const p = document.getElementById('languagePopover').getBoundingClientRect()
      const el = document.getElementById('languagePopover')
      return {
        btnBottom: b.bottom,
        popTop: p.top,
        popBottom: p.bottom,
        vh: innerHeight,
        scrollH: el.scrollHeight,
        clientH: el.clientHeight,
      }
    })
    assert.ok(popBox.popTop >= popBox.btnBottom && popBox.popBottom <= popBox.vh && popBox.scrollH <= popBox.clientH + 1)
    await page.keyboard.press('Escape')
    assert(await langPopover.isHidden())

    const current = lang.slice(0, 2)
    assert.equal(await $('#language').inputValue(), current)
    const first = current === 'pt' ? 'en' : 'pt-BR'
    const targets = [
      first,
      ...locales.filter((l) => l !== first && !l.startsWith(current)),
      locales.find((l) => l.startsWith(current)),
    ]
    for (const nextLang of targets) {
      await $('#languageBtn').click()
      await $('#languagePopover').locator(`.langOption[data-lang="${nextLang.slice(0, 2)}"]`).click()
      await page.waitForFunction(
        (l) => document.documentElement.lang === l && document.body.dataset.ready === 'yes',
        nextLang,
        { timeout: 5000 },
      )
      assert.equal(await $('#language').inputValue(), nextLang.slice(0, 2))
      assert.equal(await page.evaluate(() => localStorage.getItem('language')), nextLang.slice(0, 2))
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    }
    console.log(lang, width, url === standalone ? 'standalone' : 'dev server', 'OK')
    await page.close()
  }

  async function checkSpanishDemo() {
    if (!existsSync('out/open-skydive.html')) throw Error('Run npm run build:demo first')
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'es-419' })
    page.on('console', (m) => {
      if (m.type() === 'error') failures.push(m.text().slice(0, 150))
    })
    page.on('pageerror', (e) => failures.push(e.message))
    const $ = (selector) => page.locator(selector)
    await page.goto(standalone + '?lang=es-419')
    await page.waitForSelector('html[lang="es-419"] body[data-ready=yes]', { timeout: 5000 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert(await $('#panel').isVisible())
    await $('#config').click()
    assert.equal(await $('#settingsHeading').innerText(), 'Configuración')
    await $('#closeSettings').click()
    console.log('es-419 1120 standalone demo OK')
    await page.close()
  }

  await checkWorkflowForms()
  await checkLegacyWorkflowStorage()
  await Promise.all([
    ...layouts.map(checkLayout),
    checkSpanishDemo(),
    checkIncrementalUI(browser, origin, 'en'),
    checkIncrementalUI(browser, origin, 'zh'),
  ])
  assert.deepEqual(failures, [])
} finally {
  await browser.close()
  server.close()
}
