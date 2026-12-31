import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { createCapsuleLayoutManager, createCapsuleShellController } from '../desktop/capsule-layout.mjs'
import {
  applyPanelBounds,
  applyStudioBounds,
  assertScreenUnlocked,
  sameWindowUrl,
  setPanelPosition,
  shortcutCandidates,
  shouldMinimizeOnClose,
  watchCapsuleDrag,
} from '../desktop/window-policy.mjs'

test('sameWindowUrl matches Windows file URLs regardless of drive letter or path casing', () => {
  const expected = 'file:///c:/Users/dev/open-skydive/ui/index.html'
  assert.equal(sameWindowUrl('file:///C:/Users/dev/open-skydive/ui/index.html', expected, 'win32'), true)
  assert.equal(sameWindowUrl('file:///c:/users/dev/open-skydive/ui/index.html', expected, 'win32'), true)
  assert.equal(sameWindowUrl('file:///C:/Users/dev/open-skydive/ui/index.html?x=1', expected, 'win32'), false)
  assert.equal(sameWindowUrl('file:///C:/Users/dev/open-skydive/ui/index.html#hash', expected, 'win32'), false)
  assert.equal(sameWindowUrl('file://evil/c:/Users/dev/open-skydive/ui/index.html', expected, 'win32'), false)
  assert.equal(sameWindowUrl('https://example.com/ui/index.html', expected, 'win32'), false)
  assert.equal(sameWindowUrl('not a url', expected, 'win32'), false)
  assert.equal(sameWindowUrl(null, expected, 'win32'), false)
})

test('sameWindowUrl enforces exact matching on POSIX platforms', () => {
  const expected = 'file:///Users/dev/open-skydive/ui/index.html'
  assert.equal(sameWindowUrl(expected, expected, 'darwin'), true)
  assert.equal(sameWindowUrl(expected, expected, 'linux'), true)
  assert.equal(sameWindowUrl('file:///Users/dev/open-skydive/ui/Index.html', expected, 'darwin'), false)
  assert.equal(sameWindowUrl('file:///Users/dev/open-skydive/ui/Index.html', expected, 'linux'), false)
})

test('shortcutCandidates avoids Windows IME and system-menu shortcuts while preserving macOS/Linux defaults', () => {
  const win = shortcutCandidates('win32')
  assert.equal(win.toggle.includes('Control+Space'), false)
  assert.equal(win.voice.includes('Alt+Space'), false)
  assert.deepEqual(win.toggle, ['Control+Shift+Space', 'Control+Alt+Space'])
  assert.deepEqual(win.voice, ['Alt+Shift+Space', 'Control+Alt+V'])

  for (const os of ['darwin', 'linux']) {
    const posix = shortcutCandidates(os)
    assert.deepEqual(posix.toggle, ['Control+Space', 'Control+Shift+Space'])
    assert.deepEqual(posix.voice, ['Alt+Space', 'Alt+Shift+Space'])
  }
})

test('shouldMinimizeOnClose only minimizes on non-macOS when no global shortcut is registered', () => {
  assert.equal(shouldMinimizeOnClose('win32', '', ''), true)
  assert.equal(shouldMinimizeOnClose('linux', '', ''), true)
  assert.equal(shouldMinimizeOnClose('win32', 'Control+Shift+Space', ''), false)
  assert.equal(shouldMinimizeOnClose('win32', '', 'Alt+Shift+Space'), false)
  assert.equal(shouldMinimizeOnClose('darwin', '', ''), false)
})

test('screen lock checks honor either source and fail closed on probe errors', () => {
  const monitor = {
    state: 'idle',
    getSystemIdleState(threshold) {
      assert.equal(threshold, 1)
      return this.state
    },
  }
  const unavailable = () => { throw Error('unavailable') }
  assert.doesNotThrow(() => assertScreenUnlocked(monitor, () => false))
  assert.throws(() => assertScreenUnlocked(monitor, () => true), /屏幕已锁定/)
  assert.throws(() => assertScreenUnlocked(monitor, unavailable), /无法确认屏幕状态/)
  monitor.state = 'locked'
  assert.throws(() => assertScreenUnlocked(monitor, unavailable), /屏幕已锁定/)
  assert.throws(() => assertScreenUnlocked({ getSystemIdleState: unavailable }), /无法确认屏幕状态/)
  // A platform without a lock sensor can still report an unsupported idle state.
  monitor.state = 'unknown'
  assert.doesNotThrow(() => assertScreenUnlocked(monitor))
})

test('applyPanelBounds locks exact dimensions via min/max on macOS without calling setResizable(false)', () => {
  const calls = []
  const win = {
    setMinimumSize: (w, h) => calls.push(['min', w, h]),
    setMaximumSize: (w, h) => calls.push(['max', w, h]),
    setResizable: (v) => calls.push(['resizable', v]),
    setBounds: (b) => calls.push(['bounds', b]),
  }
  const initialBounds = { x: 609, y: 44, width: 510, height: 144 }
  applyPanelBounds(win, initialBounds, { platform: 'darwin', initial: true })
  assert.deepEqual(calls, [
    ['min', 1, 1],
    ['max', 0, 0],
    ['bounds', initialBounds],
    ['min', 510, 144],
    ['max', 510, 144],
  ])

  calls.length = 0
  const resizedBounds = { x: 609, y: 44, width: 510, height: 246 }
  applyPanelBounds(win, resizedBounds, { platform: 'darwin' })
  assert.deepEqual(calls, [
    ['min', 1, 1],
    ['max', 0, 0],
    ['bounds', resizedBounds],
    ['min', 510, 246],
    ['max', 510, 246],
  ])

  calls.length = 0
  const studioBounds = { x: 300, y: 100, width: 1120, height: 820 }
  applyStudioBounds(win, studioBounds, { width: 680, height: 620 }, 'darwin')
  assert.deepEqual(calls, [
    ['max', 100000, 100000],
    ['min', 680, 620],
    ['bounds', studioBounds],
  ])
})

test('applyPanelBounds and applyStudioBounds preserve setResizable behavior on Windows and Linux', () => {
  for (const platform of ['win32', 'linux']) {
    const calls = []
    const win = {
      setMinimumSize: (w, h) => calls.push(['min', w, h]),
      setMaximumSize: (w, h) => calls.push(['max', w, h]),
      setResizable: (v) => calls.push(['resizable', v]),
      setBounds: (b) => calls.push(['bounds', b]),
    }
    const initialBounds = { x: 700, y: 14, width: 510, height: 144 }
    applyPanelBounds(win, initialBounds, { platform, initial: true })
    assert.deepEqual(calls, [
      ['min', 300, 60],
      ['resizable', false],
      ['bounds', initialBounds],
    ])

    calls.length = 0
    const nextBounds = { x: 700, y: 14, width: 510, height: 246 }
    applyPanelBounds(win, nextBounds, { platform })
    assert.deepEqual(calls, [['bounds', nextBounds]])

    calls.length = 0
    const studioBounds = { x: 200, y: 80, width: 1120, height: 820 }
    applyStudioBounds(win, studioBounds, { width: 680, height: 620 }, platform)
    assert.deepEqual(calls, [
      ['resizable', true],
      ['min', 680, 620],
      ['bounds', studioBounds],
    ])
  }
})

test('entering the desktop panel drops the wizard minimum size and leaving restores it', () => {
  const workArea = { x: 0, y: 0, width: 1440, height: 900 }
  const display = { id: 1, bounds: workArea, workArea, scaleFactor: 1 }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayMatching: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  }
  for (const platform of ['win32', 'linux']) {
    const studio = { x: 340, y: 140, width: 760, height: 620 }
    let bounds = studio
    let min = [0, 0]
    let resizable = true
    const win = {
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => bounds,
      setMinimumSize: (...size) => (min = size),
      setResizable: (value) => (resizable = value),
      setBounds: (next) =>
        (bounds = { ...next, width: Math.max(next.width, min[0]), height: Math.max(next.height, min[1]) }),
    }
    applyStudioBounds(win, studio, studio, platform)
    const shell = createCapsuleShellController({
      layoutManager: createCapsuleLayoutManager({ screen, platform }),
      getWindow: () => win,
      getControlDisplay: () => display,
      platform,
    })
    shell.expandToPanel({ reason: 'enter-desktop' })
    assert.equal(bounds.width, 448)
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= workArea.width)
    assert.equal(resizable, false)

    applyStudioBounds(win, studio, studio, platform)
    assert.deepEqual(bounds, studio)
    assert.equal(resizable, true)
  }
})

test('capsule native X11 move persists once after releasing a real drag and ignores app geometry writes', async () => {
  const win = new EventEmitter()
  let bounds = { x: 50, y: 60, width: 312, height: 70 }
  let pressed = false
  const persisted = []
  const move = (pos) => {
    bounds = { ...bounds, ...pos }
    win.emit('move')
  }
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.getBounds = () => ({ ...bounds })
  win.setBounds = (next) => move(next)
  win.setPosition = (x, y) => move({ x, y })
  const watch = watchCapsuleDrag(win, {
    x11: true,
    isActive: () => true,
    primaryDown: () => pressed,
    onDragEnd: (next) => persisted.push(next),
    settleMs: 10,
  })
  try {
    // Native/app/WM movement without an observed button must not persist.
    move({ x: 90, y: 100 })
    await wait(35)
    assert.deepEqual(persisted, [])

    pressed = true
    move({ x: 200, y: 220 })
    await wait(35)
    assert.deepEqual(persisted, []) // do not snap while holding a paused drag
    move({ x: 240, y: 250 })
    pressed = false
    await wait(35)
    assert.deepEqual(persisted, [{ x: 240, y: 250, width: 312, height: 70 }])

    // Both geometry paths may move during a user click. Neither is a drag.
    pressed = true
    applyPanelBounds(win, { x: 300, y: 300, width: 312, height: 70 }, { platform: 'linux' })
    setPanelPosition(win, 340, 340)
    // WM adjustment / asynchronous configure notification.
    move({ x: 342, y: 341 })
    pressed = false
    await wait(35)
    // App-generated move with no button down, even after settling, remains ignored.
    move({ x: 345, y: 345 })
    await wait(35)
    assert.equal(persisted.length, 1)

    // The WM may deliver an app-requested reposition after a click begins.
    // The programmatic guard must cover that acknowledgement even if the
    // primary button was not down when the app asked for the move.
    applyPanelBounds(win, { x: 350, y: 355, width: 312, height: 70 }, { platform: 'linux' })
    pressed = true
    move({ x: 352, y: 357 })
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 1)

    // If the native probe cannot establish the button state, fail closed.
    pressed = null
    move({ x: 370, y: 370 })
    await wait(35)
    assert.equal(persisted.length, 1)

    // A new drag after programmatic adjustment still persists normally.
    pressed = true
    move({ x: 400, y: 410 })
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 2)
    assert.equal(persisted[1].x, 400)
  } finally {
    watch.dispose()
  }
})

test('capsule waits for a delayed WM-adjusted acknowledgement before accepting another drag', async () => {
  const win = new EventEmitter()
  let bounds = { x: 10, y: 20, width: 312, height: 70 }
  let pressed = false
  let active = true
  let buttonReads = 0
  const persisted = []
  const move = (x, y) => {
    bounds = { ...bounds, x, y }
    win.emit('move')
  }
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.getBounds = () => ({ ...bounds })
  // WM acknowledgement is delivered independently, not during setPosition.
  win.setPosition = () => {}
  const watch = watchCapsuleDrag(win, {
    x11: true, isActive: () => active,
    primaryDown: () => { buttonReads++; return pressed },
    onDragEnd: (next) => persisted.push(next), settleMs: 10, ackMs: 120,
  })
  try {
    setPanelPosition(win, 100, 100)
    win.emit('move') // duplicate notification at the old position
    await wait(35) // longer than the settle interval, shorter than acknowledgement deadline
    const readsWhileAwaiting = buttonReads
    pressed = true
    move(102, 103) // adjusted configure acknowledgement during an unrelated click
    pressed = false
    await wait(35)
    assert.deepEqual(persisted, [])
    assert.equal(readsWhileAwaiting, 0) // no polling while awaiting a changed position
    assert.equal(buttonReads, 0) // no polling while acknowledging a programmatic move

    pressed = true
    move(160, 170)
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 1)
    assert.equal(persisted[0].x, 160)

    // A refused/no-op WM reposition must not swallow later real drags forever.
    setPanelPosition(win, 200, 210)
    const before = buttonReads
    await wait(160)
    assert.equal(buttonReads, before)
    pressed = true
    move(240, 250)
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 2)
    assert.equal(persisted[1].x, 240)

    // The rejected coordinates must not stay reserved after the timeout.
    pressed = true
    move(200, 210)
    pressed = false
    await wait(35)
    assert.deepEqual(persisted.map(({ x }) => x), [160, 240, 200])

    // Wake applies a layout before switching from tray to capsule mode.
    active = false
    setPanelPosition(win, 300, 310)
    win.emit('move') // duplicate at old position while still inactive
    active = true
    await wait(35)
    pressed = true
    move(302, 313)
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 3)

    // A dimension-only resize has no position acknowledgement. A real drag
    // immediately afterwards must not be swallowed by the move guard.
    win.setBounds = (next) => { bounds = next }
    applyPanelBounds(win, { ...bounds, height: 100 }, { platform: 'linux' })
    pressed = true
    move(360, 370)
    pressed = false
    await wait(35)
    assert.deepEqual(persisted.map(({ x }) => x), [160, 240, 200, 360])
  } finally {
    watch.dispose()
  }
})

test('a capsule dimension-only resize does not probe an unrelated held mouse button', async () => {
  const win = new EventEmitter()
  let bounds = { x: 10, y: 20, width: 312, height: 70 }
  let reads = 0
  win.getBounds = () => ({ ...bounds })
  win.isVisible = () => true
  win.isDestroyed = () => false
  win.setBounds = (next) => { bounds = next } // native resize, no position-changing move event
  const watch = watchCapsuleDrag(win, {
    x11: true, isActive: () => true, primaryDown: () => { reads++; return true },
    onDragEnd: () => assert.fail('resize is not a drag'), settleMs: 10, ackMs: 60,
  })
  try {
    applyPanelBounds(win, { ...bounds, height: 100 }, { platform: 'linux' })
    await wait(90)
    assert.equal(reads, 0)
  } finally {
    watch.dispose()
  }
})

test('capsule drag observer discards a pending drag on mode change, hide and close', async () => {
  const win = new EventEmitter()
  let x = 10
  let pressed = true
  let active = true
  const persisted = []
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.getBounds = () => ({ x, y: 20, width: 312, height: 70 })
  const watch = watchCapsuleDrag(win, {
    x11: true, isActive: () => active, primaryDown: () => pressed,
    onDragEnd: (next) => persisted.push(next), settleMs: 10,
  })
  try {
    for (const invalidate of [
      () => { active = false; watch.cancel(); active = true },
      () => win.emit('hide'),
      () => win.emit('minimize'),
      () => win.emit('closed'),
    ]) {
      x += 10
      pressed = true
      win.emit('move')
      invalidate()
      pressed = false
      await wait(35)
      assert.deepEqual(persisted, [])
    }
  } finally {
    watch.dispose()
  }
})

test('capsule drag observer retains moved event behavior on non-X11 paths', async () => {
  const win = new EventEmitter()
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.getBounds = () => ({ x: 100, y: 120, width: 312, height: 70 })
  let persists = 0
  const watch = watchCapsuleDrag(win, { isActive: () => true, onDragEnd: () => persists++, settleMs: 10 })
  try {
    win.emit('move')
    await wait(30)
    assert.equal(persists, 0)
    win.emit('moved')
    await wait(30)
    assert.equal(persists, 1)
  } finally {
    watch.dispose()
  }
})

test('macOS darwin capsule drag observer suppresses AppKit height-resize and programmatic move loops while persisting real primary-button drags', async () => {
  const win = new EventEmitter()
  let bounds = { x: 450, y: 41, width: 540, height: 64 }
  let pressed = false
  const persisted = []
  win.isDestroyed = () => false
  win.isVisible = () => true
  win.getBounds = () => ({ ...bounds })
  win.setMinimumSize = () => {
    // Simulate AppKit Cocoa synchronous NSWindowDidMoveNotification during min/max/frame lock
    win.emit('move')
  }
  win.setMaximumSize = () => {
    win.emit('move')
  }
  win.setBounds = (next) => {
    bounds = { ...bounds, ...next }
    win.emit('move')
  }
  const watch = watchCapsuleDrag(win, {
    darwin: true,
    isActive: () => true,
    primaryDown: () => pressed,
    onDragEnd: (next) => persisted.push(next),
    settleMs: 10,
  })
  try {
    // 1. Opening/closing popovers (height resize 64 -> 260 -> 64), even while mouse is clicked!
    pressed = true
    applyPanelBounds(win, { x: 450, y: 41, width: 540, height: 260 }, { platform: 'darwin' })
    applyPanelBounds(win, { x: 450, y: 41, width: 540, height: 64 }, { platform: 'darwin' })
    pressed = false
    await wait(35)
    assert.deepEqual(persisted, [])

    // 2. Programmatic moveToDisplay / dodgeForTarget must NEVER fire onDragEnd
    applyPanelBounds(win, { x: 1890, y: 41, width: 540, height: 64 }, { platform: 'darwin' })
    await wait(35)
    assert.deepEqual(persisted, [])

    // 3. Spurious AppKit move without physical primary button down is ignored
    bounds = { ...bounds, y: 42 }
    win.emit('move')
    await wait(35)
    assert.deepEqual(persisted, [])

    // 4. Genuine user physical drag persists once upon button release
    pressed = true
    bounds = { ...bounds, x: 620, y: 180 }
    win.emit('move')
    await wait(25)
    assert.deepEqual(persisted, [])
    pressed = false
    await wait(35)
    assert.equal(persisted.length, 1)
    assert.deepEqual(persisted[0], { x: 620, y: 180, width: 540, height: 64 })
  } finally {
    watch.dispose()
  }
})
