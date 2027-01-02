import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimSingleInstance, revealWindow } from '../desktop/single-instance.mjs'
import { createShortcutManager } from '../desktop/global-ptt.mjs'
import { shouldMinimizeOnClose } from '../desktop/window-policy.mjs'
import {
  buildTrayMenuTemplate,
  createTrayController,
  DEFAULT_TRAY_PREFERENCES,
  HIDDEN_LAUNCH_ARG,
  isSilentLoginLaunch,
  loadTrayPreferences,
  supportsOpenAtLogin,
} from '../desktop/tray.mjs'
import { PttSession } from '../desktop/ptt.mjs'
import { createPttController } from '../ui/ptt.mjs'
import { SpeechPool } from '../desktop/speech-pool.mjs'
import { runSpeechWorker } from '../desktop/speech-worker.mjs'

function makeFakeElectron() {
  const trays = []
  class FakeTray extends EventEmitter {
    constructor(icon) {
      super()
      this.icon = icon
      this.destroyed = false
      this.tooltip = ''
      this.menu = null
      trays.push(this)
    }
    setToolTip(t) {
      this.tooltip = t
    }
    setContextMenu(m) {
      this.menu = m
    }
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
    }
  }
  return {
    trays,
    Tray: FakeTray,
    Menu: {
      buildFromTemplate: (template) => ({ template }),
    },
    nativeImage: {
      createFromPath: (p) => ({
        path: p,
        isEmpty: () => false,
        resize: (opts) => ({ path: p, ...opts }),
      }),
    },
  }
}

function makeFakeWindow() {
  let visible = true
  let minimized = false
  let focused = false
  let destroyed = false
  const calls = []
  return {
    calls,
    isVisible: () => visible,
    isMinimized: () => minimized,
    isFocused: () => focused,
    isDestroyed: () => destroyed,
    show() {
      visible = true
      calls.push('show')
    },
    hide() {
      visible = false
      focused = false
      calls.push('hide')
    },
    minimize() {
      minimized = true
      calls.push('minimize')
    },
    restore() {
      minimized = false
      calls.push('restore')
    },
    focus() {
      focused = true
      calls.push('focus')
    },
    destroy() {
      destroyed = true
      visible = false
      calls.push('destroy')
    },
  }
}

function makeFakeApp({ platform = 'darwin', wasOpenedAtLogin = false } = {}) {
  const listeners = new Map()
  const loginCalls = []
  let quitCalls = 0
  return {
    loginCalls,
    get quitCalls() {
      return quitCalls
    },
    requestSingleInstanceLock: () => true,
    on(event, fn) {
      listeners.set(event, fn)
    },
    emit(event, ...args) {
      listeners.get(event)?.(...args)
    },
    quit() {
      quitCalls++
    },
    ...(platform === 'linux'
      ? {}
      : {
          setLoginItemSettings(opts) {
            loginCalls.push(opts)
          },
          getLoginItemSettings: ({ args } = {}) => ({
            wasOpenedAtLogin,
            openAtLogin: Boolean(loginCalls.at(-1)?.openAtLogin && (platform !== 'win32' || args?.[0] === '--hidden')),
          }),
        }),
  }
}

test('tray residency defaults to enabled with openAtLogin off, intercepts close to hide, and disables cleanly back to close-to-quit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-tray-defaults-'))
  try {
    const electron = makeFakeElectron()
    const app = makeFakeApp({ platform: 'darwin' })
    const win = makeFakeWindow()
    const stopReasons = []

    assert.deepEqual(loadTrayPreferences(dir, { platform: 'darwin', app }), DEFAULT_TRAY_PREFERENCES)

    const tray = createTrayController({
      electron,
      app,
      directory: dir,
      iconPath: '/tmp/icon.png',
      platform: 'darwin',
      argv: ['electron', '.'],
      hooks: {
        getWindow: () => win,
        onStopAll: (r) => stopReasons.push(r),
        onRevealWindow: () => revealWindow(win),
        onQuit: () => app.quit(),
      },
    })

    const initial = tray.status()
    assert.equal(initial.trayEnabled, true)
    assert.equal(initial.openAtLogin, false)
    assert.equal(initial.openAtLoginSupported, true)
    assert.equal(initial.trayActive, false)
    assert.equal(electron.trays.length, 0)

    // With tray enabled by default, window close creates icon and intercepts close to hide safely.
    let prevented = false
    assert.equal(tray.handleWindowClose({ preventDefault: () => (prevented = true) }), true)
    assert.equal(prevented, true)
    assert.equal(tray.status().trayActive, true)
    assert.equal(electron.trays.length, 1)
    assert.equal(win.isVisible(), false)
    assert.deepEqual(stopReasons, ['window-close'])

    // Turning off tray while hidden destroys the tray icon AND reveals the window so user is never stranded.
    tray.setPreferences({ trayEnabled: false })
    assert.equal(tray.status().trayEnabled, false)
    assert.equal(tray.status().trayActive, false)
    assert.equal(electron.trays[0].isDestroyed(), true)
    assert.equal(win.isVisible(), true)

    // With tray disabled, window close is NOT intercepted (standard close-to-quit).
    let preventedAgain = false
    assert.equal(tray.handleWindowClose({ preventDefault: () => (preventedAgain = true) }), false)
    assert.equal(preventedAgain, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('missing tray or refused OS login registration leaves a visible exit path', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'tray-login-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const app = makeFakeApp({ wasOpenedAtLogin: true })
  const win = makeFakeWindow()
  const options = { app, directory, platform: 'darwin', argv: [], hooks: { getWindow: () => win } }
  const setup = createTrayController({ ...options, electron: makeFakeElectron() })
  setup.setPreferences({ openAtLogin: true })
  assert.deepEqual(app.loginCalls.at(-1), { openAtLogin: true })
  setup.destroy()
  win.hide()
  const missing = createTrayController({ ...options, electron: {} })
  assert.equal(missing.handleStartupShow().shown, true)
  assert.equal(win.isVisible(), true)
  assert.equal(missing.handleWindowClose(), false)
  assert.ok(missing.status().loginSyncError)
  const refused = createTrayController({ ...options, electron: makeFakeElectron() })
  app.getLoginItemSettings = () => ({ openAtLogin: true })
  const unchanged = refused.setPreferences({ openAtLogin: false })
  assert.equal(unchanged.openAtLogin, true)
  assert.ok(unchanged.loginSyncError)
  refused.destroy()
})

test('a failed tray preference write warns that startup preference may revert after restart', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'tray-unsaved-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const app = makeFakeApp({ platform: 'darwin' })
  const tray = createTrayController({ directory, app, platform: 'darwin', electron: makeFakeElectron() })
  const target = join(directory, 'tray-preferences.json')
  tray.setPreferences({ openAtLogin: true })
  assert.equal(loadTrayPreferences(directory, { platform: 'darwin', app }).openAtLogin, true)
  rmSync(target)
  mkdirSync(target)
  const changed = tray.setPreferences({ openAtLogin: false })
  assert.equal(changed.openAtLogin, false)
  assert.match(changed.loginSyncError, /未能保存/)
  rmSync(target, { recursive: true })
  assert.equal(tray.setPreferences({ openAtLogin: false }).loginSyncError, undefined)
  assert.equal(loadTrayPreferences(directory, { platform: 'darwin', app }).openAtLogin, false)
})

test('unlock and wake must both complete before a hidden tray can reveal or unblock capture', () => {
  const win = makeFakeWindow()
  const tray = createTrayController({
    electron: makeFakeElectron(),
    platform: 'linux',
    hooks: {
      getWindow: () => win,
      onRevealWindow: () => revealWindow(win),
    },
  })
  tray.setPreferences({ trayEnabled: true })
  tray.hideToTray()
  tray.handlePowerSuspend('lock')
  tray.handlePowerSuspend()
  tray.handlePowerResume()
  assert.equal(tray.reveal(), false)
  assert.equal(tray.captureBlocked(), true)
  tray.handlePowerResume('lock')
  tray.setPreferences({ trayEnabled: false })
  assert.equal(tray.captureBlocked(), false)
  assert.equal(win.isVisible(), true)
})

test('hiding to tray stops mic, desktop capture, and active tasks, and reveal never auto-resumes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-tray-stop-'))
  let micActive = true
  let desktopAuthorized = true
  let activeTaskRunning = true
  let micStopCount = 0
  let captureStopCount = 0
  let taskStopCount = 0

  const electron = makeFakeElectron()
  const app = makeFakeApp({ platform: 'darwin' })
  const win = makeFakeWindow()

  try {
    const tray = createTrayController({
      electron,
      app,
      directory: dir,
      iconPath: '/tmp/icon.png',
      platform: 'darwin',
      argv: ['electron', '.'],
      hooks: {
        getWindow: () => win,
        onStopAll: () => {
          if (micActive) {
            micActive = false
            micStopCount++
          }
          if (desktopAuthorized) {
            desktopAuthorized = false
            captureStopCount++
          }
          if (activeTaskRunning) {
            activeTaskRunning = false
            taskStopCount++
          }
        },
        onRevealWindow: () => revealWindow(win),
        onQuit: () => app.quit(),
      },
    })

    assert.equal(tray.hideToTray('user-hide'), true)
    assert.equal(tray.captureBlocked(), true)
    assert.equal(micActive, false)
    assert.equal(desktopAuthorized, false)
    assert.equal(activeTaskRunning, false)
    assert.equal(micStopCount, 1)
    assert.equal(captureStopCount, 1)
    assert.equal(taskStopCount, 1)

    // Reveal window: does NOT auto-resume unfinished task, desktop sharing, or mic.
    assert.equal(tray.reveal(), true)
    assert.equal(tray.captureBlocked(), false)
    assert.equal(win.isVisible(), true)
    assert.equal(micActive, false)
    assert.equal(desktopAuthorized, false)
    assert.equal(activeTaskRunning, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quit while recording, power suspend/resume, multi-instance wake-up, and platform-gated silent login launch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-tray-lifecycle-'))
  try {
    // 1. Linux hides openAtLogin completely and refuses enabling it.
    const linuxApp = makeFakeApp({ platform: 'linux' })
    const linuxElectron = makeFakeElectron()
    const linuxWin = makeFakeWindow()
    assert.equal(supportsOpenAtLogin('linux', linuxApp), false)
    const linuxTray = createTrayController({
      electron: linuxElectron,
      app: linuxApp,
      directory: dir,
      iconPath: '/tmp/icon.png',
      platform: 'linux',
      argv: ['electron', '.'],
      hooks: { getWindow: () => linuxWin, onRevealWindow: () => revealWindow(linuxWin) },
    })
    linuxTray.setPreferences({ trayEnabled: true, openAtLogin: true })
    assert.equal(linuxTray.status().openAtLogin, false)
    assert.equal(linuxTray.status().openAtLoginSupported, false)
    assert.deepEqual(
      linuxElectron.trays[0].menu.template.map((i) => i.id),
      ['toggleVisible', 'selectWorkspace', 'openSettings', 'quit'],
    )
    linuxTray.destroy()

    // 2. macOS / Windows silent login launch starts hidden with zero capture & zero voice trigger.
    const winDir = mkdtempSync(join(tmpdir(), 'skydive-tray-win-'))
    try {
      const winApp = makeFakeApp({ platform: 'win32' })
      const winElectron = makeFakeElectron()
      const winWindow = makeFakeWindow()
      winWindow.hide()
      const stops = []
      const setupTray = createTrayController({
        electron: winElectron,
        app: winApp,
        directory: winDir,
        iconPath: '/tmp/icon.png',
        platform: 'win32',
        argv: ['valen-skydive.exe'],
        hooks: { getWindow: () => winWindow },
      })
      setupTray.setPreferences({ openAtLogin: true })
      assert.equal(setupTray.status().trayEnabled, true)
      assert.equal(setupTray.status().openAtLogin, true)
      assert.deepEqual(winApp.loginCalls.at(-1), {
        openAtLogin: true,
        args: [HIDDEN_LAUNCH_ARG],
      })
      // Verify turning off openAtLogin on Windows passes matching args: ['--hidden'] to remove the registry entry.
      setupTray.setPreferences({ openAtLogin: false })
      assert.deepEqual(winApp.loginCalls.at(-1), {
        openAtLogin: false,
        args: [HIDDEN_LAUNCH_ARG],
      })
      // Re-enable for the silent reboot simulation below.
      setupTray.setPreferences({ openAtLogin: true })
      setupTray.destroy()

      // Simulate reboot launching with --hidden.
      assert.equal(isSilentLoginLaunch({ platform: 'win32', app: winApp, argv: ['valen-skydive.exe', '--hidden'] }), true)
      const silentWin = makeFakeWindow()
      silentWin.hide()
      const silentElectron = makeFakeElectron()
      let micRunning = false
      const bootedTray = createTrayController({
        electron: silentElectron,
        app: winApp,
        directory: winDir,
        iconPath: '/tmp/icon.png',
        platform: 'win32',
        argv: ['valen-skydive.exe', '--hidden'],
        hooks: {
          getWindow: () => silentWin,
          onStopAll: (r) => {
            micRunning = false
            stops.push(r)
          },
          onRevealWindow: () => revealWindow(silentWin),
          onQuit: () => winApp.quit(),
        },
      })
      const startResult = bootedTray.handleStartupShow()
      assert.deepEqual(startResult, { shown: false, startedHidden: true })
      assert.equal(silentWin.isVisible(), false)
      assert.deepEqual(stops, ['silent-login-start'])

      // Multi-instance launch wakes up the hidden window cleanly.
      assert.equal(claimSingleInstance(winApp, () => bootedTray.handleSecondInstance()), true)
      winApp.emit('second-instance')
      assert.equal(silentWin.isVisible(), true)

      // Power suspend stops mic & capture; power resume never restarts mic.
      micRunning = true
      bootedTray.handlePowerSuspend()
      assert.equal(micRunning, false)
      assert.equal(stops.at(-1), 'power-suspend')
      bootedTray.handlePowerResume()
      assert.equal(micRunning, false)

      // Quit while recording tears down mic, tray icon, and calls app.quit once.
      micRunning = true
      bootedTray.quit()
      assert.equal(micRunning, false)
      assert.equal(stops.at(-1), 'quit')
      assert.equal(silentElectron.trays[0].isDestroyed(), true)
      assert.equal(winApp.quitCalls, 1)
    } finally {
      rmSync(winDir, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createShortcutManager handles conflicts gracefully and reports status without throwing', () => {
  const taken = new Set(['Control+Space', 'Alt+Space'])
  const registered = []
  const fakeGS = {
    register(key) {
      if (taken.has(key)) return false
      registered.push(key)
      return true
    },
  }
  const handlers = { toggle() {}, globalPtt() {} }
  const fallback = createShortcutManager({ globalShortcut: fakeGS, platform: 'darwin', handlers }).status()
  assert.equal(fallback.registered.toggle, 'Control+Shift+Space')
  assert.equal(fallback.registered.globalPtt, 'CommandOrControl+Shift+Space')
  assert.deepEqual(fallback.conflicts, { toggle: false, globalPtt: false })
  assert.deepEqual(registered, ['CommandOrControl+Shift+Space', 'Control+Shift+Space'])

  const allBlocked = createShortcutManager({
    globalShortcut: { register: () => false }, platform: 'win32', handlers,
  }).status()
  assert.deepEqual(allBlocked.registered, { toggle: '', globalPtt: '' })
  assert.deepEqual(allBlocked.conflicts, { toggle: true, globalPtt: true })
  // With all shortcuts conflicted: minimize on close when tray is off, hide when tray is on.
  assert.equal(shouldMinimizeOnClose('win32', allBlocked.registered.toggle, allBlocked.registered.globalPtt, false), true)
  assert.equal(shouldMinimizeOnClose('win32', allBlocked.registered.toggle, allBlocked.registered.globalPtt, true), false)
})

test('PttSession submits once on clean release, blocks incomplete fragments, and prevents stale speech leaks', async () => {
  const commits = []
  const discards = []
  const cancels = []
  const partials = []
  const ptt = new PttSession({
    onPartial: (text) => partials.push(text),
    onCommit: (text) => commits.push(text),
    onDiscard: (reason, text) => discards.push({ reason, text }),
    onCancel: (reason) => cancels.push(reason),
  })

  // 1. Multi-segment utterance during hold -> commits ONCE on release, second commit is ignored.
  ptt.begin(1)
  ptt.onTranscript('把配色换成', false)
  ptt.onTranscript('把配色换成日落', true)
  ptt.onTranscript('然后点击收藏', false)
  assert.equal(commits.length, 0) // Never auto-submits while held!
  assert.equal(partials.at(-1), '把配色换成日落然后点击收藏')

  let drainCount = 0
  const first = await ptt.commit(1, {
    drain: async () => {
      drainCount++
      ptt.onTranscript('然后点击收藏', true)
    },
  })
  assert.equal(first.committed, true)
  assert.equal(first.text, '把配色换成日落然后点击收藏')
  assert.equal(drainCount, 1)
  assert.deepEqual(commits, ['把配色换成日落然后点击收藏'])

  const duplicate = await ptt.commit(1)
  assert.equal(duplicate.committed, false)
  assert.equal(commits.length, 1)

  // 2. Late transcript after commit cannot leak into next PTT hold.
  assert.equal(ptt.onTranscript('stale audio', true), false)
  ptt.begin(2)
  ptt.onTranscript('click Sunset', true)
  const second = await ptt.commit(2)
  assert.equal(second.committed, true)
  assert.equal(second.text, 'click Sunset')
  assert.deepEqual(commits, ['把配色换成日落然后点击收藏', 'click Sunset'])

  // 3. Unfinished/dangling fragment is NEVER auto-executed on release.
  ptt.begin(3)
  ptt.onTranscript('点击', false)
  const incomplete = await ptt.commit(3)
  assert.equal(incomplete.committed, false)
  assert.equal(incomplete.reason, 'incomplete')
  assert.equal(commits.length, 2)
  assert.equal(discards.at(-1).reason, 'incomplete')

  // 4. Cancelled speech ("算了") is discarded, never executed.
  ptt.begin(4)
  ptt.onTranscript('算了', true)
  const withdrawn = await ptt.commit(4)
  assert.equal(withdrawn.committed, false)
  assert.equal(withdrawn.reason, 'cancelled')
  assert.equal(commits.length, 2)

  // 5. Cancel mid-drain prevents commit completely.
  ptt.begin(5)
  ptt.onTranscript('click Save', false)
  const midDrain = ptt.commit(5, {
    drain: async () => {
      ptt.cancel('blur')
    },
  })
  const midResult = await midDrain
  assert.equal(midResult.committed, false)
  assert.equal(midResult.reason, 'cancelled')
  assert.equal(commits.length, 2)
  assert.equal(cancels.at(-1), 'blur')
})

test('createPttController prevents stuck mic across blur, Esc, lost keyup watchdog, pointer loss, and arming race', async () => {
  const events = []
  let commitCount = 0
  let cancelCount = 0
  let startCount = 0

  // 1. Clean paired hold & release submits once.
  const ctrl = createPttController({
    maxHoldMs: 50,
    onStart: async (id) => {
      startCount++
      events.push(['start', id])
      return true
    },
    onCommit: async (id) => {
      commitCount++
      events.push(['commit', id])
    },
    onCancel: async (reason, id) => {
      cancelCount++
      events.push(['cancel', reason, id])
    },
  })

  assert.equal(await ctrl.start('pointer', 7), true)
  assert.equal(ctrl.state(), 'holding')
  assert.equal(await ctrl.release('pointer', 7), true)
  assert.equal(await ctrl.release('pointer', 7), false) // double release ignored
  assert.equal(commitCount, 1)
  assert.equal(ctrl.state(), 'idle')

  // 2. Blur while holding cancels immediately and never commits.
  assert.equal(await ctrl.start('key', 'Space'), true)
  assert.equal(await ctrl.cancel('blur'), true)
  assert.equal(commitCount, 1)
  assert.equal(cancelCount, 1)
  assert.equal(ctrl.state(), 'idle')

  // 3. Lost pointerup detected on pointermove with buttons === 0.
  assert.equal(await ctrl.start('pointer', 9), true)
  assert.equal(ctrl.handlePointerMove(0), true)
  assert.equal(ctrl.state(), 'idle')
  assert.equal(commitCount, 1)
  assert.equal(cancelCount, 2)

  // 4. Lost keyup triggers watchdog timeout and unlocks cleanly.
  assert.equal(await ctrl.start('key', 'Space'), true)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(ctrl.state(), 'idle')
  assert.equal(commitCount, 1)
  assert.equal(cancelCount, 3)
  assert.equal(events.at(-1)[1], 'watchdog-timeout')

  // 5. Release while still arming cancels safely once mic opens (never sticks open or commits).
  const gate = Promise.withResolvers()
  const armingCommits = []
  const armingCancels = []
  const racing = createPttController({
    maxHoldMs: 5000,
    onStart: () => gate.promise,
    onCommit: (id) => armingCommits.push(id),
    onCancel: (reason) => armingCancels.push(reason),
  })
  const startPromise = racing.start('pointer', 1)
  assert.equal(racing.state(), 'arming')
  assert.equal(await racing.release('pointer', 1), true)
  assert.equal(racing.state(), 'idle')
  gate.resolve(true)
  await startPromise
  assert.equal(racing.state(), 'idle')
  assert.equal(armingCommits.length, 0)
  assert.deepEqual(armingCancels, ['released-before-ready'])
})

test('a timed out or superseded drain never submits a partial command or stops a newer run', async () => {
  class StalledWorker extends EventEmitter {
    postMessage() {}
  }
  const pool = new SpeechPool(StalledWorker)
  const commits = []
  const ptt = new PttSession({ onCommit: (text) => commits.push(text) })
  const start = (id) => {
    pool.start({ path: '/fake', onText: () => {} })
    ptt.begin(id)
    ptt.onTranscript('click Save', false)
  }
  start(1)
  const expired = await ptt.commit(1, { drain: () => pool.drain(10) })
  assert.equal(expired.committed, false)
  start(2)
  const older = ptt.commit(2, { drain: () => pool.drain(50) })
  const generation = pool.generation
  start(3)
  pool.worker.emit('message', { generation, drained: true })
  assert.equal((await older).committed, false)
  assert.equal(pool.state, 'running')
  assert.equal(ptt.currentId(), 3)
  assert.equal((await ptt.commit(3, { drain: async () => { throw Error('worker stopped') } })).committed, false)
  assert.deepEqual(commits, [])
  pool.close()
})

test('SpeechPool.drain finalizes pending speech for the active generation without colliding with flush', async () => {
  assert.equal(typeof SpeechPool.prototype.drain, 'function')
  assert.notEqual(SpeechPool.prototype.drain, SpeechPool.prototype.flush)

  class FakeSpeech {
    constructor(_path, onText) {
      this.onText = onText
      this.buffered = ''
    }
    push(samples) {
      if (samples[0] > 0.5) {
        this.buffered = 'click Sunset'
        this.onText('click Sunset', false)
      }
    }
    drain() {
      if (this.buffered) {
        const text = this.buffered
        this.buffered = ''
        this.onText(text, true)
      }
    }
    reset() {
      this.buffered = ''
    }
  }
  class InlineWorker extends EventEmitter {
    constructor(_url, { workerData }) {
      super()
      const port = new EventEmitter()
      port.postMessage = (msg) => queueMicrotask(() => this.emit('message', msg))
      port.close = () => this.emit('exit', 0)
      this.port = port
      runSpeechWorker(port, workerData, FakeSpeech)
    }
    postMessage(msg) {
      queueMicrotask(() => this.port.emit('message', msg))
    }
    terminate() {}
  }

  const pool = new SpeechPool(InlineWorker)
  const received = []
  pool.start({
    path: '/fake',
    onText: (text, final) => received.push({ text, final }),
  })
  pool.push(new Float32Array([0.8]))
  await pool.drain(500)
  assert.deepEqual(received, [
    { text: 'click Sunset', final: false },
    { text: 'click Sunset', final: true },
  ])
  // After drain, pushing more audio is ignored because run is stopped and active[0] === 0.
  pool.push(new Float32Array([0.9]))
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(received.length, 2)
  pool.close()
})

test('desktop/main.mjs preserves suspendedDesktopConfig without resizing to Studio on hide/suspend, and falls back to #launch only if wake fails', () => {
  const src = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  const fnMatch = /function suspendCapture\([\s\S]*?\n\}/.exec(src)
  assert.ok(fnMatch, 'suspendCapture must exist in desktop/main.mjs')
  const body = fnMatch[0]
  assert.match(body, /suspendedDesktopConfig/)
  assert.match(body, /dispose\(\)/)
  assert.doesNotMatch(body, /makeStudio\(\)/)
  assert.match(src, /async function wakeFromBackground\(/)
  assert.match(src, /send\('openLaunch'/)
  assert.match(src, /powerMonitor\.on\('unlock-screen'/)
  assert.match(src, /speech\.drain\(\)/)
})

test('buildTrayMenuTemplate renders the minimalist 4-row localized menu', () => {
  const zh = buildTrayMenuTemplate({ en: false })
  assert.deepEqual(
    zh.map((i) => i.label),
    ['唤出 / 收起 Valen Skydive', '框选工作区…', '设置…', '退出'],
  )

  const en = buildTrayMenuTemplate({ en: true })
  assert.deepEqual(
    en.map((i) => i.label),
    ['Show / Hide Valen Skydive', 'Select Workspace…', 'Settings…', 'Quit'],
  )
})

test('PTT preserves a Mandarin correction boundary before a short replacement label', async () => {
  const commits = []
  const ptt = new PttSession({ onCommit: (text) => commits.push(text) })
  for (const final of [true, false]) {
    const id = ptt.begin()
    ptt.onTranscript('点击日落，然后点击森林，不对', true)
    ptt.onTranscript('收藏', final)
    assert.equal(ptt.previewText(), '点击日落，然后点击森林，不对 收藏')
    assert.equal((await ptt.commit(id)).text, '点击日落，然后点击收藏')
  }
  const id = ptt.begin()
  ptt.onTranscript('点击日落，不对', true)
  ptt.onTranscript('停止', true)
  assert.equal((await ptt.commit(id)).reason, 'cancelled')
  assert.deepEqual(commits, Array(2).fill('点击日落，然后点击收藏'))
})
