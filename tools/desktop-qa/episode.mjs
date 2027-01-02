import { setTimeout as delay } from 'node:timers/promises'
import { world } from './world.mjs'
import { validAction } from './protocol.mjs'
import { completionReferences, createActionEvidence, isUndoAction } from '../../src/turn-history.mjs'

export const budget = { ms: 90000, actions: 16, turns: 8, batch: 4 }
export async function episode(d, t, e, port) {
  const env = await world(d, t, e)
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const history = (e.history = []),
    turns = (e.turns = []),
    calls = (e.calls = [])
  let index = 0
  const frame = async () => {
    await delay(180)
    return d.frame(index++)
  }
  const initial = await frame()
  const evidence = createActionEvidence()
  const infer = async (image, audit = false) => {
    const turn = { frame: index - 1, historyLength: history.length }
    const source = evidence.copiedView()
    const refs = audit ? completionReferences({ frame: 0, image: initial }, evidence, image) : []
    // An unchanged screen still needs a blind completion request.
    const reference = !audit ? undefined : refs.length > 1 ? refs.map((view) => view.image) : (refs[0]?.image ?? initial)
    if (audit) turn.reference = refs.length > 1 ? refs.map((view) => view.frame) : (refs[0]?.frame ?? 0)
    else if (source) turn.source = source.frame
    turns.push(turn)
    const response = await fetch('http://127.0.0.1:' + port + '/', {
      method: 'POST',
      body: JSON.stringify({ goal: t.goal, image, reference, history, source: reference ? undefined : source?.image }),
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(48000),
    })
    if (!response.ok) throw Error('Gateway HTTP ' + response.status)
    const result = await response.json()
    calls.push(...result.calls)
    if (result.error) throw Error(result.error)
    turn.output = result.output
    if (elapsed() > budget.ms) throw Error('Time budget')
    return result.output
  }
  try {
    let image = initial
    const deterministic = port ? null : await import('./script.mjs')
    for (let n = 0; n < budget.turns; n++) {
      const actions = port ? (await infer(image)).actions : await deterministic.scriptBatch(d, t.script[n])
      if (!Array.isArray(actions) || !actions.length || actions.length > budget.batch) throw Error('Invalid batch')
      if (actions.length === 1 && ['done', 'blocked'].includes(actions[0]?.name)) {
        e.report = actions[0]
        if (e.report.name === 'done') {
          const result = await infer(image, true)
          e.accepted = result.complete === true
        }
        return
      }
      let progressed = false
      for (const [position, action] of actions.entries()) {
        if (!validAction(action)) throw Error('Invalid action')
        if (history.length >= budget.actions || elapsed() >= budget.ms) throw Error('Action or time budget')
        const receipt = await env.apply(action)
        history.push({ action, receipt })
        if (!['Done', 'Window activated', 'Copied'].includes(receipt)) break
        if (port && (position === 0 || receipt === 'Copied' || isUndoAction(action))) {
          evidence.dispatched(action, { frame: index - 1, image })
        }
        progressed = true
      }
      image = await frame()
      if (port) evidence.observed({ frame: index - 1, image }, { progressed })
      if (!port && n + 1 === t.script.length) return
    }
    e.plannerError = 'Turn budget'
  } catch (error) {
    e.plannerError = error.message
  } finally {
    e.ms = elapsed()
    await env.finish()
  }
}
