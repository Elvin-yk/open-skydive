import test from 'node:test'
import assert from 'node:assert/strict'
import { createAxContext, modelAction } from '../src/actions.mjs'
import { axInstructions, readbackAxAction as coreReadbackAxAction } from '../src/ax-state.mjs'
import { isEligibleAxPlan, observeDesktopFrame, readbackAxAction } from '../desktop/ax.mjs'
import { axInstructions as desktopAxInstructions, requestText } from '../desktop/vision.mjs'

function makeObs({
  observationId = 'obs-1',
  windowId = 'win-1',
  candidates = [],
  bindings = {},
  sensitiveFocused = false,
  sensitiveBoundaryUnknown = false,
  protectedRects = [],
} = {}) {
  const fullBindings = { ...bindings }
  for (const c of candidates) {
    if (!fullBindings[c.id]) {
      fullBindings[c.id] = {
        id: c.id,
        windowId,
        rawRect: { x: c.x, y: c.y, width: c.width || 40, height: c.height || 24 },
      }
    }
  }
  return {
    observationId,
    windowId,
    candidates,
    bindings: fullBindings,
    sensitiveFocused,
    sensitiveBoundaryUnknown,
    protectedRects,
  }
}

test('isEligibleAxPlan enables AX/UIA for both single-brain and dual-brain/prelocate desktop vision', () => {
  const base = {
    config: { desktop: true, axTree: true, mode: 'vision', modelSlot: 'gemini', brain: 'single', prelocate: false, localOcr: false },
  }
  assert.equal(isEligibleAxPlan(base, { textOnly: false }), true)
  assert.equal(isEligibleAxPlan({ config: { ...base.config, brain: 'dual', prelocate: true } }, { textOnly: false }), true)
  assert.equal(isEligibleAxPlan({ config: { ...base.config, axTree: false } }, { textOnly: false }), false)
  assert.equal(isEligibleAxPlan({ config: { ...base.config, localOcr: true } }, { textOnly: false }), false)
  assert.equal(isEligibleAxPlan({ ...base, reviewing: true }, { textOnly: false }), false)
  assert.equal(isEligibleAxPlan(base, { textOnly: true }), false)
})

test('readbackAxAction reports deterministic state changes, disappearance, and unchanged no-ops', () => {
  const prior = makeObs({
    observationId: 'o1',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Enable Turbo', x: 200, y: 300, width: 80, height: 24, checked: false },
      { id: 'c2', role: 'combobox', name: 'Font', x: 400, y: 120, width: 100, height: 28, expanded: false },
      { id: 'c3', role: 'textbox', name: 'Title', x: 500, y: 200, width: 200, height: 30, focused: true, value: '' },
      { id: 'c4', role: 'button', name: 'Close', x: 700, y: 100, width: 60, height: 28 },
    ],
  })
  const next = makeObs({
    observationId: 'o2',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Enable Turbo', x: 200, y: 300, width: 80, height: 24, checked: true },
      { id: 'c2', role: 'combobox', name: 'Font', x: 400, y: 120, width: 100, height: 28, expanded: false },
      { id: 'c3', role: 'textbox', name: 'Title', x: 500, y: 200, width: 200, height: 30, focused: true, value: 'Q1 Report' },
    ],
  })

  // 1. Checkbox toggled by coordinate click -> changed
  const checked = readbackAxAction(prior, next, { name: 'click', x: 205, y: 302 })
  assert.equal(checked.status, 'changed')
  assert.match(checked.control, /checkbox "Enable Turbo"/)
  assert.deepEqual(checked.changes, ['checked: false -> true'])

  // 2. Combobox click had no effect -> unchanged
  const noop = readbackAxAction(prior, next, { name: 'click', x: 400, y: 120 })
  assert.equal(noop.status, 'unchanged')
  assert.deepEqual(noop.changes, [])

  // 3. Textbox type readback -> value changed
  const typed = readbackAxAction(prior, next, { name: 'type', text: 'Q1 Report' })
  assert.equal(typed.status, 'changed')
  assert.deepEqual(typed.changes, ['value: "" -> "Q1 Report"'])

  // 4. Dialog button disappeared after click -> disappeared
  const closed = readbackAxAction(prior, next, { name: 'click', x: 700, y: 100 })
  assert.equal(closed.status, 'disappeared')
})

test('readbackAxAction enforces privacy redlines for password fields, protectedRects, and cross-window focus', () => {
  const secretPrior = makeObs({
    candidates: [{ id: 'p1', role: 'AXSecureTextField', name: 'Password', x: 300, y: 300, width: 160, height: 30, focused: true, value: 'abc' }],
  })
  const secretNext = makeObs({
    candidates: [{ id: 'p1', role: 'AXSecureTextField', name: 'Password', x: 300, y: 300, width: 160, height: 30, focused: true, value: 'abcdef' }],
  })
  assert.equal(readbackAxAction(secretPrior, secretNext, { name: 'click', x: 300, y: 300 }), null)

  const focusedSensitiveNext = makeObs({
    sensitiveFocused: true,
    candidates: [{ id: 'c1', role: 'checkbox', name: 'Remember', x: 200, y: 200, width: 60, height: 24, checked: true }],
  })
  assert.equal(
    readbackAxAction(
      makeObs({ candidates: [{ id: 'c1', role: 'checkbox', name: 'Remember', x: 200, y: 200, width: 60, height: 24, checked: false }] }),
      focusedSensitiveNext,
      { name: 'click', x: 200, y: 200 },
    ),
    null,
  )

  const protectedNext = makeObs({
    protectedRects: [{ rawRect: { x: 190, y: 190, width: 80, height: 40 } }],
    candidates: [{ id: 'c1', role: 'checkbox', name: 'Vault', x: 200, y: 200, width: 60, height: 24, checked: true }],
  })
  assert.equal(
    readbackAxAction(
      makeObs({ candidates: [{ id: 'c1', role: 'checkbox', name: 'Vault', x: 200, y: 200, width: 60, height: 24, checked: false }] }),
      protectedNext,
      { name: 'click', x: 200, y: 200 },
    ),
    null,
  )

  // Cross-window change must return null instead of mismatched readback
  assert.equal(
    readbackAxAction(
      makeObs({ windowId: 'win-a', candidates: [{ id: 'c1', role: 'checkbox', name: 'X', x: 200, y: 200, checked: false }] }),
      makeObs({ windowId: 'win-b', candidates: [{ id: 'c1', role: 'checkbox', name: 'X', x: 200, y: 200, checked: true }] }),
      { name: 'click', x: 200, y: 200 },
    ),
    null,
  )
})

test('observeDesktopFrame confirms subtle checkbox click via AX readback and injects lastActionReadback into requestText', async () => {
  const priorObs = makeObs({
    observationId: 'o1',
    candidates: [{ id: 'c1', role: 'checkbox', name: 'Bold', x: 120, y: 80, width: 32, height: 24, checked: false }],
  })
  const nextObs = makeObs({
    observationId: 'o2',
    candidates: [{ id: 'c1', role: 'checkbox', name: 'Bold', x: 120, y: 80, width: 32, height: 24, checked: true }],
  })

  let recordedReadback = null
  let recordedObs = null
  const task = {
    history: [{ name: 'click', x: 120, y: 80 }],
    priorEvidence: { tag: 'before' },
    lastAxObservation: priorObs,
    flow: true,
    config: { desktop: true, axTree: true, localOcr: false, guide: false, brain: 'single' },
    inputAt: performance.now() - 200,
    async observeAfterInput(capture, _digest, sufficient) {
      const sample = await capture()
      sufficient(sample)
      return sample
    },
    recordEvidence() {},
    recordAxReadback(rb) {
      recordedReadback = rb
    },
    recordObservation(obs) {
      recordedObs = obs
    },
  }

  await observeDesktopFrame({
    task,
    signal: AbortSignal.timeout(3000),
    hasControl: true,
    captureSample: async () => ({ frame: 'data:image/jpeg;base64,AA==', observation: nextObs }),
    digest: () => 'h2',
    describeFrame: () => ({ tag: 'after' }),
    // Simulate sub-threshold pixel change (pixel compare says not relevant)
    compare: () => ({ changed: false, target: false, body: false, relevant: false }),
  })

  assert.equal(recordedReadback?.status, 'changed')
  assert.deepEqual(recordedReadback?.changes, ['checked: false -> true'])
  assert.equal(recordedObs, nextObs)

  // Verify requestText includes lastActionReadback
  const payload = JSON.parse(
    requestText({
      goal: 'Toggle Bold',
      config: { desktop: true, guide: false },
      history: [{ name: 'click', x: 120, y: 80 }],
      rounds: 2,
      axReadback: recordedReadback,
    }),
  )
  assert.equal(payload.lastActionReadback.status, 'changed')
  assert.deepEqual(payload.lastActionReadback.changes, ['checked: false -> true'])
})

test('src/ax-state.mjs resolves modelAction() axTarget symbol even when another smaller control overlaps its coordinates', () => {
  assert.equal(coreReadbackAxAction, readbackAxAction)
  assert.equal(desktopAxInstructions, axInstructions)

  const prior = makeObs({
    observationId: 'obs-sym-1',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Outer Toggle', x: 200, y: 200, width: 120, height: 40, checked: false },
      { id: 'c2', role: 'button', name: 'Inner Badge', x: 200, y: 200, width: 16, height: 16 },
    ],
  })
  const next = makeObs({
    observationId: 'obs-sym-2',
    candidates: [
      { id: 'c1', role: 'checkbox', name: 'Outer Toggle', x: 200, y: 200, width: 120, height: 40, checked: true },
      { id: 'c2', role: 'button', name: 'Inner Badge', x: 200, y: 200, width: 16, height: 16 },
    ],
  })

  const ctx = createAxContext(prior)
  const resolved = modelAction({ name: 'click', target: 'c1' }, null, ctx)
  assert.equal(resolved.target, undefined)

  // Coordinate-only fallback would pick smaller c2 ("Inner Badge"); axTarget symbol must pick c1.
  const rb = readbackAxAction(prior, next, resolved)
  assert.equal(rb?.status, 'changed')
  assert.match(rb?.control ?? '', /checkbox "Outer Toggle" \(c1\)/)
  assert.deepEqual(rb?.changes, ['checked: false -> true'])
})
