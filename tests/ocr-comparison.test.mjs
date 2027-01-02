import test from 'node:test'
import assert from 'node:assert/strict'
import { Activity } from '../src/activity.mjs'
import { ocrTarget } from '../src/actions.mjs'
import { compareRows } from '../desktop/ocr-comparison.mjs'
import { screenRows, textPlan } from '../desktop/text-model.mjs'

const title = ['Route', 'Fare', 'Fee', 'Duration']
const table = [
  title,
  ['Local', '$30', '$12', '4 hours'],
  ['Express', '$38', '$8', '2 hours'],
  ['Charter', '$49', '$20', '1 hour'],
]
const spec = {
  columns: title,
  calculate: { total: [['Fare', 2], ['Fee', 1]] },
  limits: [['total', '<=', 90], ['Duration', '<=', 3]],
  order: [['total', 'asc']],
}
const goal = 'Find the cheapest route for 2 travelers at most $90 within 3 hours and enter it in the trip form.'
function read(table) {
  return table.flatMap((row, y) => row.map((text, x) => ({
    text, x: 100 + x * 100, y: 100 + y * 60, width: 38, height: 18,
  })))
}
function evaluate(source, formula, request = goal) {
  const targets = Object.fromEntries(read(source).map((box, i) => ['t' + i, box]))
  return compareRows(formula, targets, screenRows(targets), request)
}

test('OCR comparison applies each limit before sorting and recomputes revised limits', () => {
  const result = evaluate(table, spec)
  assert.equal(result.winner, 'Express')
  assert.deepEqual(result.candidates.map(({ name, values, eligible }) => [name, values.total, eligible]), [
    ['Local', 72, false], ['Express', 84, true], ['Charter', 118, false],
  ])
  const revision = { originalRequest: goal, revisions: ['Allow up to 4 hours.'] }
  assert.equal(evaluate(table, { ...spec, limits: [['total', '<=', 90], ['Duration', '<=', 4]] }, revision).winner, 'Local')
})

test('OCR comparison rejects an incomplete row, mixed units and numbers outside the user request', () => {
  const missing = read(table).filter(({ text }) => text !== '$12')
  const missingTargets = Object.fromEntries(missing.map((box, i) => ['t' + i, box]))
  assert.throws(() => compareRows(spec, missingTargets, screenRows(missingTargets), goal), /complete rows/)
  assert.throws(() => evaluate([title, table[1], ['Express'], table[3]], spec), /complete rows/)
  const differentUnits = [title, table[1], ['Express', '$38', '$8', '2 minutes']]
  assert.throws(() => evaluate(differentUnits, spec), /consistent units/)
  assert.throws(() => evaluate(table, { ...spec, limits: [['total', '<=', 900]] }), /valid limits/)
})

test('OCR comparison keeps short unit symbols distinct from each other and bare numbers', () => {
  for (const [first, second] of [['4 s', '2'], ['4 ms', '2 m'], ['4 MB', '2 Mb']]) {
    const rows = [title, ['Local', '$30', '$12', first], ['Express', '$38', '$8', second]]
    assert.throws(() => evaluate(rows, spec), /consistent units/, `${first} vs ${second}`)
  }
})

test('each OCR total requires compatible units across its columns', () => {
  for (const [fare, fee] of [['$30 USD', '$12 CAD'], ['$30', '€12'], ['30 USD', '12 CAD'], ['30 MB', '12 Mb']]) {
    const rows = [title, ['Local', fare, fee, '1 hour'], ['Express', fare, fee, '2 hours']]
    assert.throws(() => evaluate(rows, spec), /consistent units/, `${fare} + ${fee}`)
  }
  const columns = ['Route', 'Fare', 'Fee', 'Tax']
  const rows = [columns, ['Local', '$30', '$12 USD', '$4 CAD']]
  const calculate = { total: [['Fare', 1], ['Fee', 1], ['Tax', 1]] }
  const rules = { columns, calculate, limits: [], order: spec.order }
  assert.throws(() => evaluate(rows, rules), /consistent units/)
  rows[1][3] = '4 USD'
  assert.equal(evaluate(rows, rules).candidates[0].values.total, 46)
})

test('a shared currency symbol cannot hide conflicting currency codes from the OCR planner', async () => {
  const rows = [title, ['Local', '$30 USD', '$12', '1 hour'], ['Express', '$28 CAD', '$8', '2 HOURS']]
  const config = { responses: 'https://example.invalid/v1/responses', token: 'test', model: 'test' }
  const task = { goal, config: {}, activity: new Activity(), memory: [], history: [] }
  const requests = []
  const send = async (_url, { body }) => {
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content)
    requests.push(input)
    const reply = input.comparisonResult
      ? { actions: [{ name: 'done', text: input.comparisonResult.winner }] }
      : { comparison: spec }
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] })
  }
  const mixedColumns = [title, ['Local', '$30 USD', '$12 CAD', '1 hour'], ['Express', '$28 USD', '$8 CAD', '2 hours']]
  for (const source of [rows, mixedColumns]) {
    requests.length = 0
    await assert.rejects(textPlan(config, task, read(source), new AbortController().signal, send), /consistent units/)
    assert.equal(requests.length, 2)
    assert.match(requests[1].validationFeedback.reason, /consistent units/)
    assert.ok(requests.every((input) => !input.comparisonResult))
  }

  rows[2][1] = '$28 USD'
  const actions = await textPlan(config, task, read(rows), new AbortController().signal, send)
  assert.deepEqual(actions, [{ name: 'done', text: 'Express' }])
})

test('a comparison with no eligible row ends before the planner proposes desktop input', async () => {
  const activity = new Activity()
  const config = { responses: 'https://example.invalid/v1/responses', token: 'test', model: 'test' }
  const request = {
    goal: goal.replace('$90', '$75') + ' If nobody qualifies, leave the form blank.',
    activity, config: {}, memory: [], history: [],
  }
  let calls = 0
  const actions = await textPlan(config, request, read(table), new AbortController().signal, async (_url, { body }) => {
    calls++
    assert.match(JSON.parse(body).messages[0].content, /read-only table comparison/)
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        comparison: { ...spec, limits: [['total', '<=', 75], ['Duration', '<=', 3]] },
        actions: [{ name: 'click', target: 't4' }],
      }) } }],
    })
  })
  assert.equal(calls, 1)
  assert.deepEqual(actions, [{ name: 'done', text: 'No visible option meets all the requested limits.' }])
})

test('transferring a table result shows the destination controls but still checks all OCR labels', async () => {
  const fields = ['Travel draft', 'Route name', 'Passengers', 'Save draft']
  const labels = [
    ...read(table),
    ...fields.map((text, i) => ({ text, x: 740, y: 120 + i * 60, width: 80, height: 18 })),
  ]
  const config = { responses: 'https://example.invalid/v1/responses', token: 'test', model: 'test' }
  const task = {
    goal: goal.replace('enter it in', 'fill'),
    config: {}, activity: new Activity(), memory: [], history: [],
  }
  let calls = 0
  const result = await textPlan(config, task, labels, new AbortController().signal, async (_url, { body }) => {
    const input = JSON.parse(JSON.parse(body).messages.at(-1).content)
    calls++
    let reply
    if (calls === 1) {
      assert.equal(input.screenColumns.length, 2)
      reply = { comparison: spec }
    } else {
      assert.equal(input.comparisonResult.winner, 'Express')
      assert.deepEqual(input.screenText.flat().map(([, text]) => text), fields)
      assert.equal(input.screenColumns, undefined)
      if (calls === 2) reply = { actions: [{ name: 'click', target: 't8' }] }
      else {
        assert.match(input.validationFeedback.reason, /destination form/)
        reply = { actions: [{ name: 'edit', label: 'Route name', text: 'Express' }] }
      }
    }
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] })
  })
  assert.equal(calls, 3)
  assert.equal(result[0][ocrTarget], 'Route name')
  assert.equal(result.at(-1).text, 'Express')
})
