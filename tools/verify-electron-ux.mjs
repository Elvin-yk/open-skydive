// Real Electron main-process window lifecycle, 4-case dirty-profile upgrade matrix,
// and 1040x760 + 1000x720 strict geometric layout assertions.
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const root = resolve(import.meta.dirname, '..')

const CLEAN_ENV = {
  BASE_URL: '',
  AUTH_TOKEN: '',
  OPENAI_BASE_URL: '',
  OPENAI_API_KEY: '',
  OPENAI_REALTIME_MODEL: '',
  OPENAI_REALTIME_VOICE: '',
  SKYDIVE_PROVIDER: '',
  SKYDIVE_MODEL: '',
  SKYDIVE_ALTERNATE_MODEL: '',
  SKYDIVE_EFFORT: '',
  DEEPSEEK_API_KEY: '',
  GEMINI_API_KEY: '',
  GEMINI_MODEL: '',
  GEMINI_LIVE_MODEL: '',
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_MODEL: '',
  CHAT_BASE_URL: '',
  CHAT_API_KEY: '',
  CHAT_MODEL: '',
  OPENROUTER_API_KEY: '',
  OPENROUTER_MODEL: '',
  SKYDIVE_CODEX_ENABLED: '',
  SKYDIVE_CODEX_MODEL: '',
  SKYDIVE_CODEX_EFFORT: '',
  DASHSCOPE_API_KEY: '',
  DASHSCOPE_WORKSPACE_ID: '',
  QWEN_REALTIME_URL: '',
  QWEN_REALTIME_MODEL: '',
  VALEN_API_KEY: '',
  DECISION_BASE_URL: '',
  DECISION_API_KEY: '',
  TYPESAFE_API_KEY: '',
  JEV_API_KEY: '',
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
    if ((row.sel === '.wizFooter' || row.sel === '.connFooterBar') && row.items.length >= 2) {
      assert.ok(
        row.firstLeft < m.cardCenter,
        `[${label}] ${row.sel} left auxiliary control not on left side: ${row.firstLeft} >= ${m.cardCenter}`,
      )
      assert.ok(
        m.cardRight - row.lastRight <= 36,
        `[${label}] ${row.sel} primary CTA not right-anchored: cardRight=${m.cardRight}, lastRight=${row.lastRight}`,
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
  const mac = process.platform === 'darwin'

  // =========================================================================
  // 1. Real Electron Window Lifecycle & 1040x760 / 1000x720 Geometry Suite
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
    assert.ok(initial.bounds.width >= 960 && initial.bounds.height >= 700, `Expected full Studio bounds, got ${JSON.stringify(initial.bounds)}`)
    assert.equal(initial.resizable, true)
    assert.notDeepEqual(initial.max, [510, 144])

    // Minimize -> restore + app.emit('activate') -> summon wake -> display workArea change -> maximize/unmaximize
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
    assert.notDeepEqual(afterWake.max, [510, 144])

    // Simulate OS display workArea change while in Studio window
    await app.evaluate(({ screen }) => {
      const primary = screen.getPrimaryDisplay()
      screen.emit('display-metrics-changed', {}, primary, ['workArea'])
    })
    await page.waitForTimeout(100)
    const afterDisplay = await readMainWindowState(app)
    assert.equal(afterDisplay.bounds.width, initial.bounds.width)
    assert.equal(afterDisplay.bounds.height, initial.bounds.height)

    // Strict geometric hard assertions across BOTH 1040x760 and 1000x720 compact laptop viewports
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
      assert.equal(await page.locator('#workflowsBtn').isHidden(), true, `[${vw}x${vh}] #workflowsBtn must be hidden on onboarding`)
      assert.equal(await page.locator('#launchSettings').isHidden(), true, `[${vw}x${vh}] #launchSettings must be hidden on onboarding`)
      assert.equal(await page.locator('#languageBtn').isVisible(), true, `[${vw}x${vh}] #languageBtn must be visible`)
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
      assert.ok(langGeo.popTop >= langGeo.btnBottom, `[${vw}x${vh}] Language popover must open downward`)
      assert.ok(langGeo.popBottom <= langGeo.vh, `[${vw}x${vh}] Language popover clipped by bottom`)
      assert.ok(langGeo.scrollH <= langGeo.clientH + 1, `[${vw}x${vh}] Language popover must not scroll`)
      await page.keyboard.press('Escape')

      const baseStepsY = await assertWizardStepGeometry(page, `${vw}x${vh}:step1-missing`)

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
      await assertWizardStepGeometry(page, `${vw}x${vh}:step3`, baseStepsY)
    }

    // Right-docked Settings (all 4 tabs) & Workflows drawers fit viewport cleanly from dock
    await page.evaluate(() => window.__openDockForTest())
    await page.locator('#config').click()
    assert.equal(await page.locator('#settings').isVisible(), true)
    for (const tabId of ['#tabGeneral', '#tabPermissions', '#tabModels', '#tabExtensions']) {
      await page.locator(tabId).click()
      const drawerOk = await page.evaluate(() => {
        const r = document.getElementById('settings').getBoundingClientRect()
        return r.top >= -1 && r.bottom <= window.innerHeight + 1 && Math.abs(window.innerWidth - r.right) <= 2
      })
      assert.equal(drawerOk, true, `Settings drawer ${tabId} out of viewport`)
    }
    await page.locator('#closeSettings').click()

    await page.locator('#workflowsBtn').click()
    assert.equal(await page.locator('#workflowsPanel').isVisible(), true)
    const wfOk = await page.evaluate(() => {
      const r = document.getElementById('workflowsPanel').getBoundingClientRect()
      return r.top >= -1 && r.bottom <= window.innerHeight + 1 && Math.abs(window.innerWidth - r.right) <= 2
    })
    assert.equal(wfOk, true, `Workflows drawer out of viewport`)
    await page.locator('#closeWorkflows').click()

    // Desktop Floating Bar / Capsule <-> Studio Window Round-Trip (real IPC & BrowserWindow bounds)
    assert.equal(await page.locator('#deskConnectAiBtn').count(), 0)
    await page.evaluate(() =>
      window.sky.call('configure', {
        desktop: true,
        dryRun: true,
        mode: 'local',
        speed: 'normal',
        guide: false,
      }),
    )
    await page.waitForSelector('body.desktop')
    const inPanel = await readMainWindowState(app)
    assert.equal(inPanel.bounds.width, 510)

    // Narrow to capsule -> verify capsule pill width -> expand back to panel
    await page.locator('#narrowCapsule').click()
    await page.waitForFunction(() => document.body.dataset.shellMode === 'capsule')
    await page.waitForTimeout(100)
    const inCapsule = await readMainWindowState(app)
    assert.equal(inCapsule.bounds.width, 312)

    await page.locator('.skydive-capsule-root .skydive-capsule-expand').click()
    await page.waitForFunction(() => document.body.dataset.shellMode === 'panel')
    await page.waitForTimeout(100)
    const backToPanel = await readMainWindowState(app)
    assert.equal(backToPanel.bounds.width, 510)

    // Exit desktop control via #leave -> Studio bounds & min/max unlocked & maximize/unmaximize work!
    await page.locator('#leave').click()
    await page.waitForFunction(() => document.body.classList.contains('starting') && !document.getElementById('launch').hidden)
    await page.waitForTimeout(120)
    const restored = await readMainWindowState(app)
    assert.ok(restored.bounds.width >= 960 && restored.bounds.height >= 700, `Expected restored Studio bounds, got ${JSON.stringify(restored.bounds)}`)
    assert.equal(restored.resizable, true)
    assert.deepEqual(restored.min, [700, 620])
    assert.notDeepEqual(restored.max, [510, 144])
    assert.notDeepEqual(restored.max, [312, 52])

    // Verify maximize() / unmaximize() after leaving panel/capsule never snaps back to 510px
    const workArea = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    if (workArea.width > restored.bounds.width + 40) {
      await page.evaluate(() => window.sky.call('maximize'))
      await page.waitForTimeout(220)
      const zoomed = await readMainWindowState(app)
      assert.ok(zoomed.bounds.width > 960 && zoomed.bounds.width >= restored.bounds.width, `Maximize collapsed after panel exit: ${JSON.stringify(zoomed.bounds)}`)
      await page.evaluate(() => window.sky.call('maximize'))
      await page.waitForTimeout(220)
      const unzoomed = await readMainWindowState(app)
      assert.ok(unzoomed.bounds.width >= 960 && unzoomed.bounds.height >= 700)
    }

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

      // Grant required permissions -> Required badges & Recheck hide; badge is flat read-only
      await stubMacPermissions(app, true)
      await page.locator('#wizRecheckPerm').click()
      await page.waitForFunction(() => document.getElementById('wizAccBtn')?.dataset.ready === 'yes')
      assert.equal(await page.locator('#wizRecheckPerm').isHidden(), true)
      assert.equal(await page.locator('#wizAccReqBadge').isHidden(), true)
      assert.equal(await page.locator('#wizScreenReqBadge').isHidden(), true)
      const pointerEvents = await page.evaluate(() => getComputedStyle(document.getElementById('wizAccBtn')).pointerEvents)
      assert.equal(pointerEvents, 'none')
      await assertWizardStepGeometry(page, 'dirty-case3-step1-granted')
    }

    // Seed real encrypted connection.json + legacy macSetupV4='done' WITHOUT skydive.savedConnectionMeta (Case 1a)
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
      // --- Case 1a: Old user upgrade + Keychain locked (NO savedConnectionMeta in localStorage) ---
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
      assert.equal(await page.locator('#launchLockedHint').isVisible(), true)
      assert.equal(await page.locator('#launchUnlock').isVisible(), true)
      assert.equal(await page.locator('#launchSwitchConnection').isVisible(), true)
      assert.equal(await page.locator('#launchScopeFooter').isHidden(), true)
      await assertWizardStepGeometry(page, 'dirty-case1a-locked-no-meta')

      // Unlock backfills skydive.savedConnectionMeta and transitions cleanly to Ready Console
      await page.locator('#launchUnlock').click()
      await page.waitForFunction(() => document.getElementById('launchModel')?.textContent?.includes('gemini-helium'))
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchReady').isVisible(), true)
      assert.equal(await page.locator('#launchStart').isEnabled(), true)
      await assertWizardStepGeometry(page, 'dirty-case1a-unlocked-ready')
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
      assert.equal(await page.locator('#launchScopeFooter').isHidden(), true)
      await assertWizardStepGeometry(page, 'dirty-case1b-locked-with-meta')

      // Verify top step navigation works in locked state and Step 3 disables Get Started until unlocked
      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizardStep3').isVisible(), true)
      assert.equal(await page.locator('#wizFinishDesktop').isDisabled(), true)
      assert.equal(await page.locator('#wizNeedModelBtn').isVisible(), true)
      await page.locator('#wizNeedModelBtn').click()
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)

      // Clear saved connection and simulate browsing steps without saving any model (Case 2 prep)
      await page.evaluate(async () => {
        await window.sky.call('clearConnection')
        localStorage.setItem('macSetupV4', 'done')
        localStorage.setItem('skydive.permCheckedOnce', 'done')
      })
      await app.close()

      // --- Case 2: Halfway-exit restart (permissions granted, browsed steps, NO saved/active model) ---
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
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#launchConnected').isVisible(), true)
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchDisplay').isVisible(), true)
      assert.equal(await page.locator('#launchAskPolicy').isVisible(), true)
      assert.equal(await page.locator('#launchStart').isVisible(), true)
      assert.equal(await page.locator('#launchStart').innerText(), '开始使用')
      await assertWizardStepGeometry(page, 'dirty-case4-ready-console')
      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizFinishDesktop').isEnabled(), true)
      assert.equal(await page.locator('#wizFinishDesktop').innerText(), '开始使用')
      assert.equal(await page.locator('#wizNeedModelBtn').isHidden(), true)
      await assertWizardStepGeometry(page, 'dirty-case4-step3-ready')
    } else {
      assert.equal(await page.locator('#launchStart').isVisible(), true)
    }
    await app.close()
  } finally {
    await app?.close().catch(() => {})
    await rm(dirtyDir, { recursive: true, force: true })
  }
}
