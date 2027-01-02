import { setTimeout as delay } from 'node:timers/promises'
import { InvalidPlan, summarizeTurn, visualPlanner } from './plan.mjs'
import { boxAround, buildRoiComparison, changed, createFrameSampler, createWatch, encode } from './view.mjs'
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
import { createAxContext, pointInRawRect, resolveAxBinding, toPoint } from '../../src/actions.mjs'
import {
  axPromptObservation,
  diffAxPromptObservations,
  readbackAxAction,
  waitForAxWakeup,
} from '../../src/ax-state.mjs'
import { completionReferences, createActionEvidence, createTurnHistory, visibleTextContext, visibleTextLines } from '../../src/turn-history.mjs'
import { actionMadeProgress, createLoopGuard } from '../../src/loop-policy.mjs'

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
  ax = false,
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
  const capture = createFrameSampler(page, check)
  const watch = createWatch()
  const axCollector = ax && !controls ? createCdpAxCollector(page) : null
  const axFrames = new WeakMap()
  const started = performance.now()
  const now = () => Math.round(performance.now() - started)

  const episodeLog = []
  // Strictly Append-Only history turns (never retroactively mutated or head-evicted
  // within normal episodes) so Prefix KV-Cache stays 100% intact across turns.
  const turnHistory = createTurnHistory({ pinInitialImage, maxDialogueTurns })
  const loopGuard = createLoopGuard()
  const actionEvidence = createActionEvidence()
  let lastOutcome = '',
    feedback,
    watchReferenceFrame,
    lastWatchRegion,
    prevFrame,
    wake,
    lastAxObservation,
    lastAxPrompt,
    lastVisibleText,
    lastDispatchedAction,
    lastInputAx,
    lastReadback,
    axPromptActive = false,
    waitWakeup,
    lastDecisionMs,
    lastInputFrame,
    lastInputTurn,
    failedDone
  let invalidStreak = 0,
    staleStreak = 0,
    inputs = 0,
    plans = 0

  const recordLog = (line) => {
    episodeLog.push(line)
    if (episodeLog.length > 42) episodeLog.splice(2, 1)
  }
  const recordDialogue = (res, promptObservation, textObservation) => {
    lastAxPrompt = promptObservation
    lastVisibleText = textObservation
    turnHistory.record({ userText: res.userText, assistantText: res.assistantText })
  }
  const end = (phase, reason) => ({ phase, reason, inputs, plans, elapsedMs: now() })

  function observeAx(frame) {
    if (!axCollector) return null
    // A pixel-identical view cannot replace an observation already shown to the planner.
    if (!axFrames.has(frame)) {
      const previous = prevFrame?.png.equals(frame.png) ? axFrames.get(prevFrame) : undefined
      axFrames.set(frame, previous ?? axCollector.snapshot())
    }
    return axFrames.get(frame)
  }

  try {
    check()
    while (true) {
      const frame = wake ?? (await capture())
      wake = undefined
      check()

      const axObservation = await observeAx(frame)
      check()
      const textObservation = axObservation && !controls
        ? { scope: axObservation.windowId, lines: visibleTextLines(axObservation.visibleText) }
        : null
      const screenText = visibleTextContext(textObservation, turnHistory.hasTurns() ? lastVisibleText : null)
      const axContext = axObservation ? createAxContext(axObservation) : null
      const promptObservation = axPromptObservation(axContext)
      const axDelta = turnHistory.hasAxBase() ? diffAxPromptObservations(lastAxPrompt, promptObservation) : null
      if (promptObservation) axPromptActive = true
      const axReadback = readbackAxAction(lastInputAx, axObservation, lastDispatchedAction)
      lastAxObservation = axObservation

      const id = ++plans
      loopGuard.pruneForbidden(id)
      const lastProgressed = actionMadeProgress({
        readback: axReadback,
        visualChanged: !lastInputFrame || actionProgressed(lastInputFrame, frame, loopGuard.lastBatch),
      })
      if (axReadback && JSON.stringify(axReadback) !== JSON.stringify(lastReadback)) {
        log('readback', { id, ...axReadback })
      }
      const globalChange = prevFrame ? changed(prevFrame, frame) : 1

      const { image, size } = await encode(frame)
      turnHistory.setInitialImage(image)
      actionEvidence.observed({ frame: id, image }, {
        progressed: feedback?.watch ? feedback.progressed : lastProgressed,
      })
      if (axReadback && JSON.stringify(axReadback) !== JSON.stringify(lastReadback)) {
        recordLog({ after: lastInputTurn, readback: axReadback })
      }
      lastReadback = axReadback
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
      const copied = actionEvidence.copiedView()
      const retainCopy = copied && copied.frame !== id && !roiRef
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
        screenText,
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
          reference: retainCopy ? copied.image : roiRef,
          referenceLabel: retainCopy ? 'Earlier shared view at copy time, for reading only. Use the latest screenshot for actions.' : roiLabel,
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
      feedback = undefined
      waitWakeup = undefined

      if (first.name === 'blocked') return end('blocked', first.text)

      if (first.name === 'done') {
        if (controls) return end('done', first.text)
        const latest = await capture()
        if (failedDone && failedDone.inputs === inputs && changed(failedDone.frame, latest, failedDone.region) < 0.002) {
          if (++failedDone.repeats >= 2) return end('error', 'Completion remains unverified')
          const summary = `#${id}: done rejected (no new action since previous audit)`
          recordDialogue(result, promptObservation, textObservation)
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
        const earlier = completionReferences({ frame: 1, image: turnHistory.initialImage() }, actionEvidence, evidence.image)
        check()
        let verdict
        try {
          verdict = await plan({
            context: { goal, elapsedMs: now(), episodeLog },
            ...evidence,
            reference: earlier.length ? earlier.map(({ image }) => image) : undefined,
            referenceLabel: 'Earlier shared screenshots from turns ' + earlier.map(({ frame }) => frame).join(', ') +
              ' in chronological order. Their turn numbers match the execution log. The latest full screenshot follows.',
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
        recordDialogue(result, promptObservation, textObservation)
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
        actionEvidence.dispatched(first, { frame: id, image })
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
              async snapshot() {
                const visible = await capture()
                // Poll the control inventory only after the watched pixels change.
                if (!changed(frame, visible, first.region, 8)) return null
                race.signal.throwIfAborted()
                return observeAx(visible)
              },
              signal: race.signal,
              pollMs: 250,
              region: first.region,
            }).then(
              (res) => (res?.woke ? { kind: 'ax', res } : new Promise(() => {})),
              () => new Promise(() => {}),
            )
            const winner = await Promise.race([visualP, axP])
            race.abort()
            if (winner.kind === 'error') throw winner.err
            if (winner.kind === 'ax') {
              const fresh = await capture()
              waitWakeup = {
                reason: winner.res.reason,
                elapsedMs: winner.res.elapsedMs,
              }
              outcome = { frame: fresh, reason: winner.res.reason, progressed: true }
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
        loopGuard.observeWait(outcome.progressed ?? outcome.reason === 'change')
        if (failedDone) failedDone.region = first.region
        const elapsed = now() - t
        feedback = {
          watch: first.watchUntil, reason: outcome.reason, elapsedMs: elapsed,
          progressed: outcome.progressed ?? outcome.reason === 'change',
        }
        const summary = summarizeTurn(id, [first], size, usePixels, `${outcome.reason} ${elapsed}ms`)
        recordLog(summary)
        recordDialogue(result, promptObservation, textObservation)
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
        recordDialogue(result, promptObservation, textObservation)
        lastOutcome = summary
        feedback = {
          repeated: true,
          forbiddenSpots: guard.forbiddenSpots,
          reason: guard.reason,
        }
        wake = frame
        continue
      }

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
        async recheckTarget(action) {
          const planned = resolveAxBinding(action, axContext)
          if (!planned) return true
          const observed = await axCollector.snapshot()
          const latest = observed && createAxContext(observed)
          const entry = latest?.lookup(planned.id)
          const original = axContext.lookup(planned.id)?.candidate
          return Boolean(
            entry && original && !latest.sensitiveFocused &&
            entry.binding.windowId === planned.binding.windowId &&
            entry.candidate.role === original.role &&
            entry.candidate.name === original.name &&
            entry.candidate.context === original.context &&
            pointInRawRect(toPoint(action, rect), entry.binding.rawRect) &&
            Math.hypot(entry.candidate.x - original.x, entry.candidate.y - original.y) <= 4
          )
        },
        record(action) {
          lastInputFrame = frame
          lastInputTurn = id
          actionEvidence.dispatched(action, { frame: id, image })
          dispatched.push(action)
          loopGuard.setLastBatch(dispatched)
          inputs++
          staleStreak = 0
          log('input', { id, action })
        },
      })
      recordDialogue(result, promptObservation, textObservation)
      if (dispatched.length) {
        loopGuard.recordSnapshot({ frame, first, batchLen: dispatched.length, turnId: id })
        lastInputAx = axObservation
        lastDispatchedAction = dispatched.at(-1)
        lastReadback = null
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
        feedback = stopped.reason === 'stale AX target'
          ? 'The accessibility target could not be confirmed in the current view. No pending input was sent. Reassess the current controls and condition before another proposal.'
          : 'Layout changed mid-batch after ' + dispatched.length +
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
