// Pure JS, zero Electron / zero Playwright loop policy shared by
// desktop planning (src/session.mjs, desktop/vision.mjs) and visual runner (tools/visual/runner.mjs, plan.mjs).

import { isUndoAction } from './turn-history.mjs'

const POINTER_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'move', 'drag', 'scroll'])

export function actionsMatchForLoop(a, b, { clickRadius = 12, scrollRadius = 15 } = {}) {
  if (!a || !b || a.name !== b.name) return false
  if (a.name === 'click') return Math.hypot(a.x - b.x, a.y - b.y) < clickRadius
  if (a.name === 'type') return a.text === b.text
  if (a.name === 'scroll') {
    return (
      Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0)) < scrollRadius &&
      Math.sign(a.dy || 0) === Math.sign(b.dy || 0) &&
      Math.sign(a.dx || 0) === Math.sign(b.dx || 0)
    )
  }
  return false
}

export function actionMadeProgress({ readback, visualChanged = false } = {}) {
  return visualChanged || readback?.status === 'changed' || readback?.status === 'disappeared'
}

export function createLoopGuard({
  spotRadius = 14,
  clickRadius = 12,
  maxRepeatStreak = 3,
  maxSnapshots = 4,
  twoCycleChangeThreshold = 0.0025,
} = {}) {
  let forbiddenSpots = []
  let repeatStreak = 0
  let lastBatch = []
  let scene = 0
  let lastBatchScene = 0
  const recentSnapshots = []

  const forbidSpot = (action, turnId, ttl = 2) => {
    if (action?.name !== 'click') return
    const existing = forbiddenSpots.find((p) => p.scene === scene && Math.hypot(action.x - p.x, action.y - p.y) < spotRadius)
    if (existing) existing.untilTurn = Math.max(existing.untilTurn, turnId + ttl)
    else forbiddenSpots.push({ name: 'click', x: action.x, y: action.y, untilTurn: turnId + ttl, scene })
  }

  return {
    pruneForbidden(turnId) {
      forbiddenSpots = forbiddenSpots.filter((p) => p.untilTurn >= turnId)
    },
    temperature({ rejectedCompletion = false } = {}) {
      return repeatStreak >= 2 ? 0.45 : repeatStreak >= 1 || rejectedCompletion ? 0.35 : 0
    },
    get lastBatch() {
      return lastBatch
    },
    setLastBatch(batch) {
      lastBatch = Array.isArray(batch) ? batch : []
      lastBatchScene = scene
    },
    observeWait(progressed) {
      if (!progressed) return
      scene++
      repeatStreak = 0
    },
    evaluate({ turnId, steps, lastProgressed = true, frameChangedFromTwoAgo = null, controls = false }) {
      const first = steps?.[0]
      if (!first || controls) {
        repeatStreak = 0
        return { blocked: false, isTwoCycle: false, forbiddenSpots: [] }
      }
      const prev = lastBatch.at(-1)
      const hitsForbidden =
        first.name === 'click' &&
        forbiddenSpots.some((p) => p.scene === scene && Math.hypot(first.x - p.x, first.y - p.y) < spotRadius)

      const s1 = recentSnapshots.at(-3)
      const s2 = recentSnapshots.at(-2)
      const s3 = recentSnapshots.at(-1)
      const matchesTwoAgo =
        typeof frameChangedFromTwoAgo === 'function' && s2
          ? frameChangedFromTwoAgo(s2.frame) < twoCycleChangeThreshold
          : false

      const isTwoCycle = Boolean(
        steps.length === 1 &&
          first.name === 'click' &&
          s1 &&
          s2 &&
          s3 &&
          s1.scene === scene &&
          s2.scene === scene &&
          s3.scene === scene &&
          s1.batchLen === 1 &&
          s2.batchLen === 1 &&
          s3.batchLen === 1 &&
          s1.first.name === 'click' &&
          s2.first.name === 'click' &&
          s3.first.name === 'click' &&
          actionsMatchForLoop(first, s2.first, { clickRadius }) &&
          actionsMatchForLoop(s3.first, s1.first, { clickRadius }) &&
          !actionsMatchForLoop(first, s3.first, { clickRadius }) &&
          matchesTwoAgo,
      )
      const isImmediateNoOp = Boolean(
        prev &&
          !lastProgressed &&
          (lastBatchScene === scene || first.name === 'type') &&
          (actionsMatchForLoop(first, prev, { clickRadius }) ||
            (lastBatch.length === steps.length &&
              steps.every((a, i) => actionsMatchForLoop(a, lastBatch[i], { clickRadius })))),
      )

      if (hitsForbidden || isTwoCycle || isImmediateNoOp) {
        repeatStreak = Math.min(repeatStreak + 1, maxRepeatStreak)
        forbidSpot(first, turnId, 2)
        if (isTwoCycle && prev) forbidSpot(prev, turnId, 2)
        const cleanForbidden = forbiddenSpots.filter((p) => p.scene === scene).slice(-4).map(({ name, x, y }) => ({ name, x, y }))
        return {
          blocked: true,
          isTwoCycle,
          forbiddenSpots: cleanForbidden,
          reason: isTwoCycle
            ? 'The last inputs cycled between two views. Avoid forbiddenSpots and reassess the current view.'
            : 'The previous input produced no visible change near its target. Avoid forbiddenSpots and reassess the current view.',
        }
      }
      repeatStreak = 0
      return { blocked: false, isTwoCycle: false, forbiddenSpots: [] }
    },
    recordSnapshot({ frame, first, batchLen, turnId }) {
      recentSnapshots.push({ frame, first, batchLen, turn: turnId, scene })
      if (recentSnapshots.length > maxSnapshots) recentSnapshots.shift()
    },
  }
}

export function sliceEvalBatch(normalized, { controls = false, maxLiveSteps = 10, maxStableSteps = 6, isAxClick } = {}) {
  const boundaryIdx = normalized.findIndex((a) => a.name === 'wait' || a.name === 'done' || isUndoAction(a))
  const steps =
    boundaryIdx === 0 ? [normalized[0]] : boundaryIdx > 0 ? normalized.slice(0, boundaryIdx) : normalized.slice()

  if (controls) {
    // Re-observe after the first pointer action or maxLiveSteps live inputs.
    const ptr = steps.findIndex((a) => POINTER_ACTIONS.has(a.name))
    steps.length = Math.min(maxLiveSteps, ptr < 0 ? steps.length : ptr + 1)
  } else {
    if (typeof isAxClick === 'function') {
      const firstAx = steps.findIndex(isAxClick)
      if (firstAx >= 0) {
        let end = firstAx + 1
        if (steps[end]?.key === 'primary+a') end++
        if (steps[end]?.key === 'backspace' || steps[end]?.key === 'delete') end++
        if (steps[end]?.name === 'type') end++
        steps.length = end
        return steps
      }
    }
    if (steps.length > maxStableSteps) {
      let n = maxStableSteps
      while (
        n > 1 &&
        (steps[n - 1].key === 'primary+a' ||
          (steps[n - 1].name === 'click' && (steps[n]?.name === 'type' || steps[n]?.key === 'primary+a')))
      ) {
        n--
      }
      steps.length = n
    }
  }
  return steps
}

export function oneDesktopInteraction(batch, isInput) {
  if (!batch.some(isInput)) return batch
  const first = batch.findIndex((a) => isInput(a) || a.name === 'wait')
  let end = first
  if (batch[end].messageReview) return batch.slice(0, end + 1)
  if (batch[end].name === 'click') end++
  if (batch[end]?.key === 'primary+a' && batch[end + 1]?.name === 'type') end++
  if (batch[end]?.name === 'type') end++
  if (end === first) end++
  while (batch[end]?.name === 'wait') end++
  return batch.slice(0, end)
}

export function sliceDesktopBatch(batch, { adaptive = true, isInput, isAxClick }) {
  if (batch.slice(0, -1).some((a) => a.name === 'done')) throw Error('结束动作必须排在最后')
  let nextBatch = batch
  const panel = nextBatch.findIndex((a) => a.name === 'movePanel')
  if (panel >= 0) nextBatch = nextBatch.slice(0, panel + 1)
  if (nextBatch.at(-1)?.name === 'done' && nextBatch.some(isInput)) nextBatch = nextBatch.slice(0, -1)
  const firstAx = nextBatch.findIndex(isAxClick)
  if (firstAx >= 0) {
    const earlierBoundary = nextBatch.slice(0, firstAx).findIndex((a) => isInput(a) || a.name === 'wait')
    if (earlierBoundary >= 0) {
      const beforeAx = nextBatch.slice(0, firstAx)
      return adaptive ? oneDesktopInteraction(beforeAx, isInput) : beforeAx
    }
    return nextBatch.slice(0, firstAx + 1)
  }
  return adaptive ? oneDesktopInteraction(nextBatch, isInput) : nextBatch
}

export function assembleAxPromptContext({ uiControls = null, axDelta = null, axReadback = null, waitWakeup = null } = {}) {
  const isSparse = axDelta?.mode === 'sparse'
  const effectiveControls = isSparse ? null : uiControls
  const useDelta = Boolean(effectiveControls && axDelta && !axDelta.mode)
  return {
    ...(useDelta ? { uiControlsDelta: axDelta } : effectiveControls ? { uiControls: effectiveControls } : {}),
    ...(axReadback ? { lastActionReadback: axReadback } : {}),
    ...(waitWakeup ? { waitWakeup } : {}),
  }
}
