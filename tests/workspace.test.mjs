import test from 'node:test'
import assert from 'node:assert/strict'
import { frameLayout, viewport, windowInViewport } from '../src/viewport.mjs'

test('focused-window hints are relative to the shared image and omit out-of-bounds windows', () => {
  const area = { x: -300, y: 100, width: 800, height: 600 }
  const window = { x: -220, y: 160, width: 400, height: 300, title: 'private' }
  assert.deepEqual(windowInViewport(window, area), { left: 100, top: 100, right: 600, bottom: 600 })
  assert.equal(windowInViewport({ ...window, x: -301 }, area), undefined)
  assert.equal(windowInViewport({ ...window, height: 600 }, area), undefined)
  assert.equal(windowInViewport(null, area), undefined)
})
import { toPoint, parseResult } from '../src/actions.mjs'
import { planLocal } from '../src/local.mjs'
import { Session } from '../src/session.mjs'
import { resolveLabel } from '../desktop/ocr.mjs'
const display = { x: -100, y: 20, width: 1440, height: 900 }
const region = { x: 180, y: 110, width: 740, height: 580 }
const panel = { x: 120, y: 150, width: 400, height: 120 }
const save = { text: 'Save note', x: 120, y: 435, width: 83, height: 54 }

test('crop, panel mask, scaling and pointer targets share a coordinate space', () => {
  const area = viewport(display, region)
  assert.deepEqual(area, { x: 80, y: 130, width: 740, height: 580 })
  assert.deepEqual(toPoint({ x: 1000, y: 1000 }, area), { x: 819, y: 709 })
  assert.deepEqual(frameLayout({ display, region, panel }, 1440, 900), {
    width: 740,
    height: 580,
    source: [180, 110, 740, 580],
    mask: [36, 16, 408, 128],
  })
  assert.deepEqual(frameLayout({ display, region, panel }, 2880, 1800).source, [360, 220, 1480, 1160])
  assert.throws(() => frameLayout({ display, region, panel }, 800, 600))
  for (const r of [{ x: -1 }, { height: 991 }, { x: 0.2 }, { width: 1 }, { y: NaN }])
    assert.throws(() => viewport(display, { ...region, ...r }))
})
test('label grammar supports full offline sequences and preserves quoted text', () => {
  assert.deepEqual(planLocal('click "Save note" then type "春天；then 夏天"；按下 回车').slice(0, 3), [
    { name: 'locate', label: 'Save note', gesture: 'click' },
    { name: 'type', text: '春天；then 夏天' },
    { name: 'key', key: 'enter' },
  ])
  assert.deepEqual(
    planLocal('全选；加粗；next tab')
      .slice(0, 3)
      .map((a) => a.key),
    ['primary+a', 'primary+b', 'primary+tab'],
  )
  assert.equal(planLocal('圈出“Save note”')[0].label, 'Save note')
  assert.throws(() => parseResult('{"actions":[{"name":"locate","gesture":"click","label":"abc"}]}'))
})
test('spoken commands tolerate sentence punctuation without changing dictated text or allowing new keys', () => {
  const spoken = (s) => planLocal(s, undefined, { voice: true })[0]
  assert.equal(spoken('Press Enter.').key, 'enter')
  assert.deepEqual(
    planLocal('Press up then, press enter then select all.', undefined, { voice: true })
      .slice(0, 3)
      .map((a) => a.key),
    ['up', 'enter', 'primary+a'],
  )
  assert.equal(planLocal('Type until then, press enter')[0].text, 'until then, press enter')
  assert.equal(spoken('Type until then, press enter').text, 'until then, press enter')
  assert.equal(spoken('Type "until then, press enter"').text, 'until then, press enter')
  assert.equal(spoken('Press Page Up.').key, 'pageup')
  assert.equal(spoken('Press control S.').key, 'primary+s')
  assert.equal(spoken('Click Run Selected Cell.').label, 'Run Selected Cell')
  assert.equal(spoken('Click Open...').label, 'Open...')
  assert.equal(spoken('Click "File.".').label, 'File.')
  assert.equal(planLocal('Click File.')[0].label, 'File.')
  assert.equal(spoken('Type Hello.').text, 'Hello.')
  assert.throws(() => spoken('Press control Q.'))
  assert.throws(() => spoken('Press enter if ready.'))
})
test('only unique exact labels resolve and OCR always requests click approval', () => {
  const cmd = planLocal('click save NOTE')[0]
  assert.equal(resolveLabel(cmd, [save]).review, 'OCR · Save note')
  for (const boxes of [[], [save, save], [{ ...save, text: 'Save notebook' }]])
    assert.throws(() => resolveLabel(cmd, boxes))
})
test('local label commands require permission and obey guide mode before any capture', async () => {
  let captures = 0
  const actions = []
  const s = new Session(
    {
      locate: (cmd) => {
        captures++
        return resolveLabel(cmd, [save])
      },
      perform: (a) => actions.push(a),
    },
    () => {},
  )
  s.config.desktop = true
  await s.submit('click Save note')
  assert.equal(s.state.phase, 'error')
  s.config.localOcr = true
  s.config.guide = true
  await s.submit('circle Save note then click Save note')
  assert.equal(s.state.phase, 'error')
  assert.equal(captures, 0)
  await s.submit('circle Save note')
  assert.equal(captures, 1)
  assert.equal(actions[0].name, 'mark')
  s.config.guide = false
  s.config.fastClicks = true
  for (const voice of [false, true]) {
    const pending = s.submit(voice ? 'click Save note.' : 'click Save note', { voice })
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(s.state.phase, 'review')
    s.review(s.state.id, false)
    await pending
    assert.equal(actions.length, 1)
  }
})
