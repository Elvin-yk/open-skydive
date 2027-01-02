import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { terraConfig, terraTransport } from './responses.mjs'
import { runVisualTask } from './runner.mjs'

export const viewport = { width: 1440, height: 900 }

export function gameControls(goal) {
  const keys = goal.match(/^Keys: (.+)$/m)?.[1]
  if (!keys) return
  return new Set(keys.split(', ').map((key) => key.replace(/^(Left|Right|Up|Down) arrow$/, 'Arrow$1')))
}

export function launcherConfig(profile) {
  const command = [process.execPath, fileURLToPath(import.meta.url), 'agent', profile, '{prompt_file}']
  return `command = ${JSON.stringify(command)}
trajectory = true

[usage_proxy]
SKYDIVE_OPENAI_PROXY = "https://api.openai.com/v1"
`
}

// Each official launcher process attaches to this isolated Chrome instance.
export async function openArena(task, { headless = false, args = [] } = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'valen-arena-'))
  const file = join(profile, 'agent.toml')
  const cleanup = () => rmSync(profile, { recursive: true, force: true, maxRetries: 3 })
  let context
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless,
      args: ['--remote-debugging-port=0', '--window-size=1460,1020', ...args],
      viewport,
      acceptDownloads: false,
    })
    const page = context.pages()[0]
    const url = new URL('https://realtimeagents.org/test/web/')
    if (task) url.searchParams.set('task', task)
    await page.goto(url.href, { waitUntil: 'domcontentloaded' })
    writeFileSync(file, launcherConfig(profile), { mode: 0o600 })
    context.once('close', cleanup)
    return { page, file, context }
  } catch (error) {
    await context?.close()
    cleanup()
    throw error
  }
}

async function agent(profile, promptFile) {
  const send = terraTransport(process.env.SKYDIVE_OPENAI_PROXY, process.env.OPENAI_API_KEY)
  const goal = readFileSync(promptFile, 'utf8')
  const [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)
  const stop = new AbortController()
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => stop.abort())
  const browser = await chromium.connectOverCDP('ws://127.0.0.1:' + port + path)
  try {
    const pages = browser.contexts().flatMap((context) => context.pages())
    if (pages.length !== 1) throw Error('Keep just the arena tab open')
    const page = pages[0]
    await page.setViewportSize(viewport)
    const result = await runVisualTask({
      page,
      goal,
      config: terraConfig,
      slot: 'chat',
      signal: stop.signal,
      arena: true,
      controls: gameControls(goal),
      send,
      log(event, details) {
        if (event === 'input') console.log('Input', details.id, details.action.name)
        if (event === 'watch') console.log('Wait', details.reason, details.elapsedMs)
      },
    })
    console.log(result.phase, result.inputs, 'inputs', result.plans, 'plans')
    if (result.phase === 'error') throw Error(result.reason)
  } finally {
    await browser.close()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [action, arg, file] = process.argv.slice(2)
  if (action === 'agent') await agent(arg, file)
  else if (action === 'open') {
    const arena = await openArena(arg)
    console.log('The launcher uploads model requests, responses and screenshots to Realtime-Bench after each task.')
    console.log(
      'Keep this Chrome window open. In the official launcher command use --agent',
      JSON.stringify(arena.file),
    )
    await once(arena.context, 'close')
  } else throw Error('Usage: node tools/visual/launcher.mjs open [task-id]')
}
