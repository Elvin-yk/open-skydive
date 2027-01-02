import test from 'node:test'
import assert from 'node:assert/strict'
import { createMacAxReader } from '../desktop/ax-macos.mjs'
import { createWindowsAxReader, WIN_CONTROL_TYPE } from '../desktop/ax-windows.mjs'
import { diffAxObservations } from '../desktop/ax.mjs'
import { createAxContext } from '../src/actions.mjs'
import { requestText, uiControlsFor } from '../desktop/vision.mjs'

function makeObs({
  observationId = 'obs-1',
  windowId = 'win-1',
  candidates = [],
  sensitiveFocused = false,
  sensitiveBoundaryUnknown = false,
  protectedRects = [],
} = {}) {
  const bindings = {}
  for (const c of candidates) {
    bindings[c.id] = {
      id: c.id,
      windowId,
      rawRect: { x: c.x ?? 100, y: c.y ?? 100, width: c.width ?? 60, height: c.height ?? 24 },
    }
  }
  return {
    observationId,
    windowId,
    candidates,
    bindings,
    sensitiveFocused,
    sensitiveBoundaryUnknown,
    protectedRects,
  }
}

import { makeFakeAxApi } from '../tools/ax-test-helpers.mjs'

test('macOS AX reader enables AXEnhancedUserInterface for browsers, reads offscreen AXWebArea controls, and keeps page titles & passwords redacted', () => {
  let enhancedCalls = 0
  const nodes = new Map([
    ['app', { AXRole: 'AXApplication' }],
    ['win1', { cgWinId: 42, AXRole: 'AXWindow', rect: { x: 0, y: 0, width: 1000, height: 700 }, children: ['web'] }],
    ['web', { parent: 'win1', window: 'win1', AXRole: 'AXWebArea', AXTitle: 'Private Banking Page Title', rect: { x: 0, y: 80, width: 1000, height: 620 }, children: ['visBtn', 'aboveBtn', 'belowBtn', 'clippedAbove', 'clippedBelow', 'pwd'] }],
    ['visBtn', { parent: 'web', window: 'win1', AXRole: 'AXButton', AXTitle: 'Visible Submit', AXEnabled: true, rect: { x: 100, y: 200, width: 120, height: 32 } }],
    ['aboveBtn', { parent: 'web', window: 'win1', AXRole: 'AXButton', AXTitle: 'Top Header Link', AXEnabled: true, rect: { x: 100, y: 20, width: 120, height: 32 } }],
    ['belowBtn', { parent: 'web', window: 'win1', AXRole: 'AXButton', AXTitle: 'Footer Checkout', AXEnabled: true, rect: { x: 100, y: 950, width: 140, height: 32 } }],
    ['clippedAbove', { parent: 'web', window: 'win1', AXRole: 'AXButton', AXTitle: 'Clipped Top Nav', AXEnabled: true, rect: { x: 100, y: 80, width: 90, height: 1 } }],
    ['clippedBelow', { parent: 'web', window: 'win1', AXRole: 'AXButton', AXTitle: 'Clipped Footer Action', AXEnabled: true, rect: { x: 100, y: 700, width: 115, height: 0 } }],
    ['pwd', { parent: 'web', window: 'win1', AXRole: 'AXSecureTextField', AXTitle: 'Secret Password', AXEnabled: true, rect: { x: 100, y: 300, width: 160, height: 28 } }],
  ])

  const api = makeFakeAxApi({
    trusted: true,
    pid: 1234,
    focusedWin: 'win1',
    windows: [{ id: 42, pid: 1234, layer: 0, alpha: 1, rect: { x: 0, y: 0, width: 1000, height: 700 } }],
    nodes,
  })
  api.enableEnhancedUi = () => {
    enhancedCalls++
    return true
  }

  const reader = createMacAxReader(api)
  const area = { x: 0, y: 80, width: 1000, height: 620 }
  const res = reader.snapshot({ pid: 1234, area, panels: [], maskRects: [], excludePid: 9999 })
  assert.equal(res.ok, true)
  assert.equal(enhancedCalls, 1)
  assert.equal(api.activeRefs, 0)

  const list = res.observation.candidates
  const vis = list.find((c) => c.name === 'Visible Submit')
  const above = list.find((c) => c.name === 'Top Header Link')
  const below = list.find((c) => c.name === 'Footer Checkout')
  const clippedAbove = list.find((c) => c.name === 'Clipped Top Nav')
  const clippedBelow = list.find((c) => c.name === 'Clipped Footer Action')
  assert.ok(vis && !vis.offscreen)
  assert.ok(above && above.offscreen === true && above.scrollHint === 'above')
  assert.ok(below && below.offscreen === true && below.scrollHint === 'below')
  assert.ok(clippedAbove && clippedAbove.offscreen === true && clippedAbove.scrollHint === 'above')
  assert.ok(clippedBelow && clippedBelow.offscreen === true && clippedBelow.scrollHint === 'below')

  // AXWebArea title must never leak as context, and password must never appear in candidates
  const raw = JSON.stringify(list)
  assert.ok(!raw.includes('Private Banking Page Title'))
  assert.ok(!raw.includes('Secret Password'))
  assert.equal(res.observation.protectedRects.length, 1)

  // Offscreen controls appear in promptControls() for visibility, but lookup() refuses direct clicks
  const ctx = createAxContext(res.observation)
  assert.ok(ctx.lookup(vis.id))
  assert.equal(ctx.lookup(below.id), null)
  const prompted = ctx.promptControls()
  assert.ok(prompted.some((c) => c.name === 'Footer Checkout' && c.offscreen === true && c.scrollHint === 'below'))
})

test('Windows UIA reader exports offscreen DOCUMENT controls within window bounds while protecting passwords', () => {
  const nodes = new Map([
    ['win', { controlType: WIN_CONTROL_TYPE.WINDOW, processId: 2222, hwnd: '100', rect: { x: 0, y: 0, width: 1000, height: 700 }, isEnabled: true, isOffscreen: false, children: ['doc'] }],
    ['doc', { controlType: WIN_CONTROL_TYPE.DOCUMENT, processId: 2222, name: 'Confidential Page', rect: { x: 0, y: 80, width: 1000, height: 620 }, isEnabled: true, isOffscreen: false, children: ['b1', 'b2', 'pwd'] }],
    ['b1', { controlType: WIN_CONTROL_TYPE.BUTTON, processId: 2222, name: 'Save', rect: { x: 80, y: 180, width: 100, height: 32 }, isEnabled: true, isOffscreen: false }],
    ['b2', { controlType: WIN_CONTROL_TYPE.BUTTON, processId: 2222, name: 'Bottom Confirm', rect: { x: 80, y: 920, width: 140, height: 32 }, isEnabled: true, isOffscreen: true }],
    ['pwd', { controlType: WIN_CONTROL_TYPE.EDIT, processId: 2222, name: 'Pin', isPassword: true, rect: { x: 80, y: 260, width: 160, height: 30 }, isEnabled: true, isOffscreen: false }],
  ])

  const api = {
    isSupported: () => true,
    isAvailable: () => true,
    getForegroundWindow: () => '100',
    onScreenWindows: () => [{ hwnd: '100', pid: 2222, rect: { x: 0, y: 0, width: 1000, height: 700 }, cloaked: false, visible: true }],
    elementFromHandle: () => ({ ref: 'win', accessDenied: false }),
    getElementInfo: (ref) => nodes.get(ref) ?? null,
    getChildren: (ref) => nodes.get(ref)?.children ?? [],
    getName: (ref) => nodes.get(ref)?.name ?? '',
    getAutomationId: () => '',
    getToggleState: () => null,
    getSelectionState: () => null,
    getExpandState: () => null,
    release: () => {},
  }

  const reader = createWindowsAxReader(api)
  const res = reader.snapshot({
    pid: 2222,
    hwnd: '100',
    area: { x: 0, y: 80, width: 1000, height: 620 },
    panels: [],
    maskRects: [],
    excludePid: 9999,
  })
  assert.equal(res.ok, true)
  const list = res.observation.candidates
  assert.ok(list.some((c) => c.name === 'Save' && !c.offscreen))
  assert.ok(list.some((c) => c.name === 'Bottom Confirm' && c.offscreen === true && c.scrollHint === 'below'))
  assert.ok(!JSON.stringify(list).includes('Confidential Page'))
  assert.ok(!JSON.stringify(list).includes('Pin'))
  assert.equal(res.observation.protectedRects.length, 1)
})

test('diffAxObservations emits compact uiControlsDelta, detects sparse canvas fallback, and resets on window switch', () => {
  const obs1 = makeObs({
    observationId: 'o1',
    windowId: 'win-1',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Turbo', x: 100, y: 100, checked: false },
      { id: 'c2', role: 'button', name: 'Apply', x: 200, y: 100 },
      { id: 'c3', role: 'button', name: 'Cancel', x: 300, y: 100 },
    ],
  })
  const obs2 = makeObs({
    observationId: 'o2',
    windowId: 'win-1',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Turbo', x: 100, y: 100, checked: true },
      { id: 'c2', role: 'button', name: 'Apply', x: 200, y: 100 },
      { id: 'c4', role: 'button', name: 'Confirm Dialog', x: 400, y: 200 },
    ],
  })

  // First turn -> null (send full uiControls)
  assert.equal(diffAxObservations(null, obs1), null)

  // Window switch -> null (send full uiControls)
  assert.equal(diffAxObservations(obs1, { ...obs2, windowId: 'win-2' }), null)

  // Same window follow-up -> compact delta
  const delta = diffAxObservations(obs1, obs2)
  assert.equal(delta.added.length, 1)
  assert.equal(delta.added[0].name, 'Confirm Dialog')
  assert.deepEqual(delta.removed, ['c3:Cancel'])
  assert.equal(delta.changed.length, 1)
  assert.deepEqual(delta.changed[0].changes, ['checked: false -> true'])

  // Unchanged screen -> tiny unchanged receipt
  const same = diffAxObservations(obs2, obs2)
  assert.deepEqual(same, { unchanged: true, totalCount: 3 })

  // Empty/sparse tree (canvas/game/paint with 0 controls) -> pure vision fallback
  const sparse = diffAxObservations(obs1, makeObs({ windowId: 'win-1', candidates: [] }))
  assert.deepEqual(sparse, { mode: 'sparse', count: 0 })

  // requestText sends uiControlsDelta instead of full uiControls on follow-up turns, and omits both when sparse
  const axCtx = createAxContext(obs2)
  const deltaPayload = JSON.parse(
    requestText({
      goal: 'Confirm',
      config: { desktop: true, guide: false },
      history: [],
      rounds: 2,
      axContext: axCtx,
      axDelta: delta,
    }),
  )
  assert.ok(deltaPayload.uiControlsDelta)
  assert.equal(deltaPayload.uiControls, undefined)

  assert.equal(uiControlsFor({ config: { desktop: true, guide: false }, axContext: axCtx, axDelta: sparse }), null)
})
