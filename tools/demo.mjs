import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const types = {
  css: 'text/css',
  mjs: 'text/javascript',
  js: 'text/javascript',
  html: 'text/html',
  json: 'application/json',
  svg: 'image/svg+xml',
}

export const DEMO_ALLOWLIST =
  /^\/(?:ui\/(?:(?:index|overlay)\.html|(?:style|ink)\.css|(?:activity|app|composer-status|icons|ink|language|launch|mac-start|media|overlay|progress-bubble|pt-br|ptt|ripple)\.mjs)|src\/(?:actions|activity|canvas-state|context-compaction|fast|follow-up|key-detect|local|loop-policy|openai-models|paused-questions|planning-turn|safety-floor|session|shortcuts|task-progress|terms|turn-history|viewport|workflows|yield-policy)\.mjs)$/

// Deliberate allowlist. Never serve the checkout, desktop bridge, env or dotfiles.
export function start(port = 4173) {
  const server = createServer(async (req, res) => {
    const url = (req.url || '').split('?')[0]
    if (url === '/') return res.writeHead(302, { Location: '/ui/index.html' }).end()
    if (url === '/favicon.ico') return res.writeHead(204).end()
    const file = url
    if (!['HEAD', 'GET'].includes(req.method) || !DEMO_ALLOWLIST.test(file)) {
      res.writeHead(404).end()
      return
    }
    try {
      const data = await readFile(join(root, file))
      res.writeHead(200, {
        'Content-Type': types[file.split('.').at(-1)] + '; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'",
      })
      res.end(data)
    } catch {
      res.writeHead(404).end()
    }
  })
  return server.listen(port, '127.0.0.1')
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = start(Number(process.env.PORT || 4173))
  server.once('listening', () =>
    console.log('Valen Skydive · http://127.0.0.1:' + server.address().port + '/ui/index.html'),
  )
}
