import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  canAutoFollowDisplay,
  findDisplayContainingWindow,
  findDisplayForWindowRect,
  waitForOpenedAppDisplay,
} from '../desktop/display-follow.mjs'
import {
  FULL_PANEL_MIN_HEIGHT,
  FULL_PANEL_WIDTH,
  createCapsuleLayoutManager,
  createCapsuleShellController,
  loadCapsulePreferences,
  resolveWakeDisplay,
  saveCapsulePreferences,
} from '../desktop/capsule-layout.mjs'
import { browserAddress, matchKnownAppEntry, parseAppCommand } from '../src/fast.mjs'
import { Control } from '../desktop/control.mjs'
import { openMac } from '../desktop/macos.mjs'
import { openWindows } from '../desktop/windows.mjs'
import { openX11 } from '../desktop/x11.mjs'
import { createTrayController } from '../desktop/tray.mjs'
import { windowLayout } from '../desktop/window-layout.mjs'
import { Session } from '../src/session.mjs'
import { t } from '../ui/language.mjs'
import { ptBR } from '../ui/pt-br.mjs'

const DISPLAY_1 = Object.freeze({
  id: 1,
  bounds: Object.freeze({ x: 0, y: 0, width: 1440, height: 900 }),
  workArea: Object.freeze({ x: 0, y: 25, width: 1440, height: 875 }),
  scaleFactor: 2,
})

const DISPLAY_2 = Object.freeze({
  id: 2,
  bounds: Object.freeze({ x: 1440, y: 0, width: 1920, height: 1080 }),
  workArea: Object.freeze({ x: 1440, y: 25, width: 1920, height: 1055 }),
  scaleFactor: 2,
})

function makeMockScreen(cursorPoint = { x: 400, y: 300 }, displays = [DISPLAY_1, DISPLAY_2]) {
  let cursor = { ...cursorPoint }
  return {
    setCursor(pt) {
      cursor = { ...pt }
    },
    getAllDisplays: () => displays,
    getPrimaryDisplay: () => displays[0],
    getCursorScreenPoint: () => ({ ...cursor }),
    getDisplayNearestPoint(pt) {
      return displays.find(
        (d) =>
          pt.x >= d.bounds.x &&
          pt.x < d.bounds.x + d.bounds.width &&
          pt.y >= d.bounds.y &&
          pt.y < d.bounds.y + d.bounds.height,
      ) ?? displays[0]
    },
    getDisplayMatching(rect) {
      return findDisplayForWindowRect(displays, rect, displays[0]) ?? displays[0]
    },
  }
}

function makeMockWindow(initialBounds = { x: 450, y: 41, width: FULL_PANEL_WIDTH, height: FULL_PANEL_MIN_HEIGHT }) {
  let bounds = { ...initialBounds }
  let visible = true
  let focused = true
  return {
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => false,
    isFocused: () => focused,
    setFocused(v) {
      focused = Boolean(v)
    },
    getBounds: () => ({ ...bounds }),
    setBounds(next) {
      bounds = { ...bounds, ...next }
    },
    setContentBounds(next) {
      bounds = { ...bounds, ...next }
    },
    setMinimumSize() {},
    setMaximumSize() {},
    setResizable() {},
    show() {
      visible = true
    },
    hide() {
      visible = false
    },
    focus() {
      focused = true
    },
    blur() {
      focused = false
    },
  }
}

test('1. wake from background binds cursor display when unlocked, and stays pinned when region is locked', () => {
  const screen = makeMockScreen({ x: 2200, y: 420 })
  const unlockedDisplay = resolveWakeDisplay({ screen, followCursor: true })
  assert.equal(unlockedDisplay.id, 2)

  assert.equal(canAutoFollowDisplay({ hasControl: true, region: null, pendingRegion: null }), true)
  assert.equal(
    canAutoFollowDisplay({
      hasControl: true,
      region: { x: 100, y: 100, width: 400, height: 300, displayId: 1 },
    }),
    false,
  )
  assert.equal(
    canAutoFollowDisplay({
      hasControl: true,
      region: null,
      backend: 'wayland-portal',
    }),
    false,
  )
})

test('2. dragging Spotlight bar onto Display 2 switches control display and preserves exact dropped position', (t) => {
  const screen = makeMockScreen({ x: 400, y: 300 })
  const win = makeMockWindow()
  const control = new Control(
    { screen, powerMonitor: { getSystemIdleState: () => 'active' } },
    win,
    { dryRun: true, displayId: 1 },
  )
  t.after(() => control.close())
  assert.equal(control.display.id, 1)

  const layoutManager = createCapsuleLayoutManager({ screen, platform: 'darwin' })
  const shell = createCapsuleShellController({
    layoutManager,
    getWindow: () => win,
    getControlDisplay: () => control.display,
    isPanelSurfaceActive: () => true,
    platform: 'darwin',
  })
  shell.expandToPanel({ reason: 'enter-desktop' })
  assert.equal(shell.getState().displayId, 1)

  // Drag Spotlight bar to a custom free position on Display 2 and drop it.
  const droppedOnDisplay2 = { x: 1820, y: 260, width: FULL_PANEL_WIDTH, height: FULL_PANEL_MIN_HEIGHT }
  const remembered = shell.handleUserDragEnd(droppedOnDisplay2)
  assert.equal(remembered.display.id, 2)
  if (
    remembered.display.id !== control.display.id &&
    canAutoFollowDisplay({ hasControl: true, region: null, busy: false })
  ) {
    const res = control.rebindDisplay(remembered.display.id)
    assert.equal(res.changed, true)
  }

  assert.equal(control.display.id, 2)
  assert.deepEqual(control.area, DISPLAY_2.bounds)
  // User's exact dropped position on Display 2 is preserved even after subsequent resizeForContent.
  assert.deepEqual(win.getBounds(), droppedOnDisplay2)
  shell.resizeForContent({ contentHeight: 220 })
  assert.equal(win.getBounds().x, droppedOnDisplay2.x)
  assert.equal(win.getBounds().y, droppedOnDisplay2.y)
  assert.equal(shell.getState().displayId, 2)

  control.close()
})

test('3a. opening an app polls foreground + windowBounds with timeout fallback and switches to Display 2', async () => {
  let clock = 0
  let fg = 101
  const boundsByPid = new Map([[101, { x: 100, y: 80, width: 900, height: 600 }]])
  const namesByPid = new Map([
    [101, 'Finder'],
    [202, 'Pages'],
  ])
  const driver = {
    foreground: () => fg,
    focusName: (pid) => namesByPid.get(pid) ?? '',
    windowBounds: (pid) => boundsByPid.get(pid) ?? null,
  }

  let polls = 0
  const sleep = async (ms) => {
    clock += ms
    polls++
    if (polls === 2) {
      fg = 202 // Pages process is frontmost, window not mapped yet
    } else if (polls === 4) {
      boundsByPid.set(202, { x: 1620, y: 90, width: 1280, height: 860 }) // Window opens on Display 2
    }
  }

  const opened = await waitForOpenedAppDisplay({
    driver,
    displays: [DISPLAY_1, DISPLAY_2],
    currentDisplay: DISPLAY_1,
    appInfo: { name: 'Pages', aliases: ['文稿'] },
    priorForeground: 101,
    timeoutMs: 1800,
    pollMs: 60,
    now: () => clock,
    sleep,
  })
  assert.equal(opened.found, true)
  assert.equal(opened.pid, 202)
  assert.equal(opened.switched, true)
  assert.equal(opened.display.id, 2)

  // Headless / slow app never producing a window times out cleanly without throwing.
  let slowClock = 0
  const timedOut = await waitForOpenedAppDisplay({
    driver: { foreground: () => 101, focusName: () => 'Finder', windowBounds: () => null },
    displays: [DISPLAY_1, DISPLAY_2],
    currentDisplay: DISPLAY_1,
    appInfo: { name: 'BackgroundHelper' },
    priorForeground: 101,
    timeoutMs: 240,
    pollMs: 60,
    now: () => slowClock,
    sleep: async (ms) => {
      slowClock += ms
    },
  })
  assert.equal(timedOut.found, false)
  assert.equal(timedOut.switched, false)
})

test('3b. switching to an app searches across all displays when missing on current screen, switches display, and raises window', async (t) => {
  const screen = makeMockScreen({ x: 400, y: 300 })
  const win = makeMockWindow()
  const control = new Control(
    { screen, powerMonitor: { getSystemIdleState: () => 'active' } },
    win,
    { dryRun: true, displayId: 1 },
  )
  t.after(() => control.close())
  const layoutManager = createCapsuleLayoutManager({ screen, platform: 'darwin' })
  const shell = createCapsuleShellController({
    layoutManager,
    getWindow: () => win,
    getControlDisplay: () => control.display,
    isPanelSurfaceActive: () => true,
    platform: 'darwin',
  })
  shell.expandToPanel({ reason: 'enter-desktop' })

  const activated = []
  const raised = []
  const pagesWindowOnDisplay2 = {
    pid: 5501,
    id: 77,
    alpha: 1,
    layer: 0,
    rect: { x: 1600, y: 80, width: 1200, height: 820 },
  }
  const fakeDriver = {
    focusName: (pid) => (pid === 5501 ? '备忘录' : ''),
    activate: (pid) => activated.push(pid),
  }
  const fakeAxApi = {
    onScreenWindows: () => [{ ...pagesWindowOnDisplay2 }],
    createApplication: () => 99,
    setTimeout() {},
    close() {},
    copyAttribute: () => ({ refs: [77] }),
    getWindowId: (ref) => ref,
    equal: (a, b) => a === b,
    raiseWindow: (ref) => {
      raised.push(ref)
      return true
    },
    setWindowGeometry: () => true,
    release() {},
  }
  const layouts = windowLayout(fakeDriver, fakeAxApi)

  // When cross-display is disabled (e.g. region locked), window on Display 2 is rejected.
  await assert.rejects(
    layouts.run(
      { op: 'switch', name: 'Notes', aliases: ['备忘录'], allowCrossDisplay: false },
      () => ({ area: control.area, workArea: control.display.workArea }),
      async (labels) => (labels.length >= 1 ? 0 : -1),
    ),
    /当前屏幕没有匹配的可见窗口/,
  )

  // When cross-display is enabled (Option A unlocked), finds window on Display 2, switches control + bar, and raises it.
  const ok = await layouts.run(
    {
      op: 'switch',
      name: 'Notes',
      aliases: ['备忘录'],
      allowCrossDisplay: true,
      onSwitchDisplay: (rect) => {
        const target = findDisplayForWindowRect([DISPLAY_1, DISPLAY_2], rect, control.display)
        if (target && target.id !== control.display.id) {
          control.rebindDisplay(target.id)
          shell.moveToDisplay(target, { reason: 'app-switch-follow' })
        }
      },
    },
    () => ({ area: control.area, workArea: control.display.workArea }),
    async (labels) => (labels.length >= 1 ? 0 : -1),
  )

  assert.equal(ok, true)
  assert.equal(control.display.id, 2)
  assert.equal(shell.getState().displayId, 2)
  assert.ok(win.getBounds().x >= DISPLAY_2.bounds.x, 'Spotlight bar moved onto Display 2')
  assert.deepEqual(activated, [5501])
  assert.deepEqual(raised, [77])

  layouts.close()
  control.close()
})

test('3c. new vision task first-frame capture auto-switches when foreground window is completely on Display 2', async (t) => {
  // Straddling window across Display 1 & Display 2 does NOT trigger jump.
  assert.equal(
    findDisplayContainingWindow([DISPLAY_1, DISPLAY_2], DISPLAY_1, {
      x: 1100,
      y: 100,
      width: 700,
      height: 600,
    }),
    null,
  )
  // Window completely on Display 2 triggers switch to Display 2.
  assert.equal(
    findDisplayContainingWindow([DISPLAY_1, DISPLAY_2], DISPLAY_1, {
      x: 1500,
      y: 60,
      width: 1400,
      height: 900,
    })?.id,
    2,
  )

  const screen = makeMockScreen({ x: 400, y: 300 })
  const win = makeMockWindow()
  win.setFocused(false)
  let fgPid = 9002
  const windowRects = new Map([[9002, { x: 1520, y: 70, width: 1300, height: 850 }]])
  const customAdapter = () => ({
    capabilities: {
      backend: 'native',
      mode: 'full',
      captureSource: 'electron',
      pointerSample: true,
      pointerButtons: true,
      keyState: true,
      emergencyStop: true,
      takeoverDetection: true,
      pointerBorrowReturn: true,
      focusTracking: true,
      windowActivation: true,
      pointerInject: true,
      keyboardInject: true,
    },
    sample: () => ({ x: 400, y: 300, esc: false, typing: false, buttons: 0 }),
    foreground: () => fgPid,
    windowBounds: (pid) => windowRects.get(pid) ?? null,
    activate() {},
    move() {},
    button() {},
    wheel() {},
    key() {},
    type: async () => {},
    close() {},
  })

  const control = new Control(
    { screen, powerMonitor: { getSystemIdleState: () => 'active' } },
    win,
    { displayId: 1, user() {}, escape() {}, fault() {} },
    customAdapter,
  )
  t.after(() => control.close())
  const layoutManager = createCapsuleLayoutManager({ screen, platform: 'darwin' })
  const shell = createCapsuleShellController({
    layoutManager,
    getWindow: () => win,
    getControlDisplay: () => control.display,
    isPanelSurfaceActive: () => true,
    platform: 'darwin',
  })
  shell.expandToPanel({ reason: 'enter-desktop' })
  assert.equal(control.display.id, 1)

  const capturedOnDisplays = []
  let regionLocked = null
  const session = new Session(
    {
      focusToken: () => control.focusToken(),
      watchPlanning: () => ({ stop() {}, check() {} }),
      async plan(task) {
        if (
          task.rounds === 1 &&
          !task.history.length &&
          canAutoFollowDisplay({
            hasControl: !control.closed,
            region: regionLocked,
            backend: control.capabilities.backend,
          })
        ) {
          const fg = control.focusToken()
          const rect = fg != null ? control.targetWindowBounds(fg) : null
          const next = findDisplayContainingWindow(screen.getAllDisplays(), control.display, rect)
          if (next) {
            control.rebindDisplay(next.id)
            shell.moveToDisplay(next, { reason: 'task-first-frame-follow' })
          }
        }
        capturedOnDisplays.push(control.display.id)
        task.watchFrame('frame-d' + control.display.id, true)
        return [{ name: 'done', text: '已在副屏完成观察' }]
      },
    },
    () => {},
  )
  Object.assign(session.config, { desktop: true, mode: 'vision' })

  // With region locked on Display 1, stays on Display 1.
  regionLocked = { x: 0, y: 0, width: 600, height: 500, displayId: 1 }
  await session.submit('看看当前页面')
  assert.deepEqual(capturedOnDisplays, [1])
  assert.equal(control.display.id, 1)

  // With region unlocked, first-frame capture switches control & Spotlight bar to Display 2 before capturing!
  regionLocked = null
  await session.submit('看看副屏上的文档')
  assert.deepEqual(capturedOnDisplays, [1, 2])
  assert.equal(control.display.id, 2)
  assert.equal(shell.getState().displayId, 2)
  assert.ok(win.getBounds().x >= DISPLAY_2.bounds.x)

  control.close()
})

test('4. driver display rebind, crossDisplay mixed-DPI windowBounds, openMac bundleId, silent-login guard, and i18n parity', async () => {
  const d1 = { id: 1, bounds: { x: 0, y: 0, width: 1536, height: 864 }, scaleFactor: 1.25 }
  const d2 = { id: 2, bounds: { x: 1536, y: 0, width: 1920, height: 1080 }, scaleFactor: 2 }
  const mixedScreen = {
    dipToScreenPoint: ({ x, y }) =>
      x >= 1536 ? { x: 1920 + (x - 1536) * 2, y: y * 2 } : { x: Math.round(x * 1.25), y: Math.round(y * 1.25) },
    screenToDipPoint: ({ x, y }) =>
      x >= 1920 ? { x: 1536 + (x - 1920) / 2, y: y / 2 } : { x: Math.round(x / 1.25), y: Math.round(y / 1.25) },
    screenToDipRect: (_w, r) =>
      r.x >= 1920
        ? { x: 1536 + (r.x - 1920) / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }
        : { x: r.x / 1.25, y: r.y / 1.25, width: r.width / 1.25, height: r.height / 1.25 },
  }

  // openWindows updates driver.display on rebind and honors { crossDisplay: true }
  const winDriver = openWindows(
    { screen: mixedScreen },
    d1,
    {
      lastInput: () => 0,
      state: () => 0,
      current: () => 10n,
      owner: () => 4242,
      isIconic: () => false,
      windowRect: () => ({ left: 2320, top: 100, right: 5520, bottom: 1900 }),
    },
  )
  assert.deepEqual(winDriver.windowBounds('10:4242', { crossDisplay: true }), {
    x: 1736,
    y: 50,
    width: 1600,
    height: 900,
  })
  winDriver.display = d2
  assert.equal(winDriver.display.id, 2)
  assert.deepEqual(winDriver.windowBounds('10:4242'), { x: 1736, y: 50, width: 1600, height: 900 })

  // openX11 updates driver.display on rebind and honors { crossDisplay: true }
  const x11Driver = openX11(
    { clipboard: {}, screen: mixedScreen },
    d1,
    {
      scanCode: () => 9,
      keymap: () => new Uint8Array(32),
      foreground: () => 200,
      windowRect: () => ({ x: 2320, y: 100, width: 3200, height: 1800 }),
      close() {},
    },
  )
  assert.deepEqual(x11Driver.windowBounds(200, { crossDisplay: true }), {
    x: 1736,
    y: 50,
    width: 1600,
    height: 900,
  })
  x11Driver.display = d2
  assert.equal(x11Driver.display.id, 2)
  assert.deepEqual(x11Driver.windowBounds(200), { x: 1736, y: 50, width: 1600, height: 900 })
  x11Driver.close()

  // openMac forwards bundleId and waitForOpenedAppDisplay matches by bundleId
  const macDriver = openMac(
    { screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) }, powerMonitor: { getSystemIdleState: () => 'active' } },
    d1,
    {
      counter: () => 0,
      pressed: () => false,
      held: () => false,
      foreground: () => 777,
      focusName: () => '备忘录',
      bundleId: (id) => (id === 777 ? 'com.apple.Notes' : ''),
      windowBounds: () => ({ x: 1700, y: 80, width: 1200, height: 800 }),
    },
  )
  assert.equal(macDriver.bundleId(777), 'com.apple.Notes')
  const byBundle = await waitForOpenedAppDisplay({
    driver: macDriver,
    displays: [d1, d2],
    currentDisplay: d1,
    appInfo: { name: 'Notes', appId: 'com.apple.Notes', aliases: [] },
    priorForeground: 777,
    timeoutMs: 100,
  })
  assert.equal(byBundle.found, true)
  assert.equal(byBundle.switched, true)
  assert.equal(byBundle.display.id, 2)

  // Silent login startup flag
  const silentTray = createTrayController({
    platform: 'darwin',
    electron: {
      Tray: class {
        setToolTip() {}
        on() {}
        setContextMenu() {}
        isDestroyed() {
          return false
        }
      },
      Menu: { buildFromTemplate: (x) => x },
    },
    app: {
      getLoginItemSettings: () => ({ openAtLogin: true, wasOpenedAtLogin: true }),
      setLoginItemSettings() {},
    },
    argv: [],
  })
  silentTray.setPreferences({ openAtLogin: true })
  assert.equal(silentTray.shouldStartHidden(), true)

  // i18n parity for added strings
  for (const zh of ['系统权限已变更，请重新授权辅助功能与屏幕录制', '观察与规划', '执行', '输入新指令，或点右侧继续…']) {
    const enStr = t(zh)
    assert.notEqual(enStr, zh)
    assert.equal(typeof ptBR[enStr], 'string')
  }
})

test('5. polluted v2 capsule preferences reset to top-center, main.mjs has no first-frame display jump, fast aliases open Chrome/Bilibili, and paused Enter supersedes task', async () => {
  // Polluted v2 capsule-preferences.json is discarded while v3 round-trips cleanly
  const dir = mkdtempSync(join(tmpdir(), 'skydive-caps-v3-'))
  try {
    writeFileSync(
      join(dir, 'capsule-preferences.json'),
      JSON.stringify({
        version: 2,
        mode: 'capsule',
        edgeMemory: { '1': { edge: 'bottom', ratio: 0, horizontalAlign: 'left', freeCenterXRatio: 0.12, freePillYRatio: 0.91 } },
      }),
    )
    const migrated = loadCapsulePreferences(dir)
    assert.deepEqual(migrated.edgeMemory, {})
    saveCapsulePreferences(dir, {
      mode: 'panel',
      edgeMemory: { '1': { edge: 'top', ratio: 0.5, horizontalAlign: 'center' } },
    })
    assert.equal(loadCapsulePreferences(dir).edgeMemory['1']?.edge, 'top')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // desktop/main.mjs must not perform first-frame foreground window display jumping
  const mainSrc = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.equal(mainSrc.includes('followFocusedWindowForNewTask'), false)

  // SAFE_APP_ALIASES & SAFE_SITE_ALIASES local instant routes
  const catalog = [
    { name: 'Google Chrome', path: '/Applications/Google Chrome.app', aliases: [] },
    { name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app', aliases: [] },
    { name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', aliases: [] },
  ]
  for (const [cmdText, expectedName] of [
    ['打开 chrome', 'Google Chrome'],
    ['打开谷歌浏览器', 'Google Chrome'],
    ['打开 vscode', 'Visual Studio Code'],
    ['打开终端', 'Terminal'],
  ]) {
    const parsed = parseAppCommand(cmdText)
    assert.equal(parsed?.op, 'open')
    const matched = matchKnownAppEntry(catalog, parsed.query)
    assert.equal(matched.status, 'unique')
    assert.equal(matched.app.name, expectedName)
  }
  assert.equal(browserAddress('打开 b 站')?.url, 'https://www.bilibili.com/')
  assert.equal(browserAddress('打开 bilibili')?.url, 'https://www.bilibili.com/')
  assert.equal(browserAddress('打开哔哩哔哩')?.url, 'https://www.bilibili.com/')
  assert.equal(browserAddress('打开 github')?.url, 'https://github.com/')
  assert.equal(browserAddress('打开知乎')?.url, 'https://www.zhihu.com/')
  assert.equal(browserAddress('打开百度')?.url, 'https://www.baidu.com/')
  assert.equal(browserAddress('不要打开 b 站'), null)
  assert.equal(browserAddress('打开 b 站然后点击热门'), null)

  // Paused Session with replacePaused: true immediately terminates old paused task and runs new command
  const openedUrls = []
  let states = []
  const session = new Session(
    {
      openAddress: async (url) => {
        openedUrls.push(url)
      },
      watchPlanning: () => ({ stop() {}, check() {} }),
      plan: async (task, signal) => {
        await new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        return []
      },
    },
    (s) => states.push(s),
  )
  Object.assign(session.config, { desktop: true, mode: 'vision', reviseGoal: true })
  const firstWork = session.submit('点击首页推荐视频')
  await new Promise((r) => setTimeout(r, 15))
  session.takeOver()
  await firstWork.catch(() => {})
  assert.equal(session.state.phase, 'paused')

  await session.submit('打开 b 站', { replacePaused: true })
  assert.deepEqual(openedUrls, [{ url: 'https://www.bilibili.com/', edge: false }])
  assert.equal(session.state.phase, 'done')
})
