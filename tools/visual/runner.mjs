import { setTimeout as delay } from 'node:timers/promises'
import { InvalidPlan, summarizeTurn, visualPlanner } from './plan.mjs'
import { boxAround, changed, createWatch, encode, sample } from './view.mjs'
import { execute } from './input.mjs'
import { selectModel } from '../../desktop/config.mjs'

function actionProgressed(before, after, batch) {
  if (!before || !after) return true
  const pts = batch.filter((a) => a.x != null && a.y != null)
  if (!pts.length) return changed(before, after) >= 0.002
  return pts.some((a) => changed(before, after, boxAround(a.x, a.y, 180, 130)) >= 0.003)
}

export async function runVisualTask({
  page,
  goal,
  config,
  slot,
  send,
  signal,
  controls,
  synchronize,
  log = () => {},
}) {
  const url = page.url(),
    initial = new URL(url)
  if (initial.protocol !== 'http:' || initial.hostname !== '127.0.0.1' || initial.username || initial.password)
    throw Error('Expected a local simulator')
  const rect = { x: 0, y: 0, ...page.viewportSize() }
  if (!rect.width || !rect.height) throw Error('Expected a fixed viewport')
  const plan = visualPlanner({ config, slot, send })
  const usePixels = slot === 'chat' && Boolean(selectModel(config, slot).model)
  let navigated = false
  const abort = () => {
    navigated = true
  }
  page.on('framenavigated', abort)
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
  const recentSnapshots = [] // Ring buffer of { frame, first, turn } for 2..4-cycle A<->B loop detection
  let memory = '',
    feedback,
    initialReference,
    watchReference,
    wake,
    lastDecisionMs,
    lastInputFrame,
    lastBatch = [],
    forbiddenSpots = [], // Entries: { name: 'click', x, y, untilTurn }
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
      // Expire old forbidden spots by turn TTL so A<->B screen toggles cannot immediately clear them.
      forbiddenSpots = forbiddenSpots.filter((p) => p.untilTurn >= id)
      const lastProgressed = lastInputFrame ? actionProgressed(lastInputFrame, frame, lastBatch) : true

      const { image, size } = await encode(frame)
      if (!initialReference) initialReference = image
      check()

      const temperature = repeatStreak >= 2 ? 0.45 : repeatStreak >= 1 || feedback?.rejectedCompletion ? 0.35 : 0
      const context = {
        goal,
        elapsedMs: now(),
        lastDecisionMs,
        memory,
        episodeLog,
        recentExecuted: repeatStreak >= 2 ? [] : history.slice(-12),
        feedback,
      }
      log('frame', { id, bytes: Math.floor((image.length - 23) * 0.75) }, frame.png)
      const start = now()
      let result
      try {
        result = await plan({
          context,
          image,
          size,
          reference: feedback?.watch ? watchReference : undefined,
          referenceLabel: 'Screenshot before the wait started. Compare what changed on the latest screenshot.',
          controls,
          signal,
          temperature,
        })
        invalidStreak = 0
      } catch (error) {
        signal.throwIfAborted()
        if (!(error instanceof InvalidPlan) && !/没有完成响应|没有返回有效的 JSON/.test(error.message)) throw error
        log('invalid-plan', { id, reason: error.message })
        if (++invalidStreak > 4) throw error
        feedback = 'Nothing executed: ' + error.message + ' Reply with valid JSON {"actions":[...],"memory":"..."}.'
        continue
      }
      check()
      lastDecisionMs = now() - start
      const { steps } = result
      const first = steps[0]
      log('timing', { stage: 'planComplete', durationMs: lastDecisionMs })
      log('proposal', { id, actions: steps })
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
        recordLog(`#${id}: done rejected (${failedDone.missing})`)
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
        const t = now()
        const outcome = await watch(frame, first, capture, signal)
        wake = outcome.frame
        if (failedDone) failedDone.region = first.region
        const elapsed = now() - t
        feedback = { watch: first.watchUntil, reason: outcome.reason, elapsedMs: elapsed }
        recordLog(summarizeTurn(id, [first], size, usePixels, `${outcome.reason} ${elapsed}ms`))
        log('watch', { id, ...feedback })
        continue
      }

      const prev = history.at(-1)
      const hitsForbidden =
        !controls &&
        first.name === 'click' &&
        forbiddenSpots.some((p) => Math.hypot(first.x - p.x, first.y - p.y) < 14)

      // Strict consecutive A -> B -> A -> B single-click oscillation where full screen returned to t-2.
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
          // Escape valve: never self-terminate an episode on repeat blocks; clear bans and allow action through.
          repeatStreak = 0
          forbiddenSpots = []
        } else {
          forbidSpot(first, 2)
          if (isTwoCycle && prev) forbidSpot(prev, 2)
          log('repeat', { id, ...(isTwoCycle ? { cycle: true } : {}) })
          const cleanForbidden = forbiddenSpots.slice(-4).map(({ name, x, y }) => ({ name, x, y }))
          feedback = {
            repeated: true,
            forbiddenSpots: cleanForbidden,
            reason: isTwoCycle
              ? 'Oscillation loop detected (toggling the same popover/modal open and closed). Those coordinates are temporarily in forbiddenSpots—choose a different control, scroll, or wait on a pending status.'
              : 'Blocked repeated action because the previous attempt produced zero UI change near the target. Try a different control, scroll, open the item detail, or wait on a pending status.',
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
      if (dispatched.length) {
        recordLog(
          summarizeTurn(
            id,
            dispatched,
            size,
            usePixels,
            stopped ? `partial:${stopped.reason} (${dispatched.length}/${steps.length})` : '',
          ),
        )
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
    page.off('framenavigated', abort)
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
