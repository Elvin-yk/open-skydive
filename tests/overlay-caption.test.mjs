import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createOverlayCaptureGuard, withOverlayHidden } from '../desktop/virtual-pointer.mjs'
import { besideSpot } from '../ui/ink.mjs'

test('text goes beside its subject, on a side that is on screen and free', () => {
  const view = { width: 1000, height: 800 }, size = { width: 200, height: 40 }
  const at = (x, y, taken) => besideSpot({ x, y, width: 100, height: 40 }, size, view, taken)
  assert.deepEqual(at(200, 200), [262, 180], 'right')
  assert.deepEqual(at(900, 200), [638, 180], 'left, near the right edge')
  assert.deepEqual(at(200, 780), [262, 756], 'kept on screen at the bottom')
  const right = { x: 310, y: 150, width: 300, height: 60 }
  assert.deepEqual(at(200, 200, [right]), [100, 232], 'below, when the panel is on the right')
  assert.deepEqual(at(200, 200, [right, { x: 0, y: 225, width: 600, height: 90 }]), [100, 128], 'above')
  // The panel grows when it shows the answer, so its whole column is left free when possible.
  const column = { x: 260, y: 0, width: 300, height: 800 }
  assert.deepEqual(besideSpot({ x: 200, y: 400, width: 100, height: 40 }, { width: 100, height: 40 }, view, [], [column]), [38, 380])
  assert.deepEqual(besideSpot({ x: 400, y: 400, width: 100, height: 40 }, { width: 100, height: 40 }, view, [], [column]), [462, 380])
  // A narrow screen has no free side, but the text still leaves its subject in view.
  const narrow = besideSpot({ x: 110, y: 100, width: 100, height: 40 }, size, { width: 220, height: 300 })
  assert.deepEqual(narrow, [10, 132])
  for (const [x, y] of [[0, 0], [1000, 0], [0, 800], [1000, 800]]) {
    const [left, top] = at(x, y)
    assert.ok(left >= 4 && top >= 4 && left + 200 <= 996 && top + 40 <= 796)
  }
})

test('marks arriving during a capture that hid nothing are reported as unguarded', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true, hideWindow() {}, restoreWindow() {} })
  assert.equal(guard.unguarded(), false)
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), true))
  assert.equal(guard.unguarded(), false)
})

test('a cancelled protected preview cannot block marks or release a later capture after reset', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true })
  const preview = { beginExposed: guard.beginExposed, endExposed: guard.endExposed }
  const old = Promise.withResolvers()
  const next = Promise.withResolvers()
  const owner = new AbortController()
  const reading = withOverlayHidden(preview, () => old.promise, owner.signal)
  await new Promise(setImmediate)
  assert.equal(guard.unguarded(), true)
  owner.abort(Error('capture timeout'))
  await assert.rejects(reading, /capture timeout/)
  assert.equal(guard.unguarded(), false)
  guard.reset()
  const current = withOverlayHidden(guard, () => next.promise)
  await new Promise(setImmediate)
  old.resolve('late')
  await new Promise(setImmediate)
  assert.equal(guard.unguarded(), true)
  next.resolve('current')
  assert.equal(await current, 'current')
  assert.equal(guard.unguarded(), false)
})

test('cancelling an ordinary read keeps new marks out of the pending native capture', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true })
  const frame = Promise.withResolvers()
  const owner = new AbortController()
  const reading = withOverlayHidden(guard, () => frame.promise, owner.signal)
  await new Promise(setImmediate)
  owner.abort()
  await new Promise(setImmediate)
  assert.equal(guard.unguarded(), true)
  frame.resolve('discarded')
  await reading
  assert.equal(guard.unguarded(), false)
})

test('a capture that hid nothing stays unguarded while a later one hides the overlay', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true, hideWindow() {}, restoreWindow() {}, settleMs: 0 })
  const first = Promise.withResolvers()
  const running = withOverlayHidden(guard, () => first.promise)
  await new Promise(setImmediate)
  guard.noteMark({ name: 'pointer', state: 'aim', x: 1, y: 1 })
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), true))
  first.resolve()
  await running
  assert.equal(guard.unguarded(), false)
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), false))
})

const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const between = (from, to) => {
  const start = main.indexOf(from)
  assert.ok(start >= 0, from)
  return main.slice(start, main.indexOf(to, start))
}

test('drawings wait for the last exposed capture and respect clears', async () => {
  const sent = []
  const overlay = { isDestroyed: () => false, webContents: { send: (_, a) => sent.push(a) } }
  const guard = createOverlayCaptureGuard({
    isAlive: () => true, settleMs: 0, onExposureEnd: () => flushOverlayMarks(),
  })
  const setup = new Function('overlayCaptureGuard', 'overlay', 'control', 'modelText',
    between('let overlayReady = false\n', '\nfunction answerDiscardedQuestion') +
    '\noverlayReady = true\nreturn { mark, flushOverlayMarks }')
  const { mark, flushOverlayMarks } = setup(guard, overlay, null, Symbol())
  const label = { name: 'mark', shape: 'label', live: true, beside: true, label: 'Total' }
  const previewMark = { name: 'mark', shape: 'circle', x: 50, y: 50, preview: true }
  await withOverlayHidden(guard, async () => {
    await withOverlayHidden(guard, async () => {
      mark(label)
      mark({ name: 'arrow', live: true })
    })
    mark(previewMark)
    assert.deepEqual(sent, [])
  })
  assert.deepEqual(sent.map((a) => a.label ?? (a.preview ? 'preview' : a.name)), ['Total', 'arrow', 'preview'])

  guard.reset()
  sent.length = 0
  await assert.rejects(withOverlayHidden(guard, async () => {
    mark(label)
    mark({ name: 'draw', live: true })
    mark(previewMark)
    mark({ name: 'clearPreview' })
    mark({ name: 'clear' })
    throw Error('capture cancelled')
  }), /capture cancelled/)
  assert.deepEqual(sent.map((a) => a.name), ['clearPreview', 'clear'])
})

test('loading the renderer mid-capture cannot replay stale pointers or control numbers', async () => {
  const sent = []
  const overlay = { isDestroyed: () => false, webContents: { send: (_, a) => sent.push(a) } }
  const guard = createOverlayCaptureGuard({ isAlive: () => true, onExposureEnd: () => flushOverlayMarks() })
  const setup = new Function('overlayCaptureGuard', 'overlay',
    between('let overlayReady = false\n', '\nfunction answerDiscardedQuestion') +
    '\nreturn { mark, flushOverlayMarks, ready() { overlayReady = true; flushOverlayMarks() } }')
  const { mark, flushOverlayMarks, ready } = setup(guard, overlay)
  const clear = { name: 'pointer', state: 'clear' }
  const numbers = { name: 'controlNumbers', items: [{ id: 2 }] }
  await withOverlayHidden(guard, async () => {
    mark({ name: 'pointer', state: 'aim', x: 10, y: 20 })
    mark({ name: 'controlNumbers', items: [{ id: 1 }] })
    ready()
    mark(clear)
    mark(numbers)
    assert.deepEqual(sent, [clear])
  })
  assert.deepEqual(sent, [clear, numbers])
})
