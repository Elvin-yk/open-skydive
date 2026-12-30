// Real Electron main-process window lifecycle, 4-case dirty-profile upgrade matrix,
// Spotlight compact/expand round-trip, 5-item Settings, 4-row tray, and 1040x760 + 1000x720 geometry assertions.
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { buildTrayMenuTemplate } from '../desktop/tray.mjs'
import { FULL_PANEL_WIDTH, SPOTLIGHT_COMPACT_WIDTH } from '../desktop/capsule-layout.mjs'

const root = resolve(import.meta.dirname, '..')

const CLEAN_ENV = {
  BASE_URL: '',
  AUTH_TOKEN: '',
  OPENAI_BASE_URL: '',
  OPENAI_API_KEY: '',
  SKYDIVE_PROVIDER: '',
  SKYDIVE_MODEL: '',
  DEEPSEEK_API_KEY: '',
  GEMINI_API_KEY: '',
  GEMINI_MODEL: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_MODEL: '',
  CHAT_BASE_URL: '',
  CHAT_API_KEY: '',
  CHAT_MODEL: '',
  OPENROUTER_API_KEY: '',
  OPENROUTER_MODEL: '',
  SKYDIVE_CODEX_ENABLED: '',
  SKYDIVE_CODEX_MODEL: '',
  VALEN_API_KEY: '',
}

function assertZeroOrphanCssIds() {
  const html =
    readFileSync(join(root, 'ui/index.html'), 'utf8') + '\n' + readFileSync(join(root, 'ui/overlay.html'), 'utf8')
  const htmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))
  const orphans = []
  for (const cssFile of ['ui/style.css', 'ui/ink.css']) {
    const css = readFileSync(join(root, cssFile), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/(?<![0-9a-zA-Z_-])#([a-zA-Z][a-zA-Z0-9_-]*)\b/g)) {
      const id = m[1]
      if (/^[0-9a-fA-F]{3,8}$/.test(id)) continue
      if (!htmlIds.has(id)) orphans.push(`${cssFile}:#${id}`)
    }
  }
  assert.deepEqual([...new Set(orphans)], [], `Found orphan #id CSS rules: ${orphans.join(', ')}`)
}

function assertFourRowTrayMenus() {
  for (const [locale, expected] of [
    ['zh', ['唤出 / 收起 Open Skydive', '框选工作区…', '设置…', '退出']],
    ['en', ['Show / Hide Open Skydive', 'Select Workspace…', 'Settings…', 'Quit']],
    ['es', ['Mostrar / Ocultar Open Skydive', 'Seleccionar área…', 'Ajustes…', 'Salir']],
    ['pt', ['Mostrar / Ocultar Open Skydive', 'Selecionar área…', 'Configurações…', 'Sair']],
  ]) {
    const items = buildTrayMenuTemplate({ language: locale })
    assert.deepEqual(
      items.map((i) => i.label),
      expected,
    )
  }
}

function launchRealElectron(profileDir, { lang = 'zh-CN', env = {} } = {}) {
  const exe = process.env.SKYDIVE_TEST_EXECUTABLE
  const flags = [
    '--user-data-dir=' + profileDir,
    '--lang=' + lang,
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--use-fake-device-for-media-stream',
  ]
  if (process.platform === 'linux') flags.push('--password-store=basic')
  if (process.platform === 'darwin') flags.push('--use-mock-keychain')
  if (process.env.SKYDIVE_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox')
  const localeEnv =
    process.platform === 'linux'
      ? { LANG: lang.startsWith('zh') ? 'zh_CN.UTF-8' : 'C', LC_ALL: lang.startsWith('zh') ? 'zh_CN.UTF-8' : 'C' }
      : {}
  return _electron.launch({
    executablePath: exe || createRequire(import.meta.url)('electron'),
    chromiumSandbox: process.env.SKYDIVE_TEST_SANDBOX === '1',
    args: exe ? flags : [...flags, root],
    env: { ...process.env, ...localeEnv, ...CLEAN_ENV, ...env },
    timeout: 30000,
  })
}

async function readMainWindowState(app) {
  return app.evaluate(({ BrowserWindow }) => {
    const win =
      BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html')) ||
      BrowserWindow.getAllWindows()[0]
    return {
      bounds: win.getBounds(),
      min: win.getMinimumSize(),
      max: win.getMaximumSize(),
      minimized: win.isMinimized(),
      maximized: win.isMaximized(),
      resizable: win.isResizable(),
      visible: win.isVisible(),
    }
  })
}

async function stubMacPermissions(app, granted) {
  if (process.platform !== 'darwin') return
  await app.evaluate(({ systemPreferences }, ok) => {
    globalThis.__mockPermGranted = Boolean(ok)
    systemPreferences.isTrustedAccessibilityClient = () => globalThis.__mockPermGranted
    systemPreferences.getMediaAccessStatus = (kind) =>
      (kind === 'screen' || kind === 'microphone') && globalThis.__mockPermGranted ? 'granted' : 'not-determined'
  }, granted)
}

export async function assertWizardStepGeometry(page, label, baselineStepsY = null) {
  const m = await page.evaluate(() => {
    const pane = document.querySelector('.launchPane')
    const card = document.querySelector('.launchContent')
    const hdr = document.querySelector('header.studio')
    const steps = document.getElementById('wizardSteps')
    const cardRect = card.getBoundingClientRect()
    const hdrRect = hdr.getBoundingClientRect()
    const stepsRect = steps.getBoundingClientRect()

    const rows = []
    for (const sel of [
      '.wizFooter',
      '.connFooterBar',
      '.step2HeaderRow',
      '.apiBaseHeader',
      '.launchConnectedHead',
    ]) {
      for (const row of document.querySelectorAll(sel)) {
        if (row.offsetParent === null) continue
        if (sel === '.step2HeaderRow' && row.dataset.centered === 'yes') continue
        const rowRect = row.getBoundingClientRect()
        const kids = [...row.children].filter(
          (el) => el.offsetParent !== null && getComputedStyle(el).display !== 'none',
        )
        const leaves = []
        for (const k of kids) {
          const inner = [...k.querySelectorAll('button, label, h1, .authModeTabs, .protoPill')].filter(
            (e) => e.offsetParent !== null,
          )
          if (inner.length > 0 && !k.matches('button, label, h1')) leaves.push(...inner)
          else leaves.push(k)
        }
        const items = leaves.map((el) => {
          const r = el.getBoundingClientRect()
          return {
            id: el.id || el.className || el.tagName,
            cy: r.top + r.height / 2,
            left: r.left,
            right: r.right,
            top: r.top,
          }
        })
        const cys = items.map((i) => i.cy)
        const delta = cys.length > 1 ? Math.max(...cys) - Math.min(...cys) : 0
        rows.push({
          sel,
          height: rowRect.height,
          delta,
          firstLeft: items[0]?.left ?? null,
          lastRight: items.at(-1)?.right ?? null,
          items,
        })
      }
    }

    const protoPills = [...document.querySelectorAll('#launchProtocolBar .protoPill')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => Math.round(el.getBoundingClientRect().top))

    return {
      vw: window.innerWidth,
      vh: window.innerHeight,
      docScrollW: document.documentElement.scrollWidth,
      paneScrollH: pane.scrollHeight,
      paneClientH: pane.clientHeight,
      hdrBottom: hdrRect.bottom,
      stepsY: Math.round(stepsRect.top),
      stepsTopRaw: stepsRect.top,
      cardTop: cardRect.top,
      cardBottom: cardRect.bottom,
      cardLeft: cardRect.left,
      cardRight: cardRect.right,
      cardCenter: cardRect.left + cardRect.width / 2,
      protoRows: new Set(protoPills).size,
      rows,
    }
  })

  assert.ok(
    m.docScrollW <= m.vw + 1,
    `[${label}] horizontal overflow: scrollWidth=${m.docScrollW} > innerWidth=${m.vw}`,
  )
  assert.ok(
    m.paneScrollH <= m.paneClientH + 1,
    `[${label}] vertical scroll clipping inside .launchPane: scrollHeight=${m.paneScrollH} > clientHeight=${m.paneClientH}`,
  )
  assert.ok(
    m.stepsTopRaw >= m.hdrBottom,
    `[${label}] #wizardSteps clipped under header: stepsTop=${m.stepsTopRaw} < headerBottom=${m.hdrBottom}`,
  )
  assert.ok(
    m.cardBottom <= m.vh + 1,
    `[${label}] .launchContent bottom clipped by viewport: cardBottom=${m.cardBottom} > innerHeight=${m.vh}`,
  )
  if (baselineStepsY !== null) {
    assert.equal(
      m.stepsY,
      baselineStepsY,
      `[${label}] #wizardSteps jumped vertically: expected Y=${baselineStepsY}, got Y=${m.stepsY}`,
    )
  }
  for (const row of m.rows) {
    assert.ok(
      row.delta <= 2,
      `[${label}] row ${row.sel} vertical center misalignment: delta=${row.delta.toFixed(2)}px (${JSON.stringify(row.items)})`,
    )
    if (row.sel === '.connFooterBar' && row.items.length >= 2) {
      assert.ok(
        row.firstLeft < m.cardCenter,
        `[${label}] .connFooterBar left control not on left side: ${row.firstLeft} >= ${m.cardCenter}`,
      )
      assert.ok(
        m.cardRight - row.lastRight <= 36,
        `[${label}] .connFooterBar primary CTA not right-anchored: cardRight=${m.cardRight}, lastRight=${row.lastRight}`,
      )
    }
    if (row.sel === '.wizFooter' && row.items.length >= 1) {
      assert.ok(
        m.cardRight - row.lastRight <= 36,
        `[${label}] .wizFooter primary CTA not right-anchored: cardRight=${m.cardRight}, lastRight=${row.lastRight}`,
      )
    }
    if (row.sel === '.apiBaseHeader' && m.protoRows > 0) {
      assert.equal(m.protoRows, 1, `[${label}] protocol pills wrapped onto ${m.protoRows} rows`)
      assert.ok(row.height <= 32, `[${label}] .apiBaseHeader wrapped: height=${row.height}`)
    }
  }
  return m.stepsY
}

export async function runRealElectronUxVerification() {
  assertZeroOrphanCssIds()
  assertFourRowTrayMenus()

  const mac = process.platform === 'darwin'

  // =========================================================================
  // 1. Real Electron Window Lifecycle, Geometry & Spotlight Bar Round-Trip
  // =========================================================================
  const lifecycleDir = await mkdtemp(join(tmpdir(), 'skydive-e2e-lifecycle-'))
  let app
  try {
    app = await launchRealElectron(lifecycleDir, { lang: 'zh-CN' })
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.waitForSelector('body[data-ready=yes]')

    const initial = await readMainWindowState(app)
    assert.ok(
      initial.bounds.width >= 960 && initial.bounds.height >= 700,
      `Expected full Studio bounds, got ${JSON.stringify(initial.bounds)}`,
    )
    assert.equal(initial.resizable, true)

    // Minimize -> restore + app.emit('activate') -> display workArea change
    await page.evaluate(() => window.sky.call('minimize'))
    await page.waitForTimeout(220)
    if (mac) {
      await app.evaluate(({ app: electronApp }) => electronApp.emit('activate'))
    } else {
      await app.evaluate(({ BrowserWindow }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
        w?.restore()
        w?.show()
      })
    }
    await page.waitForTimeout(220)
    const afterWake = await readMainWindowState(app)
    assert.equal(afterWake.minimized, false)
    assert.equal(afterWake.bounds.width, initial.bounds.width)
    assert.equal(afterWake.bounds.height, initial.bounds.height)

    // Strict geometric hard assertions across BOTH 1040x760 and 1000x720 viewports
    for (const [vw, vh] of [
      [1040, 760],
      [1000, 720],
    ]) {
      await app.evaluate(
        ({ BrowserWindow, screen }, [w, h]) => {
          const win = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('index.html'))
          const area = screen.getPrimaryDisplay().workArea
          win.setBounds({ x: area.x + 24, y: area.y + 24, width: w, height: h })
        },
        [vw, vh],
      )
      await page.waitForTimeout(120)

      await page.locator('#wizStepTab1').click()
      assert.equal(await page.locator('#workflowsBtn').count(), 0)
      assert.equal(await page.locator('#launchSettings').count(), 0)
      assert.equal(await page.locator('#languageBtn').isVisible(), true)
      await page.locator('#languageBtn').click()
      const langGeo = await page.evaluate(() => {
        const b = document.getElementById('languageBtn').getBoundingClientRect()
        const el = document.getElementById('languagePopover')
        const p = el.getBoundingClientRect()
        const opts = [...el.querySelectorAll('.langOption span')].map((n) => n.textContent)
        return {
          btnBottom: b.bottom,
          popTop: p.top,
          popBottom: p.bottom,
          vh: window.innerHeight,
          scrollH: el.scrollHeight,
          clientH: el.clientHeight,
          opts,
        }
      })
      assert.deepEqual(langGeo.opts, ['English', 'Español', 'Português', '中文'])
      assert.ok(langGeo.popTop >= langGeo.btnBottom)
      assert.ok(langGeo.popBottom <= langGeo.vh)
      assert.ok(langGeo.scrollH <= langGeo.clientH + 1)
      await page.keyboard.press('Escape')

      const baseStepsY = await assertWizardStepGeometry(page, `${vw}x${vh}:step1`)

      await page.locator('#wizStepTab2').click()
      await page.locator('#launchOpenAI').click()
      await assertWizardStepGeometry(page, `${vw}x${vh}:step2-openai`, baseStepsY)

      await page.locator('#launchCustom').click()
      await assertWizardStepGeometry(page, `${vw}x${vh}:step2-proxy`, baseStepsY)

      await page.locator('#launchCodex').click()
      await page.waitForTimeout(80)
      await assertWizardStepGeometry(page, `${vw}x${vh}:step2-cli`, baseStepsY)
      await page.locator('#launchApiKey').click()

      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizFinishDesktop').isDisabled(), true)
      assert.equal(await page.locator('#wizNeedModelBtn').isVisible(), true)
      assert.equal(await page.locator('.shortcutBtn[data-shortcut-slot]').count(), 4) // 2 in wizard + 2 in settings
      await assertWizardStepGeometry(page, `${vw}x${vh}:step3`, baseStepsY)
    }

    // Save a session model -> enter real Desktop Spotlight Bar (dryRun: true) -> test 540px <-> 336px capsule round-trip
    await page.evaluate(async () => {
      await window.sky.call('saveConnection', {
        provider: 'gemini',
        model: 'gemini-helium',
        token: 'AIzaLifecycleTestKey99',
        persist: false,
      })
      await window.sky.call('configure', {
        desktop: true,
        dryRun: true,
        mode: 'vision',
        modelSlot: 'gemini',
        askPolicy: 'smart',
        guide: false,
      })
    })
    await page.waitForSelector('body.desktop')
    await page.waitForTimeout(120)
    assert.equal(await page.locator('#deskConnectAiBtn').count(), 0)
    assert.equal(await page.locator('.deskbar').count(), 0)
    assert.equal(await page.locator('#panelToolsMenu').count(), 0)

    const inPanel = await readMainWindowState(app)
    assert.equal(inPanel.bounds.width, FULL_PANEL_WIDTH)

    // Narrow to compact Spotlight capsule (336px) -> click/focus expands back to 540px
    await page.evaluate(() => window.__setSpotlightMode('capsule'))
    await page.waitForFunction(() => document.body.dataset.shellMode === 'capsule')
    await page.waitForTimeout(120)
    const inCapsule = await readMainWindowState(app)
    assert.equal(inCapsule.bounds.width, SPOTLIGHT_COMPACT_WIDTH)

    await page.locator('#prompt').focus()
    await page.waitForFunction(() => document.body.dataset.shellMode === 'panel')
    await page.waitForTimeout(120)
    const backToPanel = await readMainWindowState(app)
    assert.equal(backToPanel.bounds.width, FULL_PANEL_WIDTH)

    // Open 5-item tab-less Settings popover inside Spotlight window
    await page.locator('#config').click()
    assert.equal(await page.locator('#settings').isVisible(), true)
    assert.equal(await page.locator('#settingsTabs').count(), 0)
    assert.equal(await page.locator('#settings .settingsCard').count(), 5)
    await page.locator('#closeSettings').click()

    // Exit desktop control -> Studio bounds restored cleanly
    await page.evaluate(() => window.sky.call('configure', { mode: 'local', desktop: false }))
    await page.waitForTimeout(120)
    const restored = await readMainWindowState(app)
    assert.ok(restored.bounds.width >= 960 && restored.bounds.height >= 700)
    assert.equal(restored.resizable, true)
    assert.deepEqual(restored.min, [700, 620])

    assert.deepEqual(errors, [])
  } finally {
    await app?.close().catch(() => {})
    await rm(lifecycleDir, { recursive: true, force: true })
  }

  // =========================================================================
  // 2. 4-Case Dirty Profile Matrix (Real Electron Cold-Boot & Upgrade States)
  // =========================================================================
  const dirtyDir = await mkdtemp(join(tmpdir(), 'skydive-e2e-dirty-'))
  try {
    // --- Case 3: Fresh install with missing permissions ---
    app = await launchRealElectron(dirtyDir, { lang: 'zh-CN' })
    let page = await app.firstWindow()
    await page.waitForSelector('body[data-ready=yes]')
    if (mac) {
      await stubMacPermissions(app, false)
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]')
      assert.equal(await page.locator('#welcome').isVisible(), true)
      assert.equal(await page.locator('#wizStepTab1').getAttribute('aria-current'), 'step')
      assert.equal(await page.locator('#wizRecheckPerm').isVisible(), true)
      assert.equal(await page.locator('#wizAccReqBadge').isVisible(), true)
      assert.equal(await page.locator('#wizScreenReqBadge').isVisible(), true)

      await stubMacPermissions(app, true)
      await page.locator('#wizRecheckPerm').click()
      await page.waitForFunction(() => document.getElementById('wizAccBtn')?.dataset.ready === 'yes')
      assert.equal(await page.locator('#wizRecheckPerm').isHidden(), true)
      assert.equal(await page.locator('#wizAccReqBadge').isHidden(), true)
      assert.equal(await page.locator('#wizScreenReqBadge').isHidden(), true)
      await assertWizardStepGeometry(page, 'dirty-case3-step1-granted')
    }

    const bootSnap = await page.evaluate(() => window.sky.call('boot'))
    if (bootSnap.connection.canPersist) {
      await page.evaluate(async () => {
        await window.sky.call('saveConnection', {
          provider: 'gemini',
          model: 'gemini-helium',
          token: 'AIzaRealDirtyMatrixUpgradeKey99',
          persist: true,
        })
        localStorage.setItem('macSetupV4', 'done')
        localStorage.setItem('skydive.onboarding.v5', 'done')
        localStorage.removeItem('skydive.permCheckedOnce')
        localStorage.removeItem('skydive.savedConnectionMeta')
      })
    }
    await app.close()

    if (mac) {
      // --- Case 1a: Old user upgrade + Keychain locked (NO savedConnectionMeta) ---
      app = await launchRealElectron(dirtyDir, { lang: 'zh-CN' })
      await stubMacPermissions(app, true)
      page = await app.firstWindow()
      await page.waitForSelector('body[data-ready=yes]')
      await stubMacPermissions(app, true)
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]')

      assert.equal((await page.evaluate(() => window.sky.call('boot'))).connection.source, 'locked')
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#wizStepTab2').getAttribute('aria-current'), 'step')
      assert.equal(await page.locator('#launchModel').innerText(), '已保存的模型连接')
      assert.equal(await page.locator('#launchLockedBadge').isVisible(), true)
      assert.equal(await page.locator('#launchUnlock').isVisible(), true)
      assert.equal(await page.locator('#launchSwitchConnection').isVisible(), true)
      const step2Y = await assertWizardStepGeometry(page, 'dirty-case1a-locked-no-meta')

      // Unlock backfills skydive.savedConnectionMeta and shows clean "✓ 已连接" card
      await page.locator('#launchUnlock').click()
      await page.waitForFunction(() => document.getElementById('launchModel')?.textContent?.includes('gemini-helium'))
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchReady').isVisible(), true)
      assert.equal(await page.locator('#launchSwitchConnection').isVisible(), true)
      await assertWizardStepGeometry(page, 'dirty-case1a-unlocked-ready', step2Y)
      await app.close()

      // --- Case 1b: Restart with Keychain locked + populated skydive.savedConnectionMeta ---
      app = await launchRealElectron(dirtyDir, { lang: 'zh-CN' })
      await stubMacPermissions(app, true)
      page = await app.firstWindow()
      await page.waitForSelector('body[data-ready=yes]')
      await stubMacPermissions(app, true)
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]')

      assert.equal((await page.evaluate(() => window.sky.call('boot'))).connection.source, 'locked')
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchUnlock').isVisible(), true)
      await assertWizardStepGeometry(page, 'dirty-case1b-locked-with-meta')

      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizardStep3').isVisible(), true)
      assert.equal(await page.locator('#wizFinishDesktop').isDisabled(), true)
      assert.equal(await page.locator('#wizNeedModelBtn').isVisible(), true)
      await page.locator('#wizNeedModelBtn').click()
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)

      await page.evaluate(async () => {
        await window.sky.call('clearConnection')
        localStorage.setItem('macSetupV4', 'done')
        localStorage.setItem('skydive.permCheckedOnce', 'done')
      })
      await app.close()

      // --- Case 2: Halfway-exit restart (permissions granted, NO saved/active model) ---
      app = await launchRealElectron(dirtyDir, { lang: 'zh-CN' })
      await stubMacPermissions(app, true)
      page = await app.firstWindow()
      await page.waitForSelector('body[data-ready=yes]')
      await stubMacPermissions(app, true)
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]')

      const case2Boot = await page.evaluate(() => window.sky.call('boot'))
      assert.equal(case2Boot.defaultVisionSlot, null)
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#wizStepTab2').getAttribute('aria-current'), 'step')
      assert.equal(await page.locator('#launchCredentials').isVisible(), true)
      await app.close()
    }

    // --- Case 4: Permissions granted + Model unlocked & ready ---
    app = await launchRealElectron(dirtyDir, {
      lang: 'zh-CN',
      env: { GEMINI_API_KEY: 'AIzaReadyConsoleFixture99', GEMINI_MODEL: 'gemini-helium' },
    })
    if (mac) await stubMacPermissions(app, true)
    page = await app.firstWindow()
    await page.waitForSelector('body[data-ready=yes]')
    if (mac) {
      await stubMacPermissions(app, true)
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]')
      await page.locator('#wizStepTab2').click()
      assert.equal(await page.locator('#launchConnected').isVisible(), true)
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchReady').innerText(), '✓ 已连接')
      assert.equal(await page.locator('#launchSwitchConnection').isVisible(), true)
      const readyY = await assertWizardStepGeometry(page, 'dirty-case4-step2-connected')

      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizFinishDesktop').isEnabled(), true)
      assert.equal(await page.locator('#wizFinishDesktop').innerText(), '开始使用')
      assert.equal(await page.locator('#wizNeedModelBtn').isHidden(), true)
      await assertWizardStepGeometry(page, 'dirty-case4-step3-ready', readyY)
    }
    await app.close()
  } finally {
    await app?.close().catch(() => {})
    await rm(dirtyDir, { recursive: true, force: true })
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runRealElectronUxVerification()
  console.log('verify-electron-ux OK')
}
