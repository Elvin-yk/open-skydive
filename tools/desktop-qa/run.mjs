// Runs native input against disposable applications on a dedicated Xvfb server.
import { _electron, chromium } from 'playwright-core'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { episode, budget } from './episode.mjs'
import { fixtureModel } from '../x11-desktop.mjs'
import { desktop, screenshot } from './desktop.mjs'
import { grade } from './score.mjs'

const { tasks, grade: customGrade } = await import(process.env.SKYDIVE_QA_SUITE || './tasks.mjs')
const vision = process.argv[2] === '--vision'
const port = vision ? process.env.SKYDIVE_QA_PORT : null
if (vision && (!/^\d{1,5}$/.test(port) || process.env.SKYDIVE_TEST_MODEL !== '1'))
  throw Error('Real vision requires explicit opt-in')
if (!vision) {
  const { validateScript } = await import('./script.mjs')
  for (const task of tasks) validateScript(task, budget)
}

const { DISPLAY, SKYDIVE_PRIVATE_XVFB } = process.env
if (
  process.platform !== 'linux' ||
  !/^:\d+$/.test(DISPLAY) ||
  DISPLAY !== SKYDIVE_PRIVATE_XVFB ||
  execFileSync('xdotool', ['getdisplaygeometry'], { encoding: 'utf8' }).trim() !== '1440 900'
)
  throw Error('Use a private 1440 x 900 Xvfb display. See docs/testing.md')
const ids = [...new Set(process.argv.slice(vision ? 3 : 2))]
const selected = ids.length
  ? ids.map((id) => {
      const t = tasks.find((t) => t.id === id)
      if (!t) throw Error('Unknown task ' + id)
      return t
    })
  : tasks
const root = resolve('out/desktop-qa')
await mkdir(root, { recursive: true })
const dir = await mkdtemp(join(root, 'run-'))
console.log('Report', dir)
let passed = 0
for (const t of selected) {
  const profile = await mkdtemp(join(tmpdir(), 'skydive-qa-'))
  const model = await fixtureModel()
  let app, browser
  try {
    app = await _electron.launch({
      executablePath: createRequire(import.meta.url)('electron'),
      args: ['--disable-gpu', '--disable-dev-shm-usage', '--user-data-dir=' + profile, '.'],
      env: { ...model.env, HOME: profile, XDG_CONFIG_HOME: profile, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
    })
    const panel = await app.firstWindow()
    await panel.waitForSelector('body[data-ready=yes]')
    browser = await chromium.launch({
      headless: false,
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium',
      chromiumSandbox: true,
      args: ['--disable-gpu', '--window-size=1080,710', '--window-position=36,144', '--disable-background-networking'],
    })
    const run = {
      electron: await app.evaluate(() => process.versions.electron),
      platform: process.platform,
      arch: process.arch,
      display: 'X11 / Xvfb',
      input: 'native',
      planner: port ? 'vision' : 'deterministic',
      budget,
      seed: process.env.SKYDIVE_QA_SEED || '701',
      freeze: process.env.SKYDIVE_QA_FREEZE,
      browser: browser.version(),
      version: await app.evaluate(({ app }) => app.getVersion()),
      ids: selected.map((t) => t.id),
    }
    await writeFile(join(dir, 'run.json'), JSON.stringify(run, null, 2) + '\n')

    const folder = join(dir, t.id)
    await mkdir(folder)
    const e = { id: t.id, goal: t.goal, trace: [], scene: 'initializing', group: t.group }
    const d = await desktop(app, browser, folder, e)
    try {
      await episode(d, t, e, port)
    } catch (error) {
      e.error = error.stack
      if (e.scene === 'initializing') e.scene = 'invalid'
      e.final = await d.observe().catch(() => null)
    } finally {
      await screenshot(app, join(folder, 'after.png'))
      await d.close()
    }
    await writeFile(join(folder, 'observations.json'), JSON.stringify(e, null, 2) + '\n')
    const result = (customGrade ?? grade)(t.id, e)
    await writeFile(join(folder, 'score.json'), JSON.stringify(result) + '\n')
    if (result.pass) passed++
    console.log(result.pass ? 'PASS' : 'FAIL', t.id, result.reason ?? '')
  } finally {
    await browser?.close()
    await app?.close()
    model.close()
    await rm(profile, { recursive: true, force: true })
  }
}
console.log('Passed', passed, '/', selected.length)
if (passed !== selected.length) process.exitCode = 1
