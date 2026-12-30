import test from 'node:test'
import assert from 'node:assert/strict'
import { createUpdater } from '../desktop/updater.mjs'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('mirrors on the same host retain distinct update sources when an offer is accepted', async (t) => {
  for (const scenario of ['same-host-env', 'distinct-ids', 'duplicate-explicit-ids', 'primary-id-collision']) {
    await t.test(scenario, async (t) => {
      const directory = mkdtempSync(join(tmpdir(), 'skydive-sources-'))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const first = 'https://mirror.example.test/releases-a'
      const second = 'https://mirror.example.test/releases-b'
      const primary = 'https://primary.example.test/releases'
      const payload = Buffer.from('synthetic download')
      const name = 'open-skydive-linux-x64.tar.gz'
      const requests = []
      const manifest = { version: '0.6.8', assets: { 'linux-x64-tar': {
        name, url: second + '/download/' + name, sha256: createHash('sha256').update(payload).digest('hex'),
      } } }
      const ids = scenario === 'distinct-ids' ? ['A', 'B'] : scenario === 'primary-id-collision' ? ['primary', 'primary'] : ['custom', 'custom']
      const useEnv = scenario === 'same-host-env'
      const updater = createUpdater({
        currentVersion: '0.6.7', directory,
        env: { SKYDIVE_UPDATE_URL: primary, ...(useEnv ? { SKYDIVE_UPDATE_MIRRORS: first + ',' + second } : {}) },
        mirrors: useEnv ? [] : [{ url: first, id: ids[0] }, { url: second, id: ids[1] }],
        installTarget: { assetKey: 'linux-x64-tar', canInstallInPlace: true, installRoot: directory, targetPath: join(directory, 'unused') },
        canRestart: () => false,
        fetchImpl: async (url) => {
          requests.push(url)
          if (!url.startsWith(second + '/')) return new Response('unavailable', { status: 503 })
          return url.endsWith('latest.json') ? new Response(JSON.stringify(manifest)) : new Response(payload)
        },
      })
      t.after(() => updater.dispose())
      const offer = await updater.check({ notifyOnly: true })
      assert.equal(offer.phase, 'available')
      assert.equal(offer.canDownload, true)
      assert.deepEqual(requests.splice(0), [primary, first, second].map(s => s + '/latest/download/latest.json'))
      const sources = updater.listSources()
      assert.equal(sources.length, 3)
      assert.equal(new Set(sources.map(s => s.id)).size, 3)
      assert.equal(sources.filter(s => s.active).length, 1)
      assert.equal(sources[2].active, true)
      assert.equal(sources[0].id, 'primary')
      if (useEnv) assert.equal(sources[1].id, 'mirror.example.test')
      if (scenario === 'distinct-ids') assert.equal(sources[2].id, 'B')
      assert.notEqual(sources[1].label, sources[2].label)
      updater.setSource(sources[1].id)
      assert.deepEqual(updater.listSources().map(s => s.active), [false, true, false])
      updater.setSource(sources[2].id)
      assert.deepEqual(updater.listSources().map(s => s.active), [false, false, true])
      assert.deepEqual(await updater.apply(), { action: 'deferred' })
      assert.equal(updater.status().phase, 'ready')
      assert.deepEqual(requests, [second + '/latest/download/latest.json', manifest.assets['linux-x64-tar'].url])
    })
  }
})

test('a suffix for a repeated mirror ID never takes an ID configured for another mirror', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'skydive-sources-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const base = 'https://mirror.example.test/'
  const updater = createUpdater({
    currentVersion: '0.6.7', directory, env: {}, fetchImpl: async () => new Response('', { status: 503 }),
    mirrors: ['backup', 'backup', 'backup#2'].map((id, i) => ({ id, url: base + 'releases-' + i })),
  })
  t.after(() => updater.dispose())
  assert.deepEqual(updater.listSources().slice(1).map(s => s.id), ['backup', 'backup#3', 'backup#2'])
  const named = createUpdater({
    currentVersion: '0.6.7', directory, env: {}, fetchImpl: async () => new Response('', { status: 503 }),
    mirrors: [base + 'a', { id: 'mirror.example.test', url: base + 'b' }],
  })
  t.after(() => named.dispose())
  assert.deepEqual(named.listSources().slice(1).map(s => s.id), ['mirror.example.test#2', 'mirror.example.test'])
})
