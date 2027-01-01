// Start on the isolated inference host. No filesystem or tool access for the model.
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { allowed } from './protocol.mjs'
import { infer } from './vision.mjs'
if (
  !process.env.GEMINI_API_KEY ||
  !process.permission ||
  process.permission.has('child') ||
  process.permission.has('fs.write') ||
  process.permission.has('fs.read', new URL('./tasks.mjs', import.meta.url).pathname)
)
  throw Error('Use an isolated module tree and restricted Node permissions')
const server = createServer(async (req, res) => {
  if (
    req.method !== 'POST' ||
    req.url !== '/' ||
    req.headers.origin ||
    req.headers['content-type'] !== 'application/json'
  )
    return res.writeHead(403).end()
  const input = await json(req).catch(() => null)
  if (!allowed(input)) return res.writeHead(400).end()
  const calls = []
  try {
    const output = await infer(process.env.GEMINI_API_KEY, { ...input, signal: AbortSignal.timeout(45000) }, calls)
    res.end(JSON.stringify({ calls, output }))
  } catch (error) {
    res.end(JSON.stringify({ calls, error: error.message }))
  }
})
server.listen(0, '127.0.0.1', () => console.log(server.address().port))
