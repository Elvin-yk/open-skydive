import { controlHandlers } from './helpers/control-handlers.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '../src/session.mjs'
import { Control } from '../desktop/control.mjs'
import { createYieldController } from '../src/yield-policy.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

function makeSessionHarness(overrides = {}, cfg = {}) {
  const states = []
  const performed = []
  const host = {
    focusToken: () => 101,
    focusName: () => 'Notes',
    plan: async () => [{ name: 'done', text: 'ok' }],
    perform: async (a) => {
      performed.push(a)
    },
    ...overrides,
  }
  const session = new Session(host, (s) => states.push(structuredClone(s)), {
    countdownMs: 50,
    revisionWaitMs: 200,
  })
  session.config = { ...session.config, desktop: true, mode: 'vision', askPolicy: 'always', quick: false, ...cfg }
  return { session, states, performed, host }
}

test('stale yield timer cannot resume after stop, revision, or unknown in-flight input', async () => {
  const { session, performed } = makeSessionHarness(
    {
      async plan(task) {
        await task.observeAfterInput(async () => 'frame-' + task.rounds, String)
        return [{ name: 'click', x: 500, y: 500 }]
      },
    },
    { autoResumeOnYield: true },
  )

  const events = []
  let reobserveCalls = 0
  let resumeCalls = 0
  const yc = createYieldController({
    setTimer: () => 1,
    clearTimer: () => {},
    getSnapshot: () => ({
      taskId: session.task?.activity ?? null,
      taskVersion: session.task?.revisions?.length ?? 0,
      phase: session.state.phase,
      controller: session.controller,
      revoked: false,
      awaitingApproval: Boolean(session.approval || session.state.phase === 'review' || session.task?.pausedDuring === 'review'),
      inputOutcomeUnknown: Boolean(session.task?.inputInFlight || session.task?.interruptedInput),
    }),
    onEvent: (ev) => events.push(ev),
    requestReobserve: async () => {
      reobserveCalls++
      return { fresh: true, observedAt: Date.now(), effectStatus: 'ready' }
    },
    onResume: () => {
      resumeCalls++
      void session.resume()
    },
  })

  const run = session.submit('Click center')
  for (let i = 0; i < 40 && session.state.phase !== 'review'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.equal(session.state.phase, 'review')

  const originController = session.controller
  const taskId = session.task.activity
  assert.equal(session.takeOver(), true)
  yc.beginYield({
    taskId,
    taskVersion: 0,
    controller: originController,
    reason: 'target-app-input',
    autoResume: true,
    autoResumeEligible: true,
  })
  assert.equal(events.at(-1)?.status, 'manual-required')
  assert.equal(reobserveCalls, 0)
  assert.equal(resumeCalls, 0)
  assert.equal(performed.length, 0)

  yc.noteHardStop('escape')
  session.stop()
  await run
  yc.dispose()
  assert.equal(performed.length, 0)
})

test('Session publishes runningTaskTitle, live progress snapshot, and keeps templates out of memory', async () => {
  const { session, states } = makeSessionHarness(
    {
      async plan(task) {
        await task.observeAfterInput(async () => 'f-' + task.rounds, String)
        if (task.rounds === 1) return [{ name: 'click', x: 300, y: 300 }]
        return [{ name: 'done', text: 'Done!' }]
      },
    },
    { reviseGoal: true },
  )

  const run = session.submit('SENSITIVE_BODY_TEXT', {
    displayGoal: '翻译一下',
    historyLabel: '翻译一下',
  })
  for (let i = 0; i < 40 && session.state.phase !== 'review'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.equal(session.state.phase, 'review')
  assert.ok(session.state.progress, 'live progress snapshot attached on review')

  session.takeOver('Paused by user')
  assert.equal(session.state.phase, 'paused')
  assert.equal(session.state.runningTaskTitle, '翻译一下')
  assert.ok(session.state.progress, 'live progress snapshot attached on pause')

  const resumed = session.resume()
  for (let i = 0; i < 40 && session.state.phase !== 'review'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  if (session.state.phase === 'review') session.review(session.state.id, true)
  await Promise.all([run, resumed])

  assert.equal(session.state.phase, 'done')
  assert.equal(session.memory.length, 1)
  assert.equal(session.memory[0].goal, '翻译一下')
  assert.ok(!JSON.stringify(session.memory).includes('SENSITIVE_BODY_TEXT'))
  assert.ok(!states.some((s) => String(s.text || '').includes('SENSITIVE_BODY_TEXT')))
  assert.ok(states.some((s) => s.phase === 'thinking' && s.text === '正在观察与规划…'))
})

test('fast known-app action requires manual approval and never runs on denial', async () => {
  let opened = 0
  const { session } = makeSessionHarness(
    {
      knownApps: () => ({
        platform: 'darwin',
        apps: [{ name: 'Calculator', path: '/System/Applications/Calculator.app', appId: 'com.apple.calculator', platform: 'darwin' }],
      }),
      runKnownApp: async (cmd, { approve, signal }) => {
        await approve({ name: 'app', review: `Open ${cmd.app.name}` }, signal)
        opened++
        return { message: `已打开 ${cmd.app.name}` }
      },
    },
    { quick: true },
  )

  const deniedRun = session.submit('打开计算器')
  for (let i = 0; i < 40 && session.state.phase !== 'review'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.equal(session.state.phase, 'review')
  assert.equal(session.state.countdownMs, 0)
  session.review(session.state.id, false)
  await deniedRun
  assert.equal(opened, 0)
  assert.equal(session.state.phase, 'idle')

  const approvedRun = session.submit('打开计算器')
  for (let i = 0; i < 40 && session.state.phase !== 'review'; i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  assert.equal(session.state.phase, 'review')
  session.review(session.state.id, true)
  await approvedRun
  assert.equal(opened, 1)
  assert.equal(session.state.phase, 'done')
})

test('dispatched input timeout marks uncertain and pauses without blind replay', async () => {
  let calls = 0
  const { session } = makeSessionHarness(
    {
      async plan(task) {
        await task.observeAfterInput(async () => 'f-' + task.rounds, String)
        return [{ name: 'click', x: 500, y: 500 }]
      },
      async perform() {
        calls++
        const err = Error('Driver receipt timeout')
        err.code = 'ETIMEDOUT'
        err.dispatched = true
        throw err
      },
    },
    { askPolicy: 'smart', fastClicks: true },
  )

  const run = session.submit('Click submit')
  for (let i = 0; i < 40 && !['review', 'paused', 'error', 'done'].includes(session.state.phase); i++) {
    await new Promise((r) => setTimeout(r, 5))
  }
  if (session.state.phase === 'review') session.review(session.state.id, true)
  await run
  assert.equal(calls, 1)
  assert.equal(session.state.phase, 'paused')
})

test('Control forwards enriched user event, tracks wheelSeq, and honors panel dodge', async () => {
  let sample = { x: 100, y: 100, esc: false, typing: false, buttons: 0, wheelSeq: 0 }
  const userEvents = []
  let dodgeCalls = 0

  const display = { id: 1, bounds: { x: 0, y: 0, width: 1000, height: 800 }, workArea: { x: 0, y: 0, width: 1000, height: 800 }, scaleFactor: 1 }
  const platform = {
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayNearestPoint: () => display,
      getDisplayMatching: () => display,
    },
    powerMonitor: { getSystemIdleState: () => 'active' },
  }
  const panel = {
    isFocused: () => true,
    isDestroyed: () => false,
    getBounds: () => ({ x: 10, y: 10, width: 200, height: 80 }),
    setPosition: () => {},
    blur: () => {},
  }
  const driver = {
    display,
    sample: () => ({ ...sample }),
    foreground: () => 777,
    windowBounds: () => ({ x: 0, y: 0, width: 1000, height: 800 }),
    focusName: () => 'Editor',
    activate: () => {},
    move: (p) => {
      sample = { ...sample, x: p.x, y: p.y }
    },
    button: () => {},
    wheel: () => {},
    key: () => {},
    type: async () => {},
    close: () => {},
  }

  const ctrl = new Control(
    platform,
    panel,
    {
      overlay: () => {},
      escape: () => {},
      fault: () => {},
      user: (ev) => userEvents.push(ev),
      dodgePanel: () => {
        dodgeCalls++
        return true
      },
    },
    () => driver,
    'darwin',
  )

  try {
    sample = { ...sample, wheelSeq: 1 }
    ctrl.observe()
    assert.equal(ctrl.wheelSeq, 1)

    sample = { ...sample, x: 500, y: 400, buttons: 1 }
    ctrl.observe()
    assert.ok(userEvents.length >= 1)
    assert.equal(userEvents.at(-1).click, true)
    assert.equal(userEvents.at(-1).targetApp, 777)
    assert.deepEqual(userEvents.at(-1).pos, { x: 500, y: 400 })
    sample = { ...sample, buttons: 0 }
    ctrl.observe()

    await ctrl.dodgePanelFor({ name: 'click', x: 50, y: 50 }, new AbortController().signal)
    assert.equal(dodgeCalls, 1)
  } finally {
    ctrl.close()
  }
})

test('desktop/preload.cjs exposes window.sky with unsubscribable listen()', () => {
  const require = createRequire(import.meta.url)
  const listeners = new Map()
  let exposed = null
  const mockElectron = {
    contextBridge: {
      exposeInMainWorld(name, api) {
        exposed = { name, api }
      },
    },
    ipcRenderer: {
      invoke: (ch, op, val) => ({ ch, op, val }),
      send: (ch, ...args) => ({ ch, args }),
      on(ch, fn) {
        if (!listeners.has(ch)) listeners.set(ch, new Set())
        listeners.get(ch).add(fn)
      },
      removeListener(ch, fn) {
        listeners.get(ch)?.delete(fn)
      },
    },
  }

  const Module = require('node:module')
  const origLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mockElectron
    return origLoad.call(this, request, parent, isMain)
  }
  try {
    const preloadPath = join(root, 'desktop', 'preload.cjs')
    delete require.cache[preloadPath]
    require(preloadPath)
  } finally {
    Module._load = origLoad
  }

  assert.equal(exposed.name, 'sky')
  const received = []
  const unsub = exposed.api.listen((op, data) => received.push([op, data]))
  assert.equal(typeof unsub, 'function')
  for (const fn of listeners.get('event')) fn({}, 'yieldState', { status: 'countdown' })
  assert.deepEqual(received, [['yieldState', { status: 'countdown' }]])
  unsub()
  assert.equal(listeners.get('event').size, 0)
})

test('desktop/main.mjs wires core Spotlight, workflow, voice, shortcut, and update IPC handlers', () => {
  const mainSrc = readFileSync(join(root, 'desktop', 'main.mjs'), 'utf8')
  const requiredCases = [
    'yieldCancel',
    'yieldState',
    'capsuleMode',
    'capsuleLayout',
    'capsuleStatus',
    'micState',
    'nativeOpsCapabilities',
    'nativeOps',
    'checkUpdate',
    'cancelUpdate',
    'importOfflineUpdate',
    'acknowledgeUpgrade',
    'listUpdateSources',
    'setUpdateSource',
    'cancelVoiceInstall',
    'openPractice',
    'setHotkey',
    'workflowList',
    'workflowLastDraft',
    'workflowSave',
    'workflowDelete',
    'workflowRun',
  ]
  const handlers = controlHandlers()
  assert.equal(Object.getPrototypeOf(handlers), null)
  for (const op of requiredCases) {
    assert.equal(typeof handlers[op], 'function', 'missing IPC handler ' + op)
  }
  for (const mod of [
    '../src/yield-policy.mjs',
    './follow-up-router.mjs',
    './capsule-layout.mjs',
    './voice-readiness.mjs',
    './known-apps.mjs',
    './instant-warmup.mjs',
    './file-drop.mjs',
    './native-menu.mjs',
    './native-file-ops.mjs',
  ]) {
    assert.ok(mainSrc.includes(`'${mod}'`), `missing runtime module import '${mod}' in desktop/main.mjs`)
  }
})
