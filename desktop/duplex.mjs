import {
  amendSpeech,
  awaitingReplacement,
  cancelled,
  localControl,
  recordingIntent,
  unfinished,
} from './voice-intent.mjs'
import { joinUtteranceParts } from './ptt.mjs'
import { expectsLabel } from '../src/local.mjs'

const holdWatchdogMs = 3000
const offlineWatchdogMs = 20000

const NOOP_PREVIEW = Object.freeze({ partial() {}, cancel() {} })

// Enforce at most one active audio input owner (mic, PTT) and one active output owner.
export class AudioCoordinator {
  inputOwner = null
  outputOwner = null

  claimInput(owner) {
    if (!owner || typeof owner.id !== 'string' || typeof owner.stop !== 'function')
      throw Error('Invalid audio input owner')
    this.stopOutput('input-claimed')
    if (this.inputOwner && this.inputOwner.id !== owner.id) {
      const prev = this.inputOwner
      this.inputOwner = null
      prev.stop('superseded')
    }
    this.inputOwner = owner
  }

  releaseInput(id) {
    if (this.inputOwner?.id === id) this.inputOwner = null
  }

  claimOutput(owner) {
    if (!owner || typeof owner.id !== 'string' || typeof owner.stop !== 'function')
      throw Error('Invalid audio output owner')
    if (this.outputOwner && this.outputOwner.id !== owner.id) {
      const prev = this.outputOwner
      this.outputOwner = null
      prev.stop('superseded')
    }
    this.outputOwner = owner
  }

  releaseOutput(id) {
    if (this.outputOwner?.id === id) this.outputOwner = null
  }

  stopOutput(reason = 'manual') {
    const prev = this.outputOwner
    this.outputOwner = null
    if (!prev) return false
    return prev.stop(reason) !== false
  }

  stopInput(reason = 'manual') {
    const prev = this.inputOwner
    this.inputOwner = null
    if (!prev) return false
    return prev.stop(reason) !== false
  }

  stopAll(reason = 'manual') {
    const stoppedOutput = this.stopOutput(reason)
    const stoppedInput = this.stopInput(reason)
    return stoppedOutput || stoppedInput
  }
}

function continueSpeech(prefix, text) {
  if (!prefix || text.startsWith(prefix)) return text
  const gap = /不对$/.test(prefix) || (/[a-z]$/i.test(prefix) && /^[a-z]/i.test(text)) ? ' ' : ''
  return prefix + gap + text
}

// Exactly one utterance may submit a task. Keep its identity after commit so a late withdrawal can stop it.
export class SpeechTurns {
  constructor({
    preview = NOOP_PREVIEW,
    takeover,
    transcript,
    onDiscard,
    submit,
    stop,
    timing,
    incomplete,
    holdInput,
    onBargeIn,
    isEcho,
    followUpOwner,
    expireSpeech,
  } = {}) {
    Object.assign(this, {
      preview: preview ?? NOOP_PREVIEW,
      takeover,
      transcript,
      onDiscard,
      submit,
      stop,
      timing,
      incomplete,
      holdInput,
      onBargeIn,
      isEcho,
      followUpOwner,
      expireSpeech,
    })
  }

  onset(active = () => true, { streaming = true, onsetId, echo } = {}) {
    this.discardSegment = false
    if (this.followUp) this.waitForDecode(this.followUp)
    this.onBargeIn?.('onset')
    if (this.acoustic && !this.acoustic.active()) this.reset()
    if (this.acoustic) {
      if (!streaming) {
        this.acoustic.onsetId = onsetId
        clearTimeout(this.acoustic.wait)
      }
      return false
    }
    if (this.current && !this.current.committed) return false
    const release = this.holdInput?.()
    if (streaming && !release) return false
    const guard = (this.acoustic = { release, active, onsetId, firstId: onsetId, echo, ...Promise.withResolvers() })
    guard.timeout = setTimeout(() => {
      if (this.acoustic === guard) this.expire()
    }, streaming ? holdWatchdogMs : offlineWatchdogMs)
    guard.timeout.unref?.()
    return true
  }

  takeGuard() {
    const guard = this.acoustic
    if (guard) {
      this.acoustic = null
      clearTimeout(guard.timeout)
      clearTimeout(guard.wait)
      guard.resolve()
    }
    return guard
  }

  expire() {
    const missingFinal = !!this.acoustic || !this.current?.committed
    this.reset()
    this.discardSegment = missingFinal
  }

  discardPending() {
    this.clearFollowUp()
    const guard = this.takeGuard()
    guard?.release?.()
    if (this.current && !this.current.committed) this.reset()
  }

  begin() {
    const guard = this.takeGuard()
    this.reset()
    const bargedIn = this.takeover?.('bargeIn') === true
    const turn = (this.current = { start: performance.now(), committed: false, bargeIn: bargedIn })
    guard?.release?.()
    return turn
  }

  local(text, final, { offline = false, onsetId, mode } = {}) {
    if (this.discardSegment) {
      if (final && !offline) this.discardSegment = false
      return
    }
    const guard = this.acoustic
    if (offline && guard && !guard.active()) return this.expire()
    if (offline && guard?.firstId != null && !(onsetId >= guard.firstId)) return
    let echo = guard?.echo?.(text) || this.isEcho?.(text, final)
    if (offline && (!text || echo === 'uncertain')) {
      if (!guard?.release) this.takeover?.()
      return this.expire()
    }
    if (offline && guard && guard.onsetId !== onsetId) {
      if (echo) {
        if (recordingIntent(text) === 'uncertain') this.expire()
        return
      }
      if (!guard.release && !guard.prefix && /^(?:resume|继续)[。.!！]*$/i.test(text.trim())) return
      guard.prefix = joinUtteranceParts([guard.prefix, text])
      return
    }
    const heardFinal = final && !echo
    const repairing =
      guard?.prefix &&
      (awaitingReplacement(guard.prefix) || (expectsLabel(guard.prefix) && amendSpeech(guard.prefix).pending))
    if (guard?.prefix) {
      if (repairing && echo) return this.reset()
      if (repairing && /^no[。.!！?？]*$/i.test(text.trim()))
        return /[?？]/.test(text) ? this.reset() : this.discardPending()
      text = joinUtteranceParts([guard.prefix, echo ? '' : text])
      echo = false
    }
    const intent = offline && !echo && recordingIntent(text)
    if (echo || intent === 'discard') {
      if (final) this.discardPending()
      return
    }
    this.onBargeIn?.('speech')
    if (offline) {
      if (intent === 'pause' || intent === 'stop') {
        this.takeGuard()
        try {
          this.reset()
          return this.submit?.(text, intent)
        } finally {
          guard?.release?.()
        }
      }
      const queued = guard?.prefix && !repairing && !intent
      const repair = awaitingReplacement(text)
      if (guard && !queued && !intent && (repair || expectsLabel(text))) {
        guard.prefix = text
        clearTimeout(guard.wait)
        guard.wait = setTimeout(() => {
          if (this.acoustic === guard) this.reset()
        }, 1200)
        guard.wait.unref?.()
        return
      }
      const incomplete = unfinished(text) || amendSpeech(text).pending
      if (queued || intent === 'uncertain' || incomplete) {
        if (!guard?.release) this.takeover?.()
        this.reset()
        if (heardFinal && !incomplete && guard?.active(true)) this.onDiscard?.('cancelled', text)
        return
      }
    }
    const raw = text
    const continuingBargeIn = Boolean(this.current && !this.current.committed && this.current.bargeIn)
    const owner = continuingBargeIn ? null : this.followUpOwner?.(text, final && expectsLabel(text))
    const pending = this.followUp
    if (pending && (pending.owner !== owner || pending.runId !== owner?.runId)) {
      if (final) {
        this.clearFollowUp()
        this.takeGuard()?.release?.()
        this.transcript?.('', true)
      }
      return
    }
    if (owner) {
      const runId = owner.runId
      if (!pending) {
        this.takeover?.()
        this.reset()
      } else this.takeGuard()?.release?.()
      if (owner.runId !== runId || this.followUpOwner(text) !== owner) return
      text = continueSpeech(pending?.prefix, text)
      this.transcript?.(final ? '' : text, final)
      if (!final) {
        this.followUp ??= { owner, runId }
        return this.waitForDecode(this.followUp)
      }
      this.clearFollowUp()
      if (owner.runId !== runId || this.followUpOwner(text) !== owner) return
      if (awaitingReplacement(text) || expectsLabel(text)) {
        const turn = (this.followUp = { owner, runId, prefix: text.replace(/[。.!！]$/, '') })
        turn.gap = setTimeout(() => this.clearFollowUp(), 1200)
        turn.gap.unref?.()
        return
      }
      const edit = amendSpeech(text)
      if (edit.pending) return this.onDiscard?.('cancelled', text)
      return this.submitFinal(edit.revised ? edit.text : text, localControl(text))
    }
    const turn = this.current && !this.current.committed ? this.current : this.begin()
    clearTimeout(turn.wait)
    if (turn.prefix) {
      const gap = /不对$/.test(turn.prefix) || (/[a-z]$/i.test(turn.prefix) && /^[a-z]/i.test(text)) ? ' ' : ''
      text = turn.prefix + gap + text
    }
    if (!final) return this.partial(text, turn)
    const declinedRepair = /^no[。.!！?？]*$/i.test(raw.trim()) && awaitingReplacement(turn.prefix)
    if (
      (turn.prefix || mode === 'local') &&
      (declinedRepair || cancelled(raw.trim()) || (turn.prefix && cancelled(text.trim())))
    ) {
      this.reset()
      return this.stop?.()
    }
    if (awaitingReplacement(text)) {
      turn.prefix = text.replace(/[。.!！]$/, '')
      turn.wait = setTimeout(() => {
        if (turn !== this.current || turn.committed) return
        this.reset()
        this.incomplete?.(turn)
      }, 1200)
      return
    }
    this.finish(turn, text)
  }

  partial(text, turn) {
    if (!turn || turn !== this.current || turn.committed) return
    if (!turn.heard) {
      this.timing?.('firstPartial', turn.start)
      turn.heard = true
    }
    this.transcript?.(text, false)
    this.preview.partial(text)
  }

  finish(turn, text) {
    if (!turn || turn !== this.current || turn.committed) return
    turn.committed = true
    clearTimeout(turn.wait)
    this.commit(turn, text)
  }

  commit(turn, text) {
    const edit = amendSpeech(text)
    const revised = edit.revised ? edit.text : text
    this.preview.cancel()
    this.transcript?.('', true)
    this.timing?.('speechEndpoint', turn.start)
    this.submitFinal(revised, undefined, { replace: Boolean(turn.bargeIn) })
  }

  submitFinal(text, control, { replace = false } = {}) {
    if (!control && unfinished(text) && this.followUpOwner?.(text)) return this.submit?.(text, 'unknown')
    this.submit?.(text, control ?? (replace ? 'replace' : undefined))
  }

  cancel(turn) {
    if (!turn || turn !== this.current) return
    const wasCommitted = turn.committed
    this.reset()
    if (wasCommitted) this.stop?.()
  }

  waitForDecode(turn) {
    if (turn.deadline) return
    clearTimeout(turn.gap)
    turn.deadline = setTimeout(() => {
      if (this.followUp !== turn) return
      this.clearFollowUp()
      this.discardSegment = true
      this.expireSpeech?.()
    }, 20000)
    turn.deadline.unref?.()
  }

  clearFollowUp() {
    clearTimeout(this.followUp?.gap)
    clearTimeout(this.followUp?.deadline)
    this.followUp = null
  }

  reset() {
    this.clearFollowUp()
    this.discardSegment = false
    const guard = this.takeGuard()
    if (guard?.release) {
      if (guard.active()) this.takeover?.()
      guard.release()
    }
    if (!this.current) return
    clearTimeout(this.current.wait)
    this.current = null
    this.preview.cancel()
    this.transcript?.('', true)
  }
}
