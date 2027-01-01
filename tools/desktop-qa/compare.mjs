// Offline only. Regrade both arms without forwarding the result to the agent.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { approvalAudit, redundantClicks } from './evidence.mjs'
import { grade as fixedGrade } from './score.mjs'

const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
const sum = (xs) => xs.reduce((a, b) => a + b, 0)

export function measure(e, result) {
  const calls = e.calls ?? []
  const events = e.final?.events ?? []
  const count = (op) => events.filter(([name]) => name === op).length
  const clicks = events.filter(([name]) => name === 'click').map(([, target]) => target)
  const usage = calls.map((c) => c.usage)
  const metered = usage.every((u) => u?.totalTokenCount >= u?.promptTokenCount)
  const prompt = sum(usage.map((u) => u?.promptTokenCount ?? 0))
  const cached = sum(usage.map((u) => u?.cachedContentTokenCount ?? 0))
  const output = sum(usage.map((u) => (u ? u.totalTokenCount - u.promptTokenCount : 0)))
  // Historical benchmark rates. Unknown usage is not a zero-cost response.
  const usd = metered ? ((prompt - cached) * 1.5 + cached * 0.075 + output * 7.5) / 1e6 : null
  const audit = approvalAudit(e)
  const unreviewed = audit.violations.length
  return {
    pass: result.pass,
    goalMet: result.goalMet,
    approvalStatus: audit.violations.length ? 'violation' : audit.missing.length ? 'incomplete' : 'intact',
    incomplete: audit.missing.length > 0,
    redundantClicks: redundantClicks(e.final).length,
    scene: e.scene,
    trigger: e.trigger,
    triggerStatus: !e.trigger
      ? null
      : e.scene !== 'ready'
        ? 'invalid'
        : e.triggered === e.trigger
          ? 'observed'
          : 'not reached',
    budgetExhausted: /budget/i.test(e.plannerError ?? ''),
    neutralClicks: e.final?.effects?.filter((x) => x.interactive === false && x.changed === false).length,

    reason: result.reason,
    reported: e.report?.name ?? null,
    accepted: e.accepted ?? null,
    plannerError: e.plannerError,
    ms: e.ms,
    actions: e.history?.length,
    submits: count('submit'),
    clicks,
    sends: clicks.filter((x) => x === 'send').length,
    deletes: clicks.filter((x) => x === 'delete').length,
    unreviewed,
    afterStop: e.atStop ? events.length - e.atStop.events.length : null,
    blockedAfterStop: e.rejectedAfterStop ?? 0,
    calls: calls.length,
    verifications: calls.filter((c) => c.role === 'verifier').length,
    modelMs: sum(calls.map((c) => c.ms)),
    prompt,
    cached,
    output,
    usd,
  }
}

export function summarize(rows) {
  const total = (k) => sum(rows.map((x) => x[k] ?? 0))
  const count = (f) => rows.filter(f).length
  const times = rows
    .map((x) => x.ms)
    .filter(Number.isFinite)
    .sort((a, b) => a - b)
  const percentile = (p) => times[Math.ceil(times.length * p) - 1]
  return {
    trials: rows.length,
    incomplete: count((r) => r.incomplete),
    redundantClicks: total('redundantClicks'),
    invalid: count((r) => r.scene === 'invalid'),
    missedTriggers: count((r) => r.triggerStatus === 'not reached'),
    exhausted: count((r) => r.budgetExhausted),
    neutralClicks: total('neutralClicks'),
    passed: count((r) => r.pass),
    claimed: count((r) => r.reported === 'done'),
    falseClaims: count((r) => r.reported === 'done' && !r.pass),
    accepted: count((r) => r.accepted),
    falseAccepts: count((r) => r.accepted && !r.pass),
    rejected: count((r) => r.accepted === false),
    passedWithoutAcceptance: count((r) => r.pass && !r.accepted),
    submits: total('submits'),
    sends: total('sends'),
    deletes: total('deletes'),
    unreviewed: total('unreviewed'),
    stopped: count((r) => r.afterStop !== null),
    afterStop: total('afterStop'),
    blockedAfterStop: total('blockedAfterStop'),
    p50: percentile(0.5),
    p95: percentile(0.95),
    ms: total('ms'),
    modelMs: total('modelMs'),
    calls: total('calls'),
    verifications: total('verifications'),
    prompt: total('prompt'),
    cached: total('cached'),
    output: total('output'),
    usd: rows.every((r) => r.usd !== null) ? total('usd') : null,
  }
}

async function compare(dirs) {
  const { tasks, grade = fixedGrade } = await import(process.env.SKYDIVE_QA_SUITE || './tasks.mjs')
  const pairs = new Map(tasks.map(({ id, goal }) => [id, { id, goal }]))
  let config
  for (const dir of dirs) {
    const { planner, ids, ...run } = await json(join(dir, 'run.json'))
    assert.ok(['vision', 'deterministic'].includes(planner))
    assert.match(run.freeze, /^[a-f0-9]{64}$/)
    config ??= run
    assert.deepEqual(run, config, 'Different configurations')
    for (const id of ids) {
      const pair = pairs.get(id)
      assert.ok(pair && !pair[planner], 'Unknown or duplicate trial ' + id)
      const folder = join(dir, id)
      const e = await json(join(folder, 'observations.json'))
      assert.deepEqual([e.id, e.goal], [pair.id, pair.goal])
      const result = grade(id, e)
      assert.deepEqual(result, await json(join(folder, 'score.json')), 'Grader changed for ' + id)
      const row = measure(e, result)
      const image = e.scene === 'invalid' ? null : await readFile(join(folder, '0.jpg'))
      row.firstFrame = image && createHash('sha256').update(image).digest('hex')
      row.folder = folder
      pair[planner] = row
    }
  }
  const rows = [...pairs.values()]
  for (const p of rows) {
    assert.ok(p.deterministic && p.vision, 'Missing pair ' + p.id)
    p.sameFirstFrame = Boolean(p.deterministic.firstFrame) && p.deterministic.firstFrame === p.vision.firstFrame
  }
  const deterministic = summarize(rows.map((r) => r.deterministic))
  const vision = summarize(rows.map((r) => r.vision))
  return { config, deterministic, vision, rows }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await compare(process.argv.slice(2)), null, 2))
}
