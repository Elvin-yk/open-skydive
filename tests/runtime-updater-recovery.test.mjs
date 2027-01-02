import test from 'node:test'
import assert from 'node:assert/strict'
import { createUpdater } from '../desktop/updater.mjs'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

test('Linux portable helper retains recovery files until relaunch has been checked', { skip: process.platform !== 'linux' }, async (t) => {
  for (const scenario of ['healthy', 'healthy-running', 'missing-interpreter', 'early-failure', 'failed-restore', 'failed-swap', 'failed-backup']) {
    await t.test(scenario, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'skydive-relaunch-'))
      t.after(() => rmSync(dir, { recursive: true, force: true }))
      const dest = join(dir, 'app')
      const prefs = join(dir, 'prefs')
      const tree = join(dir, 'open-skydive-linux-x64')
      const bin = join(dest, 'open-skydive')
      const name = 'open-skydive-linux-x64.tar.gz'
      const archive = join(dir, name)
      mkdirSync(dest)
      mkdirSync(tree)
      const old = '#!/bin/sh\necho old > "$HOME/old-launch"\n'
      writeFileSync(bin, old, { mode: 0o755 })
      const next = scenario === 'missing-interpreter' || scenario === 'failed-restore'
        ? '#!/nonexistent-skydive-fixture-interpreter\n'
        : scenario === 'early-failure' ? '#!/bin/sh\nexit 42\n'
          : '#!/bin/sh\necho new > "$HOME/new-launch"\n' + (scenario === 'healthy-running' ? 'sleep 2\n' : '')
      writeFileSync(join(tree, 'open-skydive'), next, { mode: 0o755 })
      execFileSync('tar', ['-czf', archive, '-C', dir, 'open-skydive-linux-x64'])
      const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
      const url = 'https://github.com/Valen-Team/Valen-Skydive/releases/download/v0.6.8/' + name
      const manifest = { version: '0.6.8', tag: 'v0.6.8', assets: { 'linux-x64-tar': { name, sha256, url } } }
      let helper
      const installTarget = { assetKey: 'linux-x64-tar', canInstallInPlace: true, installRoot: dest, targetPath: bin }
      const updater = createUpdater({
        currentVersion: '0.6.7', directory: prefs, platform: 'linux', arch: 'x64', isPackaged: true,
        pid: spawnSync('/bin/true').pid, env: {}, installTarget, fetchImpl(request) {
          if (request.endsWith('/latest.json')) return Response.json(manifest)
          assert.equal(request, url)
          return new Response(readFileSync(archive))
        },
        spawnImpl(cmd, args) { helper = { cmd, args }; return { unref() {} } },
      })
      t.after(() => updater.dispose())
      assert.equal((await updater.check()).phase, 'ready')
      assert.deepEqual(await updater.apply(), { action: 'restarting' })
      if (['failed-restore', 'failed-swap', 'failed-backup'].includes(scenario)) {
        // Fault injection: fail only the named rename, allowing every other
        // operation to use the real filesystem and preserving outside files.
        const match = scenario === 'failed-restore' ? '*.bak.*' : scenario === 'failed-backup' ? '*/app' : '*/.open-skydive.update-*'
        writeFileSync(join(dir, 'mv'), '#!/bin/sh\nsrc="$1"; [ "$1" = "-T" ] && src="$2"\ncase "$src" in ' + match + ') exit 1;; esac\nexec /bin/mv "$@"\n', { mode: 0o755 })
      }
      const result = spawnSync(helper.cmd, helper.args, { env: { HOME: dir, PATH: dir + ':/usr/bin:/bin' }, timeout: 10000 })
      const marker = join(dir, scenario.startsWith('healthy') ? 'new-launch' : 'old-launch')
      const backups = readdirSync(dir).filter((entry) => entry.startsWith('app.bak.'))
      if (scenario.startsWith('healthy')) {
        assert.equal(result.status, 0, String(result.stderr))
        assert.equal(existsSync(helper.args[4]), false)
        assert.equal(readFileSync(bin, 'utf8'), next)
        assert.deepEqual(backups, [])
      } else {
        assert.equal(result.status, 1, String(result.stderr))
        assert.equal(existsSync(helper.args[4]), true, 'keep the verified cached archive after failure')
        if (scenario === 'failed-restore') {
          assert.equal(backups.length, 1)
          assert.equal(readFileSync(join(dir, backups[0], 'open-skydive'), 'utf8'), old)
          assert.equal(existsSync(helper.args[3]), true, 'preserve the failed replacement too')
          return
        }
        assert.equal(readFileSync(bin, 'utf8'), old)
        assert.deepEqual(backups, [])
        if (scenario === 'failed-backup') assert.equal(existsSync(helper.args[3]), true, 'retain staged replacement until the failed backup can be retried')
        const restarted = createUpdater({ currentVersion: '0.6.7', directory: prefs, platform: 'linux', env: {}, installTarget })
        assert.equal(restarted.status().lastUpgrade.status, 'rolled-back')
        restarted.dispose()
      }
      for (let i = 0; i < 100 && !existsSync(marker); i++) await delay(10)
      assert.ok(existsSync(marker), 'appropriate version relaunched')
      assert.equal(existsSync(helper.args[0]), false)
    })
  }
})
