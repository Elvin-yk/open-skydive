import test from 'node:test'
import assert from 'node:assert/strict'
import { detectAxWaitWakeup, isJitterOnlyTextChange, waitForAxWakeup } from '../desktop/ax.mjs'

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
      rawRect: { x: c.x ?? 100, y: c.y ?? 100, width: c.width ?? 80, height: c.height ?? 28 },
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

test('isJitterOnlyTextChange filters clocks, countdowns, and percentages while preserving semantic transitions', () => {
  assert.equal(isJitterOnlyTextChange('12:34:56', '12:34:57'), true)
  assert.equal(isJitterOnlyTextChange('09:05 AM', '09:06 AM'), true)
  assert.equal(isJitterOnlyTextChange('Resend code in 59s', 'Resend code in 58s'), true)
  assert.equal(isJitterOnlyTextChange('Downloading 42%', 'Downloading 43%'), true)
  assert.equal(isJitterOnlyTextChange('剩余 5 秒', '剩余 4 秒'), true)

  assert.equal(isJitterOnlyTextChange('Resend code in 1s', 'Resend code'), false)
  assert.equal(isJitterOnlyTextChange('Downloading 99%', 'Open File'), false)
  assert.equal(isJitterOnlyTextChange('Loading...', 'Submit'), false)
  assert.equal(isJitterOnlyTextChange('Order #1042', 'Order #1043'), false)
})

test('detectAxWaitWakeup ignores pre-existing state and clock jitter, and wakes on real AX control deltas', () => {
  const baseline = makeObs({
    observationId: 'b0',
    windowId: 'win-1',
    candidates: [
      { id: 'c1', role: 'button', name: '12:34:56', x: 900, y: 20 },
      { id: 'c2', role: 'button', name: 'Resend code in 59s', x: 200, y: 200 },
      { id: 'c3', role: 'checkbox', name: 'Auto-save', x: 200, y: 260, checked: false },
    ],
  })

  // Pre-existing state unchanged -> stays asleep
  assert.deepEqual(detectAxWaitWakeup(baseline, baseline), { woke: false })

  // Clock + countdown jitter (in-place and re-indexed) -> stays asleep
  const jitterOnly = makeObs({
    observationId: 'b1',
    windowId: 'win-1',
    candidates: [
      { id: 'c9', role: 'button', name: '12:34:57', x: 900, y: 20 },
      { id: 'c2', role: 'button', name: 'Resend code in 58s', x: 200, y: 200 },
      { id: 'c3', role: 'checkbox', name: 'Auto-save', x: 200, y: 260, checked: false },
    ],
  })
  assert.deepEqual(detectAxWaitWakeup(baseline, jitterOnly), { woke: false })

  // Countdown finishes to real semantic label -> wakes up
  const semanticLabel = makeObs({
    observationId: 'b2',
    windowId: 'win-1',
    candidates: [
      { id: 'c1', role: 'button', name: '12:34:58', x: 900, y: 20 },
      { id: 'c2', role: 'button', name: 'Resend code', x: 200, y: 200 },
      { id: 'c3', role: 'checkbox', name: 'Auto-save', x: 200, y: 260, checked: false },
    ],
  })
  const wokeLabel = detectAxWaitWakeup(baseline, semanticLabel)
  assert.equal(wokeLabel.woke, true)
  assert.equal(wokeLabel.reason, 'ax_delta')
  assert.equal(wokeLabel.delta.changed.length, 1)
  assert.equal(wokeLabel.delta.changed[0].name, 'Resend code')

  // State change (checked: false -> true) -> wakes up
  const stateChanged = makeObs({
    observationId: 'b3',
    windowId: 'win-1',
    candidates: [
      { id: 'c1', role: 'button', name: '12:34:57', x: 900, y: 20 },
      { id: 'c2', role: 'button', name: 'Resend code in 58s', x: 200, y: 200 },
      { id: 'c3', role: 'checkbox', name: 'Auto-save', x: 200, y: 260, checked: true },
    ],
  })
  const wokeState = detectAxWaitWakeup(baseline, stateChanged)
  assert.equal(wokeState.woke, true)
  assert.equal(wokeState.reason, 'ax_delta')
  assert.deepEqual(wokeState.delta.changed[0].changes, ['checked: false -> true'])

  // Newly added control -> wakes up
  const addedDialog = makeObs({
    observationId: 'b4',
    windowId: 'win-1',
    candidates: [
      ...baseline.candidates,
      { id: 'c4', role: 'button', name: 'Download Ready', x: 400, y: 300 },
    ],
  })
  const wokeAdded = detectAxWaitWakeup(baseline, addedDialog)
  assert.equal(wokeAdded.woke, true)
  assert.equal(wokeAdded.delta.added[0].name, 'Download Ready')

  // Window switch -> wakes up
  assert.deepEqual(detectAxWaitWakeup(baseline, makeObs({ windowId: 'win-2', candidates: [] })), {
    woke: true,
    reason: 'window_changed',
  })

  // Sensitive focus transition -> wakes up
  assert.deepEqual(
    detectAxWaitWakeup(baseline, makeObs({ windowId: 'win-1', candidates: baseline.candidates, sensitiveFocused: true })),
    { woke: true, reason: 'sensitive_changed' },
  )
})

test('waitForAxWakeup wakes early on real AX delta, sleeps through jitter, and falls back when AX is absent', async () => {
  const baseline = makeObs({
    observationId: 'w0',
    windowId: 'win-1',
    candidates: [{ id: 'c1', role: 'button', name: 'Timer 00:10', x: 100, y: 100 }],
  })

  let fakeNow = 0
  const fakeDelay = async (ms, signal) => {
    signal?.throwIfAborted?.()
    fakeNow += ms
  }

  // Poll 1: clock jitter only; Poll 2: real new button appears -> wakes at 300ms instead of 2000ms
  let polls = 0
  const resEarly = await waitForAxWakeup({
    ms: 2000,
    pollMs: 150,
    baseline,
    delayFn: fakeDelay,
    now: () => fakeNow,
    snapshot: async () => {
      polls++
      if (polls === 1) {
        return makeObs({
          observationId: 'w1',
          windowId: 'win-1',
          candidates: [{ id: 'c1', role: 'button', name: 'Timer 00:09', x: 100, y: 100 }],
        })
      }
      return makeObs({
        observationId: 'w2',
        windowId: 'win-1',
        candidates: [
          { id: 'c1', role: 'button', name: 'Timer 00:08', x: 100, y: 100 },
          { id: 'c2', role: 'button', name: 'Continue', x: 300, y: 300 },
        ],
      })
    },
  })
  assert.equal(resEarly.woke, true)
  assert.equal(resEarly.reason, 'ax_delta')
  assert.equal(resEarly.elapsedMs, 300)
  assert.equal(polls, 2)

  // Only jitter until timeout -> sleeps full 600ms
  fakeNow = 0
  let tick = 10
  const resTimeout = await waitForAxWakeup({
    ms: 600,
    pollMs: 150,
    baseline,
    delayFn: fakeDelay,
    now: () => fakeNow,
    snapshot: async () =>
      makeObs({
        observationId: `t-${tick}`,
        windowId: 'win-1',
        candidates: [{ id: 'c1', role: 'button', name: `Timer 00:0${--tick}`, x: 100, y: 100 }],
      }),
  })
  assert.equal(resTimeout.woke, false)
  assert.equal(resTimeout.reason, 'timeout')
  assert.equal(resTimeout.elapsedMs, 600)

  // No baseline -> clean timer fallback
  fakeNow = 0
  const resFallback = await waitForAxWakeup({
    ms: 500,
    baseline: null,
    delayFn: fakeDelay,
    now: () => fakeNow,
  })
  assert.equal(resFallback.woke, false)
  assert.equal(resFallback.reason, 'timer')
  assert.equal(resFallback.elapsedMs, 500)
})

test('an AX wait observing a region ignores other controls and wakes when its last control disappears', () => {
  const door = { id: 'c1', role: 'button', name: 'Door', x: 160, y: 220 }
  const clock = { id: 'c2', role: 'button', name: 'Pause', x: 800, y: 200 }
  const baseline = makeObs({ candidates: [door, clock] })
  const region = [100, 120, 300, 320]
  const onlySidebar = makeObs({ candidates: [door, { ...clock, name: 'Resume' }] })
  assert.deepEqual(detectAxWaitWakeup(baseline, onlySidebar, { region }), { woke: false })
  const doorGone = makeObs({ candidates: [clock] })
  assert.deepEqual(detectAxWaitWakeup(baseline, doorGone, { region }).delta.removed, ['c1:Door'])
})
