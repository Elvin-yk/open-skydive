import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { action, observedLabel, ocrTarget, parseResult } from '../src/actions.mjs'
import { Session } from '../src/session.mjs'
import { planDeepSeek } from '../desktop/deepseek-vision.mjs'
import { actionLabel } from '../src/task-progress.mjs'
import { createOverlayCaptureGuard, withOverlayHidden } from '../desktop/virtual-pointer.mjs'
import { besideSpot } from '../ui/ink.mjs'
import { applyOverlayAction, captionText } from '../ui/overlay.mjs'

test('the caption names the action without leaking typed text or keys', () => {
  assert.match(captionText({ action: 'click', target: 'Save' }), /· Save$/)
  for (const action of ['type', 'key'])
    assert.doesNotMatch(captionText({ action, target: 'hunter2' }), /hunter2/)
  assert.ok(captionText({ action: 'click', target: 'x'.repeat(200) }).length < 80)
  assert.equal(captionText({ action: 'mark', target: 'Save' }), '')
  assert.match(captionText({ action: 'click', target: '| Save as | PDF |' }), / · Save as \| PDF$/)
  assert.doesNotMatch(captionText({ action: 'click', target: '|' }), /·/)
})

test('the caption is shown, then removed with previews or after a timeout', async () => {
  const caption = { hidden: true, textContent: '' }
  const show = (captionMs) =>
    applyOverlayAction(null, null, { name: 'caption', action: 'scroll', preview: true }, { caption, captionMs })
  show(1000)
  assert.equal(caption.hidden, false)
  applyOverlayAction(null, null, { name: 'clearPreview' }, { caption })
  assert.equal(caption.hidden, true)
  show(5)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(caption.hidden, true)
})

test('captures hide the overlay only while a caption can be on screen', async () => {
  let clock = 0
  let hides = 0
  const guard = createOverlayCaptureGuard({
    isAlive: () => true,
    hideWindow: () => hides++,
    restoreWindow: () => {},
    settleMs: 0,
    now: () => clock,
  })
  const capture = async () => {
    if (await guard.hideForCapture()) guard.restoreAfterCapture()
  }
  const caption = { name: 'caption', action: 'click', preview: true }
  guard.noteMark(caption)
  await capture()
  assert.equal(hides, 1)
  // Still hidden if the overlay received the caption late.
  clock = 2800
  await capture()
  assert.equal(hides, 2)
  clock = 5000
  await capture()
  assert.equal(hides, 2)
  guard.noteMark(caption)
  guard.noteMark({ name: 'clearPreview' })
  await capture()
  assert.equal(hides, 3)
  clock = 6000
  await capture()
  assert.equal(hides, 3)
})

test('a reply is shown in full up to a limit, and captures hide it for as long as it stays', async () => {
  assert.equal(captionText({ action: 'reply', text: 'Ready.\n  Saved.' }), 'Ready. Saved.')
  const text = 'start' + 'a'.repeat(300) + 'end'
  const spoken = captionText({ action: 'reply', text, streaming: true })
  assert.ok(spoken.length === 90 && spoken.endsWith('end'))
  const finished = captionText({ action: 'reply', text })
  assert.ok(finished.length === 90 && finished.startsWith('start') && finished.endsWith('…'))
  let clock = 0
  let hides = 0
  const guard = createOverlayCaptureGuard({
    isAlive: () => true,
    hideWindow: () => hides++,
    restoreWindow: () => {},
    settleMs: 0,
    now: () => clock,
  })
  guard.noteMark({ name: 'caption', action: 'reply', text: 'ok', ms: 7000, preview: true })
  clock = 6500
  if (await guard.hideForCapture()) guard.restoreAfterCapture()
  assert.equal(hides, 1)
})

test('text goes beside its subject, on a side that is on screen and free', () => {
  const view = { width: 1000, height: 800 }, size = { width: 200, height: 40 }
  const at = (x, y, taken) => besideSpot({ x, y, width: 100, height: 40 }, size, view, taken)
  assert.deepEqual(at(200, 200), [262, 180], 'right')
  assert.deepEqual(at(900, 200), [638, 180], 'left, near the right edge')
  assert.deepEqual(at(200, 780), [262, 756], 'kept on screen at the bottom')
  const right = { x: 310, y: 150, width: 300, height: 60 }
  assert.deepEqual(at(200, 200, [right]), [100, 232], 'below, when the panel is on the right')
  assert.deepEqual(at(200, 200, [right, { x: 0, y: 225, width: 600, height: 90 }]), [100, 128], 'above')
  // The panel grows when it shows the answer, so its whole column is left free when possible.
  const column = { x: 260, y: 0, width: 300, height: 800 }
  assert.deepEqual(besideSpot({ x: 200, y: 400, width: 100, height: 40 }, { width: 100, height: 40 }, view, [], [column]), [38, 380])
  assert.deepEqual(besideSpot({ x: 400, y: 400, width: 100, height: 40 }, { width: 100, height: 40 }, view, [], [column]), [462, 380])
  // A narrow screen has no free side, but the text still leaves its subject in view.
  const narrow = besideSpot({ x: 110, y: 100, width: 100, height: 40 }, size, { width: 220, height: 300 })
  assert.deepEqual(narrow, [10, 132])
  for (const [x, y] of [[0, 0], [1000, 0], [0, 800], [1000, 800]]) {
    const [left, top] = at(x, y)
    assert.ok(left >= 4 && top >= 4 && left + 200 <= 996 && top + 40 <= 796)
  }
})

test('listening stays up between momentary captions, and captures hide them', async () => {
  const caption = { hidden: true, textContent: '', dataset: {} }
  const send = (action) => applyOverlayAction(null, null, action, { caption, captionMs: 5 })
  send({ name: 'caption', action: 'state', state: 'listening' })
  assert.equal(caption.hidden, false)
  const standing = caption.textContent
  send({ name: 'caption', action: 'scroll' })
  assert.notEqual(caption.textContent, standing)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(caption.textContent, standing)
  send({ name: 'clearPreview' })
  assert.equal(caption.hidden, false)
  send({ name: 'caption', action: 'state', state: null })
  assert.equal(caption.hidden, true)

  let hides = 0
  const guard = createOverlayCaptureGuard({
    isAlive: () => true,
    hideWindow: () => hides++,
    restoreWindow: () => {},
    settleMs: 0,
    clearGraceMs: 0,
    now: () => 1000,
  })
  guard.noteMark({ name: 'caption', action: 'state', state: 'listening' })
  guard.noteMark({ name: 'clear' })
  if (await guard.hideForCapture()) guard.restoreAfterCapture()
  assert.equal(hides, 1)
})

test('text arriving during a capture that hid nothing is reported as unguarded', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true, hideWindow() {}, restoreWindow() {} })
  assert.equal(guard.unguarded(), false)
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), true))
  assert.equal(guard.unguarded(), false)
})

test('a capture that hid nothing stays unguarded while a later one hides the overlay', async () => {
  const guard = createOverlayCaptureGuard({ isAlive: () => true, hideWindow() {}, restoreWindow() {}, settleMs: 0 })
  const first = Promise.withResolvers()
  const running = withOverlayHidden(guard, () => first.promise)
  await new Promise(setImmediate)
  guard.noteMark({ name: 'pointer', state: 'aim', x: 1, y: 1 })
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), true))
  first.resolve()
  await running
  assert.equal(guard.unguarded(), false)
  await withOverlayHidden(guard, async () => assert.equal(guard.unguarded(), false))
})

// Runs the caption code of the main process with everything around it stubbed.
const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const between = (from, to) => {
  const start = main.indexOf(from)
  assert.ok(start >= 0, from)
  return main.slice(start, main.indexOf(to, start))
}

test('a dry run never shows typed text or keys as a reply', () => {
  const lines = between("  if (control && ['done', 'error']", "  send('state', state)")
  const shown = []
  const run = new Function('state', 'control', 'showReply', lines)
  const reply = (state) => run({ phase: 'done', ...state }, {}, (text) => shown.push(text))
  reply({ text: '预演完成（未执行真实输入）：输入 “hunter2”', dryRun: true, previewed: ['输入 “hunter2”'] })
  assert.deepEqual(shown, [])
  reply({ text: 'It is 42.', dryRun: true, previewed: [] })
  assert.deepEqual(shown, ['It is 42.'])
})

test('a caption queued while the overlay loads is guarded from when it is shown', async () => {
  let clock = 0
  const guard = createOverlayCaptureGuard({
    isAlive: () => true, hideWindow() {}, restoreWindow() {}, settleMs: 0, now: () => clock,
  })
  const sent = []
  const overlay = {
    isDestroyed: () => false, setBounds() {}, showInactive() {}, webContents: { send: (_, a) => sent.push(a) },
  }
  const body = between('let overlayReady = false\n', '\nfunction answerDiscardedQuestion') +
    'mark(caption)\nconst currentOverlay = overlay\nconst control = { area: {} }\nfunction refreshPanelOrder() {}\nelapse()\n' +
    between('        overlayReady = true\n', '      }\n    })\n    .catch')
  new Function('overlayCaptureGuard', 'overlay', 'standingSent', 'caption', 'elapse', body)(
    guard, overlay, {}, { name: 'caption', action: 'reply', text: 'ok', ms: 3000, preview: true }, () => { clock = 3400 },
  )
  assert.equal(sent.length, 1)
  clock = 5000
  assert.equal(await guard.hideForCapture(), true)
})

test('captions and drawings wait for the last exposed capture and respect clears', async () => {
  const sent = []
  const overlay = { isDestroyed: () => false, webContents: { send: (_, a) => sent.push(a) } }
  const guard = createOverlayCaptureGuard({
    isAlive: () => true, settleMs: 0, onExposureEnd: () => flushOverlayMarks(),
  })
  const setup = new Function('overlayCaptureGuard', 'overlay', 'control', 'modelText',
    between('let overlayReady = false\n', '\nfunction answerDiscardedQuestion') +
    '\noverlayReady = true\nreturn { mark, flushOverlayMarks }')
  const { mark, flushOverlayMarks } = setup(guard, overlay, null, Symbol())
  const label = { name: 'mark', shape: 'label', live: true, beside: true, label: 'Total' }
  const caption = { name: 'caption', action: 'reply', preview: true }
  await withOverlayHidden(guard, async () => {
    await withOverlayHidden(guard, async () => {
      mark(label)
      mark({ name: 'arrow', live: true })
      mark({ ...caption, text: 'A' })
    })
    mark({ ...caption, text: 'Answer' })
    assert.deepEqual(sent, [])
  })
  assert.deepEqual(sent.map((a) => a.label ?? a.text ?? a.name), ['Total', 'arrow', 'Answer'])

  guard.reset()
  sent.length = 0
  await assert.rejects(withOverlayHidden(guard, async () => {
    mark(label)
    mark({ name: 'draw', live: true })
    mark({ ...caption, text: 'Stopped' })
    mark({ name: 'clearPreview' })
    mark({ name: 'clear' })
    throw Error('capture cancelled')
  }), /capture cancelled/)
  assert.deepEqual(sent.map((a) => a.name), ['clearPreview', 'clear'])
})

test('loading the renderer mid-capture cannot replay stale pointers or control numbers', async () => {
  const sent = []
  const overlay = { isDestroyed: () => false, webContents: { send: (_, a) => sent.push(a) } }
  const guard = createOverlayCaptureGuard({ isAlive: () => true, onExposureEnd: () => flushOverlayMarks() })
  const setup = new Function('overlayCaptureGuard', 'overlay',
    between('let overlayReady = false\n', '\nfunction answerDiscardedQuestion') +
    '\nreturn { mark, flushOverlayMarks, ready() { overlayReady = true; flushOverlayMarks() } }')
  const { mark, flushOverlayMarks, ready } = setup(guard, overlay)
  const clear = { name: 'pointer', state: 'clear' }
  const numbers = { name: 'controlNumbers', items: [{ id: 2 }] }
  await withOverlayHidden(guard, async () => {
    mark({ name: 'pointer', state: 'aim', x: 10, y: 20 })
    mark({ name: 'controlNumbers', items: [{ id: 1 }] })
    ready()
    mark(clear)
    mark(numbers)
    assert.deepEqual(sent, [clear])
  })
  assert.deepEqual(sent, [clear, numbers])
})

test('no standing label is up while the screen is captured over and over', () => {
  const body = between("  const state = ['thinking'", '  if (standingSent.overlay') + 'return state'
  const run = new Function('session', 'mic', 'ptt', body)
  const state = (phase, { mic = true } = {}) =>
    run({ state: { phase } }, mic, { isActive: () => false })
  assert.equal(state('idle'), 'listening')
  assert.equal(state('idle', { mic: false }), null)
  for (const phase of ['thinking', 'running']) assert.equal(state(phase), null)
})

test('the caption names the control that was read on screen, after the action is normalized', () => {
  const line = between("mark({ name: 'caption', action: a.name", '\n')
  const captionOf = (input) => {
    const shown = []
    new Function('a', 'mark', 'actionLabel', line)(action(input), (m) => shown.push(m), actionLabel)
    return captionText(shown[0]).split(' · ')[1]
  }
  const click = { name: 'click', x: 500, y: 500 }
  assert.equal(captionOf({ ...click, [ocrTarget]: 'Botão Salvar' }), 'Botão Salvar')
  assert.equal(captionOf({ ...click, [observedLabel]: 'Save' }), 'Save')
  // A name only the model claims is dropped, so it is not shown as if it had been read.
  assert.equal(captionOf({ ...click, label: 'Botão Salvar' }), undefined)
  assert.equal(captionOf({ name: 'type', text: 'segredo', [ocrTarget]: 'segredo' }), undefined)
})

// The module caches its language, so a separate process reads the marks in Portuguese.
const inPortuguese = (marks) => {
  const { stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', `
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'pt-BR' } })
    const { captionText } = await import(${JSON.stringify(new URL('../ui/overlay.mjs', import.meta.url).href)})
    console.log(JSON.stringify(${JSON.stringify(marks)}.map(captionText)))
  `], { encoding: 'utf8' })
  return JSON.parse(stdout)
}

test('what a model answers is shown as written, and only texts of the app are translated', async () => {
  const shown = async (plan, config = {}, budget) => {
    const marks = [], states = []
    const session = new Session({ plan, watchPlanning: () => ({ stop() {}, check() {} }) }, (state) => states.push(state))
    Object.assign(session.config, { mode: 'vision', ...config })
    await session.submit('What does the button say?', { budget })
    new Function('state', 'control', 'mark',
      between('function showReply(', '\n}\n') + '\n}\n' +
      between("  if (control && ['done', 'error']", "  send('state', state)"),
    )(states.at(-1), true, (m) => marks.push(m))
    return marks[0]
  }
  const answers = ['设置', '取消', '已完成', '已暂停', 'Settings', 'Copy', '保存 👩‍💻']
  const marks = []
  for (const text of answers) {
    const reply = () => parseResult(JSON.stringify({ actions: [{ name: 'done', text }] }))
    marks.push(await shown(reply), await shown(reply, { dryRun: true }))
  }
  assert.deepEqual(inPortuguese(marks), answers.flatMap((text) => [text, text]))
  // The same answer arriving in pieces keeps its mark up to the final text.
  const streamed = (text) => async (task, signal) => {
    await task.observeAfterInput(() => 'frame', (frame) => frame)
    task.watchFrame('frame', true)
    task.setReviewer(() => {})
    return task.streamActions((onStreamAction, generation) => {
      const chunk = (content, finish_reason = null) =>
        'data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\n\n'
      const body = chunk('{"actions":[{"name":"done","text":"' + text.slice(0, 1)) + chunk(text.slice(1)) +
        chunk('"}]}', 'stop') + 'data: [DONE]\n\n'
      return planDeepSeek({ deepseekKey: 'fixture' }, { ...task, onStreamAction }, 'data:image/jpeg;base64,AAAA', generation,
        async () => new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
    }, signal)
  }
  const ended = []
  for (const text of answers) ended.push(await shown(streamed(text), { speed: 'fast' }))
  assert.deepEqual(inPortuguese(ended), answers)
  // Only the budget that the session adds at the end is left out.
  const budget = { unit: 'calls', limit: 5 }
  const quoted = 'Budget line · 1/5 calls, then · 1/5 calls'
  assert.equal((await shown((task) => (task.activity.request(), parseResult(JSON.stringify({ actions: [{ name: 'done', text: quoted }] }))), {}, budget)).text, quoted)
  const own = [
    await shown(() => [{ name: 'done', text: '已完成' }]),
    // A model that ends without saying anything leaves the text to the app.
    await shown(() => parseResult('{"actions":[{"name":"done"}]}')),
    await shown(() => [{ name: 'done', text: '已完成' }], {}, { unit: 'calls', limit: 5 }),
    await shown(() => { throw Error('目标已变化，请重新下令') }),
  ]
  assert.deepEqual(inPortuguese(own), ['Concluído', 'Concluído', 'Concluído', 'O alvo mudou. Dê a instrução de novo.'])
  const spoken = { name: 'caption', action: 'reply', text: '设置', streaming: true }
  assert.deepEqual(inPortuguese([spoken]), ['设置'])
})

test('a reply keeps joined emoji whole, also where it is cut', () => {
  const family = '👩‍💻'
  assert.equal(captionText({ action: 'reply', text: 'ok ' + family }), 'ok ' + family)
  for (const streaming of [true, false]) {
    const cut = captionText({ action: 'reply', text: family.repeat(200), streaming })
    assert.equal(cut.replace('…', '').replaceAll(family, ''), '')
    assert.ok(cut.length <= 90)
  }
  assert.match(captionText({ action: 'click', target: 'a\u202eb\nc' }), / · a b c$/)
})
