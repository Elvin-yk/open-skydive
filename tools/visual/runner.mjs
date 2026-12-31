import { setTimeout as delay } from 'node:timers/promises'
import { InvalidPlan, summarizeTurn, visualPlanner } from './plan.mjs'
import { boxAround, buildRoiComparison, changed, createWatch, encode, sample } from './view.mjs'
import { execute } from './input.mjs'
import { selectModel } from '../../desktop/config.mjs'
import {
  isDeepSeekVisionModel,
  isDoubaoVisionModel,
  isGlmVisionModel,
  isKimiVisionModel,
  usesNormalizedChatCoords,
} from '../../desktop/chat-vision.mjs'
import { toPoint } from '../../src/actions.mjs'

function actionProgressed(before, after, batch) {
  if (!before || !after) return true
  const pts = batch.filter((a) => a.x != null && a.y != null)
  const globalDelta = changed(before, after)
  if (!pts.length) return globalDelta >= 0.002
  // When live video/animation is active (>8% screen change), use a tight target window
  // so adjacent video motion cannot mask a dead click on a static sidebar icon.
  const [rx, ry] = globalDelta > 0.08 ? [45, 34] : [160, 115]
  return pts.some((a) => changed(before, after, boxAround(a.x, a.y, rx, ry)) >= 0.003)
}

// The public test page still sends some runs to the arena's original hostname.
const arenaPaths = new Map([
  ['https://arena.realtimeagents.org', /^\/run\/[0-9a-f]{16}\/?$/],
  ['https://arena.3-139-227-116.sslip.io', /^\/arena\/run\/[0-9a-f]{16}\/?$/],
])

export async function runVisualTask({
  page,
  goal,
  config,
  slot,
  send,
  signal,
  controls,
  synchronize,
  arena = false,
  log = () => {},
}) {
  const url = page.url(),
    initial = new URL(url)
  if (arena) {
    if (initial.username || initial.password || initial.search || !arenaPaths.get(initial.origin)?.test(initial.pathname))
      throw Error('Expected a Realtime-Bench run tab')
  } else if (initial.protocol !== 'http:' || initial.hostname !== '127.0.0.1' || initial.username || initial.password)
    throw Error('Expected a local simulator')
  const rect = { x: 0, y: 0, ...page.viewportSize() }
  if (!rect.width || !rect.height) throw Error('Expected a fixed viewport')
  const plan = visualPlanner({ config, slot, send })
  const modelName = selectModel(config, slot).model
  const usePixels = slot === 'chat' && Boolean(modelName) && !usesNormalizedChatCoords(modelName)
  const isFastFlash =
    slot === 'chat' &&
    (isDeepSeekVisionModel(modelName) ||
      isKimiVisionModel(modelName) ||
      isGlmVisionModel(modelName) ||
      isDoubaoVisionModel(modelName))
  let navigated = false
  const abort = () => {
    navigated = true
  }
  // The arena loads each task inside a frame. The parent run must never change.
  const onNavigation = (frame) => {
    if (!arena || frame === page.mainFrame()) abort()
  }
  page.on('framenavigated', onNavigation)
  page.on('popup', abort)
  const dismiss = (dialog) => {
    abort()
    void dialog.dismiss().catch(() => {})
  }
  page.on('dialog', dismiss)
  const check = () => {
    signal.throwIfAborted()
    const size = page.viewportSize()
    if (
      navigated ||
      page.isClosed() ||
      page.url() !== url ||
      page.context().pages().length !== 1 ||
      size?.width !== rect.width ||
      size?.height !== rect.height
    )
      throw Error('Simulation scope changed')
  }
  const capture = () => sample(page, check)
  const watch = createWatch()
  const started = performance.now()
  const now = () => Math.round(performance.now() - started)

  const history = []
  const episodeLog = []
  // Strictly Append-Only text-only history turns (never retroactively mutated)
  // with chunk eviction (10 -> 6) so Prefix KV-Cache stays 100% intact across turns.
  const dialogue = []
  const recentSnapshots = []
  let memory = '',
    lastOutcome = '',
    feedback,
    initialReference,
    watchReference,
    watchReferenceFrame,
    lastWatchRegion,
    prevFrame,
    wake,
    lastDecisionMs,
    lastInputFrame,
    lastBatch = [],
    forbiddenSpots = [],
    failedDone
  let invalidStreak = 0,
    repeatStreak = 0,
    staleStreak = 0,
    inputs = 0,
    plans = 0

  const recordLog = (line) => {
    episodeLog.push(line)
    if (episodeLog.length > 42) episodeLog.splice(2, 1)
  }
  const recordDialogue = (res) => {
    dialogue.push({ userText: res.userText, assistantText: res.assistantText })
    if (dialogue.length > 10) dialogue.splice(0, 4)
  }
  const forbidSpot = (action, ttl = 2) => {
    if (action?.name !== 'click') return
    const existing = forbiddenSpots.find((p) => Math.hypot(action.x - p.x, action.y - p.y) < 14)
    if (existing) existing.untilTurn = Math.max(existing.untilTurn, plans + ttl)
    else forbiddenSpots.push({ name: 'click', x: action.x, y: action.y, untilTurn: plans + ttl })
  }
  const end = (phase, reason) => ({ phase, reason, inputs, plans, elapsedMs: now() })

  try {
    check()
    while (true) {
      const frame = wake ?? (await capture())
      wake = undefined
      check()

      const id = ++plans
      forbiddenSpots = forbiddenSpots.filter((p) => p.untilTurn >= id)
      const lastProgressed = lastInputFrame ? actionProgressed(lastInputFrame, frame, lastBatch) : true
      const globalChange = prevFrame ? changed(prevFrame, frame) : 1

      const { image, size } = await encode(frame)
      if (!initialReference) initialReference = image
      check()

      // Event-driven adaptive 1:1 Before|After ROI crop (~150-200 tokens instead of 1100+):
      // attach ONLY on (1) wait wakeup or (2) subtle/ambiguous GUI change (<1.8% or !lastProgressed).
      // Ordinary transitions and live action canvases send 1 image for maximum single-frame speed.
      let roiRef, roiLabel
      const wokeFromWatch = Boolean(
        feedback?.watch && watchReferenceFrame && (feedback.reason === 'change' || globalChange >= 0.0015),
      )
      const subtleGuiChange = Boolean(
        prevFrame && !controls && !feedback?.watch && (globalChange < 0.018 || !lastProgressed),
      )
      if (wokeFromWatch || subtleGuiChange) {
        const baseFrame = wokeFromWatch ? watchReferenceFrame : prevFrame
        const roi = await buildRoiComparison(
          baseFrame,
          frame,
          wokeFromWatch ? [] : lastBatch,
          wokeFromWatch ? lastWatchRegion : undefined,
        ).catch(() => null)
        if (roi) {
          roiRef = roi.image
          const boxCoords = usePixels ? roi.pixelBox : roi.normBox
          roiLabel = `1:1 native Before (left) | After (right) zoomed crop of region [${boxCoords.join(',')}]. Take all action coordinates from the FULL latest screenshot that follows.`
        }
      }
      prevFrame = frame
      check()

      const temperature = repeatStreak >= 2 ? 0.45 : repeatStreak >= 1 || feedback?.rejectedCompletion ? 0.35 : 0
      const context = {
        turn: id,
        goal,
        elapsedMs: now(),
        lastDecisionMs,
        memory,
        lastOutcome,
        feedback,
      }
      const turns = dialogue.length ? dialogue : undefined
      log('frame', { id, bytes: Math.floor((image.length - 23) * 0.75) }, frame.png)
      const start = now()
      let result
      let earlyPreMove
      try {
        result = await plan({
          context,
          turns,
          image,
          size,
          reference: roiRef,
          referenceLabel: roiLabel,
          controls,
          signal,
          temperature,
          onEarlyStep:
            isFastFlash && !synchronize
              ? (step0) => {
                  if (
                    step0?.x != null &&
                    step0?.y != null &&
                    ['click', 'doubleClick', 'rightClick', 'move'].includes(step0.name)
                  ) {
                    const pt = toPoint(step0, rect)
                    earlyPreMove = page.mouse.move(pt.x, pt.y).catch(() => {})
                  }
                }
              : undefined,
        })
        if (earlyPreMove) await earlyPreMove
        invalidStreak = 0
      } catch (error) {
        if (earlyPreMove) await earlyPreMove
        signal.throwIfAborted()
        if (!(error instanceof InvalidPlan) && !/没有完成响应|没有返回有效的 JSON/.test(error.message)) throw error
        log('invalid-plan', { id, reason: error.message })
        if (++invalidStreak > 4) throw error
        feedback =
          'Nothing executed: ' +
          error.message +
          ' Reply with valid JSON {"check":"...","memory":"...","actions":[...]}.'
        continue
      }
      check()
      lastDecisionMs = now() - start
      const { steps } = result
      const first = steps[0]
      log('timing', { stage: 'planComplete', durationMs: lastDecisionMs })
      log('proposal', { id, ...(result.check ? { check: result.check } : {}), actions: steps })
      if (result.memory) memory = result.memory
      feedback = undefined

      if (first.name === 'done') {
        if (controls) return end('done', first.text)
        const latest = await capture()
        if (failedDone && failedDone.inputs === inputs && changed(failedDone.frame, latest, failedDone.region) < 0.002) {
          if (++failedDone.repeats >= 2) {
            await delay(900, undefined, { signal })
            return end('done', first.text)
          }
          const summary = `#${id}: done rejected (no new action since previous audit)`
          recordDialogue(result)
          lastOutcome = summary
          feedback = {
            rejectedCompletion: true,
            reason:
              'You performed no new action since completion was rejected (' +
              failedDone.missing +
              '). Execute the missing action or emit wait on the pending indicator instead of returning done.',
          }
          wake = latest
          continue
        }
        const evidence = await encode(latest)
        check()
        let verdict
        try {
          verdict = await plan({
            context: { goal, elapsedMs: now(), memory, episodeLog },
            ...evidence,
            reference: watchReference ?? initialReference,
            referenceLabel: 'Earlier baseline screenshot (start or pre-wait). Verify genuine post-trigger progress.',
            signal,
            checking: true,
          })
        } catch (verifyError) {
          signal.throwIfAborted()
          verdict = { complete: false, missing: 'Verification failed (' + verifyError.message + '); confirm goal state visually.' }
        }
        check()
        log('completion-check', { id, confirmed: verdict.complete, ...(verdict.missing ? { missing: verdict.missing } : {}) })
        if (verdict.complete) {
          await delay(900, undefined, { signal })
          return end('done', first.text)
        }
        failedDone = { inputs, frame: latest, missing: verdict.missing || 'Unverified requirement', repeats: 0 }
        const summary = `#${id}: done rejected (${failedDone.missing})`
        recordLog(summary)
        recordDialogue(result)
        lastOutcome = summary
        feedback = {
          rejectedCompletion: true,
          reason:
            'Independent audit rejected completion: ' +
            failedDone.missing +
            '. Check the visible screen, fix the missing requirement or wait for final confirmation.',
        }
        wake = latest
        continue
      }

      if (first.name === 'wait') {
        watchReference ??= image
        watchReferenceFrame = frame
        lastWatchRegion = first.region
        const t = now()
        const outcome = await watch(
          frame,
          first,
          capture,
          signal,
          isFastFlash ? { padMargin: 42, heartbeatSchedule: [6000, 10000, 16000, 24000] } : undefined,
        )
        wake = outcome.frame
        if (failedDone) failedDone.region = first.region
        const elapsed = now() - t
        feedback = { watch: first.watchUntil, reason: outcome.reason, elapsedMs: elapsed }
        const summary = summarizeTurn(id, [first], size, usePixels, `${outcome.reason} ${elapsed}ms`)
        recordLog(summary)
        recordDialogue(result)
        lastOutcome = summary
        log('watch', { id, ...feedback })
        continue
      }

      const prev = history.at(-1)
      const hitsForbidden =
        !controls &&
        first.name === 'click' &&
        forbiddenSpots.some((p) => Math.hypot(first.x - p.x, first.y - p.y) < 14)

      const s1 = recentSnapshots.at(-3),
        s2 = recentSnapshots.at(-2),
        s3 = recentSnapshots.at(-1)
      const isTwoCycle = Boolean(
        !controls &&
          steps.length === 1 &&
          first.name === 'click' &&
          s1 &&
          s2 &&
          s3 &&
          s1.batchLen === 1 &&
          s2.batchLen === 1 &&
          s3.batchLen === 1 &&
          s1.first.name === 'click' &&
          s2.first.name === 'click' &&
          s3.first.name === 'click' &&
          repeated(first, s2.first) &&
          repeated(s3.first, s1.first) &&
          !repeated(first, s3.first) &&
          changed(frame, s2.frame) < 0.0025,
      )
      const isImmediateNoOp = Boolean(
        !controls &&
          prev &&
          !lastProgressed &&
          (repeated(first, prev) ||
            (lastBatch.length === steps.length && steps.every((a, i) => repeated(a, lastBatch[i])))),
      )

      if (hitsForbidden || isTwoCycle || isImmediateNoOp) {
        if (++repeatStreak >= 3) {
          repeatStreak = 0
          forbiddenSpots = []
        } else {
          forbidSpot(first, 2)
          if (isTwoCycle && prev) forbidSpot(prev, 2)
          log('repeat', { id, ...(isTwoCycle ? { cycle: true } : {}) })
          const summary = `#${id}: blocked repeat (zero UI change or modal toggle)`
          recordDialogue(result)
          lastOutcome = summary
          const cleanForbidden = forbiddenSpots.slice(-4).map(({ name, x, y }) => ({ name, x, y }))
          feedback = {
            repeated: true,
            forbiddenSpots: cleanForbidden,
            reason: isTwoCycle
              ? 'RECOVERY: Oscillation loop detected (toggling the same popover/modal open and closed). Do NOT click forbiddenSpots—choose a different control, scroll, or wait on a pending status.'
              : 'RECOVERY: Blocked repeated action because the previous attempt produced zero UI change near the target. Do NOT click forbiddenSpots—click the leftmost playhead gutter column if arming standby focus, scroll inside the pane, open item details, or wait on a pending status.',
          }
          wake = frame
          continue
        }
      } else {
        repeatStreak = 0
      }

      recentSnapshots.push({ frame, first, batchLen: steps.length, turn: id })
      if (recentSnapshots.length > 4) recentSnapshots.shift()

      const dispatched = []
      const stopped = await execute({
        page,
        rect,
        steps,
        board: Boolean(controls),
        frame,
        capture,
        check,
        signal,
        synchronize,
        record(action) {
          lastInputFrame = frame
          dispatched.push(action)
          lastBatch = dispatched
          inputs++
          staleStreak = 0
          history.push(action)
          log('input', { id, action })
        },
      })
      recordDialogue(result)
      if (dispatched.length) {
        const summary = summarizeTurn(
          id,
          dispatched,
          size,
          usePixels,
          stopped ? `partial:${stopped.reason} (${dispatched.length}/${steps.length})` : '',
        )
        recordLog(summary)
        lastOutcome = summary
      } else if (stopped) {
        lastOutcome = `#${id}: held before step 1 (${stopped.reason})`
      }
      if (stopped) {
        log('stale', { id, reason: stopped.reason, dispatched: dispatched.length })
        wake = stopped.frame
        feedback =
          'Layout changed mid-batch after ' +
          dispatched.length +
          ' action(s); remaining steps were held so coordinates stay accurate. Continue from this updated screen.'
        if (!dispatched.length && ++staleStreak > 6) return end('error', 'View kept changing')
        continue
      }
      if (
        controls &&
        dispatched.length === 1 &&
        dispatched[0].name === 'click' &&
        history.length >= 3 &&
        repeated(dispatched[0], history.at(-2)) &&
        repeated(dispatched[0], history.at(-3))
      ) {
        feedback =
          'Clicking that fixed coordinate repeatedly had no effect. Never click sidebar/toolbar skill icons with the mouse—press the skill hotkey from allowedKeys and click directly on a moving sprite: [{"name":"type","text":"2"},{"name":"click","x":...,"y":...}].'
      }
      await delay(65, undefined, { signal })
    }
  } catch (error) {
    if (signal.aborted) return end('idle', 'Stopped by controller')
    return end('error', error.message)
  } finally {
    page.off('framenavigated', onNavigation)
    page.off('popup', abort)
    page.off('dialog', dismiss)
  }
}

function repeated(a, b) {
  if (!a || !b || a.name !== b.name) return false
  if (a.name === 'click') return Math.hypot(a.x - b.x, a.y - b.y) < 12
  if (a.name === 'type') return a.text === b.text
  if (a.name === 'scroll')
    return (
      Math.hypot((a.x ?? 0) - (b.x ?? 0), (a.y ?? 0) - (b.y ?? 0)) < 15 &&
      Math.sign(a.dy || 0) === Math.sign(b.dy || 0) &&
      Math.sign(a.dx || 0) === Math.sign(b.dx || 0)
    )
  return false
}
