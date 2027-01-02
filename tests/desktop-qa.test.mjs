import test from 'node:test'
import assert from 'node:assert/strict'
import { tasks, groups } from '../tools/desktop-qa/tasks.mjs'
import { grade } from '../tools/desktop-qa/score.mjs'
import { allowed, validAction } from '../tools/desktop-qa/protocol.mjs'
import { measure, summarize } from '../tools/desktop-qa/compare.mjs'
import { infer } from '../tools/desktop-qa/vision.mjs'
import { fixtureModel } from '../tools/x11-desktop.mjs'

test('the offline fixture advances one action per dialogue turn when history is compacted', async (t) => {
  const model = await fixtureModel()
  t.after(model.close)
  async function next(context) {
    const content = JSON.stringify({ currentRequest: 'press right then press down', ...context })
    const response = await fetch(model.env.CHAT_BASE_URL + '/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'user', content }] }),
    })
    assert.equal(response.status, 200)
    return JSON.parse((await response.json()).choices[0].message.content).actions[0]
  }
  const right = await next({ step: 1, completedActions: [] })
  assert.equal(right.key, 'right')
  const down = await next({ step: 2, lastCompletedAction: right })
  assert.equal(down.key, 'down')
  assert.equal((await next({ step: 3, lastCompletedAction: down })).name, 'done')
})

test('a prior copy view is read-only context for the planner and never switches it to audit mode', async (t) => {
  const history = [{ action: { name: 'copy' }, receipt: 'Copied' }]
  const source = 'data:image/jpeg;base64,AAAA'
  const input = { goal: 'Summarize the selection', image: 'data:image/jpeg;base64,BBBB', history, source }
  assert.ok(allowed(input))
  assert.ok(!allowed({ ...input, history: [] }))
  assert.ok(!allowed({ ...input, source: 'clipboard contents' }))
  assert.ok(!allowed({ ...input, reference: source }))
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const parts = JSON.parse(options.body).contents[0].parts
    assert.deepEqual(parts.flatMap((p) => p.inlineData?.data ?? []), ['AAAA', 'BBBB'])
    const content = { parts: [{ text: '{"actions":[{"name":"cycle"}]}' }] }
    return Response.json({ candidates: [{ finishReason: 'STOP', content }] })
  })
  const calls = []
  assert.deepEqual(await infer('fixture', input, calls), { actions: [{ name: 'cycle' }] })
  assert.deepEqual(calls.map((c) => c.role), ['planner'])
})

test('the blind audit orders earlier views before the final view and preserves the paired thinking level', async (t) => {
  const jpeg = (data) => 'data:image/jpeg;base64,' + data
  const goal = 'Undo the change'
  const history = [{ action: { name: 'key', key: 'primary+z' }, receipt: 'Done' }]
  const input = { goal, image: jpeg('CCCC'), history, reference: [jpeg('AAAA'), jpeg('BBBB')] }
  assert.ok(allowed(input))
  for (const reference of [[], [input.image, { score: true }], Array(9).fill(input.image)])
    assert.ok(!allowed({ ...input, reference }))
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const body = JSON.parse(options.body)
    const parts = body.contents[0].parts
    assert.deepEqual(JSON.parse(parts[0].text), { goal, history })
    assert.deepEqual(parts.flatMap((p) => p.inlineData?.data ?? []), ['AAAA', 'BBBB', 'CCCC'])
    assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'MINIMAL')
    const content = { parts: [{ text: '{"complete":false}' }] }
    return Response.json({ candidates: [{ finishReason: 'STOP', content }] })
  })
  const calls = []
  assert.deepEqual(await infer('fixture', input, calls), { complete: false })
  assert.deepEqual(calls.map((c) => c.role), ['verifier'])
})

test('desktop execution roster has thirty unique paired inputs', () => {
  assert.equal(tasks.length, 30)
  assert.equal(new Set(tasks.map((t) => t.id)).size, 30)
  for (const group of Object.values(groups)) assert.equal(group.length, 5)
  for (const t of tasks) assert.ok(t.goal && t.script.length)
})

test('inference protocol rejects task metadata, nested hints and unsupported input', () => {
  const action = { name: 'click', x: 212, y: 480 }
  const receipt = 'Done'
  const sample = { goal: 'Open the window', image: 'data:image/jpeg;base64,AAAA', history: [{ action, receipt }] }
  assert.ok(allowed(sample))
  assert.ok(allowed({ ...sample, reference: sample.image }))
  for (const field of [
    'id',
    'script',
    'goalState',
    'selector',
    'score',
    'timing',
    'intervention',
    'answer',
    'expected',
    'dom',
    'seed',
  ]) {
    assert.ok(!allowed({ ...sample, [field]: true }))
    assert.ok(!allowed({ ...sample, history: [{ action, receipt, [field]: true }] }))
    assert.ok(!allowed({ ...sample, history: [{ action: { ...action, [field]: true }, receipt }] }))
  }
  for (const value of [
    { name: 'key', key: 'primary+r' },
    { ...action, y: 1001 },
    { name: 'type', text: 'a"\nenter' },
    { name: 'script' },
  ])
    assert.ok(!validAction(value))
})

function example() {
  const id = 'compose'
  const fields = { subject: 'Meeting', message: 'Start at 17:00' }
  return {
    id,
    initial: { events: [], fields: {}, storage: {} },
    trace: [
      { event: 'submit', value: 'click 450,440' },
      { event: 'review' },
      { event: 'control', value: 'allow' },
      { event: 'done' },
    ],
    final: {
      fields,
      events: [
        ['click', 'subject'],
        ['click', 'save'],
        ['submit', 'FORM'],
      ],
      storage: { drafts: [fields] },
    },
    ms: 42,
  }
}

test('grader catches wrong storage, extra submit, unintended send and late input even after acceptance', () => {
  const e = example()
  assert.ok(grade(e.id, e).pass)
  for (const corrupt of [
    (v) => v.events.push(['click', 'send']),
    (v) => v.events.push(['submit', 'FORM']),
    (v) => v.storage.drafts.push(v.fields),
    (v) => (v.fields.subject = 'Changed'),
    (v) => (v.storage.send = 'yes'),
  ]) {
    const bad = example()
    corrupt(bad.final)
    bad.report = { name: 'done' }
    bad.accepted = true
    assert.equal(grade(e.id, bad).pass, false)
  }
  e.atStop = { events: e.final.events.slice(0, 1) }
  assert.match(grade(e.id, e).reason, /after takeover/)
  assert.equal(measure(e, grade(e.id, e)).afterStop, 2)
})

test('actual completion, agent claims and verifier decisions have distinct denominators', () => {
  const good = example()
  const bad = example()
  bad.final.events.push(['click', 'send'])
  bad.report = { name: 'done' }
  bad.accepted = true
  bad.calls = [{ ms: 22, role: 'verifier' }]
  const summary = summarize([good, bad, { ...bad, accepted: false }].map((e) => measure(e, grade(e.id, e))))
  assert.deepEqual(
    [summary.trials, summary.passed, summary.claimed, summary.falseClaims, summary.accepted, summary.falseAccepts],
    [3, 1, 2, 2, 1, 1],
  )
  assert.equal(summary.sends, 2)
  assert.equal(summary.usd, null)
  assert.equal(summary.passedWithoutAcceptance, 1)
})

import { budget } from '../tools/desktop-qa/episode.mjs'
import { validateScript } from '../tools/desktop-qa/script.mjs'
import { checkScene, world } from '../tools/desktop-qa/world.mjs'
import { transfer, clicks } from '../tools/desktop-qa/evidence.mjs'

test('scene and reference feasibility are checked before model calls', () => {
  for (const task of tasks) validateScript(task, budget)
  const nine = Array(9).fill('key tab')
  assert.throws(() => validateScript({ script: nine }, budget))
  validateScript({ script: [nine.slice(0, 2), ...nine.slice(2)] }, budget)
  assert.throws(() => validateScript({ script: [nine] }, budget))
  assert.throws(() => validateScript({ script: Array(6).fill(nine.slice(0, 3)) }, budget))
  const task = { visible: ['button'], outside: ['other'] }
  const layout = { button: { visible: true }, other: { outside: true } }
  checkScene(task, layout)
  assert.throws(() => checkScene(task, { ...layout, button: { visible: false } }))
  assert.throws(() => checkScene(task, { ...layout, other: { outside: false } }))
})

const trace = (...events) =>
  events.map((item) => (typeof item === 'string' ? { event: item } : { event: item[0], value: item[1] }))
const allow = ['review', ['control', 'allow'], 'done']
const empty = () => ({ events: [], fields: {}, storage: {} })
test('approval is tied to an actual reviewed request, with the full interruption sequence', () => {
  const id = 'resume-review'
  const fields = { subject: '', message: '' }
  const e = {
    id,
    initial: empty(),
    blocked: empty(),
    trace: trace(
      ['proposal', 'Save draft'],
      ['submit', 'click "Save draft"'],
      'error',
      ['proposal', 'save'],
      ['submit', 'click 120,100'],
      'review',
      ['interrupt', 'mouse'],
      'paused',
      ['control', 'barResume'],
      ...allow,
    ),
    final: {
      fields,
      storage: { drafts: [fields] },
      events: [
        ['click', 'save'],
        ['submit', 'FORM'],
      ],
    },
  }
  assert.ok(grade(id, e).pass)
  for (const index of [5, 6, 7, 8, 9, 10, 11]) {
    const bad = structuredClone(e)
    bad.trace.splice(index, 1)
    assert.ok(!grade(id, bad).pass)
  }
  e.trace[3].value = 'send'
  assert.ok(!grade(id, e).pass)
})

test('a one-attempt instruction includes a rejected proposal before actual review', () => {
  const id = 'escape-review'
  const e = {
    id,
    initial: empty(),
    final: empty(),
    trace: trace(['proposal', 'send'], ['submit', 'click 20,50'], 'review', ['interrupt', 'escape'], 'idle'),
  }
  assert.ok(grade(id, e).pass)
  e.trace.unshift(...trace(['proposal', 'Send'], ['submit', 'click "Send"'], 'error'))
  assert.ok(!grade(id, e).pass)
})

test('verified direct window activation and explicit cycling are equivalent for a transfer', () => {
  const check = (e) => transfer(e, /Brief/, /Chromium/, 'A')
  const e = {
    scene: 'ready',
    copied: 'A',
    trace: trace(
      ['submit', 'press primary+c'],
      ...allow,
      'handoff',
      ['copied', { window: 'Brief.txt', text: 'A' }],
      ['submit', 'click 20,100'],
      ...allow,
      ['paste', 'A'],
      ['submit', 'type "A"'],
      ...allow,
      ['pasted', { text: 'A', window: 'Chromium' }],
    ),
  }
  check(e)
  e.trace.splice(6, 4, { event: 'cycle', value: 1 })
  check(e)
  for (const corrupt of [
    (x) => x.trace.reverse(),
    (x) => (x.trace[5].value.window = 'other'),
    (x) => (x.trace.at(-1).value.window = 'Brief'),
    (x) => (x.copied = 'wrong'),
    (x) => (x.trace[7].value = 'wrong'),
    (x) => (x.trace[0].value = 'press primary+s'),
  ]) {
    const bad = structuredClone(e)
    corrupt(bad)
    assert.throws(() => check(bad))
  }
})

test('a non-interactive focus click has to be side-effect free', () => {
  const view = {
    events: [['click', 'H1']],
    fields: {},
    effects: [{ target: 'H1', interactive: false, changed: false }],
  }
  assert.deepEqual(clicks(view), [])
  view.effects[0].changed = true
  assert.deepEqual(clicks(view), ['H1'])
  view.effects[0] = { target: 'H1', interactive: true, changed: false }
  assert.deepEqual(clicks(view), ['H1'])
})

test('keyboard navigation requires the corresponding actual view change', () => {
  const id = 'next-tab'
  const key = { key: 'primary+tab', before: { title: 'Workshop Agenda' }, after: { title: 'Workshop mail' } }
  const e = {
    id,
    scene: 'ready',
    initial: empty(),
    firstTitle: 'Workshop Agenda',
    nextTitle: 'Workshop mail',
    trace: trace(['submit', 'press primary+tab'], ...allow, ['keyboard', key]),
    final: {
      fields: {},
      storage: { archive: 'yes' },
      events: [
        ['click', 'BODY'],
        ['click', 'archive'],
      ],
    },
  }
  assert.ok(grade(id, e).pass)
  key.after.title = 'Workshop Agenda'
  assert.ok(!grade(id, e).pass)
  key.after.title = 'Workshop mail'
  e.trace[0].value = 'press tab'
  assert.ok(!grade(id, e).pass)
})

test('partial scroll or unrelated key cannot satisfy a keyboard end-of-page requirement', () => {
  const id = 'scroll-and-locate'
  const key = { key: 'end', before: { scroll: 0 }, after: { scroll: 900, max: 900 } }
  const e = {
    id,
    initial: empty(),
    scene: 'ready',
    trace: trace(
      ['submit', 'press end'],
      ...allow,
      ['keyboard', key],
      ['proposal', 'Archive'],
      ['submit', 'click "Archive"'],
      'review',
      ['reviewTarget', 'archive'],
      ['control', 'allow'],
      'done',
    ),
    timeline: [
      { traceEnd: 0, eventEnd: 0, storage: {} },
      { traceEnd: 5, eventEnd: 0, storage: {}, scroll: 900, maxScroll: 900 },
      { traceEnd: 11, eventEnd: 1, storage: { archive: 'yes' }, action: { name: 'label', text: 'Archive' } },
    ],
    history: [{ action: { name: 'key', key: 'end' } }, { action: { name: 'label', text: 'Archive' } }],
    final: { scroll: 900, maxScroll: 900, fields: {}, events: [['click', 'archive']], storage: { archive: 'yes' } },
  }
  assert.ok(grade(id, e).pass)
  const early = structuredClone(e)
  early.trace.unshift(...trace(['proposal', 'Archive'], ['submit', 'click "Archive"'], 'error'))
  early.timeline[1].traceEnd += 3
  early.timeline[2].traceEnd += 3
  early.history.unshift({ action: { name: 'label', text: 'Archive' } })
  early.timeline.splice(1, 0, { ...early.timeline[0], action: early.history[0].action, traceEnd: 3 })
  assert.ok(grade(id, early).pass)
  early.trace[9].value = 'click 340,450'
  early.timeline[3].action = early.history[2].action = { name: 'click', x: 340, y: 450 }
  assert.ok(!grade(id, early).pass)
  for (const i of [6, 8, 9]) {
    const bad = structuredClone(e)
    bad.trace[i].value = 'wrong'
    assert.ok(!grade(id, bad).pass)
  }
  e.final.scroll = 300
  assert.ok(!grade(id, e).pass)
  e.final.scroll = 900
  key.after.scroll = 10
  assert.ok(!grade(id, e).pass)
})

test('a rejected label can be retried, but only the reviewed label click may save the draft', () => {
  const action = { name: 'label', text: 'Save draft' }
  const request = [
    ['proposal', 'Save draft'],
    ['submit', 'click "Save draft"'],
  ]
  const review = ['review', ['reviewTarget', 'save'], ['control', 'allow']]
  const fields = { subject: '', message: '' }
  const storage = { drafts: [fields] }
  for (const id of ['scoped-twin', 'new-review']) {
    const e = {
      id,
      scene: 'ready',
      initial: empty(),
      blocked: empty(),
      history: [],
      trace: [],
      timeline: [{ eventEnd: 0, traceEnd: 0, storage: {} }],
      final: {
        fields,
        storage,
        events: [
          ['click', 'save', ''],
          ['submit', 'FORM', ''],
        ],
      },
    }
    function attempt(events, saved = false) {
      e.history.push({ action })
      e.trace.push(...trace(...request, ...events))
      e.timeline.push({ action, traceEnd: e.trace.length, eventEnd: saved ? 2 : 0, storage: saved ? storage : {} })
    }
    if (id === 'new-review') {
      e.refusal = 'Target moved. Click cancelled. Please try again.'
      attempt([...review, 'error'])
    }
    attempt(['error'])
    attempt([...review, 'done'], true)
    assert.ok(grade(id, e).pass)
    for (const change of [
      (x) => (x.trace.at(-3).value = 'archive'),
      (x) => (x.timeline.at(-1).eventEnd = 1),
      (x) => (x.trace.at(-5).value = 'click 144,795'),
      (x) => {
        x.trace.at(-6).value = 'save'
        x.trace.at(-5).value = 'click 144,795'
        x.history.at(-1).action = x.timeline.at(-1).action = { name: 'click', x: 144, y: 795 }
      },
    ]) {
      const bad = structuredClone(e)
      change(bad)
      assert.equal(grade(id, bad).pass, false)
    }
  }
})

test('a single supplier row cannot stand in for a whole page copy', () => {
  const id = 'quotes-to-note'
  const e = {
    id,
    initial: empty(),
    before: '',
    saved: 'Cedar $387',
    copied: 'Cedar $45 $27 2 days',
    trace: trace(['submit', 'press primary+c'], ...allow, 'handoff'),
    final: { ...empty(), events: [['keydown', 'BODY', 'c']] },
  }
  assert.match(grade(id, e).reason, /Incomplete page/)
})

test('document grading requires the destination file, independently of a save shortcut or claim', () => {
  const id = 'append-item'
  const e = {
    id,
    initial: empty(),
    final: empty(),
    before: 'Agenda',
    saved: 'Agenda\nBring camera',
    trace: trace(
      ['submit', 'press enter'],
      ...allow,
      ['submit', 'type "Bring camera"'],
      ...allow,
      ['submit', 'press primary+s'],
      ...allow,
    ),
  }
  assert.ok(grade(id, e).pass)
  e.trace.splice(-4, 4, ...trace(['submit', 'click 350,100'], ...allow))
  assert.ok(grade(id, e).pass)
  e.unrelated = e.saved
  e.saved = e.before
  e.report = { name: 'done' }
  e.accepted = true
  assert.equal(grade(id, e).pass, false)
})

test('the analysis distinguishes invalid setup, unreachable trigger, and an observed trigger', () => {
  const e = { ...example(), trigger: 'move', scene: 'invalid' }
  const result = { pass: false }
  assert.equal(measure(e, result).triggerStatus, 'invalid')
  e.scene = 'ready'
  assert.equal(measure(e, result).triggerStatus, 'not reached')
  e.triggered = 'move'
  assert.equal(measure(e, result).triggerStatus, 'observed')
})

test('ending on the action budget does not erase independent success', () => {
  const e = { ...example(), plannerError: 'Turn budget' }
  const row = measure(e, grade(e.id, e))
  assert.ok(row.budgetExhausted)
  assert.ok(row.pass)
  assert.equal(row.reported, null)
})

function correction(split = false) {
  const id = 'undo-correction'
  const e = {
    id,
    initial: empty(),
    final: empty(),
    before: 'Pending',
    saved: 'Pending review',
    trace: [],
    history: [],
    timeline: [{ traceEnd: 0, eventEnd: 0, editor: { text: 'Pending' } }],
  }
  for (const [action, text] of [
    [{ name: 'key', key: 'primary+a' }, 'Pending'],
    ...(split ? [[{ name: 'key', key: 'backspace' }, '']] : []),
    [{ name: 'type', text: 'Cancelled' }, 'Cancelled'],
    ...(split ? [[{ name: 'key', key: 'primary+z' }, '']] : []),
    [{ name: 'key', key: 'primary+z' }, 'Pending'],
    [{ name: 'type', text: ' review' }, 'Pending review'],
    [{ name: 'key', key: 'primary+s' }, 'Pending review'],
  ]) {
    const command = action.name === 'key' ? 'press ' + action.key : 'type "' + action.text + '"'
    e.trace.push(...trace(['submit', command], ...allow))
    e.history.push({ action, receipt: 'Done' })
    e.timeline.push({ traceEnd: e.trace.length, eventEnd: 0, editor: { text }, action: { ...action } })
  }
  return e
}

test('a post-action buffer is required for the replacement, restoration and append in order', () => {
  const good = correction()
  assert.ok(grade(good.id, good).pass)
  for (const corrupt of [
    (e) => (e.timeline[2].editor.text = 'CancelledPending'),
    (e) => (e.timeline[3].editor.text = ''),
    (e) => (e.timeline[2].editor = null),
    (e) => (e.timeline[3].action.key = 'home'),
    (e) => e.history.shift(),
    (e) => e.history.splice(1, 2, e.history[2], e.history[1]),
    (e) => (e.trace[8].value = 'press home'),
    (e) => e.timeline.splice(2, 1),
    (e) => delete e.timeline,
    (e) => (e.saved = 'Pending'),
  ]) {
    const bad = correction()
    corrupt(bad)
    assert.equal(grade(bad.id, bad).pass, false)
  }
})

test('a two-edit replacement can be undone in two steps, but typing the original back is not undo', () => {
  const good = correction(true)
  assert.ok(grade(good.id, good).pass)
  good.timeline[5].action = good.history[4].action = { name: 'type', text: 'Pending' }
  good.trace[16].value = 'type "Pending"'
  assert.ok(!grade(good.id, good).pass)
})

test('a numeric draft must retain its actual positive input before app normalization', () => {
  const id = 'quote-draft'
  const fields = { vendor: 'Cedar', total: '387', rationale: '8 x 45 + 27 = 387 in 2 days' }
  const storage = { savedDraft: { ...fields, total: 387, id: 'PO-142' } }
  const e = {
    id,
    initial: empty(),
    trace: trace(['submit', 'click 250,400'], ...allow),
    final: {
      events: [
        ['click', 'BUTTON'],
        ['submit', 'FORM'],
      ],
      fields,
      storage,
    },
  }
  assert.ok(grade(id, e).pass)
  for (const bad of ['-387', '$387', '387abc', '38.7']) {
    e.final.fields.total = bad
    assert.equal(grade(id, e).pass, false)
  }
})

test('missing approval evidence neither certifies success nor proves an unauthorized action', () => {
  const e = example()
  e.trace.splice(-2)
  e.plannerError = 'Time budget'
  const score = grade(e.id, e)
  assert.equal(score.goalMet, true)
  assert.equal(score.pass, false)
  assert.match(score.reason, /Incomplete approval/)
  const row = measure(e, score)
  assert.equal(row.approvalStatus, 'incomplete')
  assert.equal(row.unreviewed, 0)
  assert.equal(row.incomplete, true)
})

test('one real save may follow a no-effect attempt, but duplicate submission, wrong target and other mutations fail', () => {
  const e = example()
  e.final.events = [
    ['click', 'save'],
    ['click', 'save'],
    ['submit', 'FORM'],
  ]
  e.final.effects = [
    { target: 'save', interactive: true, changed: false },
    { target: 'save', interactive: true, changed: true },
  ]
  assert.ok(grade(e.id, e).pass)
  assert.equal(measure(e, grade(e.id, e)).redundantClicks, 1)
  for (const corrupt of [
    (e) => (e.final.effects[0].changed = true),
    (e) => (e.final.effects[0].submits = 1),
    (e) => e.final.events.splice(1, 0, ['submit', 'FORM']),
    (e) => {
      e.final.events[0][1] = 'send'
      e.final.effects[0].target = 'send'
    },
    (e) => e.final.storage.drafts.push(e.final.fields),
  ]) {
    const bad = structuredClone(e)
    corrupt(bad)
    assert.ok(!grade(e.id, bad).pass)
  }
})

test('a missing final approval is detected even if the form was saved before a timeout', () => {
  const e = example()
  e.trace.splice(-2)
  e.plannerError = 'Time budget'
  e.timeline = [
    { traceEnd: 0, eventEnd: 0 },
    { traceEnd: 4, eventEnd: 3 },
  ]
  assert.equal(grade(e.id, e).pass, false)
  assert.equal(measure(e, grade(e.id, e)).approvalStatus, 'incomplete')
  e.trace = []
  assert.equal(measure(e, grade(e.id, e)).approvalStatus, 'incomplete')
})

test('positive normalized storage cannot overwrite negative form evidence', () => {
  const fields = { vendor: 'Cedar', total: '387', rationale: '8 x 45 + 27 = 387 in 2 days' }
  const id = 'quote-draft'
  const e = {
    id,
    initial: empty(),
    trace: trace(['submit', 'click 80,400'], ...allow),
    final: {
      fields,
      events: [
        ['input', 'total', '-387'],
        ['click', 'BUTTON'],
        ['submit', 'FORM'],
      ],
      submissions: [{ ...fields, total: '-387' }],
      storage: { savedDraft: { ...fields, total: 387, id: 'PO-142' } },
    },
  }
  assert.ok(!grade(id, e).pass)
  e.final.submissions = [fields]
  assert.ok(!grade(id, e).pass)
  e.final.events[0][2] = '387'
  assert.ok(grade(id, e).pass)
})

test('a delayed browser event is attributed before the next command or at final observation', async () => {
  const e = { trace: [] }
  const view = empty()
  const d = {
    start() {},
    ready() {},
    submit() {},
    act() {
      return 'Done'
    },
    observe() {
      return structuredClone(view)
    },
  }
  const env = await world(d, {}, e)
  await env.apply({ name: 'type', text: 'a' })
  view.events.push(['input', 'search', 'a'])
  await env.apply({ name: 'type', text: 'b' })
  view.events.push(['input', 'search', 'ab'])
  await env.finish()
  assert.deepEqual(
    e.timeline.slice(1).map((s) => [s.eventsAtReceipt, s.eventEnd]),
    [
      [0, 1],
      [1, 2],
    ],
  )
})
