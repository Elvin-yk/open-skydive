import assert from 'node:assert/strict'
import test from 'node:test'
import { describe } from '../src/actions.mjs'
import {
  MAX_COMPACTED_MILESTONES,
  buildCompactedHistoryPayload,
  compactHistoryMilestones,
  normalizeRevisions,
} from '../src/context-compaction.mjs'
import { MAX_CARRIED_HISTORY, Session, defaults } from '../src/session.mjs'
import { requestText } from '../desktop/vision.mjs'

test('normalizeRevisions deduplicates repeated constraints while preserving effective precedence', () => {
  assert.deepEqual(
    normalizeRevisions(['Skip archived items', 'Do not send', 'Skip archived items']),
    ['Do not send', 'Skip archived items'],
  )
  const edits = ['Keep drafts only', ...Array.from({ length: 12 }, (_, i) => 'Keep row ' + (i + 1))]
  assert.deepEqual(normalizeRevisions(edits), edits)
  const distinct = ['Keep ID abc', 'Keep ID ABC', 'Use "a  b"', 'Use "a b"']
  assert.deepEqual(normalizeRevisions(distinct), distinct)
})

test('compaction retains a progress note without reintroducing typed text', () => {
  const history = [
    { name: 'type', text: 'Example Q4', note: 'first item complete' },
    ...Array.from({ length: 48 }, () => ({ name: 'wait', ms: 50 })),
  ]
  const milestones = compactHistoryMilestones({ history, keepRecent: MAX_CARRIED_HISTORY })
  for (const payload of [
    buildCompactedHistoryPayload(history),
    buildCompactedHistoryPayload(history.slice(-MAX_CARRIED_HISTORY), { milestones }),
  ]) {
    assert.deepEqual(payload.compactedMilestones, ['#1 first item complete'])
    assert.doesNotMatch(JSON.stringify(payload), /Example Q4/)
  }
})

test('milestones keep their original step numbers when revised history fills again', () => {
  const history = Array.from({ length: 49 }, () => ({ name: 'wait', ms: 50 }))
  history[0].note = 'second batch'
  const payload = JSON.parse(requestText({
    config: defaults, goal: 'Process rows', history, historyStepOffset: 26,
    compactedMilestones: [{ step: 1, note: 'first batch' }],
  }))
  assert.deepEqual(payload.compactedMilestones, ['#1 first batch', '#27 等待 [second batch]'])
})

test('compactHistoryMilestones pins anchor + recent milestones, deduplicates idempotently, and filters secrets', () => {
  const history = Array.from({ length: 30 }, (_, i) => ({
    name: 'wait',
    ms: 50,
    ...(i === 0 ? { note: 'milestone-1: opened Q4 sheet' } : {}),
    ...(i === 2 ? { note: 'password=SuperSecret1234' } : {}),
    ...(i === 4 ? { note: 'milestone-2: verified rows 1-10' } : {}),
    ...(i === 5 ? { note: 'milestone-2: verified rows 1-10' } : {}),
    ...(i === 28 ? { note: 'recent-note: still in window' } : {}),
  }))

  const firstPass = compactHistoryMilestones({
    history,
    priorMilestones: [],
    keepRecent: MAX_CARRIED_HISTORY,
  })
  assert.deepEqual(
    firstPass.map((m) => m.note),
    ['milestone-1: opened Q4 sheet', 'milestone-2: verified rows 1-10'],
  )

  // Re-compacting with the same prior milestones is strictly idempotent (no duplicates).
  const secondPass = compactHistoryMilestones({
    history: history.slice(-MAX_CARRIED_HISTORY),
    priorMilestones: firstPass,
    keepRecent: MAX_CARRIED_HISTORY,
  })
  assert.deepEqual(secondPass, firstPass)

  // Over-cap compaction pins the earliest anchor milestone and retains the newest ones.
  const many = Array.from({ length: 25 }, (_, i) => ({
    name: 'wait',
    ms: 50,
    note: `done item ${i + 1}`,
  }))
  const bounded = compactHistoryMilestones({ history: many, keepRecent: 0, maxMilestones: 5 })
  assert.equal(bounded.length, 5)
  assert.equal(bounded[0].note, 'done item 1')
  assert.equal(bounded.at(-1).note, 'done item 25')
  assert.ok(MAX_COMPACTED_MILESTONES >= 5)
})

test('requestText surfaces compactedMilestones for >48-step histories only in primary planning and stays backward-compatible', () => {
  const baseTask = { goal: 'Process 60 rows', config: defaults, history: [], memory: [], rounds: 61 }

  // 60 steps with early milestone notes in the omitted 1..12 range.
  const longHistory = Array.from({ length: 60 }, (_, i) => ({
    name: 'click',
    x: 100 + (i % 5) * 20,
    y: 200,
    ...(i === 0 ? { note: 'completed batch 1/5' } : {}),
    ...(i === 5 ? { note: 'completed batch 2/5' } : {}),
    ...(i === 8 ? { note: 'sk-ant-1234567890abcdef' } : {}),
  }))

  const primary = JSON.parse(requestText({ ...baseTask, history: longHistory }))
  assert.equal(primary.completedActions.length, 12)
  assert.equal(primary.earlierActionsSummary.length, 37)
  assert.match(primary.earlierActionsSummary[0], /\(12 earlier steps omitted\)/)
  assert.deepEqual(primary.compactedMilestones, [
    `#1 ${describe(longHistory[0])} [completed batch 1/5]`,
    `#6 ${describe(longHistory[5])} [completed batch 2/5]`,
  ])

  // Secondary/read-only prompts must never receive compactedMilestones.
  const reviewReq = JSON.parse(requestText({ ...baseTask, reviewing: true, history: longHistory, compactedMilestones: [{ step: 1, action: 'click(100,200)', note: 'completed batch 1/5' }] }))
  assert.equal(reviewReq.compactedMilestones, undefined)

  // Notes already visible in the recent window are not duplicated in compactedMilestones.
  const deduped = buildCompactedHistoryPayload(
    [{ name: 'wait', ms: 50, note: 'already visible' }],
    { milestones: [{ step: 1, action: 'wait(50ms)', note: 'already visible' }, { step: 2, action: 'wait(50ms)', note: 'earlier milestone' }] },
  )
  assert.deepEqual(deduped.compactedMilestones, ['#2 wait(50ms) [earlier milestone]'])
})

test('Session preserves early milestones and deduplicated constraints across two consecutive mid-task revisions', async () => {
  let frames = 0
  const plannedRequests = []
  let plannedCount = 0

  const host = {
    focusToken: () => 'app-sheet',
    observe: async () => ({
      frame: `frame-${++frames}`,
      state: { frame: frames },
    }),
    plan: async (task) => {
      task.observe?.({ hash: `frame-${++frames}` })
      plannedRequests.push(JSON.parse(requestText(task)))
      plannedCount++
      if (plannedCount === 1) {
        return [{ name: 'wait', ms: 50, note: 'checked draft status' }]
      }
      return [{ name: 'done', text: 'Finished all items' }]
    },
    perform: async () => ({ ok: true }),
  }

  const session = new Session(host, () => {}, { roundsPerCheckpoint: 1, stepsPerCheckpoint: 120 })
  session.config = { ...session.config, mode: 'openai', desktop: true, reviseGoal: true }

  // Seed an active paused task with 30 completed steps (early milestones at steps 1 & 4, evicted past 24-step carry window).
  const initialHistory = Array.from({ length: 30 }, (_, i) => ({
    name: 'click',
    x: 100 + (i % 5) * 40,
    y: 200,
    ...(i === 0 ? { note: 'replied 1/5: Alice' } : {}),
    ...(i === 3 ? { note: 'replied 2/5: Bob' } : {}),
    ...(i === 4 ? { note: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret' } : {}),
  }))

  // Run 1 round so the task pauses naturally at checkpoint with a live Activity instance.
  await session.submit('Reply to 5 unread messages')
  assert.equal(session.state.phase, 'paused')
  session.task.history = initialHistory
  session.task.rounds = 30
  session.task.spentRounds = 30
  session.task.spentSteps = 30
  session.task.roundLimit = 31
  session.task.checkpoint = null

  // First revision (evicts steps 1..6 into compactedMilestones, runs 1 round, pauses at roundLimit 31)
  plannedRequests.length = 0
  plannedCount = 0
  await session.submit('Revise: keep drafts only')
  assert.equal(session.state.phase, 'paused')
  assert.ok(plannedRequests.length >= 1)
  const afterRev1 = plannedRequests.at(-1)
  assert.deepEqual(afterRev1.currentRequest, {
    originalRequest: 'Reply to 5 unread messages',
    revisions: ['keep drafts only'],
  })
  assert.deepEqual(afterRev1.compactedMilestones, [
    `#1 ${describe(initialHistory[0])} [replied 1/5: Alice]`,
    `#4 ${describe(initialHistory[3])} [replied 2/5: Bob]`,
  ])

  // Add 10 more steps (with a third milestone) and trigger a second revision with a repeated constraint.
  const nextHistory = [
    ...session.task.history,
    { name: 'click', x: 320, y: 240, note: 'replied 3/5: Carol' },
    ...Array.from({ length: 9 }, (_, i) => ({ name: 'click', x: 120 + (i % 4) * 30, y: 260 })),
  ]
  session.task.history = nextHistory
  session.task.spentSteps = 40
  session.task.roundLimit = 32
  session.task.checkpoint = null
  session.state = { phase: 'paused', text: 'paused', step: nextHistory.length, canRevise: true }

  plannedRequests.length = 0
  plannedCount = 0
  await session.submit('Revise: keep drafts only')
  assert.equal(session.state.phase, 'paused', session.state.text)
  const afterRev2 = plannedRequests.at(-1)
  // Original constraint + repeated revision appear exactly once.
  assert.deepEqual(afterRev2.currentRequest, {
    originalRequest: 'Reply to 5 unread messages',
    revisions: ['keep drafts only'],
  })
  // Early milestones from first compaction survive the second compaction without duplication.
  assert.deepEqual(afterRev2.compactedMilestones, [
    `#1 ${describe(initialHistory[0])} [replied 1/5: Alice]`,
    `#4 ${describe(initialHistory[3])} [replied 2/5: Bob]`,
  ])
  // Secret note from step 5 never enters compactedMilestones.
  assert.doesNotMatch(JSON.stringify(afterRev2), /eyJhbGciOiJIUzI1NiJ9/)
})
