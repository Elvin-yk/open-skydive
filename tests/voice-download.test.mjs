import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  VoiceSourceError,
  downloadVoiceArchive,
  voiceArchiveUrl,
  voiceSources,
} from '../tools/voice-download.mjs'

const payload = Buffer.from('speech-pack-payload')
const expectedSha256 = createHash('sha256').update(payload).digest('hex')
const modelUrl = voiceArchiveUrl('example-model')

function rangeOf(headers) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(headers?.range ?? headers?.Range ?? '')
  return match ? { start: Number(match[1]), end: Number(match[2]) } : null
}

function respond(body, init) {
  const range = rangeOf(init.headers)
  if (range) {
    const end = Math.min(range.end, body.length - 1)
    const part = body.subarray(range.start, end + 1)
    return new Response(part, {
      status: 206,
      headers: {
        'content-range': `bytes ${range.start}-${end}/${body.length}`,
        'content-length': String(part.length),
      },
    })
  }
  return new Response(body, { status: 200, headers: { 'content-length': String(body.length) } })
}

test('voiceSources lists direct GitHub HTTPS and allows HTTPS SKYDIVE_VOICE_URL override', () => {
  assert.deepEqual(voiceSources(modelUrl, {}), [{ id: 'direct', label: 'GitHub', url: modelUrl }])

  const custom = voiceSources(modelUrl, { SKYDIVE_VOICE_URL: 'https://downloads.example/pack.tar.bz2' })
  assert.deepEqual(custom, [
    { id: 'custom', label: 'downloads.example', url: 'https://downloads.example/pack.tar.bz2' },
  ])
  assert.throws(
    () => voiceSources(modelUrl, { SKYDIVE_VOICE_URL: 'http://downloads.example/pack.tar.bz2' }),
    /HTTPS/,
  )
})

test('downloadVoiceArchive rejects an incomplete response and an unreachable network', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'skydive-voice-'))
  const file = join(directory, 'speech.tar.bz2')
  try {
    await assert.rejects(
      downloadVoiceArchive({
        expectedSha256,
        url: modelUrl,
        file,
        fetchImpl: async () => new Response(payload, { status: 200, headers: { 'content-length': '999' } }),
        log: () => {},
      }),
      /下载不完整/,
    )
    await assert.rejects(
      downloadVoiceArchive({
        expectedSha256,
        url: modelUrl,
        file,
        fetchImpl: async () => {
          throw Error('offline')
        },
        log: () => {},
      }),
      (error) => error instanceof VoiceSourceError && /语音包下载失败/.test(error.message),
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'skydive-voice-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return { url: modelUrl, file: join(directory, 'speech.tar.bz2'), env: {}, expectedSha256, log() {} }
}

test('a local file error is not reported as a failed download source', async (t) => {
  const options = fixture(t)
  await assert.rejects(
    downloadVoiceArchive({
      ...options,
      file: join(options.file, 'missing', 'archive'),
      fetchImpl: async () => new Response(payload),
    }),
    { code: 'ENOENT' },
  )
})

test('a truncated direct download retries with a fresh file', async (t) => {
  const options = fixture(t)
  let attempts = 0
  await downloadVoiceArchive({
    ...options,
    fetchImpl: async () => new Response(++attempts === 1 ? payload.subarray(0, 2) : payload, {
      headers: { 'content-length': String(payload.length) },
    }),
  })
  assert.equal(attempts, 2)
  assert.deepEqual(readFileSync(options.file), payload)
})

test('a single direct or custom URL skips probing, retries temporary failures and accepts HTTPS redirects', async (t) => {
  const options = fixture(t)
  for (const env of [
    {},
    { SKYDIVE_VOICE_URL: 'https://custom.example/pack', SKYDIVE_GITHUB_MIRRORS: 'auto' },
  ]) {
    const calls = []
    const initial = env.SKYDIVE_VOICE_URL ?? modelUrl
    await downloadVoiceArchive({
      ...options,
      env,
      fetchImpl: async (url, init) => {
        calls.push(url)
        assert.equal(init.headers.range, undefined)
        assert.equal(init.credentials, 'omit')
        assert.equal(init.redirect, 'manual')
        if (calls.length === 1) return new Response(null, { status: 503 })
        if (calls.length === 2) return Response.redirect('https://cdn.example/pack')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(payload.subarray(0, 2))
              controller.enqueue(payload.subarray(2))
              controller.close()
            },
          }),
        )
      },
    })
    assert.deepEqual(calls, [initial, initial, 'https://cdn.example/pack'])
    assert.deepEqual(readFileSync(options.file), payload)
  }
})

test('invalid hashes and URLs are rejected before sending requests', async (t) => {
  const options = fixture(t)
  let requests = 0
  const fetchImpl = async () => {
    requests++
    return new Response(payload)
  }
  for (const hash of [undefined, '123', 'z'.repeat(64)]) {
    await assert.rejects(downloadVoiceArchive({ ...options, fetchImpl, expectedSha256: hash }), /SHA-256/)
  }
  for (const url of ['http://plain.example/pack', 'https://user:password@example.org/pack']) {
    await assert.rejects(downloadVoiceArchive({ ...options, url, fetchImpl }), /HTTPS/)
    await assert.rejects(
      downloadVoiceArchive({ ...options, env: { SKYDIVE_VOICE_URL: url }, fetchImpl }),
      /HTTPS/,
    )
  }
  assert.equal(requests, 0)
})

test('download rejects insecure redirects, embedded credentials and infinite loops', async (t) => {
  const options = fixture(t)
  for (const location of ['http://plain.example/unsafe', 'https://alice@example.com/unsafe', '/loop']) {
    const calls = []
    const fetchImpl = async (url, init) => {
      calls.push(url)
      assert.equal(init.redirect, 'manual')
      return new Response(null, { status: 302, headers: { location } })
    }
    const message = location === '/loop' ? /重定向/ : /HTTPS/
    await assert.rejects(downloadVoiceArchive({ ...options, fetchImpl }), message)
    assert.equal(calls.length, location === '/loop' ? 6 : 1)
    assert.ok(calls.every((url) => url.startsWith('https://github.com/')))
  }
})

test('checksum mismatch never leaves a damaged file', async (t) => {
  const options = fixture(t)
  const corrupt = Buffer.alloc(payload.length)
  await assert.rejects(
    downloadVoiceArchive({ ...options, fetchImpl: async () => new Response(corrupt) }),
    /校验失败/,
  )
  assert.equal(existsSync(options.file), false)
})

test('archive limit applies with or without a trustworthy Content-Length', async (t) => {
  const options = fixture(t)
  const size = 256 * 1024 * 1024 + 1
  const huge = { byteLength: size }
  for (const headers of [{ 'content-length': String(size) }, {}]) {
    // A simulated over-limit chunk must be rejected before attempting to write it.
    const fetchImpl = async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(huge)
            controller.close()
          },
        }),
        { headers },
      )
    await assert.rejects(downloadVoiceArchive({ ...options, fetchImpl }), /256 MiB/)
    assert.equal(existsSync(options.file), false)
  }
})
