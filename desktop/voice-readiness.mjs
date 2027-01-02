// Microphone readiness, adaptive noise-floor gating and speech onset.
const DEFAULT_SAMPLE_RATE = 16000
const DEFAULT_DEVICE_START_TIMEOUT_MS = 4000
const BRACKETED_NOISE_RE = /^(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|<\|[^|]*\|>)$/u
const PUNCT_ONLY_RE = /^[\p{P}\p{S}\s-]+$/u
const FILLER_NOISE_RE = /^(?:嗯+|呃+|啊+|哦+|额+|诶+|唉+|uh+|um+|er+|ah+|hm+|mm+)$/iu

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function normalizeFinalKey(text) {
  if (typeof text !== 'string') return ''
  return text
    .normalize('NFC')
    .replace(/\uFFFD/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '')
    .trim()
    .toLowerCase()
}

export function isNoiseTranscript(text, language = '') {
  if (typeof text !== 'string') return true
  const cleaned = text.normalize('NFC').replace(/\uFFFD/g, '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return true
  if (PUNCT_ONLY_RE.test(cleaned) || BRACKETED_NOISE_RE.test(cleaned)) return true
  const bare = cleaned.replace(/^[\p{P}\p{S}\s]+|[\p{P}\p{S}\s]+$/gu, '').trim()
  if (!bare) return true
  // Portuguese “um” is a number/article, not an English hesitation.
  if (/^pt(?:[-_]|$)/i.test(language) && /^um$/i.test(bare)) return false
  return FILLER_NOISE_RE.test(bare)
}

export function analyzePcmFrame(samples) {
  if (!samples || typeof samples.length !== 'number' || samples.length === 0) {
    return { length: 0, peak: 0, rms: 0, allZero: true, finite: true }
  }
  let sumSq = 0
  let peak = 0
  let nonZero = false
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    if (!Number.isFinite(v)) {
      return { length: samples.length, peak: 0, rms: 0, allZero: true, finite: false }
    }
    const abs = Math.abs(v)
    if (abs > 0) nonZero = true
    if (abs > peak) peak = abs
    sumSq += v * v
  }
  return {
    length: samples.length,
    peak,
    rms: Math.sqrt(sumSq / samples.length),
    allZero: !nonZero,
    finite: true,
  }
}

// Tracks rolling ambient noise RMS so steady fan/AC hum or brief pops do not
// trigger false wakeups, while low-gain microphones still detect real speech.
export class AdaptiveNoiseGate {
  constructor({
    sampleRate = DEFAULT_SAMPLE_RATE,
    minSpeechRms = 0.012,
    minNoiseFloor = 0.0005,
    maxNoiseFloor = 0.03,
    snrRatio = 2.6,
    floorAlpha = 0.06,
    minVoicedMs = 40,
    hangoverMs = 220,
  } = {}) {
    this.sampleRate = sampleRate
    this.minSpeechRms = minSpeechRms
    this.minNoiseFloor = minNoiseFloor
    this.maxNoiseFloor = maxNoiseFloor
    this.snrRatio = snrRatio
    this.floorAlpha = floorAlpha
    this.minVoicedMs = minVoicedMs
    this.hangoverMs = hangoverMs
    this.reset()
  }

  reset() {
    this.noiseFloor = this.minNoiseFloor
    this.floorSeeded = false
    this.voicedStreakMs = 0
    this.hangoverLeftMs = 0
    this.trailingSilenceMs = 0
    this.totalVoicedMs = 0
    this.speechActive = false
    this.hasVoicedSpeech = false
    this.zeroFrames = 0
    this.nonZeroFrames = 0
  }

  push(samples) {
    const stats = analyzePcmFrame(samples)
    const frameMs = stats.length ? (stats.length * 1000) / this.sampleRate : 0
    if (!stats.length || stats.allZero || !stats.finite) {
      if (stats.length) this.zeroFrames++
      this.voicedStreakMs = 0
      this.trailingSilenceMs += frameMs
      if (this.hangoverLeftMs > 0) {
        this.hangoverLeftMs = Math.max(0, this.hangoverLeftMs - frameMs)
        if (this.hangoverLeftMs === 0) this.speechActive = false
      } else {
        this.speechActive = false
      }
      return {
        ...stats,
        frameMs,
        kind: 'zero-stream',
        threshold: Math.max(this.minSpeechRms, this.noiseFloor * this.snrRatio),
        noiseFloor: this.noiseFloor,
        voiced: false,
        speechActive: this.speechActive,
        trailingSilenceMs: this.trailingSilenceMs,
      }
    }

    this.nonZeroFrames++
    // Seed the ambient noise floor from opening sub-ceiling frames so steady
    // fan/AC hum (e.g. RMS 0.014) does not lock the gate into false speech.
    if (!this.floorSeeded && stats.rms <= this.maxNoiseFloor) {
      this.noiseFloor = clamp(stats.rms, this.minNoiseFloor, this.maxNoiseFloor)
      this.floorSeeded = true
    } else if (this.nonZeroFrames <= 4 && !this.speechActive && stats.rms <= this.maxNoiseFloor) {
      this.noiseFloor = clamp(Math.min(this.noiseFloor, stats.rms), this.minNoiseFloor, this.maxNoiseFloor)
    }

    const threshold = Math.max(this.minSpeechRms, this.noiseFloor * this.snrRatio)
    const voiced = stats.rms >= threshold

    if (voiced) {
      this.voicedStreakMs += frameMs
      this.trailingSilenceMs = 0
      if (this.voicedStreakMs >= this.minVoicedMs) {
        this.speechActive = true
        this.hasVoicedSpeech = true
        this.hangoverLeftMs = this.hangoverMs
        this.totalVoicedMs += frameMs
      }
    } else {
      if (!this.floorSeeded) {
        this.noiseFloor = clamp(stats.rms, this.minNoiseFloor, this.maxNoiseFloor)
        this.floorSeeded = true
      } else {
        this.noiseFloor = clamp(
          this.noiseFloor * (1 - this.floorAlpha) + stats.rms * this.floorAlpha,
          this.minNoiseFloor,
          this.maxNoiseFloor,
        )
      }
      this.voicedStreakMs = 0
      this.trailingSilenceMs += frameMs
      if (this.hangoverLeftMs > 0) {
        this.hangoverLeftMs = Math.max(0, this.hangoverLeftMs - frameMs)
        if (this.hangoverLeftMs === 0) this.speechActive = false
      } else {
        this.speechActive = false
      }
    }

    const kind = this.speechActive
      ? 'speech'
      : stats.rms < Math.max(0.002, this.noiseFloor * 1.25)
        ? 'silence'
        : 'noise'

    return {
      ...stats,
      frameMs,
      kind,
      threshold,
      noiseFloor: this.noiseFloor,
      voiced,
      speechActive: this.speechActive,
      trailingSilenceMs: this.trailingSilenceMs,
    }
  }

  snapshot() {
    return {
      noiseFloor: this.noiseFloor,
      speechActive: this.speechActive,
      hasVoicedSpeech: this.hasVoicedSpeech,
      trailingSilenceMs: this.trailingSilenceMs,
      totalVoicedMs: this.totalVoicedMs,
      zeroFrames: this.zeroFrames,
      nonZeroFrames: this.nonZeroFrames,
    }
  }
}

// Tracks real microphone + decoder readiness. Never reports ready until both
// the local recognizer and a live, unmuted audio track delivering real PCM are up.
export class VoiceReadiness {
  constructor({
    deviceStartTimeoutMs = DEFAULT_DEVICE_START_TIMEOUT_MS,
    streamStallTimeoutMs = 0,
    acceptZeroPcm = false,
    noiseGate = null,
    onStateChange = null,
    onReady = null,
    onStalled = null,
    now = () => performance.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {}) {
    this.deviceStartTimeoutMs = deviceStartTimeoutMs
    this.streamStallTimeoutMs = streamStallTimeoutMs
    this.acceptZeroPcm = Boolean(acceptZeroPcm)
    this.noiseGate = noiseGate ?? new AdaptiveNoiseGate()
    this.onStateChange = onStateChange
    this.onReady = onReady
    this.onStalled = onStalled
    this.now = now
    this.setTimer = setTimer
    this.clearTimer = clearTimer
    this.startTimer = null
    this.stallTimer = null
    this.#resetFields('idle', '')
  }

  #resetFields(state, reason) {
    this.runId = 0
    this.state = state
    this.reason = reason
    this.decoderReady = false
    this.micOpened = false
    this.pcmActive = false
    this.trackMuted = false
    this.trackCount = 0
    this.deviceId = ''
    this.label = ''
    this.startedAt = null
    this.readyAt = null
    this.lastPcmAt = null
    this.readyEmittedForCycle = false
    this.noiseGate.reset()
  }

  #clearTimers() {
    if (this.startTimer != null) {
      this.clearTimer(this.startTimer)
      this.startTimer = null
    }
    if (this.stallTimer != null) {
      this.clearTimer(this.stallTimer)
      this.stallTimer = null
    }
  }

  #isCurrent(runId) {
    return this.runId > 0 && (runId === undefined || runId === this.runId)
  }

  #transition(nextState, reason = '') {
    if (this.state === nextState && this.reason === reason) return
    this.state = nextState
    this.reason = reason
    this.onStateChange?.(this.snapshot())
  }

  #armStartTimeout(runId) {
    if (this.startTimer != null) {
      this.clearTimer(this.startTimer)
      this.startTimer = null
    }
    if (!Number.isFinite(this.deviceStartTimeoutMs) || this.deviceStartTimeoutMs <= 0) return
    if (!this.micOpened || !this.decoderReady || this.state === 'ready') return
    this.startTimer = this.setTimer(() => {
      this.startTimer = null
      if (!this.#isCurrent(runId) || this.state === 'ready') return
      const reason = this.trackMuted
        ? 'track-muted'
        : this.noiseGate.zeroFrames > 0
          ? 'zero-stream'
          : 'no-audio'
      this.#transition('stalled', reason)
      this.onStalled?.(this.snapshot())
    }, this.deviceStartTimeoutMs)
    this.startTimer?.unref?.()
  }

  #armStallTimeout(runId) {
    if (this.stallTimer != null) {
      this.clearTimer(this.stallTimer)
      this.stallTimer = null
    }
    if (!Number.isFinite(this.streamStallTimeoutMs) || this.streamStallTimeoutMs <= 0) return
    if (this.state !== 'ready') return
    this.stallTimer = this.setTimer(() => {
      this.stallTimer = null
      if (!this.#isCurrent(runId) || this.state !== 'ready') return
      this.pcmActive = false
      this.#transition('stalled', 'audio-stalled')
      this.onStalled?.(this.snapshot())
    }, this.streamStallTimeoutMs)
    this.stallTimer?.unref?.()
  }

  #evaluate(runId) {
    if (!this.#isCurrent(runId)) return
    if (this.decoderReady && this.micOpened && !this.trackMuted && this.pcmActive) {
      if (this.startTimer != null) {
        this.clearTimer(this.startTimer)
        this.startTimer = null
      }
      this.readyAt ??= this.now()
      const becameReady = this.state !== 'ready'
      this.#transition('ready', '')
      this.#armStallTimeout(runId)
      if (becameReady && !this.readyEmittedForCycle) {
        this.readyEmittedForCycle = true
        this.onReady?.(this.snapshot())
      }
      return
    }
    if (this.micOpened && this.decoderReady) {
      const reason = this.trackMuted
        ? 'track-muted'
        : this.noiseGate.zeroFrames > 0
          ? 'zero-stream'
          : 'awaiting-audio'
      this.#transition('warming-device', reason)
      this.#armStartTimeout(runId)
      return
    }
    this.#transition('preparing', this.decoderReady ? 'awaiting-mic' : 'awaiting-decoder')
  }

  begin(runId, { deviceId = '', label = '' } = {}) {
    this.#clearTimers()
    this.#resetFields('preparing', 'starting')
    this.runId = runId
    this.deviceId = deviceId
    this.label = label
    this.startedAt = this.now()
    this.onStateChange?.(this.snapshot())
    return this.snapshot()
  }

  markDecoderReady(runId) {
    if (!this.#isCurrent(runId)) return false
    this.decoderReady = true
    this.#evaluate(runId)
    return true
  }

  markMicOpened(runId, { deviceId = this.deviceId, label = this.label, muted = false, trackCount = 1 } = {}) {
    if (!this.#isCurrent(runId)) return false
    this.deviceId = deviceId
    this.label = label
    this.trackCount = trackCount
    if (!Number.isFinite(trackCount) || trackCount <= 0) {
      this.#clearTimers()
      this.micOpened = false
      this.pcmActive = false
      this.#transition('error', 'zero-audio-tracks')
      return false
    }
    this.micOpened = true
    this.trackMuted = Boolean(muted)
    this.pcmActive = false
    this.readyEmittedForCycle = false
    this.#evaluate(runId)
    return true
  }

  markTrackMuted(runId, muted) {
    if (!this.#isCurrent(runId) || !this.micOpened) return false
    const next = Boolean(muted)
    if (this.trackMuted === next) return true
    this.trackMuted = next
    if (next) {
      if (this.stallTimer != null) {
        this.clearTimer(this.stallTimer)
        this.stallTimer = null
      }
      this.pcmActive = false
      this.readyEmittedForCycle = false
    }
    this.#evaluate(runId)
    return true
  }

  markReconnecting(runId, { deviceId = this.deviceId, reason = 'device-ended' } = {}) {
    if (!this.#isCurrent(runId)) return false
    this.#clearTimers()
    this.deviceId = deviceId
    this.micOpened = false
    this.pcmActive = false
    this.trackMuted = false
    this.readyEmittedForCycle = false
    this.#transition('reconnecting', reason)
    return true
  }

  markReconnected(runId, info = {}) {
    if (!this.#isCurrent(runId)) return false
    this.noiseGate.reset()
    return this.markMicOpened(runId, info)
  }

  markDeviceDisconnected(runId, { reason = 'device-ended', reconnecting = false } = {}) {
    if (!this.#isCurrent(runId)) return false
    if (reconnecting) return this.markReconnecting(runId, { reason })
    this.#clearTimers()
    this.micOpened = false
    this.pcmActive = false
    this.trackMuted = false
    this.readyEmittedForCycle = false
    this.#transition('disconnected', reason)
    return true
  }

  observePcm(samples, runId) {
    const analysis = this.noiseGate.push(samples)
    if (!this.#isCurrent(runId) || !this.micOpened) {
      return { ...analysis, ready: false, state: this.state }
    }
    if (!analysis.length || !analysis.finite) {
      return { ...analysis, ready: this.state === 'ready', state: this.state }
    }
    this.lastPcmAt = this.now()
    const liveSignal = !analysis.allZero || this.acceptZeroPcm
    if (liveSignal && !this.trackMuted) {
      this.pcmActive = true
      this.#evaluate(runId)
    } else if (this.state === 'ready') {
      this.#armStallTimeout(runId)
    } else if (this.state === 'warming-device' && analysis.allZero && !this.trackMuted) {
      this.#transition('warming-device', 'zero-stream')
    }
    return { ...analysis, ready: this.state === 'ready', state: this.state }
  }

  stop(reason = 'stopped') {
    this.#clearTimers()
    if (this.state === 'idle' && this.runId === 0) return
    this.#resetFields('idle', reason)
    this.onStateChange?.(this.snapshot())
  }

  get ready() {
    return this.state === 'ready'
  }

  snapshot() {
    return {
      runId: this.runId,
      state: this.state,
      ready: this.state === 'ready',
      reason: this.reason,
      decoderReady: this.decoderReady,
      micOpened: this.micOpened,
      pcmActive: this.pcmActive,
      trackMuted: this.trackMuted,
      trackCount: this.trackCount,
      deviceId: this.deviceId,
      label: this.label,
      zeroFrames: this.noiseGate.zeroFrames,
      nonZeroFrames: this.noiseGate.nonZeroFrames,
      noiseFloor: this.noiseGate.noiseFloor,
      readyLatencyMs:
        this.startedAt != null && this.readyAt != null ? Math.max(0, Math.round(this.readyAt - this.startedAt)) : null,
    }
  }
}

export function createVoiceReadiness(options) {
  return new VoiceReadiness(options)
}

// Local energy can pause an active task before the first ASR hypothesis.
// An onset cannot start a task. Re-arm only after quiet, not between words.
export class VoiceOnset {
  voiced = 0
  quiet = 0
  active = false

  constructor(timing) {
    this.timing = timing
  }

  push(samples) {
    if (!samples.length) return false
    let energy = 0
    for (const sample of samples) energy += sample * sample
    if (this.timing) {
      if (energy >= samples.length * 0.01 ** 2) {
        this.firstPacket ??= performance.now()
        this.silence = 0
      } else if (this.firstPacket != null && (this.silence += samples.length) >= 16000 * 1.5) {
        this.firstPacket = undefined
      }
    }
    if (energy < samples.length * 0.015 ** 2) {
      this.voiced = 0
      this.quiet += samples.length
      if (this.quiet >= 16000 * 0.2) this.active = false
      return false
    }
    if (!this.voiced && !this.active && this.timing) this.burst = this.inSpeech ? performance.now() : this.firstPacket
    this.quiet = 0
    this.voiced += samples.length
    if (this.active || this.voiced < 16000 * 0.05) return false
    this.active = true
    return true
  }

  held() {
    if (this.burst != null) this.timing?.('voiceToHold', this.burst)
  }

  transcript(final) {
    if (!final && !this.inSpeech && this.firstPacket != null)
      this.timing?.('voiceToFirstPartial', this.firstPacket)
    this.inSpeech = !final
    if (final) this.firstPacket = undefined
  }
}
