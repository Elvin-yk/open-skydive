import { setTimeout as delay } from 'node:timers/promises'
import { InvalidPlan, summarizeTurn, visualPlanner } from './plan.mjs'
import { boxAround, buildRoiComparison, changed, createWatch, encode, sample } from './view.mjs'
import { execute } from './input.mjs'
import { createCdpAxCollector } from './ax-cdp.mjs'
import { selectModel } from '../../desktop/config.mjs'
import {
  isDeepSeekVisionModel,
  isDoubaoVisionModel,
  isGlmVisionModel,
  isKimiVisionModel,
  usesNormalizedChatCoords,
} from '../../desktop/chat-vision.mjs'
import { createAxContext, toPoint } from '../../src/actions.mjs'
import { diffAxObservations, readbackAxAction, waitForAxWakeup } from '../../src/ax-state.mjs'
import { createTurnHistory } from '../../src/turn-history.mjs'
import { createLoopGuard } from '../../src/loop-policy.mjs'

function actionProgressed(before, after, batch) {
  if (!before || !after) return true
  const pts = batch.filter((a) => a.x != null && a.y != null)
  const globalDelta = changed(before, after)
  if (!pts.length) return globalDelta >= 0.002
  // When live video/animation is active (>8% screen change), use a tight target window
  // so unrelated motion does not count as feedback from the target.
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
  pinInitialImage = true,
  maxDialogueTurns = 60,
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
  const axCollector = controls ? null : createCdpAxCollector(page)
  const started = performance.now()
  const now = () => Math.round(performance.now() - started)

  const episodeLog = []
  // Strictly Append-Only history turns (never retroactively mutated or head-evicted
  // within normal episodes) so Prefix KV-Cache stays 100% intact across turns.
  const turnHistory = createTurnHistory({ pinInitialImage, maxDialogueTurns })
  const loopGuard = createLoopGuard()
  let memory = '',
    lastOutcome = '',
    feedback,
    watchReference,
    watchReferenceFrame,
    lastWatchRegion,
    prevFrame,
    wake,
    wakeAxObservation,
    lastAxObservation,
    lastDispatchedAction,
    axPromptActive = false,
    waitWakeup,
    lastDecisionMs,
    lastInputFrame,
    failedDone
  let invalidStreak = 0,
    staleStreak = 0,
    inputs = 0,
    plans = 0

  const recordLog = (line) => {
    episodeLog.push(line)
    if (episodeLog.length > 42) episodeLog.splice(2, 1)
  }
  const recordDialogue = (res) => {
    turnHistory.record({ userText: res.userText, assistantText: res.assistantText })
  }
  const end = (phase, reason) => ({ phase, reason, inputs, plans, elapsedMs: now() })

  try {
    check()
    while (true) {
      const frame = wake ?? (await capture())
      wake = undefined
      check()

      let axObservation = wakeAxObservation
      wakeAxObservation = undefined
      if (axObservation === undefined && axCollector) {
        axObservation = await axCollector.snapshot()
        check()
      }
      const axDelta = axObservation ? diffAxObservations(lastAxObservation, axObservation) : null
      const axContext = axObservation ? createAxContext(axObservation) : null
      if (axContext && axDelta?.mode !== 'sparse' && axContext.promptControls()?.length) {
        axPromptActive = true
      }
      const axReadback =
        axObservation && lastAxObservation && lastDispatchedAction
          ? readbackAxAction(lastAxObservation, axObservation, lastDispatchedAction)
          : null
      lastDispatchedAction = null
      if (axObservation) lastAxObservation = axObservation

      const id = ++plans
      loopGuard.pruneForbidden(id)
      const lastProgressed =
        axReadback?.status === 'changed' || axReadback?.status === 'disappeared'
          ? true
          : lastInputFrame
            ? actionProgressed(lastInputFrame, frame, loopGuard.lastBatch)
            : true
      const globalChange = prevFrame ? changed(prevFrame, frame) : 1

      const { image, size } = await encode(frame)
      turnHistory.setInitialImage(image)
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
          wokeFromWatch ? [] : loopGuard.lastBatch,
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

      const temperature = loopGuard.temperature({ rejectedCompletion: Boolean(feedback?.rejectedCompletion) })
      const context = {
        turn: id,
        goal,
        elapsedMs: now(),
        lastDecisionMs,
        lastOutcome,
        feedback,
      }
      const turns = turnHistory.turns()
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
          axContext,
          axDelta,
          axReadback,
          waitWakeup,
          axPromptActive,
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
      waitWakeup = undefined

      if (first.name === 'done') {
        if (controls) return end('done', first.text)
        const latest = await capture()
        if (failedDone && failedDone.inputs === inputs && changed(failedDone.frame, latest, failedDone.region) < 0.002) {
          if (++failedDone.repeats >= 2) return end('error', 'Completion remains unverified')
          const summary = `#${id}: done rejected (no new action since previous audit)`
          recordDialogue(result)
          lastOutcome = summary
          feedback = {
            rejectedCompletion: true,
            reason:
              'You performed no new action since completion was rejected (' +
              failedDone.missing +
              '). Recheck the goal and the current screen before continuing.',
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
            reference: watchReference ?? turnHistory.initialImage(),
            referenceLabel: 'Earlier screenshot for comparison. The latest screenshot follows.',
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
        const watchOpts = isFastFlash ? { padMargin: 42, heartbeatSchedule: [6000, 10000, 16000, 24000] } : undefined
        let outcome
        if (axCollector && lastAxObservation) {
          const race = new AbortController()
          const onAbort = () => race.abort(signal.reason)
          signal.addEventListener('abort', onAbort, { once: true })
          try {
            const visualP = watch(frame, first, capture, race.signal, watchOpts).then(
              (res) => ({ kind: 'visual', res }),
              (err) => ({ kind: 'error', err }),
            )
            const axP = waitForAxWakeup({
              ms: first.timeoutMs ?? first.ms ?? 15000,
              baseline: lastAxObservation,
              snapshot: () => axCollector.snapshot(),
              signal: race.signal,
              pollMs: 250,
            }).then(
              (res) => (res?.woke ? { kind: 'ax', res } : new Promise(() => {})),
              () => new Promise(() => {}),
            )
            const winner = await Promise.race([visualP, axP])
            race.abort()
            if (winner.kind === 'error') throw winner.err
            if (winner.kind === 'ax') {
              const fresh = await capture()
              wakeAxObservation = winner.res.observation ?? null
              waitWakeup = {
                reason: winner.res.reason,
                elapsedMs: winner.res.elapsedMs,
                ...(winner.res.delta ? { delta: winner.res.delta } : {}),
              }
              outcome = { frame: fresh, reason: winner.res.reason }
            } else {
              outcome = winner.res
            }
          } finally {
            signal.removeEventListener('abort', onAbort)
            race.abort()
          }
        } else {
          outcome = await watch(frame, first, capture, signal, watchOpts)
        }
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

      const guard = loopGuard.evaluate({
        turnId: id,
        steps,
        lastProgressed,
        frameChangedFromTwoAgo: (oldFrame) => changed(frame, oldFrame),
        controls: Boolean(controls),
      })

      if (guard.blocked) {
        log('repeat', { id, ...(guard.isTwoCycle ? { cycle: true } : {}) })
        const summary = `#${id}: blocked repeated input`
        recordDialogue(result)
        lastOutcome = summary
        feedback = {
          repeated: true,
          forbiddenSpots: guard.forbiddenSpots,
          reason: guard.reason,
        }
        wake = frame
        continue
      }

      loopGuard.recordSnapshot({ frame, first, batchLen: steps.length, turnId: id })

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
          loopGuard.setLastBatch(dispatched)
          inputs++
          staleStreak = 0
          log('input', { id, action })
        },
      })
      recordDialogue(result)
      if (dispatched.length) {
        lastDispatchedAction = dispatched.at(-1)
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
      await delay(65, undefined, { signal })
    }
  } catch (error) {
    if (signal.aborted) return end('idle', 'Stopped by controller')
    return end('error', error.message)
  } finally {
    page.off('framenavigated', onNavigation)
    page.off('popup', abort)
    page.off('dialog', dismiss)
    await axCollector?.close()
  }
}
