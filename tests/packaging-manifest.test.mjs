import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, normalize } from 'node:path'
import { build } from 'esbuild'
import { manifest, root, stageApp } from '../tools/stage-app.mjs'
import { DEMO_ALLOWLIST, start as startDemo } from '../tools/demo.mjs'
import { createDmg, macosInfoPlistStrings } from '../tools/build-installers.mjs'

function walkFiles(dir) {
  const out = []
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.endsWith('.pyc')) continue
    const rel = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(rel))
    else out.push(normalize(rel))
  }
  return out.sort()
}

test('stageApp includes every runtime file across desktop, src, ui, and fixtures with zero omissions', () => {
  const target = process.platform + '-' + process.arch
  const staged = new Set(stageApp(target).map((p) => normalize(p)))

  const requiredDirs = ['desktop', 'src', 'ui']
  for (const dir of requiredDirs) {
    for (const rel of walkFiles(dir)) {
      assert.ok(staged.has(rel), `Missing runtime file from stageApp manifest: ${rel}`)
    }
  }

  for (const fixture of ['schedule.html', 'studio.html', 'studio.js', 'quotes.html', 'decision.html', 'decision.js']) {
    const rel = normalize(join('tools/fixtures', fixture))
    assert.ok(staged.has(rel), `Missing runtime fixture from stageApp manifest: ${rel}`)
  }

  for (const excluded of ['tests/stage-app.test.mjs', '.env', '.env.example', 'skills/open-skydive/SKILL.md']) {
    assert.equal(staged.has(normalize(excluded)), false, `Unexpected non-runtime file in stageApp: ${excluded}`)
  }
})

test('package.json matches the lockfile', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))

  assert.equal(lock.packages[''].version, pkg.version)
  assert.deepEqual(lock.packages[''].dependencies, pkg.dependencies)
})

test('staged app runs core Session cleanly in an isolated environment', () => {
  const target = process.platform + '-' + process.arch
  const temp = mkdtempSync(join(tmpdir(), 'skydive-staged-core-'))
  try {
    const stagedApp = join(temp, 'app')
    const isolatedHome = join(temp, 'empty-home')
    stageApp(target, stagedApp)

    assert.ok(existsSync(join(stagedApp, 'tools/fixtures/quotes.html')))

    const script = `
      import { Session } from './src/session.mjs'
      const session = new Session({
        observe: async () => ({ width: 800, height: 600 }),
        act: async () => ({ ok: true }),
      })
      if (typeof session.stop !== 'function') throw Error('Expected core Session')
      console.log('STAGED_CORE_OK')
    `

    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: stagedApp,
      encoding: 'utf8',
      env: {
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        PATH: '',
      },
    })
    assert.match(stdout, /STAGED_CORE_OK/)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})

test('macOS Info.plist helper declares only microphone and screen capture usage descriptions', () => {
  const plist = macosInfoPlistStrings(manifest.version)
  for (const key of ['NSMicrophoneUsageDescription', 'NSScreenCaptureUsageDescription']) {
    assert.equal(typeof plist[key], 'string', `Missing Info.plist key: ${key}`)
    assert.ok(plist[key].trim().length >= 16, `Info.plist description too short for ${key}`)
  }
  for (const removed of [
    'NSCalendarsUsageDescription',
    'NSCalendarsFullAccessUsageDescription',
    'NSRemindersUsageDescription',
    'NSRemindersFullAccessUsageDescription',
  ]) {
    assert.equal(plist[removed], undefined, `Unexpected legacy Info.plist key: ${removed}`)
  }
})

test('tools/demo.mjs allowlist serves browser-safe src/ui files and blocks desktop/tools/dotfiles', async () => {
  const server = startDemo(0)
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const allowedSamples = [
      ['/src/yield-policy.mjs', 'text/javascript'],
      ['/src/follow-up.mjs', 'text/javascript'],
      ['/src/task-progress.mjs', 'text/javascript'],
      ['/src/workflows.mjs', 'text/javascript'],
      ['/ui/app.mjs', 'text/javascript'],
      ['/ui/launch.mjs', 'text/javascript'],
      ['/ui/style.css', 'text/css'],
      ['/ui/progress-bubble.mjs', 'text/javascript'],
    ]

    for (const [pathname, expectedType] of allowedSamples) {
      assert.ok(DEMO_ALLOWLIST.test(pathname), `Expected DEMO_ALLOWLIST to match ${pathname}`)
      const res = await fetch(base + pathname)
      assert.equal(res.status, 200, `Expected 200 for ${pathname}`)
      assert.ok(res.headers.get('content-type')?.startsWith(expectedType), `Wrong content-type for ${pathname}`)
    }

    for (const blocked of ['/desktop/main.mjs', '/tools/stage-app.mjs', '/package.json', '/.env', '/ui/../package.json']) {
      const res = await fetch(base + blocked)
      assert.equal(res.status, 404, `Expected 404 for blocked path ${blocked}`)
    }
  } finally {
    server.closeAllConnections?.()
    server.close()
  }
})

test('all UI and src browser modules bundle cleanly for browser targets without Node imports', async () => {
  const entryPoints = [
    'ui/app.mjs',
    'ui/launch.mjs',
    'ui/select.mjs',
    'ui/overlay.mjs',
    'ui/progress-bubble.mjs',
    'src/follow-up.mjs',
    'src/shortcuts.mjs',
    'src/task-progress.mjs',
    'src/workflows.mjs',
    'src/yield-policy.mjs',
  ]

  const result = await build({
    absWorkingDir: root,
    entryPoints,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    outdir: 'out/check-browser-components',
    define: { 'window.sky': 'undefined' },
  })
  assert.equal(result.errors.length, 0)
  assert.equal(result.outputFiles.length, entryPoints.length)
})

test('DMG creation is retried only while hdiutil is busy', async () => {
  const run = async (failures, reason = 'hdiutil: create failed - Resource busy') => {
    const calls = []
    const exec = (binary, args) => {
      calls.push([binary, ...args])
      if (calls.length <= failures) throw Error('Command failed: hdiutil create\n' + reason)
    }
    const error = await createDmg(exec, '/payload', '/out/app.dmg', 0).then(() => null, (e) => e)
    return { calls, error }
  }

  const clean = await run(0)
  assert.equal(clean.error, null)
  assert.equal(clean.calls.length, 1)

  const busy = await run(2)
  assert.equal(busy.error, null)
  assert.equal(busy.calls.length, 3)
  assert.ok(busy.calls.every((call) => call[0] === 'hdiutil' && call.includes('-ov') && call.at(-1) === '/out/app.dmg'))

  const full = await run(Infinity, 'hdiutil: create failed - No space left on device')
  assert.match(full.error.message, /No space left/)
  assert.equal(full.calls.length, 1)

  const stuck = await run(Infinity)
  assert.match(stuck.error.message, /Resource busy/)
  assert.equal(stuck.calls.length, 3)
})
