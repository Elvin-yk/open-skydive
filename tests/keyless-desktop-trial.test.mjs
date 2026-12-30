import test from 'node:test'
import assert from 'node:assert/strict'
import { Control, applyControlCapabilitiesToSettings, createDryRunDriver } from '../desktop/control.mjs'
import { executionSettings } from '../desktop/native-route.mjs'
import { trackScroll } from '../desktop/undo.mjs'
import { visualEvidence } from '../desktop/capture.mjs'
import { loadConfig } from '../desktop/config.mjs'
import { Session, defaults } from '../src/session.mjs'
import { evaluateApproval } from '../src/safety-floor.mjs'

function makeHarness(t, { dryRun = true, driver: driverOverrides = {}, callbacks = {}, panel: panelOverrides = {}, powerMonitor } = {}) {
  const display = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 }, workArea: { x: 0, y: 0, width: 1200, height: 800 } }
  const state = {
    sample: { x: 300, y: 300, esc: false, typing: false, buttons: 0 },
    foreground: 42,
    windowBounds: { x: 100, y: 100, width: 800, height: 600 },
    panelBounds: { x: 700, y: 14, width: 480, height: 140 },
    panelFocused: false,
    driverCalls: [],
    overlayEvents: [],
    clipboardWrites: [],
    openAddressCalls: [],
    displayLost: [],
    closed: 0,
  }
  const driver = {
    sample: () => ({ ...state.sample }),
    foreground: () => state.foreground,
    focusName: (id) => (id === 42 ? 'Notes' : ''),
    windowBounds: (id) => (id === 42 ? state.windowBounds : null),
    trialWindowAt: (_point, id) => id,
    activate: (id) => state.driverCalls.push(['activate', id]),
    move: (pos, dragging) => {
      state.sample = { ...state.sample, x: pos.x, y: pos.y }
      state.driverCalls.push(['move', pos.x, pos.y, Boolean(dragging)])
    },
    button: (which, down, pos, count) => state.driverCalls.push(['button', which, down, pos?.x, pos?.y, count]),
    wheel: (dy, dx = 0) => state.driverCalls.push(['wheel', dy, dx]),
    key: (name) => state.driverCalls.push(['key', name]),
    type: async (text) => state.driverCalls.push(['type', text]),
    close: () => {
      state.closed++
    },
    ...driverOverrides,
  }
  const panel = {
    getBounds: () => state.panelBounds,
    isFocused: () => state.panelFocused,
    isDestroyed: () => false,
    blur: () => {
      state.panelFocused = false
    },
    setPosition: (x, y) => {
      state.panelBounds = { ...state.panelBounds, x, y }
    },
    ...panelOverrides,
  }
  const clipboard = {
    writeText: (value) => state.clipboardWrites.push(['writeText', value]),
    write: (value) => state.clipboardWrites.push(['write', value]),
  }
  const control = new Control(
    {
      screen: {
        getPrimaryDisplay: () => display,
        getAllDisplays: () => [display],
        getCursorScreenPoint: () => ({ x: state.sample.x, y: state.sample.y }),
      },
      powerMonitor,
      clipboard,
    },
    panel,
    {
      dryRun,
      overlay: (action) => state.overlayEvents.push(action),
      escape: () => {},
      user: () => {},
      fault: () => {},
      displayLost: (msg) => state.displayLost.push(msg),
      ...callbacks,
    },
    () => driver,
    'darwin',
  )
  t.after(() => control.close())
  return { state, control, driver, display, clipboard }
}

test('executionSettings enforces dryRun boolean and disables autonomous/real-input flags', () => {
  const cfg = loadConfig('__missing__.env', {})
  const dry = executionSettings(
    {
      desktop: true,
      mode: 'local',
      dryRun: true,
      moveTakeover: true,
      askPolicy: 'turbo',
      fastClicks: true,
      taskReview: true,
      countdown: true,
    },
    cfg,
    true,
    true,
    { platform: 'darwin', env: {} },
  )
  assert.equal(dry.dryRun, true)
  assert.equal(dry.guide, false)
  assert.equal(dry.desktop, true)
  assert.equal(dry.mode, 'local')
  assert.equal(dry.moveTakeover, false)
  assert.equal(dry.fastDecision, false)
  assert.equal(dry.autoOrdinary, false)
  assert.equal(dry.turbo, false)
  assert.equal(dry.turboAutoSend, false)
  assert.equal(dry.continuous, false)
  assert.equal(dry.prelocate, false)
  assert.equal(dry.fastClicks, false)
  assert.equal(dry.taskReview, false)
  assert.equal(dry.countdown, false)

  const normal = executionSettings({ desktop: true, mode: 'local' }, cfg)
  assert.equal(normal.dryRun, false)

  const applied = applyControlCapabilitiesToSettings(normal, { mode: 'dry-run' })
  assert.equal(applied.dryRun, true)
  assert.equal(applied.guide, false)
  assert.equal(applied.turbo, false)
})

test('Control with dryRun: true opens dry-run driver without requiring macOS Accessibility permission', (t) => {
  let accessibilityChecked = 0
  const display = { id: 1, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1200, height: 800 } }
  const overlays = []
  const control = new Control(
    {
      screen: {
        getPrimaryDisplay: () => display,
        getAllDisplays: () => [display],
        getCursorScreenPoint: () => ({ x: 400, y: 400 }),
      },
      systemPreferences: {
        isTrustedAccessibilityClient() {
          accessibilityChecked++
          return false
        },
      },
      powerMonitor: { getSystemIdleState: () => 'active' },
    },
    { getBounds: () => ({ x: 700, y: 10, width: 480, height: 120 }), isFocused: () => false, isDestroyed: () => false },
    {
      dryRun: true,
      overlay: (a) => overlays.push(a),
      escape: () => {},
      user: () => {},
      fault: () => {},
    },
    undefined,
    'darwin',
  )
  t.after(() => control.close())
  assert.equal(accessibilityChecked, 0)
  assert.equal(control.capabilities.mode, 'dry-run')
  assert.equal(control.capabilities.pointerInject, false)
  assert.equal(control.capabilities.keyboardInject, false)
  assert.equal(control.capabilities.windowActivation, false)
  assert.throws(() => control.driver.wheel(200), /预演模式下禁止真实系统输入/)
  assert.throws(() => control.driver.key('enter'), /预演模式下禁止真实系统输入/)
})

test('dryRun: true produces zero driver input, zero clipboard writes, zero openAddress and renders overlay + virtual pointer for all action types', async (t) => {
  const { state, control } = makeHarness(t, { dryRun: true })
  const phases = []
  const session = new Session(
    {
      focusToken: () => state.foreground,
      focusName: () => 'Notes',
      openAddress: async (target) => {
        state.openAddressCalls.push(target)
      },
      previewAnnotation: (a) => state.overlayEvents.push(a),
      perform: (a, cfg, signal, assertFocus, beforePress, verifyAx) =>
        control.perform(a, cfg, signal, assertFocus, beforePress, verifyAx),
      cancel: () => state.overlayEvents.push({ name: 'clearPreview' }),
    },
    (next) => phases.push(next),
  )
  session.config = { ...defaults, desktop: true, mode: 'local', dryRun: true, quick: true }

  const commands = [
    'scroll down a little',
    'scroll up a little',
    'click 450,520',
    'double click 300,400',
    'right click 250,350',
    'drag 200,300 to 600,500',
    'type Hello dry run',
    'press enter',
    'open https://example.com',
    'mark 500,500 Target note',
    'clear marks',
  ]

  for (const cmd of commands) {
    await session.submit(cmd)
    assert.equal(session.state.phase, 'done', `expected done for "${cmd}", got ${session.state.phase}: ${session.state.text}`)
    assert.equal(session.state.dryRun, true, `expected dryRun=true for "${cmd}"`)
    assert.equal(session.state.executed, false, `expected executed=false for "${cmd}"`)
  }

  assert.deepEqual(state.driverCalls, [], 'dryRun must never invoke any native driver input')
  assert.deepEqual(state.clipboardWrites, [], 'dryRun must never write to clipboard')
  assert.deepEqual(state.openAddressCalls, [], 'dryRun must never open external URLs or apps')

  // Verify overlay annotations and blue virtual pointer events were emitted.
  assert(state.overlayEvents.some((e) => e.name === 'pointer' && e.state === 'aim'))
  assert(state.overlayEvents.some((e) => e.name === 'pointer' && e.state === 'click'))
  assert(state.overlayEvents.some((e) => e.name === 'arrow' && e.preview === true))
  assert(state.overlayEvents.some((e) => e.name === 'mark' && e.preview === true && String(e.label).includes('预演')))
  assert(state.overlayEvents.some((e) => e.name === 'clear'))

  // Approval evaluator never blocks dry-run previews with a confirmation prompt.
  const decision = evaluateApproval({ name: 'click', x: 500, y: 500 }, { desktop: true, dryRun: true, askPolicy: 'always' })
  assert.equal(decision.requiresReview, false)
})

test('dryRun respects AbortSignal cancellation and produces zero late actions after stop', async (t) => {
  const { state, control } = makeHarness(t, { dryRun: true })
  const session = new Session(
    {
      perform: (a, cfg, signal) => control.perform(a, cfg, signal),
      cancel: () => state.overlayEvents.push({ name: 'clearPreview' }),
    },
    () => {},
  )
  session.config = { ...defaults, desktop: true, mode: 'local', dryRun: true }

  const pending = session.submit('wait 1500; scroll down a little')
  await new Promise((r) => setTimeout(r, 30))
  const eventsBeforeStop = state.overlayEvents.length
  session.stop()
  await pending
  await new Promise((r) => setTimeout(r, 60))

  assert.equal(session.state.phase, 'idle')
  assert.deepEqual(state.driverCalls, [])
  // Only the cancel clearPreview may be emitted; never the scroll arrow after stop.
  const afterStop = state.overlayEvents.slice(eventsBeforeStop)
  assert.equal(afterStop.some((e) => e.name === 'arrow'), false)
})

function patternedFrame(offset) {
  const pixels = Buffer.alloc(160 * 100 * 4, 255)
  for (let i = 0; i < 160 * 100; i++) {
    if ((i + Math.floor(i / 160) + offset) % 4 < 2) pixels.fill(0, i * 4, i * 4 + 3)
  }
  return visualEvidence({ createFromDataURL: () => ({
    isEmpty: () => false, getSize: () => ({ width: 160, height: 100 }), toBitmap: () => pixels,
  }) }, 'data')
}

for (const reason of ['stable', 'edited', 'replaced', 'manual', 'duringCapture', 'duringReview', 'unchanged']) {
  test('normal scroll undo binds the actual wheel point and rechecks after approval · ' + reason, async (t) => {
    const { session, state, control, wheels } = realTrial(t)
    const a = { name: 'scroll', dy: 220 }
    const signal = new AbortController().signal
    let current = 0, wheelCount = 0
    control.driver.physicalWheels = () => wheelCount
    const inverse = await trackScroll(control, a, signal, async () => patternedFrame(current), async observe => {
      await control.perform(a, session.config, signal, observe)
      if (reason !== 'unchanged') current++
      if (reason === 'duringCapture') wheelCount++
    })
    if (reason === 'unchanged' || reason === 'duringCapture') return assert.equal(inverse, undefined)
    assert.match(inverse.label, /Notes #42/)
    if (reason === 'replaced') control.driver.trialWindowAt = () => 88
    if (reason === 'manual' || reason === 'replaced') {
      assert.throws(() => inverse.run(session, () => reason !== 'manual'))
    } else {
      const run = inverse.run(session, () => true)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(session.state.phase, 'review', session.state.text)
      if (reason === 'edited') current++
      if (reason === 'duringReview') wheelCount++
      session.review(session.state.id, true)
      await run
    }
    assert.deepEqual(wheels(), reason === 'stable' ? [['wheel', 220, 0], ['wheel', -220, 0]] : [['wheel', 220, 0]])
    assert.ok(!state.driverCalls.some(([kind]) => kind === 'key'))
  })
}

function realTrial(t) {
  const { state, control } = makeHarness(t, { dryRun: false })
  const session = new Session(
    {
      focusToken: () => state.foreground,
      focusName: () => 'Notes',
      async perform(a, cfg, signal, ...checks) {
        await control.dodgePanelFor(a, signal)
        return control.perform(a, cfg, signal, ...checks)
      },
      cancel: () => control.release(),
    },
    () => {},
  )
  session.config = { ...defaults, desktop: true, mode: 'local', askPolicy: 'always', speed: 'fast' }
  const wheels = () => state.driverCalls.filter(([kind]) => kind === 'wheel')
  return { session, state, control, wheels }
}

test('createDryRunDriver refuses every mutating call in dry-run mode', () => {
  const dryDriver = createDryRunDriver({}, { bounds: { x: 0, y: 0, width: 800, height: 600 } })
  assert.equal(dryDriver.capabilities.mode, 'dry-run')
  for (const fn of ['activate', 'move', 'button', 'wheel', 'key', 'type']) {
    assert.throws(() => dryDriver[fn](), /预演模式下禁止真实系统输入/)
  }
  dryDriver.close()
})
