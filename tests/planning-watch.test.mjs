import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { isTargetUnmasked, visualEvidence } from '../desktop/capture.mjs'
import { checkStability, verifyBatchStep, watchPlanning } from '../desktop/planning-watch.mjs'
import { PlanningTurn, StalePlan } from '../src/planning-turn.mjs'
import { actionRisk, observedLabel, ocrTarget } from '../src/actions.mjs'
import { defaults, Session } from '../src/session.mjs'

function picture(kind = 'base', width = 160) {
  const height = 100
  const bitmap = Buffer.alloc(width * height * 4, 255)
  for (let y = 0; y < height; ++y) {
    for (let x = 0; x < width; ++x) {
      const ink = kind !== 'covered' && Math.abs(x - 80) <= 4 && Math.abs(y - 50) <= 2
      const clock = kind === 'clock' && x < 8 && y < 5
      const modal = kind === 'modal' && x > 20 && x < 140 && y > 22 && y < 80
      const ring = kind === 'preview' && Math.abs(Math.hypot(x - 80, y - 50) - 5) < 1
      const value = ink || clock || modal || ring ? 24 : 240
      bitmap.fill(value, (y * width + x) * 4, (y * width + x) * 4 + 3)
    }
  }
  const source = { getSize: () => ({ width, height }), toBitmap: () => bitmap, isEmpty: () => false }
  return visualEvidence({ createFromDataURL: () => source }, 'frame')
}

const click = { name: 'click', x: 500, y: 500 }
const base = picture()
const stable = {
  initialFocus: 'window',
  focus: () => 'window',
  baseline: base,
  action: () => click,
  signal: new AbortController().signal,
  evidence: (f) => f,
  intervalMs: 10,
}

test('noise at the edge is ignored, but a new dialog, target occlusion, missing pixels or resize revokes once', async () => {
  for (const [frame, reason] of [
    [picture('modal'), 'body'],
    [picture('covered'), 'target'],
    [picture('base', 200), 'display'],
    [null, 'capture'],
  ]) {
    const events = []
    let next = picture('clock')
    const watcher = watchPlanning({ ...stable, read: async () => next, invalidate: (r) => events.push(r) })
    await watcher.check()
    assert.deepEqual(events, [])
    next = frame
    await watcher.check()
    await watcher.check()
    assert.deepEqual(events, [reason])
  }
})

test('a preview poll still invalidates a pending approval when a dialog appears', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reasons = []
  const watcher = watchPlanning({
    ...stable,
    action: () => undefined, // the preview covers the target
    poll: () => picture('modal'),
    read: () => base,
    invalidate: (reason) => reasons.push(reason),
  })
  t.mock.timers.tick(stable.intervalMs)
  await watcher.check()
  assert.deepEqual(reasons, ['body'])
})

test('a local preview poll never substitutes for the clean final check or batch verification', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reads = []
  const frame = Promise.withResolvers()
  const watcher = watchPlanning({
    ...stable,
    poll: () => {
      reads.push('poll')
      return frame.promise
    },
    read: () => {
      reads.push('clean')
      return base
    },
    invalidate: assert.fail,
  })
  t.after(() => watcher.stop())
  t.mock.timers.tick(stable.intervalMs)
  assert.deepEqual(reads, ['poll'])
  const final = watcher.check()
  frame.resolve(base)
  await final
  assert.equal((await watcher.verifyBatch(click)).ok, true)
  assert.deepEqual(reads, ['poll', 'clean', 'clean'])
})

test('the final check acquires after an earlier in-flight sample and evaluates the newly known target', async () => {
  let target,
    calls = 0,
    busy = false
  const events = []
  const first = Promise.withResolvers()
  const watcher = watchPlanning({
    ...stable,
    action: () => target,
    invalidate: (r) => events.push(r),
    async read() {
      assert(!busy)
      busy = true
      const frame = ++calls === 1 ? await first.promise : picture('covered')
      busy = false
      return frame
    },
  })
  const inFlight = watcher.check()
  target = click
  const final = watcher.check()
  first.resolve(base)
  await Promise.all([inFlight, final])
  assert.equal(calls, 2)
  assert.deepEqual(events, ['target'])
})

test('approval waits for a pending poll before the desktop target recheck', { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const changed of [true, false]) {
    const poll = Promise.withResolvers()
    const review = Promise.withResolvers()
    const events = []
    let polling = false, plans = 0
    const session = new Session({
      focusToken: stable.focus,
      preview() {},
      watchPlanning(options) {
        return watchPlanning({
          ...stable,
          ...options,
          async read() {
            if (!session.approval) return base
            polling = true
            await poll.promise
            polling = false
            return base
          },
        })
      },
      async plan(task) {
        if (++plans > 1) {
          await task.observeAfterInput(async () => 'after', String)
          return [{ name: 'done', text: 'checked' }]
        }
        task.recordEvidence(base)
        task.observe({ hash: 'before' })
        task.watchFrame('screen')
        return [click]
      },
      recheck() {
        // Electron coalesces identical getSources requests until the first one settles.
        events.push(polling ? 'reused' : 'fresh')
        if (!polling && changed) throw new StalePlan('target')
      },
      perform() { events.push('click') },
    }, (state) => {
      if (state.phase === 'review') review.resolve(state.id)
    })
    session.config = { ...defaults, desktop: true, mode: 'vision', brain: 'single', askPolicy: 'always', quick: false }
    const work = session.submit('Click the button')
    const id = await review.promise
    t.mock.timers.tick(stable.intervalMs)
    assert.equal(polling, true)
    session.review(id, true)
    await new Promise(setImmediate)
    assert.deepEqual(events, [])
    poll.resolve()
    await new Promise(setImmediate)
    t.mock.timers.tick(500)
    await work
    assert.equal(session.state.phase, 'done')
    assert.deepEqual(events, changed ? ['fresh'] : ['fresh', 'click'])
  }
})

test('a stopped watcher can never invalidate the next plan even when capture ignores cancellation', async () => {
  const read = Promise.withResolvers(),
    events = []
  const controller = new AbortController()
  let child
  const watcher = watchPlanning({
    ...stable,
    signal: controller.signal,
    invalidate: (r) => events.push(r),
    read(signal) {
      child = signal
      return read.promise
    },
  })
  const sampling = watcher.check()
  controller.abort()
  assert(child.aborted)
  read.resolve(picture('modal'))
  await sampling
  assert.deepEqual(events, [])
})

test(
  'a real sampler invalidates during inference and schedules a new plan before a delayed old reply',
  { timeout: 2000 },
  async () => {
    let active = base,
      captures = 0,
      plans = 0
    const never = Promise.withResolvers()
    const inputs = []
    const session = new Session(
      {
        focusToken: stable.focus,
        watchPlanning(options) {
          return watchPlanning({
            ...stable,
            ...options,
            baseline: active,
            read: async () => {
              captures++
              return active
            },
          })
        },
        async plan(task, signal) {
          task.watchFrame('screen')
          if (++plans === 1) {
            const result = await never.promise
            signal.throwIfAborted()
            return result
          }
          return [{ name: 'done', text: 'Dialog visible' }]
        },
        perform: (a) => inputs.push(a),
      },
      () => {},
    )
    session.config = { ...defaults, desktop: true, mode: 'vision', quick: false }
    const job = session.submit('Describe the current page')
    await sleep(35)
    assert(captures > 0)
    active = picture('modal')
    await sleep(55)
    assert.equal(plans, 2)
    never.resolve([click])
    await job
    assert.equal(session.state.text, 'Dialog visible')
    assert.deepEqual(inputs, [])
    const stopped = captures
    await sleep(32)
    assert.equal(captures, stopped)
  },
)

test('a focus switch before or during capture pauses the turn without inspecting another window', async () => {
  for (const early of [false, true]) {
    const events = []
    let token = early ? 'elsewhere' : 'window'
    let reads = 0
    const watcher = watchPlanning({
      ...stable,
      focus: () => token,
      invalidate: (r) => events.push(r),
      async read() {
        reads++
        token = 'elsewhere'
        return base
      },
      evidence() {
        throw Error('unexpected pixels')
      },
    })
    await watcher.check()
    assert.equal(reads, early ? 0 : 1)
    assert.deepEqual(events, ['focus'])
  }
})

test('a desktop mark cannot revoke its own stream, but a changed body or a subsequent click still can', async () => {
  for (const reason of ['target', 'body']) {
    const turn = new PlanningTurn(new AbortController().signal)
    const mark = { name: 'mark', x: 500, y: 500 }
    let frame = base
    turn.watch(options => watchPlanning({ ...stable, ...options, read: async () => frame }))
    try {
      const plan = await turn.stream(async notify => {
        notify(mark, 0)
        await turn.watcher.check()
        turn.signal.throwIfAborted()
        return [mark]
      }, turn.signal, false, {
        draw: () => { frame = picture('preview') },
        clear() {},
      })
      turn.select(plan)
      await turn.check(mark)
      if (reason === 'body') frame = picture('modal')
      await assert.rejects(turn.check(reason === 'body' ? mark : click), e => e.reason === reason)
    } finally {
      turn.abort()
    }
  }
})

test('ordinary clicks tolerate minor distant activity and blinking text carets while sensitive actions stay strict', async () => {
  // Construct a 768x512 textured input field at center + a ~4.5% distant activity band spanning 4 grid cells.
  const paintField = (mode) => {
    const width = 768,
      height = 512
    const bitmap = Buffer.alloc(width * height * 4, 248)
    for (let y = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x) {
        const border = (y === 246 || y === 266) && x >= 364 && x <= 404
        const placeholder = y >= 253 && y <= 259 && x >= 372 && x <= 394 && (x + y) % 3 === 0
        const caret = mode === 'caret' && x === 370 && y >= 251 && y <= 261
        // 4.5% distant band in top-left/mid-left cells (outside the center target box).
        const sideFeed = mode === 'sideFeed' && x >= 80 && x < 240 && y >= 60 && y < 170
        if (mode === 'mask' && x >= 376 && x <= 386 && y >= 254 && y <= 263) {
          bitmap.set([239, 233, 228], (y * width + x) * 4)
        } else if (mode === 'dot' && x === 380 && y === 261) {
          bitmap.fill(16, (y * width + x) * 4, (y * width + x) * 4 + 3)
        } else if (border || placeholder || caret || sideFeed) {
          const v = sideFeed ? 110 : 28
          bitmap.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3)
        }
      }
    }
    const source = { getSize: () => ({ width, height }), toBitmap: () => bitmap, isEmpty: () => false }
    return visualEvidence({ createFromDataURL: () => source }, 'frame-' + mode)
  }
  const fieldBase = paintField('base')
  const fieldCaret = paintField('caret')
  const fieldSide = paintField('sideFeed')

  const inspect = async (next, candidate, options) => {
    const events = []
    const watcher = watchPlanning({
      ...stable,
      baseline: fieldBase,
      action: () => candidate,
      read: async () => next,
      invalidate: (r) => events.push(r),
      ...options,
    })
    await watcher.check()
    watcher.stop()
    return events
  }

  assert.deepEqual(await inspect(fieldCaret, click), [])
  assert.deepEqual(await inspect(fieldSide, click), [])
  assert.deepEqual(await inspect(fieldSide, undefined), [])
  assert.deepEqual(await inspect(paintField('mask'), click), ['target'])
  assert.deepEqual(await inspect(paintField('dot'), click), ['target'])
  assert.deepEqual(await inspect(fieldCaret, click, { strict: () => true }), ['target'])
  assert.deepEqual(await inspect(fieldSide, undefined, { strict: () => true }), ['body'])
  for (const candidate of [
    { ...click, messageReview: { recipient: 'Team', text: 'Hello' } },
    { ...click, review: 'Confirm' },
    { ...click, [observedLabel]: 'Delete' },
    { ...click, [ocrTarget]: 'Settings' },
    { ...click, [actionRisk]: 'needs_review' },
    { ...click, name: 'rightClick' },
    { ...click, name: 'doubleClick' },
  ]) {
    assert.deepEqual(await inspect(fieldCaret, candidate), ['target'])
    assert.deepEqual(await inspect(fieldSide, candidate), ['body'])
  }
  assert.deepEqual(await inspect(fieldSide, { name: 'key', key: 'enter' }), ['body'])
  assert.deepEqual(await inspect(fieldSide, { name: 'type', text: 'draft' }), ['body'])
})

test('a hanging capture releases the final check and invalidates exactly once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const timedOut = []
  const capture = Promise.withResolvers()
  const hanging = watchPlanning({
    ...stable,
    captureTimeoutMs: 30,
    read: () => capture.promise,
    invalidate: (r) => timedOut.push(r),
  })
  const check = hanging.check()
  t.mock.timers.tick(30)
  assert.deepEqual(timedOut, ['capture_timeout'])
  await check
  capture.resolve(picture('modal'))
  await hanging.check()
  assert.deepEqual(timedOut, ['capture_timeout'])
})

test('auto-rotating hero carousel (~18% screen area) does not abort inference or ordinary click, and continuous >35% video re-observes once then completes without infinite retry loop', async () => {
  // Simulate Bilibili layout (768x512): static top-left "热门" icon at (100, 380) -> px (77, 195),
  // plus a 36% x 46% (~16.6%) hero carousel below it that switches slides mid-inference.
  const paintBilibili = (slide = 0, bigVideo = false, coverTarget = false) => {
    const width = 768,
      height = 512
    const bitmap = Buffer.alloc(width * height * 4, 248)
    for (let y = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x) {
        const hotIcon =
          !coverTarget &&
          Math.abs(x - 77) <= 10 &&
          Math.abs(y - 195) <= 10 &&
          ((x + y) % 3 === 0 || Math.abs(x - 77) === 10 || Math.abs(y - 195) === 10)
        const inCarousel = x >= 24 && x < 300 && y >= 235 && y < 470
        const inBigVideo = bigVideo && x >= 24 && x < 540 && y >= 235 && y < 485
        if (coverTarget && Math.abs(x - 77) <= 12 && Math.abs(y - 195) <= 12) {
          bitmap.fill(90, (y * width + x) * 4, (y * width + x) * 4 + 3)
        } else if (hotIcon) {
          bitmap.set([92, 78, 235], (y * width + x) * 4)
        } else if (inCarousel || inBigVideo) {
          const val = slide === 0 ? 42 : slide === 1 ? 185 : 112
          bitmap.fill(val, (y * width + x) * 4, (y * width + x) * 4 + 3)
        }
      }
    }
    const source = { getSize: () => ({ width, height }), toBitmap: () => bitmap, isEmpty: () => false }
    return visualEvidence({ createFromDataURL: () => source }, `bili-${slide}-${bigVideo}-${coverTarget}`)
  }

  const hotClick = { name: 'click', x: 100, y: 381 }
  const slide0 = paintBilibili(0)
  const slide1 = paintBilibili(1)

  // 1. ~16.6% Bilibili hero carousel switching mid-inference triggers ZERO retries.
  {
    const events = []
    let current = slide0
    const watcher = watchPlanning({
      ...stable,
      baseline: slide0,
      action: () => undefined,
      read: async () => current,
      invalidate: (r) => events.push(r),
    })
    current = slide1
    await watcher.check()
    assert.deepEqual(events, [])
    watcher.stop()

    const clickEvents = []
    const clickWatcher = watchPlanning({
      ...stable,
      baseline: slide0,
      action: () => hotClick,
      read: async () => slide1,
      invalidate: (r) => clickEvents.push(r),
    })
    await clickWatcher.check()
    assert.deepEqual(clickEvents, [])
    clickWatcher.stop()
  }

  // 2. Oversized >33% continuously playing video re-observes at most ONCE in Session, then clicks static target cleanly;
  //    but if the target itself gets covered, target check still fails closed!
  {
    let frameIndex = 0
    const videoFrames = [paintBilibili(0, true), paintBilibili(1, true), paintBilibili(2, true)]
    let activeFrame = videoFrames[0]
    let plans = 0
    const performed = []
    const session = new Session(
      {
        focusToken: stable.focus,
        watchPlanning(options) {
          return watchPlanning({
            ...stable,
            ...options,
            baseline: options.baseline,
            read: async () => activeFrame,
          })
        },
        recheck: async () => {},
        async plan(task, signal) {
          const captured = activeFrame
          task.recordEvidence(captured)
          task.observe({ hash: 'v' + frameIndex })
          task.watchFrame('screen')
          plans++
          // Advance the large video frame mid-inference on every turn!
          frameIndex = (frameIndex + 1) % videoFrames.length
          activeFrame = videoFrames[frameIndex]
          await sleep(25)
          signal.throwIfAborted()
          return task.history.length ? [{ name: 'done', text: '已点击热门' }] : [hotClick]
        },
        perform: (a) => performed.push(a),
      },
      (s) => {
        if (s.phase === 'review') queueMicrotask(() => session.review(s.id, true))
      },
    )
    session.config = { ...defaults, desktop: true, mode: 'vision', askPolicy: 'smart', quick: false }
    await session.submit('点击热门')
    assert.equal(session.state.phase, 'done')
    assert.equal(performed.length, 1)
    assert.equal(plans, 3) // Turn 1 re-observes once on body -> Turn 2 tolerates dynamic body & clicks -> Turn 3 returns done

    // Even with tolerateDynamicBody: true, target occlusion is still caught immediately.
    const occludedEvents = []
    const occludedWatcher = watchPlanning({
      ...stable,
      baseline: videoFrames[0],
      action: () => hotClick,
      tolerateDynamicBody: () => true,
      read: async () => paintBilibili(1, true, true),
      invalidate: (r) => occludedEvents.push(r),
    })
    await occludedWatcher.check()
    occludedWatcher.stop()
    assert.deepEqual(occludedEvents, ['target'])
  }
})

test('dynamic video preview / danmaku inside click target re-observes once then relaxes for low-risk unmasked clicks while keeping strict/masked/focus guards', async () => {
  // Simulate Bilibili anime card (768x512) at center (500, 500) -> px (384, 256),
  // where hover preview video + rolling danmaku continuously repaint pixels inside targetArea.
  const paintAnimeCard = (frameIdx = 0, { maskPanel = false } = {}) => {
    const width = 768,
      height = 512
    const bitmap = Buffer.alloc(width * height * 4, 246)
    for (let y = 0; y < height; ++y) {
      for (let x = 0; x < width; ++x) {
        if (maskPanel && x >= 360 && x <= 410 && y >= 240 && y <= 272) {
          // Panel mask colour #e4e9ef -> BGR [239, 233, 228]
          bitmap.set([239, 233, 228], (y * width + x) * 4)
          continue
        }
        const inCard = x >= 330 && x <= 438 && y >= 216 && y <= 296
        if (inCard) {
          const border = x === 330 || x === 438 || y === 216 || y === 296
          const danmaku = Math.abs(y - (232 + ((frameIdx * 11) % 44))) <= 3 && ((x + frameIdx * 17) % 9 < 5)
          const motion = ((x * 3 + y * 5 + frameIdx * 53) % 180) + 30
          const val = border ? 24 : danmaku ? 250 : motion
          bitmap.fill(val, (y * width + x) * 4, (y * width + x) * 4 + 3)
        }
      }
    }
    const source = { getSize: () => ({ width, height }), toBitmap: () => bitmap, isEmpty: () => false }
    return visualEvidence({ createFromDataURL: () => source }, `anime-${frameIdx}-${maskPanel}`)
  }

  const cardClick = { name: 'click', x: 500, y: 500 }
  const f0 = paintAnimeCard(0)
  const f1 = paintAnimeCard(1)
  const f2 = paintAnimeCard(2)
  const fMasked = paintAnimeCard(1, { maskPanel: true })

  assert.equal(isTargetUnmasked(f0, cardClick), true)
  assert.equal(isTargetUnmasked(fMasked, cardClick), false)

  // Default checkStability rejects dynamic video inside targetArea on first observation,
  // then accepts when tolerateDynamicTarget is enabled for low-risk unmasked clicks.
  assert.equal(checkStability({ baseline: f0, current: f1, action: cardClick }).reason, 'target')
  assert.equal(
    checkStability({ baseline: f0, current: f1, action: cardClick, tolerateDynamicTarget: true }).stable,
    true,
  )

  // Strict / non-relaxed / masked / focusChanged / resized cases MUST still fail closed!
  assert.equal(
    checkStability({ baseline: f0, current: f1, action: cardClick, strict: true, tolerateDynamicTarget: true }).reason,
    'target',
  )
  assert.equal(
    checkStability({
      baseline: f0,
      current: f1,
      action: { ...cardClick, [actionRisk]: 'needs_review' },
      tolerateDynamicTarget: true,
    }).reason,
    'target',
  )
  assert.equal(
    checkStability({
      baseline: f0,
      current: f1,
      action: { ...cardClick, name: 'doubleClick' },
      tolerateDynamicTarget: true,
    }).reason,
    'target',
  )
  assert.equal(
    checkStability({ baseline: f0, current: fMasked, action: cardClick, tolerateDynamicTarget: true }).reason,
    'target',
  )
  assert.equal(
    checkStability({
      baseline: f0,
      current: f1,
      action: cardClick,
      focusChanged: true,
      tolerateDynamicTarget: true,
    }).reason,
    'focus',
  )
  const batchOk = await verifyBatchStep({
    signal: new AbortController().signal,
    read: async () => f2,
    focus: () => 'window',
    initialFocus: 'window',
    baseline: f0,
    action: cardClick,
    tolerateDynamicTarget: true,
  })
  assert.equal(batchOk.ok, true)

  // End-to-end Session loop: continuous target-patch video re-observes once on StalePlan('target'),
  // succeeds on attempt 2 (instead of exhausting 8 retries), and resets dynamicTarget=false on Step 2!
  const staticSecondClick = { name: 'click', x: 120, y: 120 }
  let idx = 0
  const frames = [f0, f1, f2, paintAnimeCard(3), paintAnimeCard(4)]
  let active = frames[0]
  let plans = 0
  const recheckOpts = []
  const performed = []
  const session = new Session(
    {
      focusToken: stable.focus,
      watchPlanning(options) {
        return watchPlanning({
          ...stable,
          ...options,
          baseline: options.baseline,
          read: async () => active,
        })
      },
      async recheck(before, a, _signal, _compact, options = {}) {
        recheckOpts.push({ x: a.x, ...options })
        if (a.x === 500 && !options.tolerateDynamicTarget) {
          throw Object.assign(Error('target'), { reason: 'target' })
        }
        assert.equal(isTargetUnmasked(before, a) && isTargetUnmasked(active, a), true)
      },
      async plan(task, signal) {
        if (task.history.length === 1) active = f0
        else if (task.history.length === 2) active = f2
        task.recordEvidence(active)
        task.observe({ hash: `anime-${idx}-${task.history.length}` })
        task.watchFrame('screen')
        plans++
        if (task.history.length === 0) {
          idx = (idx + 1) % frames.length
          active = frames[idx]
        }
        await sleep(20)
        signal.throwIfAborted()
        if (task.history.length === 0) return [cardClick]
        if (task.history.length === 1) return [staticSecondClick]
        return [{ name: 'done', text: '已打开番剧' }]
      },
      perform: (a) => performed.push(a),
    },
    () => {},
  )
  session.config = { ...defaults, desktop: true, mode: 'vision', askPolicy: 'turbo', quick: false }
  await session.submit('点击第一个番剧卡片')
  assert.equal(session.state.phase, 'done')
  assert.equal(performed.length, 2)
  assert.equal(plans, 4) // Plan 1 StalePlan('target') -> Plan 2 dynamic click -> Plan 3 static click (dynamicTarget reset!) -> Plan 4 done
  assert.deepEqual(recheckOpts, [
    { x: 500, strict: false, tolerateDynamicTarget: true },
    { x: 120, strict: false, tolerateDynamicTarget: false },
  ])
})

test('per-step approval rechecks blank inputs and keeps strict verification for flagged clicks', async () => {
  const click = { name: 'click', x: 500, y: 400 }
  const flaggedClick = { ...click, y: 600, review: 'Verify the highlighted target' }
  const actions = [click, flaggedClick, { name: 'done', text: '完成' }]
  const evidence = {}
  const checked = []
  const performed = []
  const approved = []
  const session = new Session(
    {
      focusToken: () => 1,
      async plan(task) {
        task.recordEvidence(evidence)
        task.observe({ hash: String(performed.length) })
        return [actions[performed.length]]
      },
      recheck(before, action, _signal, _compact, { strict }) {
        assert.equal(before, evidence)
        assert.equal(approved.length, performed.length + 1)
        checked.push({ y: action.y, strict })
      },
      perform: (action) => performed.push(action),
    },
    (state) => {
      if (state.phase !== 'review') return
      approved.push(state.id)
      queueMicrotask(() => session.review(state.id, true))
    },
  )
  session.config = { ...defaults, desktop: true, mode: 'vision', askPolicy: 'always', quick: false }
  await session.submit('点击两个输入区域')
  assert.equal(session.state.phase, 'done', session.state.text)
  assert.equal(approved.length, 2)
  assert.deepEqual(checked, [{ y: 400, strict: false }, { y: 600, strict: true }])
})
