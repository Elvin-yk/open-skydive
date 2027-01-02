import test from 'node:test'
import assert from 'node:assert/strict'
import {
  completionReferences, createActionEvidence, createTurnHistory,
  dedupeMemory, extractCachedTokens, visibleTextContext,
} from '../src/turn-history.mjs'
import {
  actionsMatchForLoop,
  assembleAxPromptContext,
  createLoopGuard,
  sliceDesktopBatch,
  sliceEvalBatch,
} from '../src/loop-policy.mjs'
import { planGemini } from '../desktop/gemini-vision.mjs'
import { planChatVision } from '../desktop/chat-vision.mjs'
import { infer, requestText, systemInstructions } from '../desktop/vision.mjs'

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

test('Responses infer() preserves multi-turn dialogueTurns, requestText trims completedActions when dialogueTurns active, and transport honors explicit options', async () => {
  const history = createTurnHistory({ pinInitialImage: true })
  const task = {
    goal: 'Submit form',
    config: { desktop: true, guide: false, speed: 'normal' },
    history: [
      { name: 'click', x: 100, y: 100 },
      { name: 'type', text: 'hello' },
    ],
    compactedMilestones: ['step 1 done'],
    memory: ['prev task'],
    rounds: 1,
    get dialogueTurns() {
      return history.turns()
    },
    recordDialogueTurn(entry) {
      history.record(entry)
    },
  }

  // Turn 1 (no dialogueTurns yet): full completedActions preserved
  const req1 = JSON.parse(requestText(task))
  assert.equal(req1.completedActions.length, 2)
  assert.deepEqual(req1.recentTasks, ['prev task'])

  const bodies = []
  const fakeResponsesSend = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    return new Response(
      JSON.stringify({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: '{"actions":[{"name":"click","x":200,"y":200}]}' }] }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const cfg = { token: 'sk-test', model: 'gpt-6.1-terra', responses: 'https://api.openai.com/v1/responses' }
  await infer(cfg, task, TINY_PNG, new AbortController().signal, fakeResponsesSend)
  task.rounds = 2
  task.history.push({ name: 'click', x: 200, y: 200 })
  await infer(cfg, task, TINY_PNG, new AbortController().signal, fakeResponsesSend)

  assert.equal(bodies[0].input.length, 1)
  assert.equal(bodies[1].input.length, 3)
  assert.equal(bodies[1].input[0].role, 'user')
  assert.equal(bodies[1].input[0].content.some((p) => p.type === 'input_image'), true)
  assert.equal(bodies[1].input[1].role, 'assistant')
  assert.equal(bodies[1].input[1].content[0].type, 'output_text')

  // Turn 2 user payload trims redundant completedActions while preserving milestones and lastCompletedAction
  const req2 = JSON.parse(bodies[1].input[2].content[0].text)
  assert.equal(req2.completedActions, undefined)
  assert.equal(req2.recentTasks, undefined)
  assert.deepEqual(req2.compactedMilestones, ['step 1 done'])
  assert.deepEqual(req2.lastCompletedAction, { name: 'click', x: 200, y: 200 })

  // Explicit transport option: planGemini without thinkingMinimal keeps LOW even when format is supplied
  let gemBody
  await planGemini(
    { geminiKey: 'test-key', model: 'gemini-helium' },
    { config: { speed: 'normal' } },
    TINY_PNG,
    new AbortController().signal,
    async (_url, init) => {
      gemBody = JSON.parse(init.body)
      return new Response(
        JSON.stringify({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    },
    { instructions: 'sys', context: { a: 1 }, buffered: true, decode: (t) => JSON.parse(t) },
  )
  assert.equal(gemBody.generationConfig.thinkingConfig.thinkingLevel, 'LOW')

  // Sticky desktop axPromptActive keeps axInstructions pinned even on a 0-control window turn
  const stickySys = systemInstructions('BASE', {
    config: { desktop: true, guide: false },
    axPromptActive: true,
    axContext: null,
  })
  assert.ok(stickySys.includes('When uiControls is provided'))
})

test('a relevant wait releases repeat detection for a stale click and keeps duplicate typing blocked', () => {
  const guard = createLoopGuard()
  const click = { name: 'click', x: 300, y: 250 }
  guard.setLastBatch([click])
  const attempt = (action, turn) => guard.evaluate({ turnId: turn, steps: [action], lastProgressed: false })
  assert.equal(attempt(click, 2).blocked, true)
  guard.observeWait(false)
  assert.equal(attempt(click, 3).blocked, true)
  guard.observeWait(true)
  guard.observeWait(true)
  assert.equal(attempt(click, 6).blocked, false)
  guard.setLastBatch([click])
  for (let turn = 7; turn <= 10; turn++) assert.equal(attempt(click, turn).blocked, true)
  const type = { name: 'type', text: 'one record' }
  guard.setLastBatch([type])
  guard.observeWait(true)
  assert.equal(attempt(type, 11).blocked, true)
})

test('action evidence preserves the shared copy source and the two views around a dispatched undo', () => {
  const evidence = createActionEvidence()
  const view = (frame, image) => ({ frame, image })
  const original = view(1, 'selection')
  const edited = view(3, 'edited')
  const restored = view(4, 'restored')
  evidence.dispatched({ name: 'copy' }, original)
  evidence.observed(view(2, 'new window'))
  evidence.dispatched({ name: 'key', key: 'primary+z' }, edited)
  evidence.observed(restored)
  evidence.observed(view(5, 'saved'))
  assert.deepEqual(evidence.copiedView(), original)
  assert.deepEqual(evidence.intermediateViews(), [edited, restored])
  assert.deepEqual(
    sliceEvalBatch([{ name: 'key', key: 'primary+z' }, { name: 'type', text: 'another edit' }]),
    [{ name: 'key', key: 'primary+z' }],
  )
})

test('visible text summarizes the current window and never carries another window into its delta', () => {
  const old = { scope: 'first', lines: ['Title', 'Control outside the new view'] }
  assert.deepEqual(visibleTextContext({ scope: 'first', lines: ['Title', 'Current item'] }, old),
    { added: ['Current item'], noLongerVisible: 1 })
  assert.deepEqual(visibleTextContext({ scope: 'second', lines: ['Current item', 'Current item'] }, old),
    { lines: ['Current item'] })
  assert.equal(visibleTextContext(old, old), undefined)
})

test('earlier window views are available only in the same authorized capture region', () => {
  const evidence = createActionEvidence()
  const owner = {}
  const scope = { owner, region: 'area-a' }
  evidence.dispatched({ name: 'click' }, { scope, window: 'a', frame: 1, image: 'before' })
  evidence.observed({ scope, window: 'a', frame: 2, image: 'after' }, { progressed: true })
  assert.deepEqual(evidence.planningViews({ scope: { owner, region: 'area-a' }, window: 'b' }).map(({ image }) => image), ['after'])
  assert.deepEqual(evidence.planningViews({ scope: { owner, region: 'area-b' }, window: 'b' }), [])
  assert.deepEqual(evidence.planningViews({ scope: { owner: {}, region: 'area-a' }, window: 'b' }), [])
  assert.deepEqual(completionReferences({ frame: 0, image: 'before' }, evidence, 'after').map(({ frame }) => frame), [0])
})

test('completion evidence preserves a restored view even when its bytes match the initial screenshot', () => {
  const evidence = createActionEvidence()
  const initial = { frame: 1, image: 'before' }
  const edited = { frame: 2, image: 'edit' }
  const restored = { frame: 3, image: 'before' }
  const finished = { frame: 4, image: 'final' }
  evidence.dispatched({ name: 'click' }, initial)
  evidence.observed(edited, { progressed: true })
  evidence.dispatched({ name: 'key', key: 'primary+z' }, edited)
  evidence.observed(restored, { progressed: true })
  assert.deepEqual(completionReferences(initial, evidence, restored.image), [initial, edited])
  evidence.dispatched({ name: 'click' }, restored)
  evidence.observed(finished, { progressed: true })
  assert.deepEqual(completionReferences(initial, evidence, finished.image), [initial, edited, restored])
})
