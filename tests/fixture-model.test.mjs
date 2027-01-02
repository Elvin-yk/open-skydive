import test from 'node:test'
import assert from 'node:assert/strict'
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
