import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { evaluateLocal } from '../tools/visual/local-eval.mjs'
import { terraConfig } from '../tools/visual/responses.mjs'

test('local evaluation limits preview resources and classifies a model service failure', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'skydive-local-eval-'))
  t.after(() => rm(fixture, { recursive: true, force: true }))
  const id = 'sample'
  await mkdir(join(fixture, id))
  await writeFile(join(fixture, id, 'instruction.md'), 'Inspect the sample.')
  const requested = []
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    requested.push(pathname)
    if (pathname === '/api/reset/sample') return res.end(JSON.stringify({ episode: 'fixture', seed: 42, generation: 1 }))
    if (pathname === '/sample') {
      res.setHeader('Content-Type', 'text/html')
      return res.end('<button>Sample</button><img src="/assets/sample/image.png" hidden>')
    }
    if (pathname === '/assets/sample/image.png') return res.writeHead(302, { Location: '/unlisted.png' }).end()
    if (pathname === '/api/evaluation/sample') return res.end(JSON.stringify({ resolved: false, seed: 42 }))
    return res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const output = join(fixture, 'output')
  const [trial] = await evaluateLocal({
    preview: 'http://127.0.0.1:' + server.address().port,
    taskRoot: fixture, ids: [id], output, config: terraConfig, slot: 'chat',
    timeoutMs: 5000, concurrency: 1, requestLimit: 3,
    createTransport: () => async () => new Response('', { status: 422 }),
  })
  assert.equal(trial.requests, 1)
  assert.equal(trial.valid, false)
  assert.equal(trial.stop, 'provider_error')
  assert.ok(requested.includes('/assets/sample/image.png'))
  assert.ok(!requested.includes('/unlisted.png'))
  assert.equal(requested.at(-1), '/api/evaluation/sample')
  assert.equal(JSON.parse(await readFile(join(output, id, 'independent-grade.json'))).resolved, false)
})
