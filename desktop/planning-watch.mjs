import { actionRisk, canAutoRunOrdinary } from '../src/actions.mjs'
import { untilAbort } from '../src/planning-turn.mjs'
import { compareEvidence, inspectTarget, isTargetStable, isTargetUnmasked } from './capture.mjs'

const pointerClicks = new Set(['click', 'doubleClick', 'rightClick'])
const relaxedActions = new Set(['click', 'scroll', 'move'])

export function isRelaxedCandidate(candidate, isStrict) {
  if (isStrict) return false
  if (!candidate) return true
  return (
    relaxedActions.has(candidate.name) &&
    (!candidate[actionRisk] || candidate[actionRisk] === 'low') &&
    canAutoRunOrdinary(candidate)
  )
}

// Pure stability check against the planning baseline. Never reads pixels on its own.
export function checkStability({
  baseline,
  current,
  action,
  focusChanged = false,
  strict = false,
  tolerateDynamicBody = false,
  tolerateDynamicTarget = false,
  bodyFraction,
} = {}) {
  if (focusChanged) return { stable: false, reason: 'focus', change: null }
  if (!baseline || !current) return { stable: false, reason: 'capture', change: null }
  if (current.sourceWidth !== baseline.sourceWidth || current.sourceHeight !== baseline.sourceHeight) {
    return { stable: false, reason: 'display', change: null }
  }
  const relaxed = isRelaxedCandidate(action, strict)
  const allowDynamicTarget = Boolean(relaxed && tolerateDynamicTarget)
  const change = compareEvidence(baseline, current, action, {
    bodyFraction: bodyFraction ?? (relaxed ? 0.25 : 0.03),
  })
  if (change.body && !(!strict && tolerateDynamicBody)) return { stable: false, reason: 'body', change }
  if (allowDynamicTarget) {
    if (action?.x != null && (!isTargetUnmasked(baseline, action) || !isTargetUnmasked(current, action))) {
      return { stable: false, reason: 'target', change }
    }
    return { stable: true, reason: null, change }
  }
  if (change.target) return { stable: false, reason: 'target', change }
  if (pointerClicks.has(action?.name)) {
    if (inspectTarget(baseline, baseline, action)) {
      if (!inspectTarget(baseline, current, action, { tolerateCaret: relaxed })) {
        return { stable: false, reason: 'target', change }
      }
    } else if (!isTargetStable(baseline, current, action)) {
      return { stable: false, reason: 'target', change }
    }
  }
  return { stable: true, reason: null, change }
}

// Distinguish a genuine post-action visual change from edge clock/noise jitter.
export function hasVisibleProgress(before, after, action, options = {}) {
  if (!before || !after) return false
  if (before.sourceWidth !== after.sourceWidth || before.sourceHeight !== after.sourceHeight) return true
  return compareEvidence(before, after, action, { allowListUpdate: true, ...options }).relevant
}

// Re-verify a single step in a stable-page batch immediately before dispatch.
export async function verifyBatchStep({
  signal,
  read,
  focus,
  initialFocus,
  baseline,
  evidence = (f) => f,
  action,
  strict = false,
  tolerateDynamicBody = false,
  tolerateDynamicTarget = false,
  captureTimeoutMs = 4000,
  bodyFraction,
}) {
  if (signal?.aborted) return { ok: false, reason: 'aborted' }
  if (initialFocus !== undefined && initialFocus !== focus()) return { ok: false, reason: 'focus' }
  const controller = new AbortController()
  const stepSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, captureTimeoutMs)
  timeout.unref?.()
  let frame
  try {
    frame = await untilAbort(read(stepSignal), stepSignal)
  } catch {
    if (signal?.aborted) return { ok: false, reason: 'aborted' }
    return { ok: false, reason: timedOut ? 'capture_timeout' : 'capture' }
  } finally {
    clearTimeout(timeout)
  }
  if (signal?.aborted) return { ok: false, reason: 'aborted' }
  if (initialFocus !== undefined && initialFocus !== focus()) return { ok: false, reason: 'focus' }
  if (frame == null) return { ok: false, reason: 'capture' }
  const current = evidence(frame)
  const result = checkStability({
    baseline,
    current,
    action,
    strict,
    tolerateDynamicBody,
    tolerateDynamicTarget,
    bodyFraction,
  })
  if (!result.stable) return { ok: false, reason: result.reason, change: result.change }
  return { ok: true, frame, evidence: current, change: result.change }
}

// Watch a single acquisition, never a moving baseline. Slow transitions
// accumulate against the frame the planner actually saw. Only the existing
// local sampler reads pixels and no watch tick issues a model request.
export function watchPlanning({
  signal,
  read,
  poll = read,
  focus,
  initialFocus,
  baseline,
  evidence,
  action,
  strict = () => false,
  tolerateDynamicBody = () => false,
  tolerateDynamicTarget = () => false,
  invalidate,
  intervalMs = 100,
  captureTimeoutMs = 4000,
}) {
  const controller = new AbortController()
  const active = controller.signal
  let timer, timeout, flight, lastFrame, lastEvidence
  let stable = true
  function stop() {
    clearTimeout(timer)
    clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
    controller.abort()
    lastFrame = lastEvidence = undefined
  }
  function stale(reason) {
    if (active.aborted) return
    stable = false
    stop()
    invalidate(reason)
  }
  function schedule() {
    if (active.aborted) return
    // Only periodic observations may use a protected preview. Explicit
    // checks and batch verification always acquire a clean frame via read.
    timer = setTimeout(() => sample(poll), intervalMs)
    timer.unref?.()
  }
  async function inspect(acquire) {
    if (active.aborted) return
    if (initialFocus !== focus()) return stale('focus')
    const frame = await acquire(active)
    if (active.aborted) return
    if (initialFocus !== focus()) return stale('focus')
    if (frame == null) return stale('capture')
    if (lastFrame !== frame) {
      lastFrame = frame
      lastEvidence = evidence(frame)
    }
    const current = lastEvidence
    if (!current || !baseline) return stale('capture')
    if (current.sourceWidth !== baseline.sourceWidth || current.sourceHeight !== baseline.sourceHeight)
      return stale('display')
    const candidate = action()
    const isStrict = Boolean(strict())
    const relaxed = isRelaxedCandidate(candidate, isStrict)
    const allowDynamicTarget = Boolean(relaxed && tolerateDynamicTarget())
    const change = compareEvidence(baseline, current, candidate, { bodyFraction: relaxed ? 0.28 : 0.03 })
    if (change.body && !(!isStrict && tolerateDynamicBody())) return stale('body')
    if (allowDynamicTarget) {
      if (candidate?.x != null && (!isTargetUnmasked(baseline, candidate) || !isTargetUnmasked(current, candidate))) {
        return stale('target')
      }
      return
    }
    if (change.target) return stale('target')
    // The broad change count ignores masks and small edits. Always check the
    // actual patch for a previously legible target.
    if (
      pointerClicks.has(candidate?.name) &&
      inspectTarget(baseline, baseline, candidate) &&
      !inspectTarget(baseline, current, candidate, { tolerateCaret: relaxed })
    )
      return stale('target')
  }
  function sample(acquire = read) {
    if (active.aborted) return
    if (flight) return flight
    clearTimeout(timer)
    timeout = setTimeout(() => stale('capture_timeout'), captureTimeoutMs)
    timeout.unref?.()
    flight = untilAbort(inspect(acquire), active)
      .catch(() => stale('capture'))
      .finally(() => {
        clearTimeout(timeout)
        flight = null
        schedule()
      })
    return flight
  }
  async function check() {
    // A model proposal can arrive during capture. Discard that earlier
    // acquisition as a final barrier, then check the newly known target.
    if (flight) await flight
    await sample()
  }
  function isStable() {
    return !active.aborted && stable
  }
  async function verifyStep(candidate, stepOptions = {}) {
    if (active.aborted || !stable) return { ok: false, reason: 'aborted' }
    if (flight) await flight
    if (active.aborted || !stable) return { ok: false, reason: 'aborted' }
    return verifyBatch(candidate, stepOptions, active)
  }
  // Stop polling before our first input changes the screen. On-demand
  // checks still belong to the planning turn, including its abort signal.
  function verifyBatch(candidate, stepOptions = {}, owner = signal) {
    const isStrict = Boolean(strict() || stepOptions.strict)
    return verifyBatchStep({
      signal: owner,
      read,
      focus,
      initialFocus,
      baseline,
      evidence,
      action: candidate,
      strict: isStrict,
      tolerateDynamicBody: !isStrict && Boolean(stepOptions.tolerateDynamicBody ?? tolerateDynamicBody()),
      tolerateDynamicTarget: !isStrict && Boolean(stepOptions.tolerateDynamicTarget ?? tolerateDynamicTarget()),
      captureTimeoutMs: stepOptions.captureTimeoutMs ?? captureTimeoutMs,
      bodyFraction: stepOptions.bodyFraction,
    })
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()
  else schedule()
  return { stop, check, isStable, verifyStep, verifyBatch, waitForSample: () => flight }
}
