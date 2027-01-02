import { PttSession } from '../desktop/ptt.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { SpeechPool } from '../desktop/speech-pool.mjs'
import { runSpeechWorker } from '../desktop/speech-worker.mjs'
import {
  amendSpeech,
  awaitingReplacement,
  isCancelUtterance,
} from '../desktop/voice-intent.mjs'
import {
  AdaptiveNoiseGate,
  VoiceReadiness,
  analyzePcmFrame,
  isNoiseTranscript,
} from '../desktop/voice-readiness.mjs'
import {
  endMic,
  getMicHealth,
  mountMicStatus,
  openMic,
  watchMicrophones,
} from '../ui/media.mjs'
import { EchoGuard, parseWavPcm, replayRealMicWav, runReplay } from './fixtures/voice/replay.mjs'

function makeSine(length, amp, freq = 360, sampleRate = 16000, phase = 0) {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * (i + phase)) / sampleRate)
  }
  return out
}

function makeFakeTrack({ deviceId = 'mic-1', label = 'USB Mic', muted = false, readyState = 'live' } = {}) {
  return {
    muted,
    readyState,
    label,
    stopped: false,
    onended: null,
    onmute: null,
    onunmute: null,
    getSettings: () => ({ deviceId }),
    stop() {
      this.stopped = true
      this.readyState = 'ended'
    },
  }
}

function makeFakeStream(tracks) {
  return {
    tracks,
    getTracks: () => tracks,
    getAudioTracks: () => tracks,
  }
}

function installBrowserEnv({ getUserMedia, enumerateDevices = async () => [] }) {
  const prev = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    AudioContext: Object.getOwnPropertyDescriptor(globalThis, 'AudioContext'),
    AudioWorkletNode: Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode'),
  }
  const listeners = new Set()
  const state = {
    contexts: [],
    worklets: [],
    audioChunks: [],
    skyCalls: [],
  }

  class FakeAudioContext {
    constructor(options) {
      this.options = options
      this.state = 'running'
      this.closed = false
      this.resumedCount = 0
      this.destination = {}
      this.onstatechange = null
      this.audioWorklet = { addModule: async () => {} }
      state.contexts.push(this)
    }
    createMediaStreamSource() {
      return { connect: (t) => t }
    }
    createGain() {
      return { gain: { value: 1 }, connect: (t) => t }
    }
    async resume() {
      this.resumedCount++
      this.state = 'running'
    }
    async close() {
      this.closed = true
      this.state = 'closed'
    }
  }

  class FakeAudioWorkletNode {
    constructor() {
      this.port = { onmessage: null }
      state.worklets.push(this)
    }
    connect(t) {
      return t
    }
  }

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia,
        enumerateDevices,
        addEventListener(type, fn) {
          if (type === 'devicechange') listeners.add(fn)
        },
        removeEventListener(type, fn) {
          listeners.delete(fn)
        },
      },
    },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      sky: {
        audio: (data) => state.audioChunks.push(data),
        call: (op, value) => state.skyCalls.push([op, value]),
      },
    },
  })
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: FakeAudioContext })
  Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: FakeAudioWorkletNode })

  return {
    state,
    emitDeviceChange() {
      for (const fn of [...listeners]) fn()
    },
    listenerCount: () => listeners.size,
    restore() {
      endMic()
      for (const [key, desc] of Object.entries(prev)) {
        if (desc) Object.defineProperty(globalThis, key, desc)
        else delete globalThis[key]
      }
    },
  }
}

function makeFakeElement(tag, doc) {
  const attrs = new Map()
  const listeners = new Map()
  const el = {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    className: '',
    type: '',
    textContent: '',
    hidden: false,
    dataset: {},
    children: [],
    parentNode: null,
    setAttribute(name, value) {
      attrs.set(name, String(value))
    },
    getAttribute(name) {
      return attrs.get(name) ?? null
    },
    append(...nodes) {
      for (const node of nodes) {
        node.parentNode = el
        el.children.push(node)
      }
    },
    remove() {
      if (!el.parentNode) return
      const idx = el.parentNode.children.indexOf(el)
      if (idx >= 0) el.parentNode.children.splice(idx, 1)
      el.parentNode = null
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    click() {
      for (const fn of listeners.get('click') ?? []) fn()
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0
    },
  }
  return el
}

function createFakeDom() {
  const doc = {
    createElement(tag) {
      return makeFakeElement(tag, doc)
    },
  }
  return makeFakeElement('div', doc)
}

function makeWavBuffer(samples, sampleRate = 16000) {
  const dataBytes = samples.length * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2)
  }
  return buf
}

test('VoiceReadiness waits for decoder, unmuted track, and non-zero PCM before signaling ready', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let nowMs = 100
  const transitions = []
  const readyEvents = []
  const stalledEvents = []
  const vr = new VoiceReadiness({
    deviceStartTimeoutMs: 2000,
    streamStallTimeoutMs: 1500,
    now: () => nowMs,
    onStateChange: (s) => transitions.push(`${s.state}:${s.reason}`),
    onReady: (s) => readyEvents.push(s),
    onStalled: (s) => stalledEvents.push(s),
  })

  vr.begin(1, { deviceId: 'bt-1', label: 'AirPods' })
  assert.equal(vr.ready, false)

  // Decoder ready alone cannot signal ready.
  vr.markDecoderReady(1)
  assert.equal(vr.state, 'preparing')
  assert.equal(readyEvents.length, 0)

  // Mic opens muted (Bluetooth HFP delay).
  vr.markMicOpened(1, { deviceId: 'bt-1', label: 'AirPods', muted: true, trackCount: 1 })
  assert.equal(vr.state, 'warming-device')
  assert.equal(vr.snapshot().reason, 'track-muted')

  // All-zero frames while muted stay warming-device.
  vr.observePcm(new Float32Array(320), 1)
  assert.equal(vr.ready, false)

  // Unmuted, still all-zero frames -> stays warming-device with zero-stream reason.
  vr.markTrackMuted(1, false)
  vr.observePcm(new Float32Array(320), 1)
  assert.equal(vr.state, 'warming-device')
  assert.equal(vr.snapshot().reason, 'zero-stream')
  assert.equal(readyEvents.length, 0)

  // Stale runId is ignored.
  vr.observePcm(makeSine(320, 0.05), 99)
  assert.equal(vr.ready, false)

  // Real ambient non-zero PCM arrives -> ready ONCE.
  nowMs = 650
  vr.observePcm(makeSine(320, 0.004), 1)
  vr.observePcm(makeSine(320, 0.005), 1)
  assert.equal(vr.ready, true)
  assert.equal(readyEvents.length, 1)
  assert.equal(readyEvents[0].readyLatencyMs, 550)

  // Audio stream stops arriving for 1500ms -> stalls and revokes ready.
  t.mock.timers.tick(1500)
  assert.equal(vr.ready, false)
  assert.equal(vr.state, 'stalled')
  assert.equal(stalledEvents.at(-1).reason, 'audio-stalled')

  // Zero audio tracks fails closed immediately.
  vr.begin(2)
  vr.markDecoderReady(2)
  assert.equal(vr.markMicOpened(2, { trackCount: 0 }), false)
  assert.equal(vr.state, 'error')
  assert.equal(vr.snapshot().reason, 'zero-audio-tracks')

  // Sustained zero-only stream times out into stalled:zero-stream.
  vr.begin(3)
  vr.markDecoderReady(3)
  vr.markMicOpened(3, { trackCount: 1 })
  vr.observePcm(new Float32Array(320), 3)
  t.mock.timers.tick(2000)
  assert.equal(vr.state, 'stalled')
  assert.equal(vr.snapshot().reason, 'zero-stream')
  vr.stop()
  assert.equal(vr.state, 'idle')
})

test('AdaptiveNoiseGate suppresses steady fan hum, pops, and NaN frames while detecting speech', () => {
  const gate = new AdaptiveNoiseGate({ sampleRate: 16000 })
  assert.equal(analyzePcmFrame(new Float32Array([0, NaN])).finite, false)

  // Steady fan noise (RMS ~0.014) adapts noise floor without false wakeup.
  for (let i = 0; i < 20; i++) {
    const r = gate.push(makeSine(320, 0.02, 120, 16000, i * 320))
    assert.equal(r.speechActive, false)
  }
  // Single 20ms click/pop does not meet minVoicedMs (40ms).
  assert.equal(gate.push(makeSine(320, 0.2, 2000)).speechActive, false)
  assert.equal(gate.push(makeSine(320, 0.01, 120)).speechActive, false)

  // Non-finite frame is treated safely.
  assert.equal(gate.push(new Float32Array([Infinity, 0])).kind, 'zero-stream')

  // Real speech burst (120ms, RMS ~0.08) triggers speechActive.
  let activeCount = 0
  for (let i = 0; i < 6; i++) {
    if (gate.push(makeSine(320, 0.11, 350, 16000, i * 320)).speechActive) activeCount++
  }
  assert.ok(activeCount >= 4)

  // Trailing quiet drains hangover and tracks trailing silence.
  let tail
  for (let i = 0; i < 20; i++) tail = gate.push(new Float32Array(320))
  assert.equal(tail.speechActive, false)
  assert.ok(tail.trailingSilenceMs >= 380)
})

test('openMic rejects zero audio tracks, falls back from zero-track device, and tracks Bluetooth readiness', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fallbacks = []
  const ready = []
  const stalled = []
  const states = []
  const goodTrack = makeFakeTrack({ deviceId: 'builtin', label: 'Built-in Mic', muted: true })

  const env = installBrowserEnv({
    getUserMedia: async (constraints) => {
      if (constraints.audio.deviceId?.exact === 'zero-bt') return makeFakeStream([])
      if (constraints.audio.deviceId?.exact === 'dead-default') return makeFakeStream([])
      return makeFakeStream([goodTrack])
    },
  })
  try {
    // 1. Specific device with zero tracks falls back to default device.
    const ok = await openMic(16000, {
      deviceId: 'zero-bt',
      readinessTimeoutMs: 1200,
      onFallback: (id, err) => fallbacks.push({ id, code: err.code }),
      onReady: (info) => ready.push(info),
      onStalled: (info) => stalled.push(info),
      onStateChange: (info) => states.push(info.state),
    })
    assert.equal(ok, true)
    assert.deepEqual(fallbacks, [{ id: 'zero-bt', code: 'ZERO_AUDIO_TRACKS' }])
    assert.equal(getMicHealth().ready, false)
    assert.equal(getMicHealth().state, 'warming-device')

    // Stalls if Bluetooth stays muted past readinessTimeoutMs.
    t.mock.timers.tick(1200)
    assert.equal(stalled.length, 1)
    assert.equal(stalled[0].reason, 'track-muted')

    // Unmutes and sends zero frame -> still not ready; then real PCM -> ready once.
    goodTrack.muted = false
    goodTrack.onunmute()
    env.state.worklets[0].port.onmessage({ data: new Float32Array(320) })
    assert.equal(ready.length, 0)
    env.state.worklets[0].port.onmessage({ data: makeSine(320, 0.01) })
    assert.equal(ready.length, 1)
    assert.equal(getMicHealth().ready, true)
    endMic()
  } finally {
    env.restore()
  }

  // 2. Default device returning zero audio tracks rejects with ZERO_AUDIO_TRACKS and zero leaked contexts.
  const env2 = installBrowserEnv({
    getUserMedia: async () => makeFakeStream([]),
  })
  try {
    await assert.rejects(
      () => openMic(16000),
      (err) => err.name === 'NotReadableError' && err.code === 'ZERO_AUDIO_TRACKS',
    )
    assert.equal(env2.state.contexts.length, 0)
  } finally {
    env2.restore()
  }
})

test('openMic autoReconnect recovers after unplug, watchMicrophones tracks devicechange, and endMic cancels reconnect', async () => {
  const firstTrack = makeFakeTrack({ deviceId: 'usb-1', label: 'USB Mic' })
  const fallbackTrack = makeFakeTrack({ deviceId: 'builtin', label: 'Built-in Mic' })
  let devices = [{ kind: 'audioinput', deviceId: 'usb-1', label: 'USB Mic' }]
  let streamCall = 0
  const reconnecting = []
  const reconnected = []
  const ready = []
  const deviceSnapshots = []

  const env = installBrowserEnv({
    getUserMedia: async () => {
      streamCall++
      return streamCall === 1 ? makeFakeStream([firstTrack]) : makeFakeStream([fallbackTrack])
    },
    enumerateDevices: async () => devices,
  })
  try {
    const disposeWatch = watchMicrophones((list) => deviceSnapshots.push(list))
    await openMic(16000, {
      deviceId: 'usb-1',
      autoReconnect: { maxAttempts: 2, retryDelayMs: 25, fallbackToDefault: true },
      onReconnecting: (info) => reconnecting.push(info),
      onReconnected: (info) => reconnected.push(info),
      onReady: (info) => ready.push(info),
    })
    env.state.worklets[0].port.onmessage({ data: makeSine(320, 0.02) })
    assert.equal(ready.length, 1)

    // Unplug USB mic; devicechange announces built-in fallback.
    devices = [{ kind: 'audioinput', deviceId: 'builtin', label: 'Built-in Mic' }]
    firstTrack.onended()
    env.emitDeviceChange()
    await new Promise((r) => setTimeout(r, 60))

    assert.equal(reconnecting.length, 1)
    assert.equal(reconnected.length, 1)
    assert.equal(reconnected[0].fallback, true)
    assert.equal(getMicHealth().ready, false)

    // Live PCM on fallback mic re-establishes ready.
    env.state.worklets.at(-1).port.onmessage({ data: makeSine(320, 0.02) })
    assert.equal(ready.length, 2)
    assert.equal(getMicHealth().ready, true)
    assert.ok(deviceSnapshots.length >= 1)

    disposeWatch()
    endMic()
    assert.equal(env.listenerCount(), 0)
    assert.equal(getMicHealth().state, 'idle')
  } finally {
    env.restore()
  }
})

test('mountMicStatus renders readiness states, invokes callbacks, and cleans up on dispose', () => {
  const root = createFakeDom()
  const calls = []
  const widget = mountMicStatus(root, {
    lang: 'zh',
    onReconnect: () => calls.push('reconnect'),
    onUseDefault: () => calls.push('default'),
    onStop: () => calls.push('stop'),
  })

  assert.equal(root.children.length, 1)
  const panel = root.children[0]
  const [badge, meta, actions] = panel.children
  const [reconnectBtn, defaultBtn, stopBtn] = actions.children

  widget.update({ state: 'warming-device', label: 'AirPods', continuous: true })
  assert.equal(panel.dataset.voiceState, 'warming-device')
  assert.equal(panel.dataset.voiceReady, 'false')
  assert.match(badge.textContent, /预热/)
  assert.match(meta.textContent, /AirPods.*连续模式/)
  assert.equal(reconnectBtn.hidden, true)
  assert.equal(stopBtn.hidden, false)

  widget.update({ state: 'stalled', reason: 'zero-stream', label: 'AirPods', lang: 'en' })
  assert.equal(panel.dataset.voiceState, 'stalled')
  assert.match(badge.textContent, /No live audio signal/)
  assert.equal(reconnectBtn.hidden, false)
  assert.equal(defaultBtn.hidden, false)

  reconnectBtn.click()
  defaultBtn.click()
  stopBtn.click()
  assert.deepEqual(calls, ['reconnect', 'default', 'stop'])

  widget.dispose()
  assert.equal(root.children.length, 0)
  assert.equal(reconnectBtn.listenerCount('click'), 0)
})

test('SpeechPool suppresses duplicate trailing finals and noise tails while allowing fresh re-spoken commands', () => {
  let nowMs = 0
  const delivered = []
  const suppressed = []
  let zeroStreamWarnings = 0
  const scripted = ['点击收藏', '点击收藏。', '...', '[BLANK_AUDIO]', '嗯', '点击收藏']

  class ScriptedWorker extends EventEmitter {
    port = new EventEmitter()
    pending = []
    constructor(_url, { workerData }) {
      super()
      this.port.postMessage = (msg) => this.pending.push(msg)
      this.port.close = () => {}
      runSpeechWorker(
        this.port,
        workerData,
        class {
          constructor(_dir, emit) {
            this.emit = emit
          }
          reset() {}
          push() {
            const next = scripted.shift()
            if (next !== undefined) this.emit(next, true)
          }
        },
      )
    }
    postMessage(msg) {
      this.port.emit('message', msg)
    }
    flush() {
      for (const msg of this.pending.splice(0)) this.emit('message', msg)
    }
  }

  const pool = new SpeechPool(ScriptedWorker, { now: () => nowMs })
  pool.start({
    path: '/fake',
    onText: (text, final, onsetId) => delivered.push([text, final, onsetId]),
    onSuppressed: (info) => suppressed.push(info),
    onZeroStream: () => zeroStreamWarnings++,
  })

  // Utterance 1 with voiced audio.
  pool.push(makeSine(320, 0.08), 1)
  pool.worker.flush()
  // Duplicate tail + 3 noise tails on silence frames.
  for (let i = 0; i < 4; i++) {
    nowMs += 100
    pool.push(new Float32Array(320), 1)
    pool.worker.flush()
  }
  // Genuine second utterance with fresh voiced PCM and new onsetId.
  nowMs += 300
  pool.push(makeSine(320, 0.09), 2)
  pool.worker.flush()

  assert.deepEqual(delivered, [
    ['点击收藏', true, 1],
    ['点击收藏', true, 2],
  ])
  assert.equal(pool.stats().suppressedDuplicates, 1)
  assert.equal(pool.stats().suppressedNoise, 3)
  assert.equal(suppressed.length, 4)

  // Separate zero-only run warns once after 50 zero frames.
  pool.start({
    path: '/fake',
    onText: () => {},
    onZeroStream: () => zeroStreamWarnings++,
  })
  for (let i = 0; i < 60; i++) pool.push(new Float32Array(320))
  assert.equal(zeroStreamWarnings, 1)
  pool.close()
})

test('voice-flow handles Chinese repair-then-cancel and expanded English/Chinese corrections safely', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  assert.deepEqual(amendSpeech('Click Sunset, I mean click Forest'), { text: 'click Forest', revised: true })
  assert.deepEqual(amendSpeech('Click Sunset, I meant Inbox'), { text: 'Click Inbox', revised: true })
  assert.deepEqual(amendSpeech('Click Sunset then click Forest, make that Inbox'), {
    text: 'Click Sunset then click Inbox',
    revised: true,
  })
  assert.deepEqual(amendSpeech('Click Sunset, change that to Forest'), { text: 'Click Forest', revised: true })
  assert.deepEqual(amendSpeech('点击日落，我是说松林'), { text: '点击松林', revised: true })
  assert.deepEqual(amendSpeech('点击日落，说错了，改成松林'), { text: '点击松林', revised: true })
  assert.equal(awaitingReplacement('Click Sunset, I mean'), true)
  assert.equal(awaitingReplacement('点击日落，我是说'), true)

  for (const cancelledPhrase of [
    '点击日落，不对，算了',
    '点击日落，不对，改成松林，还是算了',
    '把配色改成日落，不对，不用了',
    '点击日落，取消吧',
    'Click Sunset, I mean Forest, never mind',
    'Click Sunset, scratch that',
    'Click Sunset, actually, no',
  ]) {
    assert.equal(isCancelUtterance(cancelledPhrase), true, cancelledPhrase)
    assert.equal(awaitingReplacement(cancelledPhrase), false, cancelledPhrase)
    assert.deepEqual(amendSpeech(cancelledPhrase), { text: cancelledPhrase })
  }
})

test('PTT ignores echoes, commits one correction on release and drops late finals and cancellations', async () => {
  const echo = new EchoGuard()
  echo.onStart('请确认发送消息')
  echo.onStop()
  const finals = []
  const cancels = []
  const ptt = new PttSession({
    isEcho: echo.snapshot(),
    onCommit: (text) => finals.push(text),
    onDiscard: (reason) => cancels.push(reason),
  })
  ptt.begin()
  assert.equal(ptt.onTranscript('请确认发送消息', true), false)
  assert.equal(isNoiseTranscript('...'), true)
  ptt.onTranscript('点击日落', true, ptt.onset())
  ptt.onTranscript('不对，改成松林', true, ptt.onset())
  assert.deepEqual(finals, [])
  assert.equal((await ptt.commit()).committed, true)
  assert.equal(ptt.onTranscript('点击松林。', true), false)
  assert.deepEqual(finals, ['点击松林'])
  ptt.begin()
  ptt.onTranscript('Click Inbox', true)
  assert.equal((await ptt.commit()).committed, true)
  ptt.begin()
  ptt.onTranscript('点击日落', true)
  ptt.onTranscript('算了', true)
  assert.equal((await ptt.commit()).committed, false)
  assert.deepEqual(cancels, ['cancelled'])
  assert.deepEqual(finals, ['点击松林', 'Click Inbox'])
  assert.equal(isNoiseTranscript('[BLANK_AUDIO]'), true)
  assert.equal(isNoiseTranscript('停止'), false)
})

test('offline replay script passes all simulated scenarios and separates #226 real-mic WAV replay', async () => {
  const report = await runReplay()
  assert.equal(report.simulated.dataSource, 'simulated')
  assert.equal(report.simulated.total, 7)
  assert.equal(report.simulated.failed, 0)
  assert.equal(report.realMic226.tested, false)

  // Verify the WAV replay path end-to-end with a temporary synthetic PCM WAV file.
  const dir = mkdtempSync(join(tmpdir(), 'skydive-voice-wav-'))
  try {
    const pcm = new Float32Array(16000) // 1.0s: 200ms silence + 300ms speech + 500ms silence
    const speech = makeSine(4800, 0.12, 340, 16000)
    pcm.set(speech, 3200)
    const wavPath = join(dir, 'sample.wav')
    writeFileSync(wavPath, makeWavBuffer(pcm, 16000))

    const parsed = parseWavPcm(makeWavBuffer(pcm, 16000))
    assert.equal(parsed.sampleRate, 16000)
    assert.equal(parsed.samples.length, 16000)

    const wavResult = replayRealMicWav(wavPath)
    assert.equal(wavResult.dataSource, 'real-mic-wav (#226)')
    assert.equal(wavResult.readyReached, true)
    assert.equal(wavResult.stalledZeroStream, false)
    assert.ok(wavResult.voicedMs >= 200)
    assert.ok(wavResult.trailingSilenceMs >= 450)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
