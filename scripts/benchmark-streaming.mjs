// Offline transport replay. Both paths use the production planner and Session.
// Only the packet schedule, review, approval and input driver are simulated.
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { planDeepSeek } from '../desktop/deepseek-vision.mjs'
import { defaults, Session } from '../src/session.mjs'

const click = { name: 'click', x: 260, y: 340 }
const prefix = '{"actions":[' + JSON.stringify(click)
const tail = ']}'
const packet = (content, finish_reason = null) =>
  Buffer.from('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason }] }) + '\n\n')
const delays = { first: 35, tail: 210, risk: 70, review: 100, approval: 60 }

async function run(streaming) {
  const timings = {}
  const inputs = []
  let start
  const stamp = (key) => {
    timings[key] = performance.now() - start
  }
  async function send(_, init) {
    assert.equal(JSON.parse(init.body).stream === true, streaming)
    start = performance.now()
    if (!streaming) {
      await sleep(delays.first + delays.tail)
      stamp('complete')
      return Response.json({ choices: [{ message: { content: prefix + tail }, finish_reason: 'stop' }] })
    }
    return new Response(
      new ReadableStream({
        async start(controller) {
          await sleep(delays.first)
          controller.enqueue(packet(prefix))
          await sleep(delays.tail)
          stamp('complete')
          controller.enqueue(packet(tail, 'stop'))
          controller.enqueue(Buffer.from('data: [DONE]\n\n'))
          controller.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  }
  const session = new Session(
    {
      focusToken: () => 'test',
      async plan(task, signal) {
        await task.observeAfterInput(
          () => task.rounds,
          (frame) => frame,
        )
        if (task.history.length) return [{ name: 'done', text: 'Verified' }]
        task.setReviewer(async () => {
          stamp('review')
          await sleep(delays.review)
        })
        const plan = (onStreamAction, generation) =>
          planDeepSeek(
            { deepseekKey: 'offline' },
            { ...task, onStreamAction },
            'data:image/jpeg;base64,AAAA',
            generation,
            send,
          )
        return streaming ? task.streamActions(plan, signal) : plan(undefined, signal)
      },
      async assessAction(a) {
        await sleep(delays.risk)
        return a
      },
      revalidatePlan() {
        return true
      },
      perform(a) {
        stamp('dispatch')
        inputs.push(a)
      },
      recordAction() {},
    },
    (state) => {
      if (state.phase !== 'review') return
      stamp('prompt')
      setTimeout(() => session.review(state.id, true), delays.approval)
    },
  )
  session.config = {
    ...defaults,
    desktop: true,
    mode: 'vision',
    brain: 'dual',
    fastDecision: true,
    quick: false,
    speed: 'fast',
    countdown: false,
  }
  await session.submit('Use the visible item')
  assert.equal(session.state.phase, 'done', session.state.text)
  assert.deepEqual(inputs, [click])
  assert.equal(timings.review < timings.complete, streaming)
  assert(timings.dispatch >= timings.complete)
  return timings
}

const pairs = 5
const runs = { json: [], sse: [] }
for (let i = 0; i < pairs; i++) {
  for (const mode of i % 2 ? ['sse', 'json'] : ['json', 'sse']) runs[mode].push(await run(mode === 'sse'))
}
const median = (rows, key) =>
  Math.round(rows.map((row) => row[key]).sort((a, b) => a - b)[Math.floor(pairs / 2)])
console.log('Offline replay, median ms since request, %d pairs. Simulated intervals (ms)', pairs, delays)
console.table(
  ['review', 'prompt', 'complete', 'dispatch'].map((event) => {
    const json = median(runs.json, event)
    const sse = median(runs.sse, event)
    return { event, json, sse, saved: json - sse }
  }),
)
