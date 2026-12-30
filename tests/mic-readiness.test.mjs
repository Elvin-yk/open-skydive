import assert from 'node:assert/strict'
import test from 'node:test'
import { openMic, endMic, getMicHealth } from '../ui/media.mjs'

async function withMockMic(run, { acceptZeroPcm = false, addModule = async () => {} } = {}) {
  const keys = ['navigator', 'AudioContext', 'AudioWorkletNode']
  const previous = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]))
  let worklet, context, markers = 0
  const track = { readyState: 'live', muted: false, label: 'fixture', getSettings: () => ({ deviceId: 'fixture' }), stop() {} }
  class Context {
    constructor() { context = this; this.audioWorklet = { addModule }; this.destination = {}; this.state = 'running' }
    createMediaStreamSource() { return { connect: (x) => x } }
    createGain() { return { gain: {}, connect: (x) => x } }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed' }
  }
  class Worklet { constructor() { worklet = this; this.port = { postMessage: () => { markers++ } } } connect(x) { return x } }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } } })
  globalThis.AudioContext = Context
  globalThis.AudioWorkletNode = Worklet
  const ready = [], stalled = [], sent = []
  try {
    assert.equal(await openMic(16000, { onSamples: (data) => sent.push(data), onReady: (info) => ready.push(info), onStalled: (info) => stalled.push(info), acceptZeroPcm, readinessTimeoutMs: 4000 }), true)
    const sample = (value = 0.05) => worklet.port.onmessage({ data: Float32Array.of(value) })
    // The worklet answers a marker after the frames it had already queued.
    const drain = () => { for (; markers; markers--) worklet.port.onmessage({ data: null }) }
    await run({ context, track, sample, drain, ready, stalled, sent })
  } finally {
    endMic()
    for (const k of keys) if (previous[k]) Object.defineProperty(globalThis, k, previous[k]); else delete globalThis[k]
  }
}

test('AudioContext interruption relinquishes the readiness latch and re-emits on fresh samples', async () => {
  await withMockMic(async ({ context, sample, drain, ready }) => {
    sample()
    assert.equal(getMicHealth().ready, true)
    context.state = 'interrupted'
    context.onstatechange()
    assert.equal(getMicHealth().ready, false)
    assert.equal(ready.length, 1)
    await Promise.resolve()
    assert.equal(context.state, 'running')
    sample() // captured before the interruption, delivered after the resume
    assert.equal(getMicHealth().ready, false)
    drain()
    for (let i = 0; i < 5; i++) sample()
    assert.equal(getMicHealth().state, 'ready')
    assert.equal(ready.length, 2)
  })
})

test('mute/unmute never reuses pre-mute PCM, even if zero-valued samples are accepted', async () => {
  for (const acceptZeroPcm of [false, true]) {
    await withMockMic(async ({ track, sample, ready }) => {
      sample()
      track.muted = true
      track.onmute()
      sample()
      track.muted = false
      track.onunmute()
      assert.equal(ready.length, 1)
      assert.equal(getMicHealth().ready, false)
      sample(0)
      assert.equal(getMicHealth().ready, acceptZeroPcm)
      sample()
      assert.equal(getMicHealth().ready, true)
      assert.equal(ready.length, 2)
    }, { acceptZeroPcm })
  }
})

test('suspended context ignores queued readiness frames, times out, and recovers when PCM resumes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await withMockMic(async ({ context, sample, drain, ready, stalled, sent }) => {
    sample()
    assert.equal(ready.length, 1)
    const resumed = Promise.withResolvers()
    context.resume = async () => { await resumed.promise; context.state = 'running' }
    context.state = 'suspended'
    context.onstatechange()
    sample() // already queued by the worklet before suspension
    assert.equal(getMicHealth().ready, false)
    assert.equal(sent.length, 1, 'the main process must not hear a suspended capture either')
    t.mock.timers.tick(4000)
    assert.equal(getMicHealth().state, 'stalled')
    assert.equal(stalled.length, 1)
    resumed.resolve()
    await Promise.resolve()
    drain()
    sample()
    assert.equal(getMicHealth().state, 'ready')
    assert.equal(ready.length, 2)
    t.mock.timers.tick(4000)
    assert.equal(stalled.length, 1)
  })
})

test('a superseded open that finishes late leaves the newer capture running', async () => {
  const late = Promise.withResolvers()
  let loads = 0
  await withMockMic(async ({ context: first }) => {
    const stale = openMic(16000, { onSamples() {} })
    await new Promise(setImmediate)
    assert.equal(loads, 2)
    assert.equal(first.state, 'closed')
    let newest
    const Previous = globalThis.AudioContext
    globalThis.AudioContext = class extends Previous { constructor() { super(); newest = this } }
    assert.equal(await openMic(16000, { onSamples() {} }), true)
    late.resolve()
    assert.equal(Boolean(await stale), false)
    assert.equal(newest.state, 'running')
  }, { addModule: () => ++loads === 2 ? late.promise : Promise.resolve() })
})
