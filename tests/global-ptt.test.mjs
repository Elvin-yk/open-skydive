import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  SHORTCUT_SLOTS,
  VISIBLE_SHORTCUT_SLOTS,
  acceleratorFromKeyEvent,
  acceleratorToPhysicalKeys,
  defaultShortcuts,
  formatAccelerator,
  normalizeAccelerator,
  normalizeShortcutConfig,
  resolveAccelerator,
  validateShortcut,
  validateShortcutMap,
} from '../src/shortcuts.mjs'
import {
  DEFAULT_POLL_INTERVAL_MS,
  MAX_GLOBAL_PTT_HOLD_MS,
  createGlobalPttController,
  createShortcutManager,
  detectGlobalPttCapability,
  loadShortcutPreferences,
  saveShortcutPreferences,
} from '../desktop/global-ptt.mjs'
import { createMacKeyStateReader } from '../desktop/macos.mjs'
import { createWindowsKeyStateReader } from '../desktop/windows.mjs'
import {
  FULL_PANEL_WIDTH,
  SPOTLIGHT_COMPACT_WIDTH,
  createCapsuleLayoutManager,
  createCapsuleShellController,
} from '../desktop/capsule-layout.mjs'
import { createX11KeyStateReader } from '../desktop/x11.mjs'
import { PttSession } from '../desktop/ptt.mjs'
import { shortcutCandidates } from '../desktop/window-policy.mjs'
import { AudioCoordinator } from '../desktop/duplex.mjs'

function makeVirtualClock() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    now: () => now,
    setTimer(fn, ms) {
      const id = nextId++
      timers.set(id, { id, fn, at: now + Math.max(0, Number(ms) || 0) })
      return id
    },
    clearTimer(id) {
      timers.delete(id)
    },
    pendingCount: () => timers.size,
    async advance(ms) {
      const target = now + ms
      while (true) {
        let next = null
        for (const item of timers.values()) {
          if (item.at <= target && (!next || item.at < next.at || (item.at === next.at && item.id < next.id))) {
            next = item
          }
        }
        if (!next) break
        timers.delete(next.id)
        now = next.at
        next.fn()
        await Promise.resolve()
        await Promise.resolve()
      }
      now = target
    },
  }
}

test('shortcut validation blocks bare keys, Shift-only typing keys, system/clipboard chords, and internal conflicts', () => {
  const bareForbidden = ['A', 'z', '0', '9', 'Enter', 'Return', 'Backspace', 'Tab', 'Space', 'Escape', 'Esc']
  for (const key of bareForbidden) {
    const res = validateShortcut(key, { platform: 'darwin', slot: 'globalPtt' })
    assert.equal(res.ok, false, `Expected bare key ${key} to be rejected`)
    assert.equal(res.reason, 'bare-key')
  }

  for (const shiftOnly of ['Shift+A', 'Shift+Space', 'Shift+Enter', 'Shift+Backspace', 'Shift+1']) {
    const res = validateShortcut(shiftOnly, { platform: 'darwin', slot: 'globalPtt' })
    assert.equal(res.ok, false, `Expected Shift-only ${shiftOnly} to be rejected`)
    assert.equal(res.reason, 'shift-only')
  }

  const systemReserved = [
    'CommandOrControl+C',
    'CommandOrControl+V',
    'CommandOrControl+X',
    'CommandOrControl+Z',
    'CommandOrControl+A',
    'CommandOrControl+Q',
    'CommandOrControl+W',
    'Command+C',
    'Control+C',
    'Control+V',
    'Control+X',
    'Control+Z',
    'Control+A',
    'Control+Q',
    'Control+W',
    'CommandOrControl+Shift+Z',
    'Alt+F4',
    'Alt+Tab',
    'Command+Space',
    'Control+Shift+Escape',
  ]
  for (const combo of systemReserved) {
    const res = validateShortcut(combo, { platform: 'darwin', slot: 'globalPtt' })
    assert.equal(res.ok, false, `Expected system shortcut ${combo} to be rejected`)
    assert.equal(res.reason, 'system-reserved')
  }

  // Modified Escape chords are reserved across all platforms because native readers use Esc as fail-closed cancel.
  for (const plat of ['darwin', 'win32', 'linux']) {
    const bareEsc = validateShortcut('Escape', { platform: plat, slot: 'globalPtt' })
    assert.equal(bareEsc.ok, false)
    assert.equal(bareEsc.reason, 'bare-key')
    for (const escChord of ['Alt+Escape', 'Shift+Escape', 'Control+Escape', 'Command+Escape', 'Alt+Shift+Escape', 'CommandOrControl+Shift+Escape']) {
      const res = validateShortcut(escChord, { platform: plat, slot: 'globalPtt' })
      assert.equal(res.ok, false, `Expected modified Escape ${escChord} on ${plat} to be rejected`)
      assert.equal(res.reason, 'system-reserved')
    }
  }

  // Windows additionally reserves Control+Space (IME) and Alt+Space (system menu).
  assert.equal(validateShortcut('Control+Space', { platform: 'win32', slot: 'globalPtt' }).ok, false)
  assert.equal(validateShortcut('Alt+Space', { platform: 'win32', slot: 'globalPtt' }).ok, false)
  assert.equal(validateShortcut('Alt+Space', { platform: 'darwin', slot: 'toggle' }).ok, true)
  assert.equal(validateShortcut('CommandOrControl+Shift+Space', { platform: 'darwin', slot: 'globalPtt' }).ok, true)

  // Internal conflict detection resolves platform aliases (CommandOrControl === Command on darwin).
  const conflictCheck = validateShortcutMap(
    {
      toggle: 'Command+Shift+Space',
      globalPtt: 'CommandOrControl+Shift+Space',
    },
    { platform: 'darwin', activeSlots: VISIBLE_SHORTCUT_SLOTS, globalPttEnabled: true },
  )
  assert.equal(conflictCheck.ok, false)
  assert.equal(conflictCheck.errors.globalPtt.reason, 'internal-conflict')
  assert.equal(conflictCheck.errors.toggle.reason, 'internal-conflict')
  assert.deepEqual(conflictCheck.conflicts.globalPtt, ['toggle'])

  // Slimmed 2-slot contract: only toggle and globalPtt exist, and globalPtt defaults to enabled.
  assert.deepEqual(SHORTCUT_SLOTS, ['toggle', 'globalPtt'])
  assert.deepEqual(VISIBLE_SHORTCUT_SLOTS, ['toggle', 'globalPtt'])
  const normalized = normalizeShortcutConfig({}, { platform: 'darwin' })
  assert.equal(normalized.globalPttEnabled, true)
  assert.deepEqual(Object.keys(normalized.shortcuts).sort(), ['globalPtt', 'toggle'])

  // Option-modified macOS KeyboardEvent still records clean physical key via event.code.
  const recorded = acceleratorFromKeyEvent(
    { code: 'Space', key: '\u00a0', altKey: true, shiftKey: false, ctrlKey: false, metaKey: false },
    'darwin',
  )
  assert.equal(recorded.modifierOnly, false)
  assert.equal(recorded.accelerator, 'Alt+Space')
  assert.equal(normalizeAccelerator('cmdorctrl+shift+space'), 'CommandOrControl+Shift+Space')
  assert.equal(resolveAccelerator('CommandOrControl+Shift+Space', 'darwin'), 'Command+Shift+Space')
  assert.equal(resolveAccelerator('CommandOrControl+Shift+Space', 'win32'), 'Control+Shift+Space')
  assert.equal(formatAccelerator('CommandOrControl+Shift+Space', 'darwin'), '⌘ + ⇧ + Space')
  assert.equal(formatAccelerator('CommandOrControl+Alt+Space', 'win32'), 'Ctrl + Alt + Space')
})

test('retiring an old toggle mic or panel hold does not cancel a starting global hold', async () => {
  for (const previous of [null, 42]) {
    const ptt = new PttSession()
    if (previous) ptt.begin(previous)
    const states = []
    const controller = createGlobalPttController({
      platform: 'darwin',
      enabled: true,
      createReader: () => ({ checkChord: () => ({ held: true }) }),
      onStateChange: ({ state }) => states.push(state),
      onStart: async (id) => {
        const oldId = ptt.currentId()
        ptt.cancel('mic-restart')
        assert.equal(await controller.cancel('mic-restart', oldId), false)
        ptt.begin(id)
        return true
      },
      onCancel: (reason) => ptt.cancel(reason),
    })
    const hold = await controller.trigger()
    assert.equal(hold.started, true)
    assert.equal(ptt.currentId(), hold.pttId)
    assert.deepEqual(states, ['starting', 'holding'])
    assert.equal(await controller.cancel('ipc-stop', hold.pttId), true)
    assert.equal(ptt.isActive(), false)
    assert.equal(controller.isPolling(), false)
    const next = await controller.trigger()
    assert.equal(await controller.cancel('mic-lost', hold.pttId), false)
    assert.equal(ptt.currentId(), next.pttId)
    await controller.cancel('escape')
  }
})

test('a dormant PTT binding cannot block toggle, but is checked on enable', () => {
  for (const [platform, env] of [
    ['win32', {}],
    ['linux', { DISPLAY: ':1' }],
    ['linux', { XDG_SESSION_TYPE: 'wayland' }],
  ]) {
    const pttDefault = defaultShortcuts(platform).globalPtt
    const mgr = createShortcutManager({ platform, env, reservedExternal: [pttDefault] })
    assert.equal(mgr.update({ globalPttEnabled: false }).ok, true)
    const edit = mgr.update({ shortcuts: { toggle: 'Alt+Shift+B' } })
    assert.equal(edit.ok, true)
    assert.equal(edit.status.values.toggle, 'Alt+Shift+B')
    const enabled = mgr.update({ globalPttEnabled: true })
    if (env.XDG_SESSION_TYPE === 'wayland') {
      assert.equal(enabled.ok, true)
    } else {
      assert.equal(enabled.ok, false)
      assert.equal(enabled.errors.globalPtt.reason, 'external-conflict')
    }
    assert.equal(mgr.status().globalPttEnabled, false)
    assert.equal(mgr.update({ shortcuts: { globalPtt: 'A' } }).ok, false)
  }
  const mgr = createShortcutManager({ platform: 'darwin' })
  assert.equal(mgr.update({ globalPttEnabled: false }).ok, true)
  const edit = mgr.update({ shortcuts: { toggle: 'Command+Shift+Space' } })
  assert.equal(edit.ok, true)
  const normalized = normalizeShortcutConfig(
    { globalPttEnabled: false, shortcuts: edit.status.values },
    { platform: 'darwin' },
  )
  assert.equal(normalized.shortcuts.toggle, 'Command+Shift+Space')
  assert.equal(mgr.update({ globalPttEnabled: true }).errors.globalPtt.reason, 'internal-conflict')
})

test('default toggle shortcuts fall back without replacing preferences or taking explicit bindings', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const [primary, fallback] = shortcutCandidates(platform).toggle
    const active = new Map()
    const toggle = () => {}
    const globalPtt = () => {}
    const mgr = createShortcutManager({
      platform,
      env: { DISPLAY: ':0' },
      handlers: { toggle, globalPtt },
      globalShortcut: {
        register(key, fn) {
          if (key === primary || key === 'Alt+Shift+B' || active.has(key)) return false
          active.set(key, fn)
          return true
        },
        unregister: (key) => active.delete(key),
      },
    })
    mgr.update({ shortcuts: { globalPtt: 'Alt+Shift+V' } })
    assert.equal(mgr.status().values.toggle, primary)
    assert.equal(mgr.status().registered.toggle, fallback)
    assert.equal(mgr.status().conflicts.toggle, false)
    assert.equal(active.get(fallback), toggle)
    mgr.setSuspended(true)
    assert.equal(active.size, 0)
    mgr.setSuspended(false)
    assert.equal(active.get(fallback), toggle)
    const custom = mgr.update({ shortcuts: { toggle: 'Alt+Shift+B' } })
    assert.equal(custom.status.conflicts.toggle, true)
    assert.equal(active.has(fallback), false)
    mgr.reset()
    const reserved = mgr.update({ shortcuts: { globalPtt: fallback } })
    assert.equal(reserved.status.conflicts.toggle, true)
    assert.equal(active.get(fallback), globalPtt)
  }
})

test('Global PTT submits once on release while user types in another app, with zero focus change and key-repeat idempotency', async () => {
  const clock = makeVirtualClock()
  let foregroundApp = 'Notes'
  const windowCalls = []
  const fakeWindow = {
    focus: () => windowCalls.push('focus'),
    show: () => windowCalls.push('show'),
    activate: () => windowCalls.push('activate'),
  }
  const audio = new AudioCoordinator()
  let previousMicStopped = 0
  audio.claimInput({
    id: 'previous-mic',
    stop: () => {
      previousMicStopped++
      return true
    },
  })

  const commits = []
  const partials = []
  const ptt = new PttSession({
    onPartial: (text) => partials.push(text),
    onCommit: (text) => commits.push(text),
  })

  let held = true
  let readerCloses = 0
  let startCalls = 0
  let micOpen = false
  let drainCalls = 0

  const ctrl = createGlobalPttController({
    platform: 'darwin',
    accelerator: 'CommandOrControl+Shift+Space',
    enabled: true,
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    maxHoldMs: MAX_GLOBAL_PTT_HOLD_MS,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    createReader: () => ({
      checkChord: () => ({ held, escaped: false, locked: false }),
      close: () => readerCloses++,
    }),
    onStart: async (pttId) => {
      startCalls++
      // Single-source audio: supersedes the previous microphone via AudioCoordinator.
      audio.claimInput({
        id: 'local-mic',
        stop: () => {
          micOpen = false
        },
      })
      ptt.begin(pttId)
      micOpen = true
      // Explicitly never touch fakeWindow.focus/show/activate.
      return Boolean(fakeWindow)
    },
    onCommit: async (pttId) => {
      micOpen = false
      const res = await ptt.commit(pttId, {
        drain: async () => {
          drainCalls++
          ptt.onTranscript('发送给产品群', true)
        },
      })
      audio.releaseInput('local-mic')
      return res
    },
    onCancel: async (reason) => {
      micOpen = false
      ptt.cancel(reason)
      audio.releaseInput('local-mic')
    },
  })

  assert.equal(DEFAULT_POLL_INTERVAL_MS, 15)
  assert.equal(MAX_GLOBAL_PTT_HOLD_MS, 60_000)

  // Trigger Global PTT while user stays focused in Notes.
  const firstTrigger = await ctrl.trigger()
  assert.equal(firstTrigger.started, true)
  assert.equal(ctrl.state(), 'holding')
  assert.equal(previousMicStopped, 1)
  assert.equal(micOpen, true)
  assert.equal(foregroundApp, 'Notes')
  assert.deepEqual(windowCalls, [])

  // Simulate OS keyboard auto-repeat firing globalShortcut callback 5 times during hold.
  for (let i = 0; i < 5; i++) {
    const repeat = await ctrl.trigger()
    assert.equal(repeat.started, false)
    assert.equal(repeat.reason, 'already-active')
  }
  assert.equal(startCalls, 1)

  // Stream partial + final ASR segments while keys stay physically held.
  ptt.onTranscript('把这段话', false)
  await clock.advance(15)
  ptt.onTranscript('把这段话整理一下', true)
  await clock.advance(30)
  assert.equal(commits.length, 0)
  assert.equal(partials.at(-1), '把这段话整理一下')

  // Release physical key -> next 15ms poll stops polling, closes reader, and commits ONCE.
  held = false
  await clock.advance(15)
  assert.equal(ctrl.state(), 'idle')
  assert.equal(ctrl.isPolling(), false)
  assert.equal(micOpen, false)
  assert.equal(readerCloses, 1)
  assert.equal(drainCalls, 1)
  assert.deepEqual(commits, ['把这段话整理一下发送给产品群'])
  assert.equal(foregroundApp, 'Notes')
  assert.deepEqual(windowCalls, [])

  // Late ASR callback after release is discarded.
  assert.equal(ptt.onTranscript('迟到的残余语音', true), false)
  assert.equal(commits.length, 1)
})

test('Global PTT fails closed on screen lock, suspend, key-state error, 60s timeout, Esc, tray hide, and mic loss while discarding late ASR', async () => {
  const scenarios = [
    {
      name: 'screen-lock-poll',
      triggerCancel: async ({ setState, clock }) => {
        setState({ locked: true })
        await clock.advance(15)
      },
      expectedReason: 'screen-locked',
    },
    {
      name: 'lock-screen-event',
      triggerCancel: async ({ ctrl }) => {
        await ctrl.handleSystemEvent('screen-locked')
      },
      expectedReason: 'screen-locked',
    },
    {
      name: 'power-suspend-event',
      triggerCancel: async ({ ctrl }) => {
        await ctrl.handleSystemEvent('power-suspend')
      },
      expectedReason: 'power-suspend',
    },
    {
      name: 'tray-hide-event',
      triggerCancel: async ({ ctrl }) => {
        await ctrl.handleSystemEvent('tray-hide')
      },
      expectedReason: 'tray-hide',
    },
    {
      name: 'mic-lost-event',
      triggerCancel: async ({ ctrl }) => {
        await ctrl.handleSystemEvent('mic-lost')
      },
      expectedReason: 'mic-lost',
    },
    {
      name: 'key-state-exception',
      triggerCancel: async ({ setState, clock }) => {
        setState({ throwOnPoll: true })
        await clock.advance(15)
      },
      expectedReason: 'key-state-error',
    },
    {
      name: 'escape-key',
      triggerCancel: async ({ setState, clock }) => {
        setState({ escaped: true })
        await clock.advance(15)
      },
      expectedReason: 'escape',
    },
    {
      name: '60s-max-hold-timeout',
      triggerCancel: async ({ clock }) => {
        await clock.advance(MAX_GLOBAL_PTT_HOLD_MS)
      },
      expectedReason: 'max-hold-timeout',
    },
  ]

  for (const scenario of scenarios) {
    const clock = makeVirtualClock()
    const state = { held: true, escaped: false, locked: false, throwOnPoll: false }
    const commits = []
    const cancels = []
    let micOpen = false
    let readerClosed = 0
    const ptt = new PttSession({
      onCommit: (text) => commits.push(text),
      onCancel: (reason) => cancels.push(reason),
    })

    const ctrl = createGlobalPttController({
      platform: 'darwin',
      accelerator: 'CommandOrControl+Shift+Space',
      enabled: true,
      pollIntervalMs: 15,
      maxHoldMs: MAX_GLOBAL_PTT_HOLD_MS,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      createReader: () => ({
        checkChord: () => {
          if (state.throwOnPoll) throw Error('HID read failed')
          return { held: state.held, escaped: state.escaped, locked: state.locked }
        },
        close: () => readerClosed++,
      }),
      onStart: async (pttId) => {
        ptt.begin(pttId)
        micOpen = true
        return true
      },
      onCommit: async (pttId) => {
        micOpen = false
        return ptt.commit(pttId)
      },
      onCancel: async (reason) => {
        micOpen = false
        ptt.cancel(reason)
      },
    })

    assert.equal((await ctrl.trigger()).started, true, scenario.name)
    ptt.onTranscript('点击保存按钮', false)
    await scenario.triggerCancel({
      ctrl,
      clock,
      setState: (patch) => Object.assign(state, patch),
    })

    assert.equal(ctrl.state(), 'idle', scenario.name)
    assert.equal(ctrl.isPolling(), false, scenario.name)
    assert.equal(clock.pendingCount(), 0, scenario.name)
    assert.equal(micOpen, false, scenario.name)
    assert.equal(readerClosed, 1, scenario.name)
    assert.deepEqual(commits, [], scenario.name)
    assert.equal(cancels.at(-1), scenario.expectedReason, scenario.name)
    // Late ASR callback after fail-closed cancel must be discarded.
    assert.equal(ptt.onTranscript('迟到回调', true), false, scenario.name)
    assert.deepEqual(commits, [], scenario.name)
  }
})

test('Global PTT enforces tray capture block and missing voice pack without blocking text input', async () => {
  const blocked = []
  let hasVoice = false
  let captureBlocked = false
  let started = 0

  const ctrl = createGlobalPttController({
    platform: 'darwin',
    accelerator: 'CommandOrControl+Shift+Space',
    enabled: true,
    hasVoicePack: () => hasVoice,
    isCaptureBlocked: () => captureBlocked,
    createReader: () => ({ checkChord: () => ({ held: false, escaped: false, locked: false }), close() {} }),
    onStart: async () => {
      started++
      return true
    },
    onBlocked: (reason) => blocked.push(reason),
  })

  // 1. Voice pack missing -> clear blocked event, zero capture, text input unaffected.
  assert.deepEqual(await ctrl.trigger(), { started: false, reason: 'voice-pack-missing' })
  assert.equal(started, 0)

  // 2. Hidden to tray -> capture blocked.
  hasVoice = true
  captureBlocked = true
  assert.deepEqual(await ctrl.trigger(), { started: false, reason: 'capture-blocked' })
  assert.equal(started, 0)
  assert.deepEqual(blocked, ['voice-pack-missing', 'capture-blocked'])
})

test('platform physical key-state readers check modifiers, primary key, Esc, and screen lock across macOS, Windows, and X11', () => {
  // 1. macOS reader (CGEventSourceKeyState + CGEventSourceFlagsState + macScreenLocked)
  const macDesc = acceleratorToPhysicalKeys('CommandOrControl+Shift+Space', 'darwin')
  assert.equal(macDesc.keyCode, 49)
  const macKeys = new Set([49])
  let macFlags = BigInt((1 << 20) | (1 << 17)) // Command | Shift
  let macLocked = false
  const macReader = createMacKeyStateReader({
    isKeyDown: (code) => macKeys.has(code),
    getFlags: () => macFlags,
    screenLocked: () => macLocked,
  })
  assert.deepEqual(macReader.checkChord(macDesc), { held: true, escaped: false, locked: false })
  // Releasing Shift immediately reports held: false even if Space & Cmd remain down.
  macFlags = BigInt(1 << 20)
  assert.deepEqual(macReader.checkChord(macDesc), { held: false, escaped: false, locked: false })
  // Esc pressed -> escaped: true.
  macFlags = BigInt((1 << 20) | (1 << 17))
  macKeys.add(53)
  assert.deepEqual(macReader.checkChord(macDesc), { held: false, escaped: true, locked: false })
  // Screen locked -> locked: true.
  macKeys.delete(53)
  macLocked = true
  assert.deepEqual(macReader.checkChord(macDesc), { held: false, escaped: false, locked: true })
  macReader.close()

  // 2. Windows reader (GetAsyncKeyState(vk) & 0x8000)
  const winDesc = acceleratorToPhysicalKeys('CommandOrControl+Alt+Space', 'win32')
  assert.equal(winDesc.vk, 0x20)
  const winDown = new Set([0x20, 0xa2, 0xa4]) // Space + LControl + LMenu
  const winReader = createWindowsKeyStateReader({
    state: (vk) => (winDown.has(vk) ? -32768 : 0),
  })
  assert.deepEqual(winReader.checkChord(winDesc), { held: true, escaped: false, locked: false })
  // Releasing primary key Space immediately reports held: false.
  winDown.delete(0x20)
  assert.deepEqual(winReader.checkChord(winDesc), { held: false, escaped: false, locked: false })
  // Esc pressed -> escaped: true.
  winDown.add(0x20)
  winDown.add(0x1b)
  assert.deepEqual(winReader.checkChord(winDesc), { held: false, escaped: true, locked: false })
  winReader.close()

  // 3. Linux X11 reader (XQueryKeymap 32-byte bitset + XKeysymToKeycode)
  const x11Desc = acceleratorToPhysicalKeys('CommandOrControl+Shift+Space', 'linux')
  assert.equal(x11Desc.keysym, 'space')
  const keycodes = { Escape: 9, space: 65, Control_L: 37, Control_R: 105, Shift_L: 50, Shift_R: 62 }
  const setBits = (...codes) => {
    const buf = Buffer.alloc(32)
    for (const c of codes) buf[c >> 3] |= 1 << (c & 7)
    return buf
  }
  let bits = setBits(65, 37, 50)
  let x11Closed = 0
  const x11Reader = createX11KeyStateReader({
    scanCode: (sym) => keycodes[sym] || 0,
    keymap: () => bits,
    close: () => x11Closed++,
  })
  assert.deepEqual(x11Reader.checkChord(x11Desc), { held: true, escaped: false, locked: false })
  bits = setBits(65, 37) // Shift released
  assert.deepEqual(x11Reader.checkChord(x11Desc), { held: false, escaped: false, locked: false })
  bits = setBits(65, 37, 50, 9) // Esc pressed
  assert.deepEqual(x11Reader.checkChord(x11Desc), { held: false, escaped: true, locked: false })
  x11Reader.close()
  assert.equal(x11Closed, 1)
})

test('Wayland degrades honestly without faking key-up, and shortcut manager persists, validates, and resets cleanly', async () => {
  const waylandEnv = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }
  const waylandCap = detectGlobalPttCapability({ platform: 'linux', env: waylandEnv })
  assert.equal(waylandCap.supported, false)
  assert.equal(waylandCap.degraded, true)
  assert.equal(waylandCap.reason, 'wayland-no-key-state')
  assert.deepEqual(waylandCap.fallbackModes, ['ptt', 'toggle'])

  const x11Cap = detectGlobalPttCapability({ platform: 'linux', env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } })
  assert.equal(x11Cap.supported, true)
  assert.equal(x11Cap.backend, 'x11-keymap')

  // Wayland Global PTT controller refuses to start and notifies degradation.
  const waylandBlocked = []
  const waylandCtrl = createGlobalPttController({
    platform: 'linux',
    env: waylandEnv,
    enabled: true,
    onBlocked: (reason) => waylandBlocked.push(reason),
  })
  assert.deepEqual(await waylandCtrl.trigger(), { started: false, reason: 'wayland-no-key-state' })
  assert.deepEqual(waylandBlocked, ['wayland-no-key-state'])

  // Shortcut manager lifecycle on macOS + persistence + conflict rejection + reset.
  const dir = mkdtempSync(join(tmpdir(), 'skydive-shortcuts-'))
  try {
    const registered = new Map()
    const fakeGS = {
      register(acc, fn) {
        if (registered.has(acc)) return false
        registered.set(acc, fn)
        return true
      },
      unregister(acc) {
        registered.delete(acc)
      },
    }
    const mgr = createShortcutManager({
      globalShortcut: fakeGS,
      platform: 'darwin',
      directory: dir,
      reservedExternal: () => ['Alt+Shift+R'],
      handlers: {
        toggle: () => {},
        globalPtt: () => {},
      },
    })

    // Default: toggle & globalPtt both enabled and registered.
    const initial = mgr.status()
    assert.equal(initial.globalPttEnabled, true)
    assert.equal(initial.registered.toggle, defaultShortcuts('darwin').toggle)
    assert.equal(initial.registered.globalPtt, defaultShortcuts('darwin').globalPtt)

    // Customize globalPtt + toggle -> succeeds and persists.
    const updated = mgr.update({
      globalPttEnabled: true,
      shortcuts: { globalPtt: 'Alt+Shift+V', toggle: 'Alt+Space' },
    })
    assert.equal(updated.ok, true)
    assert.equal(updated.status.globalPttEnabled, true)
    assert.equal(updated.status.registered.globalPtt, 'Alt+Shift+V')
    assert.equal(updated.status.registered.toggle, 'Alt+Space')
    assert.equal(loadShortcutPreferences(dir, { platform: 'darwin' }).shortcuts.globalPtt, 'Alt+Shift+V')

    // Reject bare key, clipboard key, external reservation, and internal conflict without mutating active registrations.
    assert.equal(mgr.update({ shortcuts: { globalPtt: 'A' } }).ok, false)
    assert.equal(mgr.update({ shortcuts: { globalPtt: 'CommandOrControl+C' } }).ok, false)
    assert.equal(mgr.update({ shortcuts: { globalPtt: 'Alt+Shift+R' } }).ok, false)
    const internalConflict = mgr.update({ shortcuts: { globalPtt: 'Alt+Space' } })
    assert.equal(internalConflict.ok, false)
    assert.equal(internalConflict.errors.globalPtt.reason, 'internal-conflict')
    assert.equal(mgr.status().registered.globalPtt, 'Alt+Shift+V')

    // Reset restores defaults with globalPtt enabled.
    const resetRes = mgr.reset()
    assert.equal(resetRes.ok, true)
    assert.equal(resetRes.status.globalPttEnabled, true)
    assert.deepEqual(resetRes.status.values, defaultShortcuts('darwin'))
    assert.equal(resetRes.status.registered.globalPtt, defaultShortcuts('darwin').globalPtt)

    // Suspending during shortcut recording temporarily unregisters OS shortcuts and restores on resume.
    assert.equal(registered.size, 2)
    assert.equal(mgr.setSuspended(true), true)
    assert.equal(mgr.isSuspended(), true)
    assert.equal(registered.size, 0)
    assert.equal(mgr.setSuspended(false), false)
    assert.equal(mgr.isSuspended(), false)
    assert.equal(registered.size, 2)

    // Updating while suspended clears suspension and registers shortcuts.
    mgr.setSuspended(true)
    assert.equal(registered.size, 0)
    assert.equal(mgr.update({ globalPttEnabled: true }).ok, true)
    assert.equal(mgr.isSuspended(), false)
    assert.equal(registered.size, 2)

    mgr.unregisterAll()
    assert.equal(registered.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Global PTT checks screen lock once per 15ms tick without duplicate macScreenLocked() calls', async () => {
  const clock = makeVirtualClock()
  let outerLockCalls = 0
  let readerLockCalls = 0
  const macDesc = acceleratorToPhysicalKeys('CommandOrControl+Shift+Space', 'darwin')
  const macKeys = new Set([macDesc.keyCode])
  const macFlags = BigInt((1 << 20) | (1 << 17))
  const ctrl = createGlobalPttController({
    platform: 'darwin',
    accelerator: 'CommandOrControl+Shift+Space',
    enabled: true,
    pollIntervalMs: 15,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    isScreenLocked: () => {
      outerLockCalls++
      return false
    },
    createReader: () =>
      createMacKeyStateReader({
        isKeyDown: (code) => macKeys.has(code),
        getFlags: () => macFlags,
        screenLocked: () => {
          readerLockCalls++
          return false
        },
      }),
    onStart: async () => true,
    onCommit: async () => ({ committed: true }),
    onCancel: async () => {},
  })

  assert.equal((await ctrl.trigger()).started, true)
  const callsAfterTrigger = outerLockCalls
  await clock.advance(45) // 3 poll ticks
  assert.equal(outerLockCalls - callsAfterTrigger, 3)
  assert.equal(readerLockCalls, 0)
  await ctrl.cancel('done')
})

test('openMic returns undefined if endMic cancels during AudioContext.resume()', async () => {
  const { openMic, endMic } = await import('../ui/media.mjs')
  const resumeGate = Promise.withResolvers()
  let tracksStopped = 0
  let contextClosed = 0
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const prevAudioContext = globalThis.AudioContext
  const prevWorkletNode = globalThis.AudioWorkletNode
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => ({
            getTracks: () => [{ stop: () => tracksStopped++ }],
            getAudioTracks: () => [{}],
          }),
        },
      },
    })
    globalThis.AudioWorkletNode = class {
      constructor() {
        this.port = {}
      }
      connect(next) {
        return next
      }
    }
    globalThis.AudioContext = class {
      constructor() {
        this.destination = {}
        this.audioWorklet = { addModule: async () => {} }
      }
      createMediaStreamSource() {
        return { connect: (next) => next }
      }
      createGain() {
        return { gain: { value: 1 }, connect: (next) => next }
      }
      resume() {
        return resumeGate.promise
      }
      async close() {
        contextClosed++
      }
    }

    const pending = openMic(16000)
    await new Promise((r) => setTimeout(r, 10))
    endMic()
    resumeGate.resolve()
    const opened = await pending
    assert.equal(opened, undefined)
    assert.equal(tracksStopped, 1)
    assert.equal(contextClosed, 1)
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
    else delete globalThis.navigator
    globalThis.AudioContext = prevAudioContext
    globalThis.AudioWorkletNode = prevWorkletNode
  }
})

test('importing global-ptt.mjs and platform readers does not eagerly load koffi or user32.dll', () => {
  const script = `
    import Module from 'node:module'
    const orig = Module._load
    Module._load = function (req, ...rest) {
      if (req === 'koffi') throw Error('koffi eagerly loaded')
      return orig.call(this, req, ...rest)
    }
    await import('./desktop/global-ptt.mjs')
    await import('./desktop/macos.mjs')
    await import('./desktop/windows.mjs')
    await import('./desktop/x11.mjs')
    console.log('ok')
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.equal(out.trim(), 'ok')
})

test('normalizeShortcutConfig resolves conflicts across all platforms for toggle and globalPtt', () => {
  for (const [platform, pttAlias] of [
    ['darwin', 'Command+Shift+Space'],
    ['win32', 'Control+Alt+Space'],
    ['linux', 'Control+Shift+Space'],
  ]) {
    const defaults = defaultShortcuts(platform)
    const pool = [defaults.toggle, defaults.globalPtt, pttAlias, 'Alt+Shift+Z']
    for (const toggle of pool) {
      for (const globalPtt of pool) {
        const res = normalizeShortcutConfig(
          { globalPttEnabled: true, shortcuts: { toggle, globalPtt } },
          { platform },
        )
        const verified = validateShortcutMap(res.shortcuts, {
          platform,
          activeSlots: VISIBLE_SHORTCUT_SLOTS,
          globalPttEnabled: true,
        })
        assert.equal(
          verified.ok,
          true,
          `${platform} failed for ${JSON.stringify({ toggle, globalPtt })}: ${JSON.stringify(res.shortcuts)}`,
        )
      }
    }
  }
})

test('createShortcutManager repairs conflicting persisted shortcuts.json and registers both toggle and globalPtt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'valen-skydive-shortcuts-cascade-'))
  try {
    const active = new Map()
    const globalShortcut = {
      register(key, fn) {
        const resolved = resolveAccelerator(key, 'darwin')
        if (active.has(resolved)) return false
        active.set(resolved, fn)
        return true
      },
      unregister(key) {
        active.delete(resolveAccelerator(key, 'darwin'))
      },
    }

    writeFileSync(
      join(dir, 'shortcuts.json'),
      JSON.stringify({
        version: 2,
        globalPttEnabled: true,
        shortcuts: {
          toggle: 'Alt+Shift+Z',
          globalPtt: 'Alt+Shift+Z',
        },
      }),
    )

    const mgr = createShortcutManager({
      platform: 'darwin',
      directory: dir,
      globalShortcut,
      handlers: {
        toggle: () => {},
        globalPtt: () => {},
      },
    })

    const st = mgr.status()
    const defaults = defaultShortcuts('darwin')
    assert.deepEqual(st.values, defaults)
    assert.equal(st.registered.toggle, defaults.toggle)
    assert.equal(st.registered.globalPtt, defaults.globalPtt)
    assert.deepEqual(st.conflicts, {
      toggle: false,
      globalPtt: false,
    })
    assert.equal(active.size, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('saving shortcuts repairs active conflicts when globalPtt is enabled and preserves dormant bindings when disabled', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'valen-skydive-slot-save-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const platform = 'darwin'
  const defaults = defaultShortcuts(platform)
  const dormant = {
    globalPttEnabled: false,
    shortcuts: { toggle: 'Alt+Shift+Z', globalPtt: 'Alt+Shift+Z' },
  }
  assert.equal(saveShortcutPreferences(dir, dormant, { platform }), true)
  assert.deepEqual(loadShortcutPreferences(dir, { platform }), dormant)
  assert.equal(saveShortcutPreferences(dir, { ...dormant, globalPttEnabled: true }, { platform }), true)
  assert.deepEqual(loadShortcutPreferences(dir, { platform }).shortcuts, defaults)
})

test('panel shortcut validates, persists and keeps the working registration on OS or disk failure', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skydive-panel-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const platform of ['darwin', 'win32', 'linux']) {
    const directory = join(root, platform)
    const keys = new Map()
    const handlers = { toggle() {}, globalPtt() {} }
    const globalShortcut = {
      register(key, handler) {
        const resolved = resolveAccelerator(key, platform)
        if (keys.has(resolved) || resolved === 'Control+Shift+T') return false
        keys.set(resolved, handler)
        return true
      },
      unregister(key) { keys.delete(resolveAccelerator(key, platform)) },
    }
    const options = { platform, env: { DISPLAY: ':0' }, handlers, globalShortcut, directory }
    const manager = createShortcutManager(options)
    const initial = resolveAccelerator(shortcutCandidates(platform).toggle[0], platform)
    const pttKey = resolveAccelerator(defaultShortcuts(platform).globalPtt, platform)
    for (const invalid of ['', 'A', 'Control+Escape', defaultShortcuts(platform).globalPtt, 'Control+Shift+T']) {
      assert.equal(manager.setHotkey(invalid).ok, false)
      assert.equal(keys.get(initial), handlers.toggle)
    }
    assert.deepEqual(manager.setHotkey('ctrl+shift+b'), { ok: true, hotkey: 'Control+Shift+B' })
    assert.equal(keys.has(initial), false)
    assert.equal(keys.get('Control+Shift+B'), handlers.toggle)
    assert.equal(keys.get(pttKey), handlers.globalPtt)
    assert.equal(manager.update({ shortcuts: { globalPtt: 'Control+Shift+B' } }).ok, false)
    assert.equal(manager.setHotkey(defaultShortcuts(platform).globalPtt).ok, false)
    manager.unregisterAll()
    const restored = createShortcutManager(options)
    restored.setSuspended(true)
    assert.equal(keys.size, 0)
    restored.setSuspended(false)
    assert.equal(keys.get('Control+Shift+B'), handlers.toggle)
    assert.equal(keys.get(pttKey), handlers.globalPtt)
    restored.unregisterAll()
    const blocked = join(root, platform + '-file')
    writeFileSync(blocked, '')
    const unsavable = createShortcutManager({ ...options, directory: blocked })
    assert.equal(unsavable.setHotkey('Control+Shift+B').reason, 'save')
    assert.equal(keys.get(initial), handlers.toggle)
    assert.equal(keys.has('Control+Shift+B'), false)
  }
})

test('rollbackOnConflict and setHotkey restore prior shortcut in memory, OS registration, and disk on OS conflict', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-shortcut-rollback-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const keys = new Map()
  const handlers = { toggle() {}, globalPtt() {} }
  const globalShortcut = {
    register(key, fn) {
      const resolved = resolveAccelerator(key, 'darwin')
      if (keys.has(resolved) || resolved === 'Alt+Shift+B' || resolved === 'Control+Shift+T') return false
      keys.set(resolved, fn)
      return true
    },
    unregister(key) {
      keys.delete(resolveAccelerator(key, 'darwin'))
    },
  }
  const mgr = createShortcutManager({
    platform: 'darwin',
    handlers,
    globalShortcut,
    directory: dir,
  })
  assert.deepEqual(mgr.setHotkey('Alt+Space'), { ok: true, hotkey: 'Alt+Space' })
  assert.equal(loadShortcutPreferences(dir, { platform: 'darwin' }).shortcuts.toggle, 'Alt+Space')

  // 1. UI setShortcuts path (rollbackOnConflict: true) rejects OS-occupied chord and preserves disk
  const uiConflict = mgr.update({ shortcuts: { toggle: 'Alt+Shift+B' } }, { rollbackOnConflict: true })
  assert.equal(uiConflict.ok, false)
  assert.equal(uiConflict.reason, 'conflict')
  assert.equal(uiConflict.errors.toggle.reason, 'os-conflict')
  assert.equal(keys.get('Alt+Space'), handlers.toggle)
  assert.equal(loadShortcutPreferences(dir, { platform: 'darwin' }).shortcuts.toggle, 'Alt+Space')

  // 2. setHotkey path also preserves 'Alt+Space' on disk after rejecting OS-occupied chord
  const hotkeyConflict = mgr.setHotkey('Control+Shift+T')
  assert.equal(hotkeyConflict.ok, false)
  assert.equal(hotkeyConflict.reason, 'conflict')
  assert.equal(keys.get('Alt+Space'), handlers.toggle)
  assert.equal(loadShortcutPreferences(dir, { platform: 'darwin' }).shortcuts.toggle, 'Alt+Space')
})

test('free-floating 540px Spotlight drag persists across popover resize and 540px <-> 336px capsule round-trip', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-spotlight-drag-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 } }
  const screen = {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getDisplayNearestPoint: () => display,
    getCursorScreenPoint: () => ({ x: 690, y: 320 }),
  }
  let winBounds = { x: 450, y: 41, width: FULL_PANEL_WIDTH, height: 64 }
  const win = {
    isDestroyed: () => false,
    isVisible: () => true,
    getBounds: () => ({ ...winBounds }),
    setBounds: (b) => { winBounds = { ...b } },
    setMinimumSize() {},
    setMaximumSize() {},
    show() {},
    focus() {},
  }
  const layoutManager = createCapsuleLayoutManager({ screen, directory: dir, platform: 'darwin' })
  const shell = createCapsuleShellController({
    layoutManager,
    getWindow: () => win,
    getControlDisplay: () => display,
    isSelecting: () => false,
    isPanelSurfaceActive: () => true,
    platform: 'darwin',
  })

  // Drag expanded 540px Spotlight bar to middle of screen (420, 300) — far from any 28px edge snap
  shell.handleUserDragEnd({ x: 420, y: 300, width: FULL_PANEL_WIDTH, height: 64 }, display)
  assert.equal(winBounds.x, 420)
  assert.equal(winBounds.y, 300)

  // Opening Settings popover (565px tall) keeps Spotlight bar anchored at (420, 300) instead of snapping to top edge
  shell.resizeForContent({ contentHeight: 565 })
  assert.equal(winBounds.x, 420)
  assert.equal(winBounds.y, 300)
  assert.equal(winBounds.height, 565)

  // Narrowing to 336px idle capsule centers at x = 420 + (FULL_PANEL_WIDTH - 336)/2 = 476, y = 300; re-expanding restores (420, 300)
  shell.narrowToCapsule()
  assert.equal(winBounds.width, SPOTLIGHT_COMPACT_WIDTH)
  assert.equal(winBounds.x, 420 + Math.round((FULL_PANEL_WIDTH - SPOTLIGHT_COMPACT_WIDTH) / 2))
  assert.equal(winBounds.y, 300)

  shell.expandToPanel()
  assert.equal(winBounds.width, FULL_PANEL_WIDTH)
  assert.equal(winBounds.x, 420)
  assert.equal(winBounds.y, 300)
})
