import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { createUpdatePrompt, pickOfflineUpdate } from '../desktop/update-prompt.mjs'
import { createUpdater, detectInstallTarget } from '../desktop/updater.mjs'
import { buildReleaseManifest, releaseAssetNames } from '../tools/release-manifest.mjs'

function fixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'skydive-offer-'))
  const targetPath = join(root, 'Open Skydive.app')
  const body = Buffer.from('desktop update fixture')
  const key = overrides.installTarget?.assetKey || 'darwin-arm64-dmg'
  const name = {
    'darwin-arm64-dmg': 'Open-Skydive-0.7.0-mac-arm64.dmg',
    'win32-x64-installer': 'Open-Skydive-0.7.0-windows-x64.exe',
    'linux-x64-tar': 'open-skydive-linux-x64.tar.gz',
    'linux-x64-deb': 'open-skydive_0.7.0_amd64.deb',
  }[key]
  const asset = {
    name,
    url: 'https://github.com/Valen-Team/open-skydive/releases/download/v0.7.0/' + name,
    sha256: createHash('sha256').update(body).digest('hex'),
  }
  const manifest = { version: '0.7.0', assets: { [key]: asset } }
  const calls = []
  const options = {
    currentVersion: '0.6.5', directory: join(root, 'profile'), env: {},
    isPackaged: true, platform: 'darwin', arch: 'arm64',
    installTarget: { assetKey: 'darwin-arm64-dmg', canInstallInPlace: true, targetPath, installRoot: root },
    async fetchImpl(url) {
      calls.push(url.endsWith('/latest.json') ? 'manifest' : 'download')
      return url.endsWith('/latest.json') ? Response.json(manifest) : new Response(body)
    },
    execFileSyncImpl(cmd, args) {
      calls.push(cmd)
      if (cmd === 'hdiutil' && args[0] === 'attach')
        mkdirSync(join(args[args.indexOf('-mountpoint') + 1], 'Open Skydive.app'))
      if (cmd === 'codesign') assert.match(args.join(' '), /org\.valenteam\.open-skydive.*763Q4QSXXM/)
      if (cmd === 'plutil') return '0.7.0\n'
    },
    spawnImpl() {
      calls.push('swap')
      return { unref() {} }
    },
    quit() { calls.push('quit') },
    ...overrides,
  }
  const updater = createUpdater(options)
  t.after(() => {
    updater.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  return { updater, calls, options, manifest, asset }
}

test('offline picker binds the selected package to the release manifest without fetching or installing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-offline-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const version = '0.7.0'
  const names = releaseAssetNames(version)
  for (const [key, name] of Object.entries(names)) writeFileSync(join(dir, name), key)
  const manifest = await buildReleaseManifest({ dir, version })
  for (const [platform, arch, extension, execPath] of [
    ['darwin', 'arm64', 'dmg', '/Applications/Open Skydive.app/Contents/MacOS/Electron'],
    ['win32', 'x64', 'exe', 'C:\\Apps\\Open Skydive.exe'],
    ['linux', 'x64', 'gz', '/home/user/open-skydive/open-skydive'],
  ]) {
    const installTarget = detectInstallTarget({ platform, arch, execPath, isPackaged: true, access() {} })
    const { updater, options, calls } = fixture(t, { platform, arch, installTarget })
    const name = names[installTarget.assetKey]
    const filePath = join(dir, name)
    const pick = show => pickOfflineUpdate({ updater, language: 'en', platform, show })
    assert.equal((await pick(() => ({ canceled: true }))).phase, 'idle')
    await assert.rejects(pick(() => ({ filePaths: [join(dir, names['linux-x64-deb'])] })), /平台/)
    const ready = await pick(dialog => {
      assert.match(dialog.message, /latest\.json/)
      assert.deepEqual(dialog.filters[0].extensions, [extension])
      return { filePaths: [filePath] }
    })
    assert.equal(ready.phase, 'ready')
    assert.equal(ready.latestVersion, version)
    assert.equal(readFileSync(join(options.directory, 'updates', name), 'utf8'), installTarget.assetKey)
    assert.deepEqual(calls, [])
  }

  const { updater } = fixture(t)
  const filePath = join(dir, names['darwin-arm64-dmg'])
  const metadata = join(dir, 'latest.json')
  const expectedSha256 = manifest.assets['darwin-arm64-dmg'].sha256
  const attempt = () => updater.importOfflineUpdate({ filePath, version, expectedSha256 })
  const interrupted = attempt()
  rmSync(filePath)
  await assert.rejects(interrupted, { code: 'ENOENT' })
  writeFileSync(filePath, 'darwin-arm64-dmg')
  rmSync(metadata)
  await assert.rejects(attempt(), /latest\.json/)
  writeFileSync(metadata, '{')
  await assert.rejects(attempt(), /latest\.json/)
  writeFileSync(metadata, JSON.stringify({ ...manifest, tag: 'v0.8.0' }))
  await assert.rejects(attempt(), /版本号/)
  writeFileSync(metadata, JSON.stringify({ ...manifest, assets: {} }))
  await assert.rejects(attempt(), /平台/)
  manifest.assets['darwin-arm64-dmg'].sha256 = 'invalid'
  writeFileSync(metadata, JSON.stringify(manifest))
  await assert.rejects(attempt(), /SHA-256/)
  assert.equal(updater.status().phase, 'idle')
})

test('the default packaged Mac schedule checks metadata only, then one acceptance downloads and restarts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let idle = false
  const { updater, calls } = fixture(t, { canRestart: () => idle })
  assert.equal(updater.status().autoCheck, true)
  updater.startSchedule()
  t.mock.timers.tick(14999)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(calls, ['manifest'])
  assert.equal(updater.status().automaticOffer, true)
  assert.equal(updater.status().canDownload, true)
  assert.deepEqual(await updater.apply(), { action: 'deferred' })
  assert.deepEqual(calls, ['manifest', 'manifest', 'download'])
  assert.equal(updater.status().phase, 'ready')
  t.mock.timers.tick(86400000)
  assert.equal(updater.status().phase, 'ready')
  idle = true
  assert.deepEqual(await updater.apply(), { action: 'restarting' })
  assert.deepEqual(calls.slice(3), ['hdiutil', 'ditto', 'hdiutil', 'codesign', 'plutil', 'swap', 'quit'])
})

test('an idle Mac installs the offered build with one apply call', async t => {
  const { updater, calls } = fixture(t)
  await updater.check({ notifyOnly: true })
  assert.equal((await updater.apply()).action, 'restarting')
  assert.equal(calls.filter(x => x === 'download').length, 1)
  assert.equal(calls.at(-1), 'quit')
})

test('preserve explicit opt-out, leave dev and custom feeds opt-in, suppress sandbox traffic', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { updater, options, calls } = fixture(t)
  updater.setAutoCheck(false)
  const restored = createUpdater(options)
  assert.equal(restored.status().autoCheck, false)
  restored.startSchedule()
  const sandbox = fixture(t, { env: { SKYDIVE_TEST_SANDBOX: '1' } })
  sandbox.updater.startSchedule()
  t.mock.timers.tick(86400000)
  assert.deepEqual(calls, [])
  assert.deepEqual(sandbox.calls, [])
  restored.dispose()
  assert.equal(fixture(t, { isPackaged: false }).updater.status().autoCheck, false)
  assert.equal(fixture(t, { env: { SKYDIVE_UPDATE_URL: 'https://example.org/feed' } }).updater.status().autoCheck, false)
})

test('failed auto-check preference save keeps opt-out effective and reports it until retry succeeds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { updater, options, calls } = fixture(t)
  const prefsFile = join(options.directory, 'updater.json')
  // A directory at the preference destination makes atomic replacement fail,
  // regardless of the test runner's privileges or platform.
  mkdirSync(prefsFile, { recursive: true })
  updater.startSchedule()
  const failed = updater.setAutoCheck(false)
  assert.equal(failed.autoCheck, false)
  assert.equal(failed.autoCheckSaveFailed, true)
  assert.equal(updater.status().autoCheckSaveFailed, true)
  assert.deepEqual(readdirSync(options.directory), ['updater.json'])
  t.mock.timers.tick(86400000)
  await flush()
  assert.deepEqual(calls, [])
  const notSaved = createUpdater(options)
  t.after(() => notSaved.dispose())
  assert.equal(notSaved.status().autoCheck, true)
  notSaved.dispose()

  rmSync(prefsFile, { recursive: true })
  const saved = updater.setAutoCheck(false)
  assert.equal(saved.autoCheck, false)
  assert.equal(saved.autoCheckSaveFailed, false)
  const restored = createUpdater(options)
  t.after(() => restored.dispose())
  assert.equal(restored.status().autoCheck, false)
  assert.equal(restored.status().autoCheckSaveFailed, false)
  restored.startSchedule()
  t.mock.timers.tick(86400000)
  await flush()
  assert.deepEqual(calls, [])
})

test('failed Mac relaunch restores the original and cleans up the staged app', { skip: process.platform === 'win32' }, async t => {
  let helper
  const { updater, options } = fixture(t, {
    spawnImpl(cmd, args) {
      helper = args
      return { unref() {} }
    },
  })
  const { installRoot, targetPath } = options.installTarget
  mkdirSync(targetPath)
  writeFileSync(join(targetPath, 'original'), 'old')
  writeFileSync(join(installRoot, 'open'), '#!/bin/sh\n[ -f "$1/original" ] && touch "$1/reopened"\n', { mode: 0o700 })
  await updater.check({ notifyOnly: true })
  await updater.apply()
  mkdirSync(helper[3])
  helper[1] = '999999999'
  const result = spawnSync('/bin/sh', helper, { env: { PATH: installRoot + ':/bin:/usr/bin' } })
  assert.equal(result.status, 1)
  assert.ok(existsSync(join(targetPath, 'reopened')))
  assert.ok(!existsSync(helper[3]))
  assert.ok(!existsSync(helper[0]))
})

test('a changed manifest cannot substitute a different update after consent', async t => {
  for (const field of ['version', 'sha256', 'name']) {
    const { updater, manifest, asset, calls } = fixture(t)
    await updater.check({ notifyOnly: true })
    if (field === 'version') manifest.version = '0.7.1'
    else asset[field] = field === 'name' ? 'other.dmg' : 'a'.repeat(64)
    await assert.rejects(updater.apply())
    assert.deepEqual(calls, ['manifest', 'manifest'])
  }
})

test('read-only and missing-asset offers only open a trusted release page', async t => {
  for (const missing of [true, false]) {
    const { updater, calls, manifest } = fixture(t, missing ? {} : {
      installTarget: { assetKey: 'darwin-arm64-dmg', canInstallInPlace: false },
    })
    if (missing) manifest.assets = {}
    const state = await updater.check({ notifyOnly: true })
    assert.equal(state.canDownload, false)
    assert.deepEqual(await updater.apply(), {
      action: 'openExternal', url: 'https://github.com/Valen-Team/Valen-Skydive/releases/tag/v0.7.0',
    })
    assert.deepEqual(calls, ['manifest'])
  }
})

test('prompt waits for an idle foreground window, deduplicates Later and ignores stale consent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let idle = false
  const state = { automaticOffer: true, offerId: 'initial', canDownload: true, latestVersion: '0.7.0' }
  const dialogs = []
  let applied = 0
  const prompt = createUpdatePrompt({
    status: () => ({ ...state }), available: () => idle, language: () => 'zh',
    async show(options) {
      dialogs.push(options)
      if (dialogs.length === 2) state.offerId = 'same-version-new-manifest'
      if (dialogs.length === 3) state.automaticOffer = false
      return { response: dialogs.length === 1 ? 1 : 0 }
    },
    dismiss(skip) { assert.equal(skip, false) },
    async apply() { applied++ },
  })
  async function tick() {
    prompt.schedule()
    t.mock.timers.tick(5000)
    await flush()
  }
  await tick()
  assert.equal(dialogs.length, 0)
  idle = true
  await tick()
  await tick()
  assert.equal(dialogs.length, 1)
  assert.deepEqual(dialogs[0].buttons, ['更新并重启', '稍后', '不再提醒此版本'])
  assert.equal(dialogs[0].cancelId, 1)
  state.latestVersion = '0.7.1'
  state.offerId = 'new-version'
  await tick()
  assert.equal(applied, 0)
  await tick()
  assert.equal(applied, 0)
  state.automaticOffer = true
  await tick()
  assert.equal(applied, 1)
  prompt.dispose()
  state.latestVersion = '0.7.2'
  await tick()
  assert.equal(dialogs.length, 4)
})

const debPath = '/opt/open-skydive/open-skydive'
function debTarget(overrides = {}) {
  return detectInstallTarget({
    platform: 'linux', arch: 'x64', isPackaged: true, execPath: debPath,
    access: () => {}, stat: () => ({ uid: 0, mode: 0o100755 }), ...overrides,
  })
}

for (const [platform, assetKey] of [['win32', 'win32-x64-installer'], ['linux', 'linux-x64-tar'], ['linux', 'linux-x64-deb']]) {
  test(assetKey + ' checks daily without downloading, respects opt-out and defers a busy restart', async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
    const installTarget = assetKey === 'linux-x64-deb' ? debTarget() : { assetKey, canInstallInPlace: true }
    const { updater, calls, options } = fixture(t, {
      platform, arch: 'x64', installTarget, canRestart: () => false,
    })
    assert.equal(updater.status().autoCheck, true)
    updater.startSchedule()
    t.mock.timers.tick(15000)
    await flush()
    assert.equal(updater.status().automaticOffer, true)
    assert.equal(updater.status().canDownload, true)
    t.mock.timers.tick(86400000)
    await flush()
    assert.deepEqual(calls, ['manifest', 'manifest'])
    assert.deepEqual(await updater.apply(), { action: 'deferred' })
    assert.deepEqual(calls, ['manifest', 'manifest', 'manifest', 'download'])
    t.mock.timers.tick(86400000)
    assert.equal(updater.status().phase, 'ready')
    updater.setAutoCheck(false)
    const restored = createUpdater(options)
    assert.equal(restored.status().autoCheck, false)
    restored.dispose()
  })
}

test('DEB requires the packaged helper and official feed, never substitutes an archive or offline package', async t => {
  assert.equal(debTarget().assetKey, 'linux-x64-deb')
  assert.equal(debTarget({ stat: () => ({ uid: 1000, mode: 0o755 }) }).canInstallInPlace, false)
  assert.equal(debTarget({ access() { throw Error('missing pkexec') } }).canInstallInPlace, false)
  for (const custom of [true, false]) {
    const { updater, manifest, calls } = fixture(t, {
      platform: 'linux', arch: 'x64', installTarget: debTarget(),
      env: custom ? { SKYDIVE_UPDATE_URL: 'https://mirror.example.org/releases' } : {},
    })
    if (custom) {
      assert.equal(updater.status().autoCheck, false)
      assert.equal(updater.status().canImportOffline, false)
      await pickOfflineUpdate({ updater, show: () => assert.fail('must not open a package picker on system DEB') })
      await assert.rejects(updater.importOfflineUpdate({}), /离线更新/)
      manifest.assets['linux-x64-deb'].url = 'https://mirror.example.org/releases/package.deb'
    } else {
      manifest.assets['linux-x64-deb'].name = 'other.deb'
    }
    assert.equal((await updater.check({ notifyOnly: true })).canDownload, false)
    assert.equal((await updater.apply()).action, 'openExternal')
    assert.deepEqual(calls, ['manifest'])
  }
})

test('DEB approval uses the opened file, permits cancellation and restarts once as the desktop user when idle', async t => {
  let idle = true
  const attempts = []
  const { updater, calls, asset, options } = fixture(t, {
    platform: 'linux', arch: 'x64', installTarget: debTarget(), canRestart: () => idle,
    spawnImpl(cmd, args, { stdio }) {
      attempts.push([cmd, args, readFileSync(stdio[0], 'utf8')])
      const child = new EventEmitter()
      if (attempts.length === 2) idle = false
      queueMicrotask(() => child.emit('exit', attempts.length === 1 ? 126 : 0))
      return child
    },
    relaunch: path => calls.push(path),
  })
  const status = await updater.check({ notifyOnly: true })
  assert.equal(status.requiresAuthorization, true)
  assert.deepEqual(calls, ['manifest'])
  assert.equal((await updater.apply()).action, 'cancelled')
  assert.equal(updater.status().phase, 'ready')
  assert.equal(existsSync(join(options.directory, 'pending-upgrade.json')), false)
  assert.deepEqual(attempts[0], ['/usr/bin/pkexec', [
    '--disable-internal-agent', '/usr/lib/open-skydive/install-update', '0.7.0', asset.sha256,
  ], 'desktop update fixture'])
  assert.equal((await updater.apply()).action, 'deferred')
  assert.equal(updater.status().requiresAuthorization, false)
  assert.deepEqual(calls, ['manifest', 'manifest', 'download'])
  idle = true
  assert.equal((await updater.apply()).action, 'restarting')
  assert.equal(attempts.length, 2)
  assert.deepEqual(calls.slice(-2), [debPath, 'quit'])
  const updated = createUpdater({ ...options, currentVersion: '0.7.0' })
  assert.equal(updated.status().lastUpgrade.status, 'upgraded')
  updated.dispose()
})

test('DEB installer failure offers manual installation without quitting', async t => {
  const { updater, calls } = fixture(t, {
    platform: 'linux', arch: 'x64', installTarget: debTarget(),
    spawnImpl() {
      const child = new EventEmitter()
      queueMicrotask(() => child.emit('exit', 127))
      return child
    },
  })
  await updater.check()
  await assert.rejects(updater.apply(), /手动安装/)
  assert.equal((await updater.apply()).action, 'openExternal')
  assert.deepEqual(calls, ['manifest', 'download'])
})

test('Later waits 24 hours from dismissal across restarts, skip applies to one version and Settings can still update', async t => {
  const day = 86400000
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 10 * day })
  const { updater, options, manifest, calls } = fixture(t)
  await updater.check({ notifyOnly: true })
  t.mock.timers.tick(2 * 3600000) // the main window stayed in the background
  updater.dismissOffer(false)
  assert.equal(updater.status().automaticOffer, false)
  updater.dispose()
  t.mock.timers.tick(day / 2)
  const reopened = createUpdater(options)
  t.after(() => reopened.dispose())
  reopened.startSchedule()
  t.mock.timers.tick(day / 2 - 1)
  await flush()
  assert.deepEqual(calls, ['manifest'])
  t.mock.timers.tick(1)
  await flush()
  assert.equal(reopened.status().automaticOffer, true)
  reopened.dismissOffer(false)
  t.mock.timers.tick(day)
  await flush()
  assert.equal(reopened.status().automaticOffer, true)
  assert.deepEqual(calls, ['manifest', 'manifest', 'manifest'])
  const prompt = createUpdatePrompt({
    status: reopened.status, language: () => 'en', available: () => true,
    show: async () => ({ response: 2 }), dismiss: reopened.dismissOffer, apply: assert.fail,
  })
  prompt.schedule()
  t.mock.timers.tick(1)
  await flush()
  prompt.dispose()
  assert.equal(reopened.status().automaticOffer, false)
  assert.equal(reopened.status().autoCheck, true)
  reopened.dispose()
  const restored = createUpdater(options)
  t.after(() => restored.dispose())
  restored.startSchedule()
  t.mock.timers.tick(day)
  await flush()
  assert.equal(restored.status().automaticOffer, false)
  assert.equal(restored.status().canDownload, true)
  assert.equal((await restored.check()).phase, 'ready')
  assert.equal(calls.at(-1), 'download')
  manifest.version = '0.7.1'
  assert.equal((await restored.check({ notifyOnly: true })).automaticOffer, true)
})

test('the Ubuntu helper checks package identity and upgrades a private dpkg database', {
  skip: process.platform !== 'linux' || process.arch !== 'x64' || !existsSync('/usr/bin/apt-get'),
}, () => {
  const result = spawnSync('/usr/bin/python3', ['-I', 'tests/deb-update.py'], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
})

test('an open prompt keeps its offer when the daily timer fires', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100000000 })
  const { updater, calls } = fixture(t, { isPromptOpen: () => prompt.presenting })
  let answer
  const prompt = createUpdatePrompt({
    status: updater.status, available: () => true, language: () => 'en',
    show: () => new Promise(resolve => { answer = resolve }),
    dismiss: updater.dismissOffer, apply: assert.fail,
  })
  t.after(() => prompt.dispose())
  updater.startSchedule()
  t.mock.timers.tick(15000)
  await flush()
  prompt.schedule()
  t.mock.timers.tick(1)
  const offer = updater.status().offerId
  t.mock.timers.tick(86400000)
  await flush()
  assert.equal(updater.status().offerId, offer)
  assert.deepEqual(calls, ['manifest'])
  answer({ response: 1 })
  await flush()
  assert.equal(updater.status().automaticOffer, false)
})
