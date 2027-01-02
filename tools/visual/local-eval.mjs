// The local benchmark controller owns fixture setup, the clock and grading.
// The visual agent receives only the goal, the restricted page and model transport.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { gameControls, viewport } from './launcher.mjs'
import { runVisualTask } from './runner.mjs'

function loopbackOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.href !== url.origin + '/')
    throw Error('Use an HTTP preview controller on loopback')
  return url.origin
}

async function controllerRequest(origin, path, options) {
  const response = await fetch(origin + path, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) throw Error('Preview controller HTTP ' + response.status)
  return response.json()
}

async function prepareEpisode(context, origin, id, seed) {
  const reset = await controllerRequest(origin, '/api/reset/' + id, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seed }),
  })
  if (!reset.episode || reset.seed !== seed || !Number.isInteger(reset.generation))
    throw Error('Invalid preview reset')

  const query = '?episode=' + encodeURIComponent(reset.episode)
  const address = origin + '/' + id + query
  const api = '/api/' + id
  await context.routeWebSocket('**/*', (socket) => socket.close())
  await context.route('**/*', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const permitted = url.origin === origin && (req.isNavigationRequest() ? req.url() === address :
      (req.method() === 'GET' && (url.pathname.startsWith('/assets/' + id + '/') ||
        url.pathname === '/static/realtime-runtime.js' || url.pathname === api + '/state')) ||
      (req.method() === 'POST' && (url.pathname === api + '/action' || url.pathname === '/api/start/' + id)))
    try {
      if (!permitted) return await route.abort()
      const response = await route.fetch({ maxRedirects: 0 })
      if (response.status() >= 300 && response.status() < 400) return await route.abort()
      await route.fulfill({ response })
    } catch {
      // A pending fixture request can be disposed as the episode closes.
      await route.abort().catch(() => {})
    }
  })
  const page = await context.newPage()
  const opened = await page.goto(address, { waitUntil: 'load', timeout: 15000 })
  if (!opened?.ok()) throw Error('Preview page failed to load')
  return {
    page,
    async score() {
      if (!page.isClosed()) throw Error('Close the agent page before grading')
      const grade = await controllerRequest(origin, '/api/evaluation/' + id + query + '&generation=' + reset.generation)
      if (grade.seed !== seed || typeof grade.resolved !== 'boolean') throw Error('Invalid independent grade')
      return grade
    },
  }
}

const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
const appendJson = (file, value) => appendFileSync(file, JSON.stringify(value) + '\n', { mode: 0o600 })

export async function evaluateLocal({
  preview, taskRoot, ids, output, config, slot, createTransport,
  seed = 42, timeoutMs = 180_000, concurrency = 2, requestLimit,
}) {
  const origin = loopbackOrigin(preview)
  if (!ids.length || new Set(ids).size !== ids.length || ids.some((id) => !/^[a-z0-9_-]+$/.test(id)))
    throw Error('Expected unique preview task IDs')
  if (!Number.isInteger(requestLimit) || requestLimit < 1) throw Error('Set a per-task request limit')
  if (!Number.isInteger(concurrency) || concurrency < 1) throw Error('Expected positive concurrency')
  const jobs = ids.map((id) => ({ id, goal: readFileSync(join(taskRoot, id, 'instruction.md'), 'utf8') }))
  mkdirSync(output, { mode: 0o700 })
  const requestLog = join(output, 'requests.jsonl')
  const results = []
  const browser = await chromium.launch({ headless: true, channel: 'chrome' })
  writeJson(join(output, 'configuration.json'), { ids, seed, viewport, timeoutMs, concurrency, requestLimit, browser: browser.version() })

  async function run({ id, goal }) {
    const folder = join(output, id)
    mkdirSync(folder, { mode: 0o700 })
    const logFile = join(folder, 'events.jsonl')
    const context = await browser.newContext({ viewport, acceptDownloads: false, serviceWorkers: 'block' })
    let requests = 0, capped = false, providerError, status
    let axClicks = 0, axWaitWakes = 0
    const result = { id, task: id.replace(/^rt_/, '').replace(/_a$/, ''), timeoutMs, requestLimit }
    try {
      const episode = await prepareEpisode(context, origin, id, seed)
      const send = createTransport()
      const deadline = performance.now() + timeoutMs
      const signal = AbortSignal.timeout(timeoutMs)
      const agent = await runVisualTask({
        page: episode.page, goal, config, slot, signal, controls: gameControls(goal),
        async send(url, init) {
          init.signal?.throwIfAborted()
          if (requests >= requestLimit) {
            capped = true
            throw Error('Per-task request limit reached')
          }
          appendJson(requestLog, { id, request: ++requests, at: Date.now() })
          try {
            const response = await send(url, init)
            status = response.status
            providerError = response.ok ? undefined : 'HTTP ' + status
            appendJson(logFile, { kind: 'provider', request: requests, status })
            return response
          } catch (error) {
            if (!signal.aborted) providerError = error.name
            appendJson(logFile, { kind: 'provider', request: requests, error: error.name })
            throw error
          }
        },
        log(kind, details, png) {
          appendJson(logFile, { kind, ...details })
          if (png) {
            if (details.id === 1) writeFileSync(join(folder, 'initial.png'), png, { mode: 0o600 })
            writeFileSync(join(folder, 'latest.png'), png, { mode: 0o600 })
          }
          if (kind === 'watch' && details.reason === 'ax_delta') axWaitWakes++
          if (kind === 'input' && Object.getOwnPropertySymbols(details.action).length) axClicks++
        },
      })
      const stop = capped ? 'request_limit' : status === 401 || status === 403 ? 'auth_error' :
        providerError ? 'provider_error' : signal.aborted ? 'time_limit' : agent.phase
      Object.assign(result, {
        stop, reason: agent.reason, plans: agent.plans, inputs: agent.inputs,
        elapsedMs: agent.elapsedMs, axClicks, axWaitWakes, ...(providerError && { providerError }),
      })
      await delay(Math.max(0, deadline - performance.now()))
      await context.close()
      const grade = await episode.score()
      writeJson(join(folder, 'independent-grade.json'), grade)
      result.valid = !['request_limit', 'auth_error', 'provider_error'].includes(stop)
      result.resolved = grade.resolved
      result.gradeReason = grade.terminal_reason ?? grade.reason
    } catch (error) {
      Object.assign(result, { valid: false, stop: 'setup_or_grading_error', error: error.message })
    } finally {
      await context.close()
    }
    result.requests = requests
    writeJson(join(folder, 'result.json'), result)
    return result
  }

  try {
    const workers = Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (jobs.length) {
        const result = await run(jobs.shift())
        results.push(result)
        console.log(JSON.stringify(result))
      }
    })
    await Promise.all(workers)
  } finally {
    await browser.close()
  }
  const ordered = ids.map((id) => results.find((result) => result.id === id))
  writeJson(join(output, 'results.json'), ordered)
  return ordered
}
