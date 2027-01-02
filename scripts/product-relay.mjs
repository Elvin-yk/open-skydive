// Transport only. The host owns the API key and the durable request budget.
// In a disposable guest, a TLS endpoint records the original bytes and can
// stall replies. It never generates, edits, retries or selects a plan.
import { createServer } from 'node:http'
import { createServer as tlsServer } from 'node:https'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const [role, directory] = process.argv.slice(2)
const host = role === 'host'
const token = process.env.TEST_TRANSPORT_TOKEN
if (!token || !directory || !['host', 'guest'].includes(role)) throw Error('Missing transport setup')
if (host && (!process.env.GEMINI_API_KEY || process.env.SKYDIVE_TEST_MODEL !== '1')) {
  throw Error('External requests require explicit opt-in')
}
const allowed = new Set(['generateContent', 'streamGenerateContent?alt=sse'].map(
  (method) => '/v1beta/models/gemini-helium:' + method,
))
const idFile = join(directory, host ? 'requests.jsonl' : 'transport.jsonl')
const record = (data) => appendFileSync(idFile, JSON.stringify({ time: Date.now(), ...data }) + '\n', { mode: 0o600 })
let count = existsSync(idFile) ? readFileSync(idFile, 'utf8').split('\n').filter(Boolean).length : 0
const server = host ? createServer() : tlsServer({ key: readFileSync('guest.key'), cert: readFileSync('guest.pem') })
server.on('request', async (request, response) => {
  const url = request.url
  if (request.method !== 'POST' || !allowed.has(url) || request.headers['x-goog-api-key'] !== token) {
    response.writeHead(403).end()
    return
  }
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  if (host && count >= 100) return response.writeHead(429).end()
  const id = ++count
  const delayed = !host && existsSync(join(directory, 'delay'))
  record({ id, event: 'request', url, delayed })
  if (!host) writeFileSync(join(directory, id + '.request'), body)
  try {
    const result = await fetch((host ? 'https://generativelanguage.googleapis.com' : 'http://127.0.0.1:38745') + url, {
      method: 'POST', body, redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': host ? process.env.GEMINI_API_KEY : token },
    })
    const headers = { 'content-type': result.headers.get('content-type') || 'application/json' }
    if (!delayed) response.writeHead(result.status, headers)
    const bytes = []
    for await (const part of result.body) {
      if (!host) bytes.push(part)
      if (!delayed) response.write(part)
    }
    if (!host) {
      writeFileSync(join(directory, id + '.response'), Buffer.concat(bytes))
      record({ id, event: 'received', status: result.status })
    }
    if (delayed) {
      while (existsSync(join(directory, 'delay'))) await wait(50)
      record({ id, event: 'release', disconnected: response.destroyed })
      response.writeHead(result.status, headers)
      response.write(Buffer.concat(bytes))
    }
    response.end()
  } catch {
    if (!host) record({ id, event: 'transportError' })
    response.destroy()
  }
})
server.listen(host ? 0 : 443, '127.0.0.1', () => console.log(server.address().port))
