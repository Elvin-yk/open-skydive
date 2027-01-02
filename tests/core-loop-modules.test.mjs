import test from 'node:test'
import assert from 'node:assert/strict'
import { createTurnHistory, dedupeMemory, extractCachedTokens } from '../src/turn-history.mjs'
import {
  actionsMatchForLoop,
  assembleAxPromptContext,
  createLoopGuard,
  sliceDesktopBatch,
  sliceEvalBatch,
} from '../src/loop-policy.mjs'
import { planGemini } from '../desktop/gemini-vision.mjs'
import { planChatVision } from '../desktop/chat-vision.mjs'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('turn-history maintains append-only prefix, pins initial image once, dedupes memory, and extracts cached tokens across 3 protocols', () => {
  const h = createTurnHistory({ pinInitialImage: true, maxDialogueTurns: 4 })
  assert.equal(h.turns(), undefined)
  assert.equal(dedupeMemory('remember X', h.hasTurns()), 'remember X')

  h.record({ userText: 'u1', assistantText: 'a1', image: TINY_PNG })
  h.record({ userText: 'u2', assistantText: 'a2', image: TINY_PNG })
  assert.equal(h.length, 2)
  assert.equal(h.turns()[0].image, TINY_PNG)
  assert.equal(h.turns()[1].image, undefined)
  assert.equal(dedupeMemory('remember X', h.hasTurns()), undefined)

  // Head eviction only triggers above maxDialogueTurns
  h.record({ userText: 'u3', assistantText: 'a3' })
  h.record({ userText: 'u4', assistantText: 'a4' })
  h.record({ userText: 'u5', assistantText: 'a5' })
  assert.equal(h.length, 4)
  assert.equal(h.turns()[0].userText, 'u2')

  // 3-protocol cached token extraction
  assert.equal(extractCachedTokens({ usageMetadata: { cachedContentTokenCount: 2400 } }), 2400)
  assert.equal(extractCachedTokens({ usage: { prompt_tokens_details: { cached_tokens: 1800 } } }), 1800)
  assert.equal(extractCachedTokens({ usage: { prompt_cache_hit_tokens: 1200 } }), 1200)
  assert.equal(extractCachedTokens({ usage: { cache_read_input_tokens: 3100 } }), 3100)
  assert.equal(extractCachedTokens(null), 0)
})

test('desktop planGemini and planChatVision (Claude) reuse shared turn-history for multi-turn KV cache', async () => {
  const history = createTurnHistory({ pinInitialImage: true })
  const task = {
    goal: 'Click Save',
    config: { desktop: true, guide: false, speed: 'normal' },
    history: [],
    memory: ['prev task'],
    rounds: 1,
    get dialogueTurns() {
      return history.turns()
    },
    recordDialogueTurn(entry) {
      history.record(entry)
    },
  }

  const geminiBodies = []
  const fakeGeminiSend = async (_url, init) => {
    geminiBodies.push(JSON.parse(init.body))
    return new Response(
      JSON.stringify({
        candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"actions":[{"name":"click","x":500,"y":500}]}' }] } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  await planGemini({ geminiKey: 'test-key', model: 'gemini-3-flash-preview' }, task, TINY_PNG, new AbortController().signal, fakeGeminiSend)
  task.rounds = 2
  await planGemini({ geminiKey: 'test-key', model: 'gemini-3-flash-preview' }, task, TINY_PNG, new AbortController().signal, fakeGeminiSend)

  assert.equal(geminiBodies[0].contents.length, 1)
  assert.equal(geminiBodies[1].contents.length, 3)
  assert.equal(geminiBodies[1].contents[0].parts.some((p) => p.inlineData), true)
  // Turn 2 user payload omits duplicated recentTasks
  assert.equal(JSON.parse(geminiBodies[1].contents[2].parts[0].text).recentTasks, undefined)

  // Claude desktop multi-turn gets cache_control on system + last historical assistant turn
  const claudeHistory = createTurnHistory({ pinInitialImage: true })
  const claudeTask = {
    goal: 'Click Save',
    config: { desktop: true, guide: false, speed: 'normal' },
    history: [],
    memory: ['prev task'],
    rounds: 1,
    get dialogueTurns() {
      return claudeHistory.turns()
    },
    recordDialogueTurn(entry) {
      claudeHistory.record(entry)
    },
  }
  const claudeBodies = []
  const fakeClaudeSend = async (_url, init) => {
    claudeBodies.push(JSON.parse(init.body))
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '{"actions":[{"name":"click","x":400,"y":300}]}' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }
  const claudeProvider = { chatUrl: 'http://127.0.0.1:9999/v1/chat/completions', model: 'claude-sonnet-4-5' }
  await planChatVision(claudeProvider, claudeTask, TINY_PNG, new AbortController().signal, fakeClaudeSend)
  claudeTask.rounds = 2
  await planChatVision(claudeProvider, claudeTask, TINY_PNG, new AbortController().signal, fakeClaudeSend)

  assert.equal(claudeBodies[1].messages[0].content[0].cache_control.type, 'ephemeral')
  assert.equal(claudeBodies[1].messages[2].role, 'assistant')
  assert.equal(claudeBodies[1].messages[2].content[0].cache_control.type, 'ephemeral')
})

test('loop-policy blocks immediate no-op repeats and A<->B two-cycles, slices eval/desktop batches, and assembles AX context', () => {
  assert.equal(actionsMatchForLoop({ name: 'click', x: 100, y: 100 }, { name: 'click', x: 105, y: 103 }), true)
  assert.equal(actionsMatchForLoop({ name: 'click', x: 100, y: 100 }, { name: 'click', x: 200, y: 100 }), false)

  const guard = createLoopGuard()
  const clickA = { name: 'click', x: 100, y: 100 }
  const clickB = { name: 'click', x: 300, y: 300 }

  // Immediate no-op repeat
  guard.setLastBatch([clickA])
  const r1 = guard.evaluate({ turnId: 2, steps: [clickA], lastProgressed: false })
  assert.equal(r1.blocked, true)
  assert.equal(r1.isTwoCycle, false)
  assert.equal(r1.forbiddenSpots.length, 1)
  assert.equal(guard.temperature(), 0.35)

  // A <-> B two-cycle detection
  const g2 = createLoopGuard()
  g2.recordSnapshot({ frame: 'fA', first: clickA, batchLen: 1, turnId: 1 })
  g2.recordSnapshot({ frame: 'fB', first: clickB, batchLen: 1, turnId: 2 })
  g2.recordSnapshot({ frame: 'fA2', first: clickA, batchLen: 1, turnId: 3 })
  g2.setLastBatch([clickA])
  const rCycle = g2.evaluate({
    turnId: 4,
    steps: [clickB],
    lastProgressed: true,
    frameChangedFromTwoAgo: (oldFrame) => (oldFrame === 'fB' ? 0.001 : 0.5),
  })
  assert.equal(rCycle.blocked, true)
  assert.equal(rCycle.isTwoCycle, true)

  // Eval batch slicing preserves click -> primary+a -> type boundary
  const evalSliced = sliceEvalBatch([
    { name: 'click', x: 1, y: 1 },
    { name: 'click', x: 2, y: 2 },
    { name: 'click', x: 3, y: 3 },
    { name: 'click', x: 4, y: 4 },
    { name: 'click', x: 5, y: 5 },
    { name: 'click', x: 6, y: 6 },
    { name: 'type', text: 'hi' },
  ])
  assert.equal(evalSliced.length, 5)

  // Desktop batch slicing stops after AX click
  const desktopSliced = sliceDesktopBatch(
    [{ name: 'click', target: 'c1', ax: true }, { name: 'type', text: 'abc' }, { name: 'done', text: 'ok' }],
    { adaptive: true, isInput: (a) => a.name !== 'done', isAxClick: (a) => Boolean(a.ax) },
  )
  assert.equal(desktopSliced.length, 1)

  // AX prompt context assembly
  assert.deepEqual(
    assembleAxPromptContext({
      uiControls: [{ id: 'c1' }],
      axDelta: { unchanged: true, totalCount: 1 },
      axReadback: { status: 'changed' },
      waitWakeup: { reason: 'ax_delta', elapsedMs: 300 },
    }),
    {
      uiControlsDelta: { unchanged: true, totalCount: 1 },
      lastActionReadback: { status: 'changed' },
      waitWakeup: { reason: 'ax_delta', elapsedMs: 300 },
    },
  )
  assert.deepEqual(
    assembleAxPromptContext({ uiControls: [{ id: 'c1' }], axDelta: { mode: 'sparse', count: 0 } }),
    {},
  )
})
