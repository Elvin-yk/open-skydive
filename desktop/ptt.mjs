// Push-to-talk (PTT) utterance coordinator for the desktop main process.
// Buffers ASR segments while the user holds the panel or global trigger, commits at
// most once on clean release, and discards incomplete/cancelled speech on any
// abort (blur, Esc, suspend, mic disconnect, key-up loss).
import { amendSpeech, awaitingReplacement, recordingIntent, unfinished } from './voice-intent.mjs'

// Preserve word boundaries in the spaced scripts supported by the speech packs.
// An Indic vowel sign or a decomposed accent can end a segment.
const wordEnd = /[0-9\p{Script=Latin}\p{Script=Devanagari}\p{Script=Bengali}]\p{M}*(?:[.,;:!?…।॥]+[\p{Pe}\p{Pf}"']*)?$/u
const wordStart = /^[0-9\p{Script=Latin}\p{Script=Devanagari}\p{Script=Bengali}]/u

// A period can also be part of an initialism or an address, rather than
// sentence punctuation. Keep explicit address prefixes and dotted initials.
const initialismEnd = /(?:^|[^\p{L}\p{N}])(?:\p{Script=Latin}\.)+$/u
const initialismStart = /^(?:\p{Script=Latin}\.)+(?=$|[\s,;:!?…\p{Pe}\p{Pf}"'])/u
const addressEnd = /(?:^|[\s<\p{Ps}\p{Pi}"'])(?:https?:\/\/[^\s]*\.|www\.(?:[^\s]*\.)?|[^\s@]+@[^\s@]+\.)$/iu
const addressStart = /^(?:[a-zA-Z0-9-]+(?:[./?#][^\s]|:[0-9]+(?=$|[\s/?#.,;:!?\p{Pe}\p{Pf}"']))|[a-z0-9-]+(?=$|[\s,;\p{Pe}\p{Pf}"']))/u
const quotedAddressEnd = /[\p{Pi}\p{Ps}"'](?:https?:\/\/|www\.)[^\s]*\.$/iu
const quotedAddressStart = /^[a-zA-Z0-9-]+(?=[\p{Pe}\p{Pf}"'])/u
// Only an explicit URL authority followed by digits can be a split port.
const urlPortEnd = /(?:^|[\s<\p{Ps}\p{Pi}"'])(?:https?:\/\/|www\.)(?:[a-z0-9.-]+|\[[a-f0-9:.]+\]):$/iu
const urlPortStart = /^[0-9]+(?=$|[\s/?#.,;:!?\p{Pe}\p{Pf}"'])/u
// When the next segment already contains an email address, keep an immediately
// preceding dot-separated local part intact. A transcript alone cannot always
// distinguish this from a sentence ending; preserve the existing join there.
const emailPrefixEnd = /(?:^|[\s<\p{Ps}\p{Pi}"'])[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*\.$/iu
const emailStart = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i

export function joinUtteranceParts(parts) {
  let out = ''
  for (const raw of parts) {
    const part = typeof raw === 'string' ? raw.trim() : ''
    if (!part) continue
    if (!out) {
      out = part
      continue
    }
    // ASR can split a decimal or a clock time immediately after its separator.
    const insideNumber = /\p{Nd}[.,:]$/u.test(out) && /^\p{Nd}/u.test(part)
    const insideInitialism = initialismEnd.test(out) && initialismStart.test(part)
    const insideAddress = (addressEnd.test(out) &&
        (addressStart.test(part) || (quotedAddressEnd.test(out) && quotedAddressStart.test(part)))) ||
      (urlPortEnd.test(out) && urlPortStart.test(part)) ||
      (emailPrefixEnd.test(out) && emailStart.test(part))
    // Keep the repair marker distinct from a short label or stop command.
    const needsSpace =
      (wordStart.test(part) && wordEnd.test(out) &&
        !insideNumber && !insideInitialism && !insideAddress) ||
      (out.endsWith('不对') && awaitingReplacement(out))
    out += (needsSpace ? ' ' : '') + part
  }
  return out.trim()
}

// Only a complete standalone request may use a pointer binding. In
// particular, quoted dictation and questions are not pointing gestures.
const pointDrag = /^(?:请?\s*(?:把\s*这个|从\s*这里)\s*拖(?:动)?到\s*[这那](?:里|儿)|(?:please\s+)?drag\s+this\s+(?:to\s+)?(?:here|there)|arrastra\s+esto\s+(?:hasta\s+)?(?:all[íi]|aqu[íi]))$/i
const pointClick = /^(?:请?\s*点(?:击)?\s*(?:这个(?:\s*按钮)?|这里)|(?:please\s+)?click\s+(?:this(?:\s+button)?|here)|haz clic aqu[íi])$/i

export class PttSession {
  constructor({ session, isEcho, onPartial, onCommit, onDiscard, onCancel } = {}) {
    this.session = session
    this.isEcho = isEcho
    this.onPartial = onPartial
    this.onCommit = onCommit
    this.onDiscard = onDiscard
    this.onCancel = onCancel
    this.active = null
  }

  isActive() {
    return this.active !== null
  }

  state() {
    return this.active ? this.active.state : 'idle'
  }

  currentId() {
    return this.active ? this.active.id : null
  }

  begin(id, echo = this.isEcho, literal = null, pointing = null) {
    if (this.active) this.cancel('superseded')
    const pttId = id ?? Symbol('ptt')
    // Bind before microphone permission or decoder startup can yield. A
    // resume can replace the controller without changing the task object.
    const { task, controller } = this.session ?? {}
    this.active = {
      id: pttId,
      literal,
      pointing,
      echo,
      task,
      runId: task?.runId,
      controller,
      release: this.session?.holdVoiceInput(),
      state: 'holding',
      segments: [],
      partial: '',
    }
    return pttId
  }

  previewText() {
    if (!this.active) return ''
    return joinUtteranceParts([...this.active.segments, this.active.partial])
  }

  current(hold, afterTakeover = false) {
    return hold.task === this.session?.task && hold.runId === hold.task?.runId &&
      (hold.controller === this.session?.controller || (afterTakeover && !this.session?.controller))
  }

  // The global chord itself can register as typing. Still revoke approval,
  // but let this recording address the same, now paused, task.
  keyboardTakeover() {
    const hold = this.active
    const current = hold && this.current(hold)
    this.session.takeOver()
    if (current && hold.controller) hold.controller = null
  }

  onset() {
    const hold = this.active
    if (!hold) return
    hold.awaitingText = true
    hold.onsetId = (hold.onsetId ?? 0) + 1
    return hold.onsetId
  }

  unrecognized() {
    if (this.active) this.active.incomplete = true
  }

  onTranscript(text, final, onsetId) {
    const hold = this.active
    if (!hold || !this.current(hold)) return false
    const clean = typeof text === 'string' ? text.trim() : ''
    if (!clean) return false
    if (final) {
      // A final echo also retires a misheard partial such as "stop".
      hold.partial = ''
      if (onsetId === hold.onsetId) hold.awaitingText = false
    }
    const echo = hold.echo?.(clean)
    hold.uncertainPartial = !final && echo === 'uncertain'
    if (echo) {
      if (final && echo === 'uncertain') hold.incomplete = true
      if (final && recordingIntent(clean) === 'uncertain') hold.possibleQualifier = true
      return false
    }
    if (final) hold.segments.push(clean)
    else hold.partial = clean
    const preview = this.previewText()
    if (!hold.literal && preview && hold.state === 'holding') this.onPartial?.(preview)
    return true
  }

  async commit(id, { drain } = {}) {
    const hold = this.active
    if (!hold) return { committed: false, reason: 'idle' }
    if (id !== undefined && id !== null && hold.id !== id) {
      return { committed: false, reason: 'stale-id' }
    }
    if (hold.state !== 'holding') {
      return { committed: false, reason: 'already-committing' }
    }
    hold.state = 'committing'
    let drained = true
    try {
      // Latch the destination on key-up, before decoding the tail.
      try {
        hold.pointing?.release?.()
      } catch {
        // A failed pointer sample cannot skip flushing the speech decoder.
        hold.pointing?.dispose?.()
        hold.pointing = {}
      }
      if (drain) drained = (await drain()) !== false
    } catch {
      drained = false
    }
    if (this.active !== hold) {
      return { committed: false, reason: 'cancelled' }
    }
    this.active = null
    try {
      if (!this.current(hold)) {
        this.onCancel?.('superseded')
        return { committed: false, reason: 'superseded' }
      }
      return this.finish(hold, drained)
    } finally {
      hold.pointing?.dispose?.()
      hold.release?.()
    }
  }

  finish(hold, drained) {
    // The undecoded tail could withdraw or correct an otherwise complete command.
    if (!drained || hold.incomplete || hold.awaitingText || hold.uncertainPartial) return this.incomplete('')
    const combined = joinUtteranceParts([...hold.segments, hold.partial])
    if (!combined) {
      this.onDiscard?.('empty', '')
      return { committed: false, reason: 'empty', text: '' }
    }
    // An isolated echo can be ignored, but removing a possible negation
    // from another segment could turn "do not" + "stop" into "stop".
    if (hold.possibleQualifier) return this.incomplete(combined)
    if (hold.literal) return { committed: hold.literal(combined) === true }
    const intent = recordingIntent(combined)
    if (this.session?.task && (intent === 'pause' || intent === 'stop')) {
      if (intent === 'pause') this.session.takeOver('语音暂停')
      else this.session.stop()
      this.onDiscard?.('control', combined)
      return { committed: false, reason: intent }
    }
    if (intent) {
      // Retire approval before dropping an ambiguous draft. Preserve the
      // complete transcript for the discard handler (it may be a question).
      if (intent === 'uncertain') this.session?.takeOver('语音指令不明确，已暂停操作')
      // A synchronous takeover can replace or resume the task.
      if (this.current(hold, true))
        this.onDiscard?.('cancelled', combined)
      return { committed: false, reason: intent === 'uncertain' && hold.task ? intent : 'cancelled', text: combined }
    }
    // pending includes a declined or incompatible correction, even when
    // there is no grammatical reason to wait for another segment.
    const edit = amendSpeech(combined)
    if (unfinished(combined) || edit.pending) {
      return this.incomplete(combined)
    }
    const finalText = (edit.revised ? edit.text : combined).trim()
    if (!finalText || recordingIntent(finalText) || unfinished(finalText)) {
      return this.incomplete(combined)
    }
    // ASR can append a period to a question. Keep it out of the ordinary planner too.
    const phrase = finalText.normalize('NFC').replace(/^[¿¡]|[。.!！?？\s]+$/gu, '').trim()
    const drag = pointDrag.test(phrase)
    if (hold.pointing && (drag || pointClick.test(phrase))) {
      if (hold.partial || edit.revised || /[¿?？]|[。.!！]\s*[。.!！]$/.test(finalText)) return this.incomplete(combined)
      const pointing = hold.pointing
      hold.pointing = null
      this.onCommit?.(finalText, pointing, drag ? 'drag' : 'click')
    } else this.onCommit?.(finalText)
    return { committed: true, text: finalText }
  }

  incomplete(text) {
    this.session?.takeOver('语音指令不完整，已暂停操作')
    this.onDiscard?.('incomplete', text)
    return { committed: false, reason: 'incomplete', text }
  }

  cancel(reason = 'cancelled') {
    const hold = this.active
    if (!hold) return false
    hold.segments = []
    hold.partial = ''
    this.active = null
    // A lost key-up, disconnected mic or interrupted drain cannot establish
    // that the speaker meant to release a pending desktop action.
    if (this.current(hold) && reason !== 'released-before-ready') this.session?.takeOver('语音输入中断，已暂停操作')
    hold.pointing?.dispose?.()
    hold.release?.()
    this.onCancel?.(reason)
    return true
  }
}
