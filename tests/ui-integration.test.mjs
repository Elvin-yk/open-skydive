import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { build } from 'esbuild'

const root = resolve(import.meta.dirname, '..')

function findChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ].filter(Boolean)
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return null
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
}

function startStaticUiServer() {
  return createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    if (pathname === '/favicon.ico') return res.writeHead(204).end()
    if (!pathname.startsWith('/ui/') && !pathname.startsWith('/src/')) {
      return res.writeHead(404).end('not found')
    }
    const target = resolve(root, '.' + pathname)
    if (!target.startsWith(root + sep) || !existsSync(target)) {
      return res.writeHead(404).end('not found')
    }
    res.writeHead(200, { 'content-type': MIME[extname(target)] || 'application/octet-stream' })
    res.end(readFileSync(target))
  })
}

test('pure browser build of ui/app.mjs and ui/style.css succeeds with zero node:* imports', async () => {
  const jsRes = await build({
    entryPoints: [join(root, 'ui', 'app.mjs')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    target: 'es2022',
    define: { 'window.sky': 'undefined' },
  })
  const cssRes = await build({
    entryPoints: [join(root, 'ui', 'style.css')],
    bundle: true,
    write: false,
  })
  assert.ok(jsRes.outputFiles[0].text.length > 10000)
  assert.ok(cssRes.outputFiles[0].text.includes('.skydive-capsule-root'))
  assert.ok(cssRes.outputFiles[0].text.includes('.sd-companion'))
  assert.ok(cssRes.outputFiles[0].text.includes('.settingsTabs'))
})

test('ui/index.html, ui/app.mjs, and ui/language.mjs satisfy interfaces.md wiring contracts', () => {
  const html = readFileSync(join(root, 'ui', 'index.html'), 'utf8')
  const app = readFileSync(join(root, 'ui', 'app.mjs'), 'utf8')
  const langSrc = readFileSync(join(root, 'ui', 'language.mjs'), 'utf8')

  // 4 settings groups
  for (const tab of ['general', 'permissions', 'models', 'extensions']) {
    assert.match(html, new RegExp(`data-settings-tab="${tab}"`))
    assert.match(html, new RegExp(`data-settings-panel="${tab}"`))
  }
  // Key mount containers for 01-27
  for (const id of [
    'yieldNotice',
    'followUpBanner',
    'stallNotice',
    'progressHost',
    'privacyBanner',
    'privacyStatusBox',
    'appPolicyMount',
    'qaCapsuleMount',
    'qaFillCardMount',
    'qaPanelMount',
    'preferencesMount',
    'preferenceProposalHost',
    'capsuleHost',
    'companionRoot',
    'companionPreviewRoot',
    'oneShotGuideSlot',
    'micStatusHost',
    'documentToolsMount',
    'setupJourneyHost',
    'modelEffortMount',
    'macBackgroundBox',
    'isolatedWorkflowBox',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing DOM mount #${id}`)
  }

  // interfaces.md contract: mountModelEffort listen(channel, fn) adapter
  assert.match(app, /listen:\s*\(channel,\s*fn\)\s*=>/)
  // interfaces.md contract: mcpBridge IPC transport avoids 127.0.0.1:null
  assert.match(app, /next\.transport === 'ipc'/)
  // All new settings keys wired in configure()
  for (const key of [
    'autoResumeOnYield',
    'effort',
    'stateObserver',
    'observerLocalProvider',
    'observerLocalModel',
    'experimentalAlignmentMode',
  ]) {
    assert.match(app, new RegExp(`\\b${key}:`), `Missing setting key ${key} in configure call`)
  }
  // Trilingual coverage for new grouped settings labels
  assert.match(langSrc, /"常用": "General"/)
  assert.match(langSrc, /"General": "General"/)
  assert.match(langSrc, /"权限": "Permissions"/)
  assert.match(langSrc, /"Permissions": "Permisos"/)
  assert.match(langSrc, /"模型": "Models"/)
  assert.match(langSrc, /"Models": "Modelos"/)
  assert.match(langSrc, /"扩展": "Extensions"/)
  assert.match(langSrc, /"Extensions": "Extensiones"/)
})

const chromiumPath = findChromium()

test(
  'real Chromium offline practice: normal & compact windows, capsule toggle, settings tabs, keyboard, theme, quick actions, memory, privacy policy, Office & Calendar previews, and long strings',
  { skip: !chromiumPath ? 'No local Chromium binary found' : false },
  async () => {
    const { chromium } = await import('playwright-core')
    const standalonePath = join(root, 'out', 'open-skydive.html')
    execFileSync(process.execPath, ['tools/build-demo.mjs'], { cwd: root })
    const standaloneUrl = pathToFileURL(standalonePath).href

    const browser = await chromium.launch({ executablePath: chromiumPath })
    try {
      // 1. Desktop width (1120x820) interactive walkthrough in zh-CN
      const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'zh-CN' })
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })

      await page.goto(standaloneUrl + '?lang=zh-CN')
      await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)

      const openPanelTool = async (p, selector) => {
        const menu = p.locator('#panelToolsMenu')
        if (!(await menu.evaluate((d) => d.open))) await menu.locator('summary').click()
        await p.locator(selector).click()
      }

      // Legacy playground elements are completely absent
      assert.equal(await page.locator('#launchArt').count(), 0)
      assert.equal(await page.locator('.practice').count(), 0)
      assert.equal(await page.locator('#pgTabPoster').count(), 0)

      // Right slide-over Settings drawer + backdrop + reopen wizard trigger
      await page.locator('#config').click()
      assert.equal(await page.locator('#settings').isVisible(), true)
      assert.equal(await page.locator('#drawerBackdrop').isVisible(), true)
      await page.locator('#reopenLaunch').click()
      assert.equal(await page.locator('#settings').isHidden(), true)

      // Toggle full panel <-> capsule (and verify external feedback/qa tail stay hidden in capsule mode)
      await openPanelTool(page, '#narrowCapsule')
      assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'capsule')
      assert.equal(await page.locator('#panel').isHidden(), true)
      assert.equal(await page.locator('#feedback').isHidden(), true)
      assert.equal(await page.locator('#qaCapsuleMount').isHidden(), true)
      assert.equal(await page.locator('.skydive-capsule-root').isVisible(), true)
      // Expand back to panel via capsule expand button
      await page.locator('.skydive-capsule-root .skydive-capsule-expand').click()
      assert.equal(await page.evaluate(() => document.body.dataset.shellMode), 'panel')
      assert.equal(await page.locator('#panel').isVisible(), true)

      // Quick Actions fill-in card via Tools menu (starter action with slot or manager)
      await openPanelTool(page, '#deskQaBtn')
      const qaChipCount = await page.locator('#qaCapsuleMount .qaChip').count()
      assert.ok(qaChipCount >= 1, 'Expected pinned quick action chips + manage chip')
      await page.locator('#qaCapsuleMount .qaChip').first().click()
      // Either opens fill card or fills/runs cleanly
      if (await page.locator('#qaFillCardMount .qaCard').isVisible()) {
        await page.keyboard.press('Escape')
        assert.equal(await page.locator('#qaFillCardMount .qaCard').isHidden(), true)
      }

      // Settings 4-tab keyboard navigation + Theme + Reduced motion
      await page.locator('#config').click()
      assert.equal(await page.locator('#settings').isVisible(), true)
      assert.equal(await page.locator('#tabGeneral').getAttribute('aria-selected'), 'true')

      // Theme & reduced motion
      await page.locator('#appearanceBox summary').click()
      await page.locator('#themeSelect').selectOption('dark')
      await page.locator('#reducedMotionToggle').check()
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
      assert.equal(await page.evaluate(() => document.documentElement.dataset.reducedMotion), 'true')

      // Keyboard ArrowRight through tabs: General -> Permissions -> Models -> Extensions
      await page.locator('#tabGeneral').focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('#tabPermissions').getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('#settingsPanelPermissions').isVisible(), true)

      // Disabled / Excluded app policy interactive test (0-rule empty state folds behind toggle-form)
      assert.equal(await page.locator('#appPolicyMount .app-policy-root').isVisible(), true)
      assert.ok((await page.locator('#appPolicyMount').innerText()).includes('1Password'))
      if (await page.locator('#appPolicyMount [data-action="toggle-form"]').isVisible()) {
        await page.locator('#appPolicyMount [data-action="toggle-form"]').click()
      }
      await page.locator('#appPolicyMount input[data-field="search"]').fill('Notes')
      const addRuleBtn = page.locator('#appPolicyMount button[type="submit"]')
      if (await addRuleBtn.isEnabled()) {
        await addRuleBtn.click()
        await page.waitForFunction(() => document.querySelector('#appPolicyMount').innerText.includes('Notes'))
        await page.locator('#appPolicyMount button[data-action="undo"]').click()
      }

      // Models tab -> Model Effort widget mounted
      await page.locator('#tabPermissions').focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('#tabModels').getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('#modelEffortMount').isVisible(), true)

      // Extensions tab -> Memory visibility & companion preview & docs
      await page.locator('#tabModels').focus()
      await page.keyboard.press('ArrowRight')
      assert.equal(await page.locator('#tabExtensions').getAttribute('aria-selected'), 'true')
      assert.equal(await page.locator('#preferencesMount .sd-prefs').isVisible(), true)
      await page.locator('#companionDrawer summary').click()
      assert.equal(await page.locator('#companionPreviewRoot').isVisible(), true)

      // Escape closes settings cleanly
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#settings').isHidden(), true)

      // Opening a settings drawer from the keyboard should put focus on its summary.
      if (await page.locator('#qaCapsuleMount').isHidden()) {
        await openPanelTool(page, '#deskQaBtn')
      }
      const manage = page.locator('#qaCapsuleMount [data-qa-manage]')
      await manage.focus()
      await page.keyboard.press('Enter')
      assert.equal(await page.locator('#quickActionsDrawer[open]').isVisible(), true)
      assert.equal(await page.locator('#quickActionsDrawer > summary:focus').count(), 1)
      await page.keyboard.press('Escape')
      assert.equal(await manage.evaluate(el => el === document.activeElement), true)

      // Experimental extensions (Document Tools & Calendar) are hidden by default until enabled in Settings -> Extensions
      assert.equal(await page.locator('#deskDocTools').getAttribute('hidden'), '')
      assert.equal(await page.locator('#deskCalendar').getAttribute('hidden'), '')
      await page.locator('#config').click()
      await page.locator('#tabExtensions').click()
      await page.locator('#documentToolsDrawer > summary').click()
      await page.locator('#enableDocToolsEntry').check()
      await page.locator('#calendarToolsDrawer > summary').click()
      await page.locator('#enableCalendarEntry').check()
      await page.locator('#drawerBackdrop').click({ position: { x: 20, y: 20 } })
      assert.equal(await page.locator('#settings').isHidden(), true)

      // Office Document Tools preview dialog
      await openPanelTool(page, '#deskDocTools')
      await page.waitForSelector('#documentToolsDialog[open]', { timeout: 3000 })
      const runDocBtn = page.locator('#documentToolsDialog button', { hasText: /预览|运行|Run|Preview/ }).first()
      if (await runDocBtn.isVisible()) {
        await runDocBtn.click()
        await page.waitForFunction(() => {
          const dlg = document.querySelector('#documentToolsDialog')
          return dlg && (dlg.innerText.includes('Summary!A1:C3') || dlg.innerText.includes('3,920'))
        })
      }
      await page.locator('#documentToolsDialog button', { hasText: /关闭|Close/ }).first().click()
      await page.locator('#documentToolsDialog').waitFor({ state: 'detached', timeout: 3000 })

      // Calendar draft preview dialog
      await openPanelTool(page, '#deskCalendar')
      await page.waitForSelector('dialog[open]', { timeout: 3000 })
      await page.locator('dialog[open] button[data-action="toggle-ics"]').click()
      await page.waitForFunction(() => document.querySelector('dialog[open]')?.innerText.includes('BEGIN:VCALENDAR'))
      await page.keyboard.press('Escape')
      await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 3000 })

      // One-shot guide toggle
      await openPanelTool(page, '#oneShotToggle')
      assert.equal(await page.locator('#oneShotGuideSlot').isVisible(), true)
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#oneShotGuideSlot').isHidden(), true)

      assert.deepEqual(errors, [], 'Unexpected console/page errors: ' + errors.join('; '))
      await page.close()

      // 2. Compact viewport (390x844) + Spanish long strings (es-419)
      const compact = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'es-419' })
      const compactErrors = []
      compact.on('pageerror', (e) => compactErrors.push(e.message))
      compact.on('console', (m) => {
        if (m.type() === 'error') compactErrors.push(m.text())
      })
      await compact.goto(standaloneUrl + '?lang=es-419')
      await compact.waitForSelector('html[lang="es-419"] body[data-ready=yes]', { timeout: 5000 })
      assert.equal(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await compact.locator('#config').click()
      assert.equal(await compact.locator('#tabPermissions').innerText(), 'Permisos')
      assert.equal(await compact.locator('#tabExtensions').innerText(), 'Extensiones')
      assert.equal(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await compact.keyboard.press('Escape')
      await openPanelTool(compact, '#narrowCapsule')
      assert.equal(await compact.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      assert.deepEqual(compactErrors, [])
      await compact.close()
    } finally {
      await browser.close()
    }
  },
)

test(
  'real Chromium host-IPC simulation: yield countdown, voice follow-up revision, privacy pause, IPC MCP bridge, model effort channel, memory proposal, and isolated workflow evidence',
  { skip: !chromiumPath ? 'No local Chromium binary found' : false },
  async (t) => {
    const { chromium } = await import('playwright-core')
    const server = startStaticUiServer()
    t.after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${server.address().port}`
    const browser = await chromium.launch({ executablePath: chromiumPath })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'zh-CN' })
    try {
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text())
      })

      await page.addInitScript(() => {
        const listeners = new Set()
        const calls = []
        window.__calls = calls
        window.__emit = (op, data) => {
          for (const fn of [...listeners]) fn(op, data)
        }
        window.sky = {
          call: async (op, data) => {
            calls.push({ op, data })
            if (op === 'boot') {
              return {
                platform: 'darwin',
                voice: true,
                speechPack: 'zh-en',
                speechLanguage: 'zh',
                speechPacks: [{ id: 'zh-en', installed: true, languages: ['zh', 'en'] }],
                connection: { source: 'none', saved: false, provider: 'openai', locked: false },
                settings: { mode: 'local', desktop: false, speed: 'normal', guide: false },
                displays: [{ id: '1', primary: true, bounds: { width: 1440, height: 900 } }],
                mcpBridge: {
                  enabled: true,
                  mode: 'auto',
                  transport: 'ipc',
                  port: null,
                  endpoint: '/tmp/open-skydive.sock',
                  sessionId: 'sess-1',
                },
                privacy: {
                  paused: false,
                  reason: null,
                  revision: 2,
                  scope: { noticeZh: '已排除敏感应用窗口。', noticeEn: 'Excluded sensitive app windows.' },
                },
                appPolicy: {
                  snapshot: { revision: 2, rules: [], corrupted: false, canUndo: false },
                },
                quickActions: [
                  { id: 'qa-1', name: '翻译选区', pinned: true, template: '翻译：{{text}}', autoRun: true },
                ],
                capsule: { mode: 'panel', displayId: '1', edge: 'bottom', popoverDirection: 'up', preferences: { theme: 'auto', size: 'standard', reducedMotion: false } },
                companion: { enabled: false, theme: 'system', size: 'md', clickThrough: false },
                macBackground: { supported: true, verifiedControls: ['AXPress'] },
                isolatedWorkflow: { supported: true },
                modelEffort: {
                  supported: true,
                  options: ['auto', 'low', 'medium', 'high'],
                  requested: 'auto',
                  effective: 'low',
                  complexity: 'simple',
                  local: false,
                  model: 'gpt-5',
                },
                updater: { currentVersion: '0.6.5', phase: 'idle', autoCheck: true },
              }
            }
            if (op === 'appPolicyState') return { snapshot: { revision: 2, rules: [], corrupted: false, canUndo: false } }
            if (op === 'appPolicyApps') return [{ stableKey: 'mac:com.bank', platform: 'darwin', displayName: 'BankApp', bundleId: 'com.bank' }]
            if (op === 'preferences') return { global: ['保持简洁'], apps: {}, activeApp: 'Notes', canUndo: false, skipOnce: false, binding: { app: 'Notes', notes: [], globalNotes: ['保持简洁'], recipient: 'OpenAI' } }
            if (op === 'listUpdateSources') return [{ id: 'github', label: 'GitHub', active: true }]
            if (op === 'importOfflineUpdate') return { currentVersion: '0.6.5', phase: 'idle', canImportOffline: true }
            if (op === 'setAutoUpdate') return {
              currentVersion: '0.6.5', phase: 'idle', autoCheck: data, autoCheckSaveFailed: false,
            }
            if (op === 'getModelEffortState') return { supported: true, options: ['auto', 'low', 'medium', 'high'], requested: 'auto', effective: 'low', complexity: 'simple', model: 'gpt-5' }
            if (op === 'setModelEffort') return { supported: true, options: ['auto', 'low', 'medium', 'high'], requested: data.requested, effective: data.requested, complexity: 'complex', model: 'gpt-5' }
            if (op === 'documentTools') return { runtime: { available: true, enabled: true }, files: [], preview: null }
            if (op === 'diagnosticsRedacted') return { summary: 'redacted-ok-v0.6.5' }
            return { ok: true }
          },
          audio: () => {},
          reply: () => {},
          listen: (fn) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
        }
      })

      await page.goto(origin + '/ui/index.html?lang=zh-CN')
      await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })

      // Close launch welcome to interact with main dock
      await page.evaluate(() => window.__openDockForTest())

      const offlineUpdate = page.locator('#importOfflineUpdateBtn')
      assert.equal(await offlineUpdate.getAttribute('hidden'), '')
      await page.evaluate(() => window.__emit('updateStatus', {
        currentVersion: '0.6.5', phase: 'idle', canImportOffline: true,
      }))
      assert.equal(await offlineUpdate.getAttribute('hidden'), null)
      await offlineUpdate.evaluate(button => button.click())
      assert.equal(await page.evaluate(() => window.__calls.filter(c => c.op === 'importOfflineUpdate' && c.data === undefined).length), 1)

      // A failed preference save must stay visible without reverting the session opt-out.
      const updateNote = page.locator('#updateNote')
      const autoUpdate = page.locator('#autoUpdate')
      await page.evaluate(() => window.__emit('updateStatus', {
        currentVersion: '0.6.5', phase: 'idle', autoCheck: false, autoCheckSaveFailed: true,
      }))
      assert.equal(await autoUpdate.isChecked(), false)
      assert.equal(await updateNote.getAttribute('hidden'), null)
      assert.match(await updateNote.textContent(), /未能保存/)
      await page.evaluate(() => window.__emit('updateStatus', {
        currentVersion: '0.6.5', phase: 'up-to-date', autoCheck: false, autoCheckSaveFailed: true,
      }))
      assert.match(await updateNote.textContent(), /当前已是最新版本/)
      assert.match(await updateNote.textContent(), /未能保存/)
      const retry = page.locator('#retryAutoUpdateSave')
      assert.equal(await retry.getAttribute('hidden'), null)
      await retry.evaluate(button => button.click())
      await page.waitForFunction(() => document.querySelector('#updateNote').hidden)
      assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c.op === 'setAutoUpdate').map(c => c.data)), [false])
      assert.equal(await autoUpdate.isChecked(), false)
      assert.equal(await retry.getAttribute('hidden'), '')

      // Open the isolated runner from Settings -> Extensions.
      await page.locator('#config').click()
      await page.locator('#tabExtensions').click()
      const limit = page.locator('#isolatedActionLimit')
      assert.equal(await limit.inputValue(), '3')
      assert.ok(await limit.isVisible())
      await limit.selectOption('4')
      await page.locator('#startIsolatedAgenda').click()
      assert.deepEqual(await page.evaluate(() => window.__calls
        .filter(c => c.op === 'isolatedWorkflow' && c.data?.action === 'start').map(c => c.data)), [
        { action: 'start', workflow: 'agenda', actionLimit: 4 },
      ])

      // 1. Yield countdown (01)
      await page.evaluate(() => {
        window.__emit('yieldState', {
          status: 'countdown',
          yieldId: 'y-42',
          reason: 'pointer-moved',
          remainingMs: 3000,
          canCancel: true,
        })
      })
      assert.equal(await page.locator('#yieldNotice').isVisible(), true)
      await page.locator('#yieldNotice button').first().click()
      assert.ok(
        await page.evaluate(() => window.__calls.some((c) => c.op === 'yieldCancel' && c.data?.yieldId === 'y-42')),
      )

      // 2. Voice follow-up manual revision (02)
      await page.evaluate(() => {
        window.__emit('state', {
          phase: 'paused',
          text: '已暂停，等待确认',
          runningTaskTitle: '发送周报草稿',
          canRevise: true,
        })
        window.__emit('followUpManual', {
          runningTaskTitle: '发送周报草稿',
          canRevise: true,
          reason: 'timeout',
        })
      })
      assert.equal(await page.locator('#feedback').getAttribute('data-running-goal'), '发送周报草稿')
      assert.equal(await page.locator('#followUpBanner').isVisible(), true)
      await page.locator('#revise').click()
      assert.equal(await page.locator('#prompt').inputValue(), '改口：')

      // 3. Privacy pause banner (04) — never leaks excluded title
      await page.evaluate(() => {
        window.__emit('privacyState', {
          paused: true,
          reason: '检测到受保护窗口处于共享区域',
          revision: 3,
          scope: { noticeZh: '已排除敏感应用窗口。' },
        })
      })
      assert.equal(await page.locator('#privacyBanner').isVisible(), true)
      assert.ok((await page.locator('#privacyBanner').innerText()).includes('共享已暂停'))

      // 4. Voice memory proposal confirmation (08)
      await page.evaluate(() => {
        window.__emit('preferenceProposal', {
          id: 'prop-1',
          action: 'remember',
          scope: 'global',
          note: '周报一律用要点列表',
          requiresConfirmation: true,
          message: '是否记住这条偏好？',
        })
      })
      assert.equal(await page.locator('#preferenceProposalHost').isVisible(), true)
      assert.equal(
        await page.locator('#preferenceProposalHost [data-role="proposal-input"]').inputValue(),
        '周报一律用要点列表',
      )

      // 5. Isolated workflow result with outcome=verified & isolation=lost (06)
      await page.evaluate(() => {
        window.__emit('state', {
          phase: 'done',
          kind: 'isolated-workflow',
          text: '隔离工作流结束',
          isolatedResult: {
            outcome: 'verified',
            isolation: 'lost',
            category: 'focus-stolen',
            reason: 'foreground-changed',
          },
        })
      })
      const bgResultText = await page.locator('#backgroundResultCard').innerText()
      assert.ok(bgResultText.includes('verified'))
      assert.ok(bgResultText.includes('lost'))
      assert.ok(bgResultText.includes('失去前台焦点隔离'))

      // 6. MCP bridge IPC transport displays endpoint & never 127.0.0.1:null (25)
      await page.locator('#config').click()
      await page.locator('#tabExtensions').click()
      const mcpText = await page.locator('#mcpBridgeNote').innerText()
      assert.ok(mcpText.includes('/tmp/open-skydive.sock'), 'Expected IPC endpoint in mcpBridgeNote, got: ' + mcpText)
      assert.equal(mcpText.includes('127.0.0.1:null'), false)

      // 7. Model effort channel adapter (27)
      await page.locator('#tabModels').click()
      await page.evaluate(() => {
        window.__emit('modelEffortChanged', {
          supported: true,
          options: ['auto', 'low', 'medium', 'high'],
          requested: 'high',
          effective: 'high',
          complexity: 'complex',
          model: 'gpt-5',
        })
      })
      assert.ok((await page.locator('#modelEffortMount').innerText()).includes('高'))

      // 8. Redacted diagnostics preview (24)
      await page.locator('#tabGeneral').click()
      await page.locator('#previewDiagnosticsBtn').click()
      await page.waitForFunction(() => document.querySelector('#diagnosticsSummary')?.innerText.includes('redacted-ok-v0.6.5'))

      // 9. Voice readiness status (13)
      await page.keyboard.press('Escape')
      await page.evaluate(() => {
        window.__emit('voiceReadiness', {
          state: 'stalled',
          ready: false,
          reason: 'bluetooth-warming',
          label: 'AirPods',
        })
      })
      assert.equal(await page.locator('#micStatusHost').isVisible(), true)
      assert.ok((await page.locator('#micStatusHost').innerText()).includes('AirPods'))

      assert.deepEqual(errors, [], 'Unexpected console/page errors: ' + errors.join('; '))
    } finally {
      await page.close()
    }
  },
)

test('capsule controls follow the active input owner and paused turn in the desktop renderer',
  { skip: !chromiumPath ? 'No local Chromium binary found' : false }, async (t) => {
    const { chromium } = await import('playwright-core')
    const server = startStaticUiServer()
    t.after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${server.address().port}`
    // A fresh browser context with synthetic microphone samples: never opens the physical mic.
    const browser = await chromium.launch({
      executablePath: chromiumPath,
      headless: true,
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    })
    t.after(() => browser.close())
    async function withRenderer(mode, fn) {
      const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'en-US' })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
      await page.addInitScript(mode => {
        localStorage.setItem('voiceInputMode', mode)
        const listeners = new Set()
        window.__calls = []
        window.__emit = (op, data) => {
          for (const fn of listeners) fn(op, data)
        }
        window.sky = {
          audio() {},
          reply() {},
          listen(fn) { listeners.add(fn); return () => listeners.delete(fn) },
          async call(op, data) {
            window.__calls.push({ op, data })
            if (op === 'boot') return {
              platform: 'darwin', voice: true, speechPack: 'zh-en', speechLanguage: 'en',
              speechPacks: [{ id: 'zh-en', installed: true, languages: ['zh', 'en'] }],
              connection: { source: 'none', saved: false, provider: 'openai', locked: false },
              settings: { mode: 'local', desktop: false, speed: 'normal', guide: false },
              displays: [{ id: '1', primary: true, bounds: { width: 1440, height: 900 } }],
              capsule: { mode: 'panel' },
              openaiRealtime: { configured: true, model: 'gpt-realtime', endpoint: 'https://example.invalid' },
            }
            if (op === 'appPolicyState') return { snapshot: { revision: 1, rules: [] } }
            if (op === 'appPolicyApps' || op === 'listUpdateSources') return []
            if (op === 'mic' && (data === true || data?.ptt)) return 16000
            if (op === 'mic' && (data === false || data?.action === 'mute')) window.__emit('endMic')
            if (op === 'liveStop') window.__emit('liveState', null)
            return { ok: true }
          },
        }
      }, mode)
      try {
        await page.goto(origin + '/ui/index.html?lang=en-US')
        await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
        await page.evaluate(() => window.__openDockForTest())
        const enterCapsule = async () => {
          const menu = page.locator('#panelToolsMenu')
          if (!(await menu.evaluate((d) => d.open))) await menu.locator('summary').click()
          await page.locator('#narrowCapsule').click({ timeout: 5000 })
        }
        page.__enterCapsule = enterCapsule
        await enterCapsule()
        assert.equal(await page.locator('#panel').isHidden(), true)
        const emit = (op, data) => page.evaluate(([op, data]) => window.__emit(op, data), [op, data])
        const calls = ops => page.evaluate(ops => window.__calls.filter(c => ops.includes(c.op)), ops)
        const clearCalls = () => page.evaluate(() => { window.__calls.length = 0 })
        await clearCalls()
        await fn({ page, emit, calls, clearCalls, mic: page.locator('.skydive-capsule-mic') })
        assert.deepEqual(errors, [])
      } finally {
        await page.close()
      }
    }
    const paused = (turnId, extra = {}, pausedExtra = {}) => ({
      provider: 'openai', ready: true, state: 'connected', micActive: true, screenSharing: true,
      sessionId: 'fixture-session', turnId, ...extra, paused: { active: true, goal: 'Complete form', ...pausedExtra },
    })
    await t.test('pointer and keyboard PTT share the same lifecycle with no toggle on release', () => withRenderer('ptt', async ({page, mic, calls}) => {
      const hold = async () => {
        await page.waitForSelector('#mic[data-ptt=holding]', { state: 'attached', timeout: 4000 })
        const starts = (await calls(['mic'])).filter(c => c.data?.ptt)
        assert.equal(starts.length > 0, true)
        return starts.at(-1).data.pttId
      }
      const finish = async () => page.waitForSelector('#mic[data-ptt=idle]', { state: 'attached', timeout: 4000 })
      await mic.hover()
      await page.mouse.down()
      let pointerId
      try { pointerId = await hold() } finally { await page.mouse.up() }
      await finish()
      assert.deepEqual(await calls(['mic']), [
        { op: 'mic', data: { ptt: true, pttId: pointerId } },
        { op: 'mic', data: { action: 'commit', pttId: pointerId } },
      ])
      let count = 1
      for (const key of ['Space', 'Enter']) {
        await mic.focus()
        await page.keyboard.down(key)
        let id
        try { id = await hold() } finally { await page.keyboard.up(key) }
        await finish()
        const log = await calls(['mic'])
        assert.deepEqual(log.slice(count * 2), [
          { op: 'mic', data: { ptt: true, pttId: id } },
          { op: 'mic', data: { action: 'commit', pttId: id } },
        ])
        count++
      }
      await mic.hover()
      await page.mouse.down()
      const cancelId = await hold()
      await mic.dispatchEvent('pointercancel')
      await page.mouse.up()
      await finish()
      assert.deepEqual((await calls(['mic'])).slice(count * 2), [
        { op: 'mic', data: { ptt: true, pttId: cancelId } },
        { op: 'mic', data: { action: 'cancel', pttId: cancelId, reason: 'pointer-cancel' } },
      ])
      await mic.focus()
      await page.keyboard.down('Space')
      const escId = await hold()
      await page.keyboard.press('Escape')
      await page.keyboard.up('Space')
      await finish()
      assert.deepEqual((await calls(['mic', 'stop'])).slice((count + 1) * 2), [
        { op: 'mic', data: { ptt: true, pttId: escId } },
        { op: 'mic', data: { action: 'cancel', pttId: escId, reason: 'escape' } },
      ], 'cancel the recording, not the underlying desktop task')
    }))
    await t.test('local toggle mode remains local', () => withRenderer('toggle', async ({page, mic, calls}) => {
      await mic.click()
      await page.waitForSelector('.skydive-capsule-mic[aria-pressed=true]', {timeout: 4000})
      await mic.click()
      await page.waitForSelector('.skydive-capsule-mic[aria-pressed=false]', {timeout: 4000})
      assert.deepEqual(await calls(['mic', 'liveStart', 'liveStop']), [
        { op: 'mic', data: true }, { op: 'mic', data: { action: 'mute' } },
      ])
    }))
    await t.test('Live mic disconnects Live instead of starting local recognition', () => withRenderer('toggle', async ({emit, mic, calls}) => {
      await emit('liveState', { provider: 'openai', state: 'connected', ready: true, micActive: true })
      assert.equal(await mic.getAttribute('aria-pressed'), 'true')
      assert.equal(await mic.getAttribute('aria-label'), 'Disconnect Live')
      await mic.click()
      assert.deepEqual(await calls(['mic', 'liveStart', 'liveStop']), [{ op: 'liveStop', data: undefined }])
      assert.equal(await mic.getAttribute('aria-pressed'), 'false')
      assert.notEqual(await mic.getAttribute('aria-label'), 'Disconnect Live')
    }))
    await t.test('Live remains the input owner with local PTT selected, including spoken-only Qwen choices', () => withRenderer('ptt', async ({page, emit, mic, calls}) => {
      await emit('liveState', paused('spoken', { provider: 'qwen', inputMode: 'microphone' }))
      assert.equal(await mic.getAttribute('aria-label'), 'Disconnect Live')
      assert.equal(await page.locator('.skydive-capsule-resume').isEnabled(), false)
      assert.equal(await page.locator('.skydive-capsule-revise').isHidden(), true)
      await mic.click()
      assert.deepEqual(await calls(['mic', 'liveStart', 'liveStop', 'resume', 'liveContinue']), [
        { op: 'liveStop', data: undefined },
      ])
    }))
    await t.test('Live continue/revise target the current turn and reject uncertain or replaced choices', () => withRenderer('toggle', async ({page, emit, calls, clearCalls}) => {
      await emit('liveState', paused('turn-a'))
      const resume = page.locator('.skydive-capsule-resume')
      const revise = page.locator('.skydive-capsule-revise')
      await resume.click({timeout: 3000})
      assert.deepEqual(await calls(['resume', 'liveContinue']), [
        { op: 'liveContinue', data: { sessionId: 'fixture-session', turnId: 'turn-a' } },
      ])
      await clearCalls()
      await emit('liveState', paused('turn-b', {}, {uncertain:true}))
      assert.equal(await resume.isEnabled(), false)
      assert.equal(await revise.isHidden(), true)
      await resume.evaluate(el => el.click())
      assert.deepEqual(await calls(['resume', 'liveContinue']), [])
      await emit('liveState', paused('turn-c'))
      await revise.click({timeout: 3000})
      assert.equal(await page.locator('#panel').isVisible(), true)
      assert.equal(await page.locator('#prompt').evaluate(el => el === document.activeElement), true)
      await page.locator('#prompt').fill('Revise: Select Active instead')
      await page.locator('#submit').click({timeout: 3000})
      assert.deepEqual(await calls(['submit', 'resume', 'liveContinue']), [
        { op: 'liveContinue', data: { sessionId: 'fixture-session', turnId: 'turn-c', revision: 'Select Active instead' } },
      ])
      await clearCalls()
      await page.__enterCapsule()
      await revise.click({timeout: 3000})
      await page.locator('#prompt').fill('Revise: Replaced target')
      await emit('liveState', paused('turn-d'))
      assert.equal(await page.locator('#prompt').inputValue(), '')
      assert.deepEqual(await calls(['submit', 'resume', 'liveContinue']), [])
    }))
    await t.test('review remains actionable over active Live voice and takeover', () => withRenderer('toggle', async ({ page, emit, calls }) => {
      await emit('liveState', paused('reviewing'))
      await emit('state', { phase: 'review', id: 42, kind: 'click', text: 'Select Active?', review: 'Select Active' })
      assert.equal(await page.locator('.skydive-capsule-root').getAttribute('data-state'), 'review')
      assert.equal(await page.locator('.skydive-capsule-approval-slot #review').count(), 1)
      await page.locator('.skydive-capsule-approval-slot #deny').click({ timeout: 3000 })
      assert.deepEqual(await calls(['review', 'resume', 'liveContinue']), [
        { op: 'review', data: { id: 42, accept: false } },
      ])
    }))
    await t.test('local revision opens the editor with the existing draft intact', () => withRenderer('toggle', async ({ page, emit, calls }) => {
      await page.locator('.skydive-capsule-expand').click()
      await page.locator('#prompt').fill('Use the Active tab')
      await page.__enterCapsule()
      await emit('state', { phase: 'paused', text: 'Paused', canRevise: true })
      await page.locator('.skydive-capsule-revise').click({ timeout: 3000 })
      assert.equal(await page.locator('#panel').isVisible(), true)
      assert.equal(await page.locator('#prompt').inputValue(), 'Revise: Use the Active tab')
      assert.equal(await page.locator('#prompt').evaluate(el => document.activeElement === el), true)
      assert.deepEqual(await calls(['submit', 'resume', 'liveContinue']), [])
    }))
  })

test(
  'post-refactor regressions: launch settings drawer stays right-docked without starting desktop capture, wizard global PTT auto-enables, slow configure keeps drawer & prompt draft, and dark theme maintains contrast',
  { skip: !chromiumPath ? 'No local Chromium binary found' : false },
  async (t) => {
    const { chromium } = await import('playwright-core')
    const server = startStaticUiServer()
    t.after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${server.address().port}`
    const browser = await chromium.launch({ executablePath: chromiumPath })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, locale: 'zh-CN' })
    try {
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))

      await page.addInitScript(() => {
        const listeners = new Set()
        window.__calls = []
        window.__slowConfigureMs = 0
        let currentSettings = { mode: 'local', desktop: false, speed: 'normal', guide: false }
        let shortcutsState = {
          ok: true,
          platform: 'darwin',
          globalPttEnabled: false,
          controlNumbersSupported: false,
          shortcuts: {
            summonBar: 'Alt+Space',
            globalPtt: 'Alt+Shift+Space',
            voiceToggle: 'CommandOrControl+Shift+M',
            emergencyStop: 'Escape×2',
          },
          registration: {},
        }
        const emit = (op, data) => {
          for (const fn of [...listeners]) fn(op, data)
        }
        window.sky = {
          audio() {},
          reply() {},
          listen(fn) {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
          async call(op, data) {
            window.__calls.push({ op, data })
            if (op === 'boot') {
              return {
                platform: 'darwin',
                macOnboarding: true,
                voice: true,
                speechPack: 'zh-en',
                speechLanguage: 'zh',
                speechPacks: [{ id: 'zh-en', installed: true, languages: ['zh', 'en'] }],
                connection: { canPersist: true, source: 'none', saved: false, provider: 'openai', locked: false },
                settings: { ...currentSettings },
                shortcuts: { ...shortcutsState },
                displays: [{ id: '1', primary: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
                appPolicy: { snapshot: { revision: 1, rules: [] } },
                capsule: { mode: 'panel', preferences: { theme: 'auto', size: 'standard', reducedMotion: false } },
              }
            }
            if (op === 'permissions') return { accessibility: false, screen: false, microphone: 'not-determined' }
            if (op === 'appPolicyState') return { snapshot: { revision: 1, rules: [] } }
            if (op === 'appPolicyApps' || op === 'listUpdateSources') return []
            if (op === 'setShortcuts') {
              shortcutsState = {
                ...shortcutsState,
                ...(typeof data?.globalPttEnabled === 'boolean' ? { globalPttEnabled: data.globalPttEnabled } : {}),
                shortcuts: { ...shortcutsState.shortcuts, ...(data?.shortcuts || {}) },
              }
              return { ...shortcutsState }
            }
            if (op === 'configure') {
              if (window.__slowConfigureMs > 0) {
                await new Promise((r) => setTimeout(r, window.__slowConfigureMs))
              }
              currentSettings = { ...currentSettings, ...data }
              emit('configured', { ...currentSettings })
              return { ok: true }
            }
            return { ok: true }
          },
        }
      })

      await page.goto(origin + '/ui/index.html?lang=zh-CN')
      await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
      assert.equal(await page.evaluate(() => document.body.classList.contains('starting')), true)

      // Onboarding header hides Workflows & Settings and exposes clear downward language menu
      assert.equal(await page.locator('#workflowsBtn').isHidden(), true)
      assert.equal(await page.locator('#launchSettings').isHidden(), true)
      assert.equal(await page.locator('#languageBtn').isVisible(), true)
      await page.locator('#languageBtn').click()
      assert.equal(await page.locator('#languagePopover').isVisible(), true)
      const langMenuRects = await page.evaluate(() => {
        const b = document.getElementById('languageBtn').getBoundingClientRect()
        const p = document.getElementById('languagePopover').getBoundingClientRect()
        const el = document.getElementById('languagePopover')
        return { btnBottom: b.bottom, popTop: p.top, popBottom: p.bottom, vh: window.innerHeight, scrollH: el.scrollHeight, clientH: el.clientHeight }
      })
      assert.ok(langMenuRects.popTop >= langMenuRects.btnBottom, 'Language menu must open downward')
      assert.ok(langMenuRects.popBottom <= langMenuRects.vh, 'Language menu must fit inside viewport')
      assert.ok(langMenuRects.scrollH <= langMenuRects.clientH + 1, 'Language menu must show all locales without scrolling')
      await page.keyboard.press('Escape')
      assert.equal(await page.locator('#languagePopover').isHidden(), true)

      // P1-3: Rebinding Global PTT on Wizard Step 3 automatically passes globalPttEnabled: true;
      // without a connected model, Get Started (#wizFinishDesktop) is disabled and guides back to Step 2
      await page.locator('#wizStepTab3').click()
      assert.equal(await page.locator('#wizFinishDesktop').isDisabled(), true)
      assert.equal(await page.locator('#wizNeedModelBtn').isVisible(), true)
      await page.locator('#wizRecordGlobalPtt').click()
      await page.keyboard.press('Alt+Shift+KeyV')
      const shortcutCalls = await page.evaluate(() => window.__calls.filter((c) => c.op === 'setShortcuts').map((c) => c.data))
      assert.deepEqual(shortcutCalls, [{ shortcuts: { globalPtt: 'Alt+Shift+V' }, globalPttEnabled: true }])
      await page.locator('#wizNeedModelBtn').click()
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)

      // P1-1 & P2-1: Opening Settings from active dock keeps right-docked fixed drawer + backdrop, and slow (>150ms) instant-apply configure keeps #settings drawer open and preserves unsent #prompt draft
      await page.evaluate(() => window.__openDockForTest())
      await page.locator('#config').click()
      assert.equal(await page.locator('#settings').isVisible(), true)
      assert.equal(await page.locator('#drawerBackdrop').isVisible(), true)
      const drawerBox = await page.evaluate(() => {
        const el = document.getElementById('settings')
        const cs = getComputedStyle(el)
        const r = el.getBoundingClientRect()
        return { position: cs.position, rightGap: Math.abs(window.innerWidth - r.right), height: r.height, vh: window.innerHeight }
      })
      assert.equal(drawerBox.position, 'fixed')
      assert.ok(drawerBox.rightGap <= 2, `Expected right-docked drawer, got rightGap=${drawerBox.rightGap}`)
      assert.ok(drawerBox.height >= drawerBox.vh - 2)
      await page.locator('#drawerBackdrop').click({ position: { x: 20, y: 20 } })
      assert.equal(await page.locator('#settings').isHidden(), true)

      await page.locator('#prompt').fill('未发送的半截指令草稿')
      await page.evaluate(() => {
        window.__slowConfigureMs = 240
      })
      await page.locator('#config').click()
      assert.equal(await page.locator('#settings').isVisible(), true)
      await page.locator('#tabGeneral').click()
      if (!(await page.locator('#advanced').evaluate((d) => d.open))) {
        await page.locator('#advanced > summary').click()
      }
      await page.locator('#guide').check()
      await page.waitForTimeout(310)
      assert.equal(await page.locator('#settings').isVisible(), true)
      assert.equal(await page.locator('#prompt').inputValue(), '未发送的半截指令草稿')

      // P3-1: Dark mode readable contrast on wizard cards, active tabs, and readonly inputs
      await page.locator('#appearanceBox summary').click()
      await page.locator('#themeSelect').selectOption('dark')
      await page.locator('#tabModels').click()
      const darkColors = await page.evaluate(() => {
        const parseRgb = (s) => (s.match(/\d+/g) || []).slice(0, 3).map(Number)
        const roInput = document.querySelector('#providerForm input[readonly]')
        const activePill = document.querySelector('#settingsPresetPills button[aria-pressed="true"]')
        const inactivePill = document.querySelector('#settingsPresetPills button[aria-pressed="false"]')
        const activeSettingsTab = document.querySelector('#settingsTabs [role="tab"][aria-selected="true"]')
        return {
          roText: parseRgb(getComputedStyle(roInput).color),
          roBg: parseRgb(getComputedStyle(roInput).backgroundColor),
          activePillBg: activePill ? parseRgb(getComputedStyle(activePill).backgroundColor) : null,
          inactivePillBg: inactivePill ? parseRgb(getComputedStyle(inactivePill).backgroundColor) : null,
          activeTabText: parseRgb(getComputedStyle(activeSettingsTab).color),
        }
      })
      assert.ok(darkColors.roBg[0] <= 45 && darkColors.roText[0] >= 120, `Readonly input stayed bright in dark mode: ${JSON.stringify(darkColors)}`)
      assert.notDeepEqual(darkColors.activePillBg, darkColors.inactivePillBg, 'Selected preset pill must retain distinct active highlight in dark mode')
      assert.ok(darkColors.activeTabText[0] >= 240, `Selected settings tab lost #f8fafc highlight: ${JSON.stringify(darkColors)}`)

      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  },
)

test(
  'single-column setup wizard layout (1040x760), saved-model keychain unlock card, unreadable notice, and granted-permission cold-boot Step 2 routing',
  { skip: !chromiumPath ? 'No local Chromium binary found' : false },
  async (t) => {
    const { chromium } = await import('playwright-core')
    const server = startStaticUiServer()
    t.after(() => server.close())
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${server.address().port}`
    const browser = await chromium.launch({ executablePath: chromiumPath })
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1040, height: 760 }, locale: 'zh-CN' })
    try {
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))

      await page.addInitScript(() => {
        localStorage.setItem('skydive.permCheckedOnce', 'done')
        localStorage.setItem('skydive.savedConnectionMeta', JSON.stringify({ label: 'Google · gemini-helium' }))
        window.__bootOverride = {
          connection: { canPersist: true, source: 'locked', hasSaved: true },
          defaultVisionSlot: null,
        }
        window.__perms = { accessibility: true, screen: true, microphone: 'granted' }
        const rawOverride = sessionStorage.getItem('__bootOverride')
        if (rawOverride) window.__bootOverride = JSON.parse(rawOverride)
        const listeners = new Set()
        window.sky = {
          audio() {},
          reply() {},
          listen(fn) {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
          async call(op) {
            if (op === 'boot') {
              return {
                platform: 'darwin',
                macOnboarding: true,
                voice: true,
                speechPack: 'zh-en',
                speechLanguage: 'zh',
                speechPacks: [{ id: 'zh-en', installed: true, languages: ['zh', 'en'] }],
                settings: { mode: 'local', desktop: false, speed: 'normal', guide: false },
                displays: [{ id: '1', primary: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
                ...window.__bootOverride,
              }
            }
            if (op === 'permissions') return window.__perms
            if (op === 'appPolicyState') return { snapshot: { revision: 1, rules: [] } }
            if (op === 'appPolicyApps' || op === 'listUpdateSources' || op === 'workflowList') return []
            return { ok: true }
          },
        }
      })

      // 1. Cold boot with permissions checked & locked saved model lands directly on Step 2 (never playground, never stuck on Step 1)
      await page.goto(origin + '/ui/index.html?lang=zh-CN')
      await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
      assert.equal(await page.locator('#launch').isVisible(), true)
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#wizStepTab2').getAttribute('aria-current'), 'step')

      // 2. Locked state shows exact saved model label, primary blue unlock button with white text, and zero redundant bottom nav bar
      assert.equal(await page.locator('#launchModel').innerText(), 'Google · gemini-helium')
      assert.equal(await page.locator('#launchLockedBadge').isVisible(), true)
      assert.equal(await page.locator('#launchLockedHint').isVisible(), true)
      assert.equal(await page.locator('#launchUnlock').isVisible(), true)
      assert.equal(await page.locator('#launchScopeFooter').isHidden(), true)
      assert.equal(await page.locator('#deskConnectAiBtn').count(), 0)
      const unlockColors = await page.evaluate(() => {
        const cs = getComputedStyle(document.getElementById('launchUnlock'))
        return { color: cs.color, bg: cs.backgroundColor }
      })
      assert.equal(unlockColors.color, 'rgb(255, 255, 255)')

      // 3. Top-anchored step bar never jumps vertically across Steps 1, 2, 3, and Third-party Proxy fits 1040x760 with 1-line protocol bar
      const step2BarY = await page.evaluate(() => document.getElementById('wizardSteps').getBoundingClientRect().top)
      await page.locator('#wizStepTab1').click()
      const step1Metrics = await page.evaluate(() => ({
        barY: document.getElementById('wizardSteps').getBoundingClientRect().top,
        recheckHidden: document.getElementById('wizRecheckPerm').hidden,
        accBadgeHidden: document.getElementById('wizAccReqBadge').hidden,
        micBadgeHidden: document.getElementById('wizMicOptBadge').hidden,
      }))
      assert.equal(Math.round(step1Metrics.barY), Math.round(step2BarY))
      assert.equal(step1Metrics.recheckHidden, true)
      assert.equal(step1Metrics.accBadgeHidden, true)
      assert.equal(step1Metrics.micBadgeHidden, true)

      await page.locator('#wizStepTab2').click()
      await page.locator('#launchSwitchConnection').click()
      await page.locator('#launchCustom').click()
      const proxyMetrics = await page.evaluate(() => {
        const card = document.querySelector('.launchContent').getBoundingClientRect()
        const pills = [...document.querySelectorAll('#launchProtocolBar .protoPill')].map((el) => el.getBoundingClientRect())
        const pillRowTops = new Set(pills.map((r) => Math.round(r.top)))
        return {
          cardTop: card.top,
          cardBottom: card.bottom,
          cardWidth: card.width,
          vh: window.innerHeight,
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          pillRows: pillRowTops.size,
        }
      })
      assert.ok(proxyMetrics.cardWidth <= 761, `Expected single-column <=760px card, got ${proxyMetrics.cardWidth}`)
      assert.ok(proxyMetrics.cardTop >= 54 && proxyMetrics.cardBottom <= proxyMetrics.vh, `Step 2 clipped in 1040x760: ${JSON.stringify(proxyMetrics)}`)
      assert.equal(proxyMetrics.scrollW <= proxyMetrics.innerW, true)
      assert.equal(proxyMetrics.pillRows, 1, 'Expected all 3 protocol pills on a single horizontal row')

      await page.locator('#wizStepTab3').click()
      const step3BarY = await page.evaluate(() => document.getElementById('wizardSteps').getBoundingClientRect().top)
      assert.equal(Math.round(step3BarY), Math.round(step2BarY))

      // 4. Unreadable encrypted record opens editing form directly with #launchUnreadableNotice visible
      await page.evaluate(() => {
        sessionStorage.setItem(
          '__bootOverride',
          JSON.stringify({
            connection: { canPersist: true, source: 'default', unreadable: true, hasSaved: true },
            defaultVisionSlot: null,
          }),
        )
      })
      await page.reload()
      await page.waitForSelector('body[data-ready=yes]', { timeout: 5000 })
      assert.equal(await page.locator('#launchDesktop').isVisible(), true)
      assert.equal(await page.locator('#launchCredentials').isVisible(), true)
      assert.equal(await page.locator('#launchUnreadableNotice').isVisible(), true)

      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  },
)

test('real Electron window lifecycle, 4-case dirty-profile upgrade matrix, and strict 1040x760 + 1000x720 geometry', { timeout: 120000 }, async () => {
  const { runRealElectronUxVerification } = await import('../tools/verify-electron-ux.mjs')
  await runRealElectronUxVerification()
})
