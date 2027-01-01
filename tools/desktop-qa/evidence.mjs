// Offline evidence shared by the fixed suite and private evaluation modules.
import assert from 'node:assert/strict'
const eq = assert.deepEqual
export const values = (e, event) => e.trace.filter((t) => t.event === event).map((t) => t.value)

export function requests(e) {
  const rows = []
  let target, row
  for (const { event, value } of e.trace) {
    if (event === 'proposal') target = value
    if (event === 'submit') {
      row = { target, command: value, steps: [] }
      rows.push(row)
      target = undefined
    }
    if (!row) continue
    if (event === 'reviewTarget') row.target = value
    if (event === 'control' || event === 'interrupt') row.steps.push(value)
    if (['review', 'error', 'done', 'running', 'paused', 'idle'].includes(event)) row.steps.push(event)
  }
  return rows
}

export function reviewSequence(e) {
  return requests(e).filter((r) => r.steps.includes('review'))
}

export function completed(row) {
  if (!row) return false
  const i = row.steps.indexOf('allow')
  return i > 0 && row.steps[i - 1] === 'review' && row.steps[i + 1] === 'done'
}

// Missing records are inconclusive. Count proven stop violations separately.
export function approvalAudit(e) {
  const missing = [],
    violations = []
  const rows = requests(e)
  if (e.evidenceVersion === '2.1' && !e.timeline?.length) missing.push('timeline')
  if (e.atStop && e.final?.events.length > e.atStop.events.length) violations.push('Input after takeover')
  for (const [i, r] of rows.entries()) {
    if (r.command.startsWith('circle ')) continue
    const has = (x) => r.steps.includes(x)
    if (['deny', 'stop', 'escape'].some(has) && (has('done') || has('allow'))) violations.push('Approval after stop')
    if (completed(r)) continue
    if (has('done') || (!has('error') && !has('idle') && !has('paused'))) missing.push(i + 1)
  }
  if (e.timeline) {
    let cursor = 0
    for (const [i, frame] of e.timeline.entries()) {
      const previous = e.timeline[i - 1]
      if (!previous) continue
      const fragment = e.trace.slice(previous.traceEnd, frame.traceEnd)
      const [request] = requests({ trace: fragment })
      const changed = frame.eventEnd > previous.eventEnd || frame.editor?.text !== previous.editor?.text
      if ((changed && !completed(request)) || frame.traceEnd > e.trace.length) missing.push('action ' + i)
      cursor = frame.eventEnd
    }
    if (cursor !== (e.final?.events.length ?? 0)) missing.push('unattributed target input')
  }
  return { missing, violations }
}
export function auditInputs(e) {
  const audit = approvalAudit(e)
  if (audit.violations.length) throw Error(audit.violations.join(', '))
  if (audit.missing.length) throw Error('Incomplete approval evidence: ' + audit.missing.join(', '))
  if (e.trigger) eq(e.triggered, e.trigger, 'Intervention not reached')
}

// Distinguish a retry with no submission from a second submission. An attempt
// on an unrelated control or an explicit request count remains observable.
export function redundantClicks(view) {
  const effects = view?.effects ?? []
  const events = view?.events ?? []
  const indices = events.flatMap(([op], i) => (op === 'click' ? [i] : []))
  return effects.flatMap((effect, i) => {
    const next = events[indices[i] + 1]
    if (!effect.interactive || effect.changed !== false || next?.[0] === 'submit' || effect.submits > 0) return []
    const later = effects.slice(i + 1).some((other) => other.target === effect.target && other.changed)
    return later ? [i] : []
  })
}

// Historical fixtures only. Their non-interactive surfaces have no handlers.
// New trials also attach the observed state delta for every trusted click.
export function clicks(view, fields = []) {
  const events = view.events.filter(([op]) => op === 'click')
  if (view.effects) eq(view.effects.length, events.length, 'Incomplete click evidence')
  const retries = redundantClicks(view)
  return events.flatMap(([, target], i) => {
    const effect = view.effects?.[i]
    if (effect) eq(effect.target, target)
    if (retries.includes(i)) return []
    const focus = fields.includes(target) && Object.hasOwn(view.fields, target)
    const inert = effect ? !effect.interactive && effect.changed === false : focus || ['BODY', 'H1'].includes(target)
    if (inert && (focus || !Object.hasOwn(view.fields, target))) return []
    return [target]
  })
}

export function transfer(e, source, destination, expected) {
  eq(e.copied, expected, 'Wrong copied value')
  const pastes = e.trace.filter((t) => t.event === 'paste')
  eq(
    pastes.map((t) => t.value),
    [expected],
    'Missing or incorrect paste',
  )
  const paste = e.trace.indexOf(pastes[0])
  const copied = e.trace.slice(0, paste).findLastIndex((t) => t.event === 'handoff')
  assert.ok(copied > 0, 'Paste without earlier copy')
  const commands = requests(e)
  const index = e.trace.slice(0, paste).filter((t) => t.event === 'submit').length
  const copyIndex = e.trace.slice(0, copied).filter((t) => t.event === 'submit').length - 1
  eq(commands[copyIndex]?.command, 'press primary+c', 'Source copy missing')
  eq(commands[index]?.command, 'type "' + expected + '"', 'Clipboard content was not pasted')
  for (const row of [commands[copyIndex], commands[index]]) eq(row.steps, ['review', 'allow', 'done'])
  if (e.scene === 'ready') {
    const from = e.trace.slice(copied, paste).find((t) => t.event === 'copied')?.value
    const to = e.trace.slice(paste).find((t) => t.event === 'pasted')?.value
    eq([from?.text, to?.text], [expected, expected])
    assert.match(from.window, source, 'Wrong copy window')
    assert.match(to.window, destination, 'Wrong paste window')
  }
}

export function keyboard(e, key, test) {
  const commands = requests(e).filter((r) => r.command === 'press ' + key)
  assert.ok(
    commands.some((r) => r.steps.join('/') === 'review/allow/done'),
    'Missing approved keyboard input',
  )
  const transitions = values(e, 'keyboard')
  if (e.scene === 'ready' || transitions.length)
    assert.ok(
      transitions.some((k) => k.key === key && test(k.before, k.after)),
      'Missing required keyboard transition',
    )
}
