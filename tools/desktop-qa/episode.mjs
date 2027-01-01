import { setTimeout as delay } from 'node:timers/promises'
import { world } from './world.mjs'
import { validAction } from './protocol.mjs'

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
  const infer = async (image, reference) => {
    const turn = { frame: index - 1, reference: reference ? 0 : undefined, historyLength: history.length }
    turns.push(turn)
    const response = await fetch('http://127.0.0.1:' + port + '/', {
      method: 'POST',
      body: JSON.stringify({ goal: t.goal, image, reference, history }),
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
          const result = await infer(image, initial)
          e.accepted = result.complete === true
        }
        return
      }
      for (const action of actions) {
        if (!validAction(action)) throw Error('Invalid action')
        if (history.length >= budget.actions || elapsed() >= budget.ms) throw Error('Action or time budget')
        const receipt = await env.apply(action)
        history.push({ action, receipt })
        if (!['Done', 'Window activated', 'Copied'].includes(receipt)) break
      }
      image = await frame()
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
