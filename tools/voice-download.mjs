// Direct HTTPS speech pack download with pinned SHA-256 verification and Range resume.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { lstat, open, readFile, rename, rm, writeFile } from 'node:fs/promises'

const MAX_BYTES = 256 * 1024 * 1024
const MAX_REDIRECTS = 5
const IDLE_TIMEOUT_MS = 30000
const USER_AGENT = 'valen-skydive-voice-install'

export function voiceArchiveUrl(modelName) {
  return `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${modelName}.tar.bz2`
}

function secureURL(value, base) {
  const url = URL.parse(value, base)
  if (!url || url.protocol !== 'https:' || url.username || url.password) {
    throw new VoiceSourceError('语音包来源必须是无用户名和密码的 HTTPS 地址')
  }
  return url
}

export function voiceSources(url, env = process.env) {
  const custom = typeof env?.SKYDIVE_VOICE_URL === 'string' ? env.SKYDIVE_VOICE_URL.trim() : ''
  if (custom) {
    const target = secureURL(custom)
    return [{ id: 'custom', label: target.host, url: target.href }]
  }
  const direct = secureURL(url).href
  return [{ id: 'direct', label: 'GitHub', url: direct }]
}

export class VoiceSourceError extends Error {}
class TransientFailure extends VoiceSourceError {}
class RangeResetFailure extends TransientFailure {}

// Validate each Location before following it. Never forward ambient credentials.
async function fetchArchive(fetchImpl, url, signal, range) {
  let target = secureURL(url)
  const headers = { 'accept-encoding': 'identity', 'user-agent': USER_AGENT }
  if (range) headers.range = range
  for (let hops = 0; ; hops++) {
    let response
    try {
      response = await fetchImpl(target.href, { headers, credentials: 'omit', redirect: 'manual', signal })
    } catch {
      throw new TransientFailure('连接失败')
    }
    const status = response.status
    if (response.ok) return response
    try {
      await response.body?.cancel()
    } catch {}
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = response.headers.get('location')
      if (!location || hops >= MAX_REDIRECTS) throw new VoiceSourceError('重定向无效或次数过多')
      target = secureURL(location, target)
      continue
    }
    if (status === 416 && range) throw new RangeResetFailure('HTTP 416')
    if (status === 408 || status === 429 || status >= 500) throw new TransientFailure('HTTP ' + status)
    throw new VoiceSourceError('HTTP ' + status)
  }
}

function parseContentRange(header) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(String(header ?? '').trim())
  if (!match) return null
  return {
    start: Number(match[1]),
    end: Number(match[2]),
    total: match[3] === '*' ? undefined : Number(match[3]),
  }
}

function responseSize(headers) {
  const total = headers?.get?.('content-range')?.match(/\/(\d+)\s*$/)?.[1]
  if (total) return Number(total)
  const length = headers?.get?.('content-length')
  return /^\d+$/.test(length ?? '') ? Number(length) : undefined
}

export async function clearPartialDownload(file, partFile = `${file}.part`) {
  await rm(partFile, { force: true }).catch(() => {})
  await rm(`${partFile}.json`, { force: true }).catch(() => {})
}

async function readPartialState(partFile, expectedSha256, maxBytes, signal) {
  let info
  try {
    info = await lstat(partFile)
  } catch {
    return { offset: 0, hash: createHash('sha256'), alreadyComplete: false }
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size <= 0 || info.size > maxBytes) {
    await clearPartialDownload(partFile, partFile)
    return { offset: 0, hash: createHash('sha256'), alreadyComplete: false }
  }
  try {
    const meta = JSON.parse(await readFile(`${partFile}.json`, 'utf8'))
    if (meta?.sha256 !== expectedSha256) {
      await clearPartialDownload(partFile, partFile)
      return { offset: 0, hash: createHash('sha256'), alreadyComplete: false }
    }
  } catch {
    await clearPartialDownload(partFile, partFile)
    return { offset: 0, hash: createHash('sha256'), alreadyComplete: false }
  }
  const hash = createHash('sha256')
  let offset = 0
  for await (const chunk of createReadStream(partFile)) {
    if (signal?.aborted) throw Error('下载已取消')
    hash.update(chunk)
    offset += chunk.byteLength
  }
  if (offset !== info.size) {
    await clearPartialDownload(partFile, partFile)
    return { offset: 0, hash: createHash('sha256'), alreadyComplete: false }
  }
  const alreadyComplete = hash.copy().digest('hex') === expectedSha256
  return { offset, hash, alreadyComplete }
}

async function downloadFile(
  url,
  file,
  {
    fetchImpl,
    log,
    onProgress,
    idleTimeoutMs,
    expectedSha256,
    maxBytes = MAX_BYTES,
    signal,
    resume = false,
    partFile = `${file}.part`,
    keepPartialOnCancel = true,
  },
) {
  if (signal?.aborted) throw Error('下载已取消')
  const targetFile = resume ? partFile : file
  let hash = createHash('sha256')
  let resumedFrom = 0
  if (resume) {
    const partial = await readPartialState(partFile, expectedSha256, maxBytes, signal)
    if (partial.alreadyComplete) {
      await rename(partFile, file)
      await rm(`${partFile}.json`, { force: true }).catch(() => {})
      onProgress?.(partial.offset, partial.offset)
      return { bytes: partial.offset, resumedFrom: partial.offset }
    }
    hash = partial.hash
    resumedFrom = partial.offset
  }

  const controller = new AbortController()
  let stalled = false
  let canceled = false
  const onAbort = () => {
    canceled = true
    controller.abort()
  }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  let timer
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      stalled = true
      controller.abort()
    }, idleTimeoutMs)
  }
  let reader, handle
  let received = resumedFrom
  const maxMiB = Math.round(maxBytes / (1024 * 1024))
  let preservePart = false
  arm()
  try {
    const rangeHeader = resumedFrom > 0 ? `bytes=${resumedFrom}-` : undefined
    const response = await fetchArchive(fetchImpl, url, controller.signal, rangeHeader)
    let total = responseSize(response.headers)
    let appendMode = false
    if (resumedFrom > 0) {
      if (response.status === 206) {
        const cr = parseContentRange(response.headers?.get?.('content-range'))
        if (!cr || cr.start !== resumedFrom) throw new RangeResetFailure('断点范围不匹配')
        total = cr.total ?? (cr.end + 1)
        appendMode = true
      } else {
        hash = createHash('sha256')
        resumedFrom = 0
        received = 0
      }
    }
    reader = response.body?.getReader?.()
    if (!reader) throw new VoiceSourceError('响应没有内容')
    if (total > maxBytes) throw new VoiceSourceError(`语音包超过 ${maxMiB} MiB 上限`)
    if (appendMode) {
      handle = await open(targetFile, 'r+')
      await handle.truncate(resumedFrom)
    } else {
      handle = await open(targetFile, 'w', 0o600)
      if (resume) {
        await writeFile(`${partFile}.json`, JSON.stringify({ sha256: expectedSha256 }) + '\n', { mode: 0o600 })
      }
    }
    if (resumedFrom > 0) onProgress?.(received, total)
    let writePos = received
    let loggedAt = Date.now()
    for (;;) {
      if (canceled || signal?.aborted) {
        preservePart = resume && keepPartialOnCancel && received > 0
        throw Error('下载已取消')
      }
      arm()
      const readWithAbort = new Promise((resolve, reject) => {
        if (controller.signal.aborted) return reject(Error('aborted'))
        const onStop = () => reject(Error('aborted'))
        controller.signal.addEventListener('abort', onStop, { once: true })
        reader.read().then(
          (res) => {
            controller.signal.removeEventListener('abort', onStop)
            resolve(res)
          },
          (err) => {
            controller.signal.removeEventListener('abort', onStop)
            reject(err)
          },
        )
      })
      const { value, done } = await readWithAbort.catch(() => {
        if (canceled || signal?.aborted) {
          preservePart = resume && keepPartialOnCancel && received > 0
          throw Error('下载已取消')
        }
        preservePart = resume && received > 0
        throw new TransientFailure('下载中断')
      })
      arm()
      if (done) break
      if (!value?.byteLength) continue
      if (received + value.byteLength > maxBytes) throw new VoiceSourceError(`语音包超过 ${maxMiB} MiB 上限`)
      if (total != null && received + value.byteLength > total) throw new VoiceSourceError('响应大小超过预期')
      let offset = 0
      while (offset < value.byteLength) {
        const { bytesWritten } = await handle.write(value, offset, value.byteLength - offset, writePos)
        if (!bytesWritten) throw Error('写入失败')
        offset += bytesWritten
        writePos += bytesWritten
      }
      hash.update(value)
      received += value.byteLength
      onProgress?.(received, total)
      const now = Date.now()
      if (now - loggedAt >= 2000) {
        loggedAt = now
        const amount = (received / 1048576).toFixed(1)
        const percent = total ? ` ${Math.floor((received / total) * 100)}%` : ''
        log(`已下载 ${amount} MB${percent}`)
      }
    }
    if (total != null && received !== total) {
      preservePart = resume && received > 0
      throw new TransientFailure(`下载不完整（${received}/${total}）`)
    }
    if (hash.digest('hex') !== expectedSha256) {
      const err = new VoiceSourceError('语音模型校验失败')
      err.resumedFrom = resumedFrom
      throw err
    }
    await handle.close()
    handle = null
    if (resume) {
      await rename(partFile, file)
      await rm(`${partFile}.json`, { force: true }).catch(() => {})
    }
    return { bytes: received, resumedFrom }
  } catch (error) {
    if (canceled || signal?.aborted) {
      if (resume && keepPartialOnCancel && received > 0) preservePart = true
      throw Error('下载已取消')
    }
    if (stalled && error instanceof TransientFailure) {
      if (resume && received > 0) preservePart = true
      throw new TransientFailure('下载超时')
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', onAbort)
    try {
      await reader?.cancel?.()
    } catch {}
    try {
      reader?.releaseLock?.()
    } catch {}
    await handle?.close().catch(() => {})
    if (resume && !preservePart) {
      if (await lstat(partFile).then(() => true, () => false)) {
        await clearPartialDownload(file, partFile)
      }
    }
  }
}

export async function downloadVoiceArchive({
  url,
  file,
  expectedSha256,
  env = process.env,
  fetchImpl = fetch,
  log = console.log,
  onProgress,
  idleTimeoutMs = IDLE_TIMEOUT_MS,
  maxBytes = MAX_BYTES,
  resume = false,
  partFile = `${file}.part`,
  keepPartialOnCancel = true,
  signal,
} = {}) {
  if (typeof expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(expectedSha256)) {
    throw Error('语音包缺少有效的 SHA-256 校验值')
  }
  if (signal?.aborted) throw Error('下载已取消')
  const normalizedSha = expectedSha256.toLowerCase()
  const [source] = voiceSources(url, env)
  if (resume) {
    const existing = await readPartialState(partFile, normalizedSha, maxBytes, signal)
    if (existing.alreadyComplete) {
      await rename(partFile, file)
      await rm(`${partFile}.json`, { force: true }).catch(() => {})
      onProgress?.(existing.offset, existing.offset)
      return { id: 'resumed-cache', label: 'local-partial', bytes: existing.offset, resumedFrom: existing.offset }
    }
  }
  log(`语音包下载: ${source.label}`)
  let freshResetDone = false
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await downloadFile(source.url, file, {
        fetchImpl,
        log,
        onProgress,
        idleTimeoutMs,
        expectedSha256: normalizedSha,
        maxBytes,
        signal,
        resume,
        partFile,
        keepPartialOnCancel,
      })
      return { ...source, ...result }
    } catch (error) {
      if (!resume) await rm(file, { force: true })
      if (signal?.aborted) throw Error('下载已取消')
      if (!(error instanceof VoiceSourceError)) throw error
      if (resume && !freshResetDone && (error instanceof RangeResetFailure || error.resumedFrom > 0)) {
        await clearPartialDownload(file, partFile)
        freshResetDone = true
        continue
      }
      if (error instanceof TransientFailure && attempt < 2) {
        await sleep(250 * 2 ** attempt)
        continue
      }
      log(`语音包下载失败（${source.label}）: ${error.message}`)
      throw new VoiceSourceError(`语音包下载失败: ${source.label}: ${error.message}`)
    }
  }
}
