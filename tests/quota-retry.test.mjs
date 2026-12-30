import assert from 'node:assert/strict'
import test from 'node:test'
import { requestPlan } from '../desktop/action-stream.mjs'
import { infer } from '../desktop/vision.mjs'
import { Activity, TaskBudget } from '../src/activity.mjs'

const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' }
const planTask = (changes = {}) => ({
  goal: 'Fill in the field',
  config: { desktop: true, speed: 'fast', incremental: true },
  history: [],
  memory: [],
  rounds: 1,
  controls: null,
  onStreamAction() {},
  ...changes,
})
const event = (content, finish_reason = null) =>
  'data: ' +
  JSON.stringify({ id: 'same-request', choices: [{ index: 0, delta: { content }, finish_reason }] }) +
  '\r\n\r\n'
const done = 'data: [DONE]\r\n\r\n'
const sse = (text) => new Response(text, { headers })
const body = '{"actions":[{"name":"click","x":420,"y":700}]}'
const ok = () => new Response(event(body, 'stop') + done, { headers })
const limited = (retryAfter) =>
  new Response(JSON.stringify({ error: { message: 'Allocated quota exceeded' } }), {
    status: 429,
    headers: { 'Content-Type': 'application/json', ...(retryAfter !== undefined && { 'Retry-After': retryAfter }) },
  })

async function withBackoff(ms, fn) {
  const previous = process.env.SKYDIVE_QUOTA_RETRY_MS
  if (ms === undefined) delete process.env.SKYDIVE_QUOTA_RETRY_MS
  else process.env.SKYDIVE_QUOTA_RETRY_MS = String(ms)
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.SKYDIVE_QUOTA_RETRY_MS
    else process.env.SKYDIVE_QUOTA_RETRY_MS = previous
  }
}

test('a 429 quota response is retried with backoff and the same request succeeds', async () => {
  await withBackoff(1, async () => {
    const calls = []
    let released = false
    const send = (options) => {
      calls.push(options)
      if (calls.length === 1) {
        const response = limited()
        response.body.cancel = async () => {
          released = true
        }
        return response
      }
      return ok()
    }
    const { res, data } = await requestPlan(planTask(), new AbortController().signal, send)
    assert.equal(res.status, 200)
    assert.equal(data.choices[0].message.content, body)
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], calls[1])
    assert.equal(released, true)
  })
})

test('persistent 429 is bounded to two retries and returns the final 429 response', async () => {
  await withBackoff(1, async () => {
    let calls = 0
    const send = () => {
      calls++
      return limited()
    }
    const { res } = await requestPlan(planTask(), new AbortController().signal, send)
    assert.equal(calls, 3)
    assert.equal(res.status, 429)
  })
})

test('default quota waits fit the plan deadline and account for time already spent', async (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    now += ms
    queueMicrotask(fn)
  })
  await withBackoff(undefined, async () => {
    const signal = new AbortController().signal
    for (const [latency, expected] of [[0, [0, 10000, 30000]], [16000, [0, 26000]]]) {
      const start = now
      const calls = []
      const send = () => {
        calls.push(now - start)
        if (calls.length === 1) now += latency
        return limited()
      }
      await assert.rejects(infer({ token: 'test' }, planTask(), '', signal, send), /HTTP 429/)
      assert.deepEqual(calls, expected)
    }
  })
})

const retryAfterCases = [
  ['15', [0, 15000, 35000]],
  ['Fri, 01 Jan 2027 00:00:15 GMT', [0, 15000, 35000]],
  ['Friday, 01-Jan-27 00:00:15 GMT', [0, 15000, 35000]],
  ['Fri Jan  1 00:00:15 2027', [0, 15000, 35000]],
  ['Wednesday, 01-Jan-70 00:00:00 GMT', [0]], // The RFC 850 year is within 50 years.
  ['Sunday, 02-Jan-77 00:00:00 GMT', [0, 10000, 30000]], // Over 50 years ahead resolves to the past.
  ['120', [0]],
  ['Fri, 01 Jan 2027 00:02:00 GMT', [0]],
  ['45', [0]], // Exactly at the deadline.
  ['9'.repeat(400), [0]], // Valid but too big even for a finite number.
  ['0', [0, 10000, 30000]],
  ['1', [0, 10000, 30000]],
  ['Thu, 31 Dec 2026 23:59:59 GMT', [0, 10000, 30000]],
  [undefined, [0, 10000, 30000]],
  ['2028-01-01', [0, 10000, 30000]], // Date.parse accepts non-HTTP dates.
  ['Fri, 31 Feb 2027 00:00:00 GMT', [0, 10000, 30000]],
  ['-15', [0, 10000, 30000]],
  ['1.5', [0, 10000, 30000]],
  ['not a date', [0, 10000, 30000]],
]

// Each case owns its clock and environment for the whole test. No parent
// subtest lifecycle can restore shared state while another case is running.
for (const [retryAfter, expected] of retryAfterCases) {
  const label = retryAfter?.length > 80 ? 'overflowing seconds' : String(retryAfter)
  test(`Retry-After ${label} respects quota backoff and the plan deadline`, async (t) => {
    let now = 0
    const epoch = Date.parse('Fri, 01 Jan 2027 00:00:00 GMT')
    t.mock.method(performance, 'now', () => now)
    t.mock.method(Date, 'now', () => epoch + now)
    t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
      now += ms
      queueMicrotask(fn)
    })
    await withBackoff(undefined, async () => {
      const calls = []
      const replies = []
      const activity = new Activity()
      activity.budget = new TaskBudget({ unit: 'calls', limit: 4 }, () => {})
      const send = () => {
        calls.push(now)
        const response = limited(retryAfter)
        replies.push(response)
        return response
      }
      await assert.rejects(
        infer({ token: 'test' }, planTask({ activity }), '', new AbortController().signal, send),
        /HTTP 429/,
      )
      assert.deepEqual(calls, expected)
      assert.equal(activity.budget.used, expected.length)
      assert.equal(replies.every((response) => response.bodyUsed), true)
    })
  })
}

test('a delayed quota timer cannot send a request after the plan deadline', async (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    now += ms + 35000
    queueMicrotask(fn)
  })
  await withBackoff(undefined, async () => {
    const calls = []
    const send = () => {
      calls.push(now)
      return limited('15')
    }
    const { res } = await requestPlan(planTask(), new AbortController().signal, send, { expiresAt: 45000 })
    assert.equal(res.status, 429)
    assert.deepEqual(calls, [0])
  })
})

test('Retry-After too large for a timer never becomes an immediate retry', async (t) => {
  const waits = []
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    waits.push(ms)
    queueMicrotask(fn)
  })
  await withBackoff(undefined, async () => {
    const calls = []
    const send = () => {
      calls.push('request')
      return limited('2147484') // More than the maximum Node timer delay.
    }
    const { res } = await requestPlan(planTask(), new AbortController().signal, send)
    assert.equal(res.status, 429)
    assert.equal(calls.length, 1)
    assert.deepEqual(waits, [])
  })
})

test('quota backoff obeys Retry-After and can still be cancelled without another request', async (t) => {
  const controller = new AbortController()
  const waits = []
  t.mock.method(globalThis, 'setTimeout', (_, ms) => {
    waits.push(ms)
    queueMicrotask(() => controller.abort())
  })
  await withBackoff(0, async () => {
    const activity = new Activity()
    activity.budget = new TaskBudget({ unit: 'calls', limit: 1 }, () => {})
    let calls = 0
    const send = () => {
      calls++
      return limited('30')
    }
    await assert.rejects(requestPlan(planTask({ activity }), controller.signal, send), { name: 'AbortError' })
    assert.deepEqual(waits, [30000])
    assert.equal(calls, 1)
    assert.equal(activity.budget.used, 1)
  })
})

test('cancelling during the 429 backoff stops at once and never sends again', async () => {
  await withBackoff(60000, async () => {
    const controller = new AbortController()
    let calls = 0
    const send = () => {
      calls++
      queueMicrotask(() => controller.abort())
      return limited()
    }
    await assert.rejects(
      requestPlan(planTask(), controller.signal, send),
      (error) => error.name === 'AbortError',
    )
    assert.equal(calls, 1)
  })
})

test('no retry once an action has been emitted, even when the stream then breaks', async () => {
  let calls = 0
  const send = () => {
    calls++
    return sse(event('{"actions":[' + JSON.stringify({ name: 'click', x: 420, y: 700 })))
  }
  await assert.rejects(
    requestPlan(planTask(), new AbortController().signal, send),
    (error) => error.name === 'StreamError' && error.emitted === 1,
  )
  assert.equal(calls, 1)
})

test('buffered reviewer retries respect Retry-After, the one-retry limit and the remaining deadline', async (t) => {
  let now = 0
  const epoch = Date.parse('Fri, 01 Jan 2027 00:00:00 GMT')
  t.mock.method(performance, 'now', () => now)
  t.mock.method(Date, 'now', () => epoch + now)
  const waits = []
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    waits.push(ms)
    now += ms
    queueMicrotask(fn)
  })
  for (const [status, retryAfter, expiresAt, expected] of [
    [503, '2', 6000, [2000]],
    [503, 'Fri, 01 Jan 2027 00:00:04 GMT', 6000, [4000]],
    [503, '6', 6000, []],
    [503, '2147484', Infinity, []],
    [502, '0', 6000, [300]],
    [504, 'invalid', 6000, [300]],
    [504, 'invalid', 250, []],
  ]) {
    now = 0
    waits.length = 0
    const replies = []
    const send = () => {
      const res = new Response('busy', { status, headers: { 'Retry-After': retryAfter } })
      replies.push(res)
      return res
    }
    const { res } = await requestPlan(planTask({ reviewing: true }), new AbortController().signal, send, { expiresAt })
    assert.deepEqual(waits, expected)
    assert.equal(replies.length, 1 + expected.length)
    assert.equal(res, replies.at(-1))
    assert.ok(replies.every((reply) => reply.bodyUsed))
  }
})

test('a delayed reviewer retry timer cannot send past the plan deadline', async (t) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    now += ms + 1000
    queueMicrotask(fn)
  })
  const send = t.mock.fn(() => new Response('busy', { status: 503 }))
  const { res } = await requestPlan(planTask({ reviewing: true }), new AbortController().signal, send, { expiresAt: 1000 })
  assert.equal(res.status, 503)
  assert.equal(send.mock.callCount(), 1)
})
