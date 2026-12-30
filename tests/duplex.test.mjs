import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate as flush } from 'node:timers/promises'
import { AudioCoordinator, SpeechTurns } from '../desktop/duplex.mjs'
import { VoiceOnset } from '../desktop/voice-readiness.mjs'
import { Session, defaults } from '../src/session.mjs'

function setup() {
  const events = []
  const turns = new SpeechTurns({
    preview: { partial: (text) => events.push(text), cancel: () => events.push('clear') },
    takeover: () => events.push('takeover'),
    transcript: () => {},
    submit: (text) => events.push('submit ' + text),
    stop: () => events.push('stop'),
    timing: () => {},
  })
  return { events, turns }
}

test('a revised command owns preview and commit, including a late withdrawal', () => {
  const { turns, events } = setup()
  const old = turns.begin()
  turns.partial('click no', old)
  const current = turns.begin()
  turns.partial('click yes', current)
  turns.finish(old, 'no')
  turns.finish(current, 'yes')
  turns.finish(current, 'yes')
  turns.partial('stale', current)
  turns.cancel(old)
  turns.cancel(current)
  turns.cancel(current)
  assert.deepEqual(events, [
    'takeover',
    'click no',
    'clear',
    'takeover',
    'click yes',
    'clear',
    'submit yes',
    'clear',
    'stop',
  ])
})

test('stop or manual takeover invalidates both buffered and committed speech', () => {
  const { turns, events } = setup()
  const old = turns.begin()
  turns.reset()
  turns.finish(old, 'late voice')
  const next = turns.begin()
  turns.finish(next, 'ok')
  turns.reset()
  turns.cancel(next)
  assert.deepEqual(events, ['takeover', 'clear', 'takeover', 'clear', 'submit ok', 'clear'])
})

test('10 ms audio packets preserve every sample across audio render quanta', () => {
  const script = readFileSync(new URL('../ui/audio-worklet.js', import.meta.url), 'utf8')
  for (const sampleRate of [16000, 24000]) {
    let worklet
    const packets = []
    runInNewContext(script, {
      AudioWorkletProcessor: class {
        port = { postMessage: (chunk) => packets.push(chunk && [...chunk]) }
      },
      sampleRate,
      registerProcessor: (_, Processor) => {
        worklet = new Processor()
      },
    })
    const input = Float32Array.from({ length: sampleRate / 5 }, (_, i) => i)
    for (let i = 0; i < input.length; i += 128) worklet.process([[input.subarray(i, i + 128)]])
    assert.equal(packets.length, 20)
    assert.ok(packets.every((packet) => packet.length === sampleRate / 100))
    assert.deepEqual(packets.flat(), [...input])
    // A marker comes back after the queued frames and drops the unfinished one.
    worklet.process([[input.subarray(0, 64)]])
    worklet.port.onmessage({ data: null })
    worklet.process([[input.subarray(0, sampleRate / 100)]])
    assert.deepEqual(packets.slice(20), [null, [...input.subarray(0, sampleRate / 100)]])
  }
})

async function reviewing() {
  const clicks = []
  const session = new Session(
    {
      plan(task) {
        task.observe({ hash: task.rounds })
        task.setReviewer(() => {})
        return task.history.length
          ? [{ name: 'done', text: 'Tab opened' }]
          : [{ name: 'click', x: 280, y: 620 }]
      },
      recordAction() {},
      perform: (a) => clicks.push(a.name),
    },
    () => {},
  )
  session.config = { ...defaults, mode: 'vision', brain: 'single', desktop: true, quick: false }
  const turns = new SpeechTurns({
    preview: { cancel() {}, partial() {} },
    timing() {},
    transcript() {},
    followUpOwner: (text, fragment) => (fragment || session.isFollowUp(text)) && session.task,
    takeover: () => session.takeOver(),
    holdInput: (owner) => session.holdVoiceInput(owner),
    submit(text, route) {
      if (route === 'pause') return session.takeOver()
      if (route === 'stop') return session.stop()
      return session.submit(text, { voice: true })
    },
  })
  const run = session.submit('Open a tab')
  await flush()
  assert.equal(session.state.phase, 'review')
  return { session, turns, clicks, run, approve: session.review.bind(session, session.state.id, true) }
}

function reserve(turns, session) {
  const { task, controller } = session
  return turns.onset(() => session.task === task && session.controller === controller)
}

test('five 10 ms packets block an approval before any transcript or network call', async () => {
  const { session, turns, clicks, run, approve } = await reviewing()
  const onset = new VoiceOnset()
  const packet = new Float32Array(160).fill(0.05)
  for (let i = 0; i < 4; i++) assert.equal(onset.push(packet), false)
  assert.equal(onset.push(packet), true)
  assert.equal(reserve(turns, session), true)
  const hold = session.voiceHold
  assert.equal(hold.task, session.task)
  assert.equal(turns.current, undefined)
  assert.equal(reserve(turns, session), false)
  approve()
  await flush()
  assert.deepEqual(clicks, [])
  turns.local('停', false)
  await turns.local('停止', true)
  await run
  assert.equal(session.state.phase, 'idle')
  assert.equal(session.voiceHold, null)
  assert.deepEqual(clicks, [])
})

test('a split correction submits only the replacement without continuous speech or a draft', () => {
  const { turns, events } = setup()
  turns.local('Select Completed, actually', true)
  assert.deepEqual(events, ['takeover'])
  turns.local('Active', true)
  assert.deepEqual(events, ['takeover', 'clear', 'submit Select Active'])
})

test('a standalone no cancels a punctuated correction without a draft', () => {
  const { turns, events } = setup()
  turns.local('Click Sunset, actually,', true)
  turns.local('No.', true)
  assert.deepEqual(events, ['takeover', 'clear', 'stop'])
})

test('AudioCoordinator enforces one input owner and one output source with unified stop', () => {
  const log = []
  const audio = new AudioCoordinator()

  audio.claimOutput({ id: 'cue-1', stop: (r) => log.push(['cue-1-stop', r]) })
  audio.claimInput({ id: 'local-mic', stop: (r) => log.push(['mic-stop', r]) })
  assert.equal(audio.inputOwner?.id, 'local-mic')
  assert.equal(audio.outputOwner, null)
  assert.deepEqual(log, [['cue-1-stop', 'input-claimed']])

  // Output can play while mic stays open; claiming a second output supersedes the first.
  audio.claimOutput({ id: 'cue-1', stop: (r) => log.push(['cue-1-stop', r]) })
  audio.claimOutput({ id: 'cue-2', stop: (r) => log.push(['cue-2-stop', r]) })
  assert.equal(audio.inputOwner?.id, 'local-mic')
  assert.equal(audio.outputOwner?.id, 'cue-2')
  assert.deepEqual(log.slice(-1), [['cue-1-stop', 'superseded']])

  // Claiming a new input owner stops both active output and previous input.
  audio.claimInput({ id: 'ptt-mic', stop: (r) => log.push(['ptt-in-stop', r]) })
  assert.equal(audio.inputOwner?.id, 'ptt-mic')
  assert.equal(audio.outputOwner, null)
  assert.deepEqual(log.slice(-2), [
    ['cue-2-stop', 'input-claimed'],
    ['mic-stop', 'superseded'],
  ])

  // stopAll halts both input and output cleanly.
  audio.claimOutput({ id: 'cue-1', stop: (r) => log.push(['cue-1-stop', r]) })
  assert.equal(audio.stopAll('escape'), true)
  assert.equal(audio.inputOwner, null)
  assert.equal(audio.outputOwner, null)
  assert.deepEqual(log.slice(-2), [
    ['cue-1-stop', 'escape'],
    ['ptt-in-stop', 'escape'],
  ])
  assert.equal(audio.stopAll('again'), false)
})

test('SpeechTurns triggers barge-in on onset/speech and drops echoed transcripts without triggering commands', () => {
  const events = []
  const turns = new SpeechTurns({
    preview: { partial: (text) => events.push('preview:' + text), cancel: () => events.push('clear') },
    takeover: () => events.push('takeover'),
    transcript: (text, final) => events.push(['transcript', text, final]),
    submit: (text) => events.push('submit:' + text),
    stop: () => events.push('stop'),
    timing: () => {},
    onBargeIn: (reason) => events.push('bargeIn:' + reason),
    isEcho: (text) => text.includes('已换成日落'),
  })

  turns.local('已完成，已换成日落', false)
  turns.local('已完成，已换成日落', true)
  assert.deepEqual(events, [])

  assert.equal(turns.onset(() => true), false)
  assert.deepEqual(events, ['bargeIn:onset'])

  turns.local('圈出收藏按钮', false)
  turns.local('圈出收藏按钮', true)
  assert.ok(events.includes('bargeIn:speech'))
  assert.ok(events.includes('submit:圈出收藏按钮'))
})

test('offline paused follow-up continuation releases its acoustic guard and 20s watchdog', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const scenario of ['complete', 'mismatch']) {
    const events = []
    let releases = 0
    let guardActive = true
    let owner = { id: 'task-1', runId: 1 }
    const turns = new SpeechTurns({
      preview: { partial: (text) => events.push('preview:' + text), cancel: () => events.push('clear') },
      takeover: () => events.push('takeover'),
      transcript: () => {},
      timing: () => {},
      holdInput: () => () => releases++,
      followUpOwner: () => owner,
      submit: (text, route) => events.push(['submit', text, route]),
      stop: () => events.push('stop'),
    })

    turns.local('Click Sunset, actually click', true)
    assert.ok(turns.followUp)
    events.length = 0

    if (scenario === 'mismatch') owner = { id: 'task-2', runId: 2 }

    assert.equal(turns.onset(() => guardActive, { streaming: false, onsetId: 1 }), true)
    assert.ok(turns.acoustic)

    turns.local('Sunrise', true, { offline: true, onsetId: 1 })
    assert.equal(turns.acoustic, null, scenario)
    assert.equal(turns.followUp, null, scenario)
    assert.equal(releases, 1, scenario)
    if (scenario === 'complete') assert.deepEqual(events, [['submit', 'click Sunrise', undefined]])
    else assert.deepEqual(events, [])

    owner = null
    guardActive = false
    const activeTurn = turns.begin()
    turns.partial('Open Settings', activeTurn)
    t.mock.timers.tick(20000)
    assert.equal(turns.current, activeTurn, scenario)
    assert.equal(turns.discardSegment, false, scenario)
    turns.finish(activeTurn, 'Open Settings')
    assert.deepEqual(events.at(-1), ['submit', 'Open Settings', undefined], scenario)

    turns.local('Click Help', true, { offline: true, onsetId: 2 })
    assert.equal(turns.discardSegment, false, scenario)
    assert.deepEqual(events.at(-1), ['submit', 'Click Help', undefined], scenario)
  }
})

test('offline paused follow-up does not drop a subsequent offline segment when prior guard becomes inactive', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = []
  let guardActive = true
  let owner = { id: 'task-1', runId: 1 }
  const turns = new SpeechTurns({
    preview: { partial() {}, cancel() {} },
    takeover() {},
    transcript() {},
    timing() {},
    followUpOwner: () => owner,
    submit: (text) => events.push(text),
    stop() {},
  })

  turns.local('Click Sunset, actually click', true)
  assert.equal(turns.onset(() => guardActive, { streaming: false, onsetId: 1 }), true)
  turns.local('Sunrise', true, { offline: true, onsetId: 1 })
  assert.deepEqual(events, ['click Sunrise'])

  owner = null
  guardActive = false
  turns.local('Open Settings', true, { offline: true, onsetId: 2 })
  assert.deepEqual(events, ['click Sunrise', 'Open Settings'])
  t.mock.timers.tick(20000)
  assert.equal(turns.discardSegment, false)
})

test('streaming local mode without draft cancels withdrawn utterances cleanly with zero submissions', () => {
  for (const phrase of [
    '把配色改成日落， 算了取消',
    '把配色改成日落，算了取消',
    '把配色改成日落，别改了',
    '把配色改成日落，请你别改了。',
    '把配色改成日落，别改了，谢谢',
    '把配色设为日落不改了谢谢',
    '输入你好，然后把配色改成日落，别改了',
    '把配色改成日落，还是别改了吧。',
    '把配色改成日落不用改了',
    '把配色改成日落 不 改 了',
    '把配色换成日落，别换了！',
    '算了取消',
    'Click Sunset, never mind cancel',
  ]) {
    const events = []
    const turns = new SpeechTurns({
      preview: { partial() {}, cancel() {} },
      takeover() {},
      transcript() {},
      timing() {},
      submit: (text) => events.push(['submit', text]),
      stop: () => events.push(['stop']),
    })
    turns.local(phrase.slice(0, 4), false, { offline: false, mode: 'local' })
    turns.local(phrase, true, { offline: false, mode: 'local' })
    assert.deepEqual(events, [['stop']], phrase)
    assert.equal(turns.current, null, phrase)
  }
})

test('streaming vision without a draft preserves button labels and dictated text', () => {
  for (const phrase of ['点击取消', 'Click Stop', '输入不要忘记']) {
    const { turns, events } = setup()
    turns.local(phrase.slice(0, 3), false, { mode: 'vision' })
    turns.local(phrase, true, { mode: 'vision' })
    assert.equal(events.at(-1), 'submit ' + phrase)
    assert.ok(!events.includes('stop'))
  }
})
