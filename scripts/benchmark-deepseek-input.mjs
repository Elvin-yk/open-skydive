// Explicit opt-in. Replay the synthetic two-button image from docs/testing.md.
// Never capture a screen, send credentials to a different host or dispatch input.
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { loadConfig, selectModel } from '../desktop/config.mjs'
import { planDeepSeek } from '../desktop/deepseek-vision.mjs'
import { textPlan } from '../desktop/text-model.mjs'
import { recognize } from '../desktop/ocr.mjs'

const { values } = parseArgs({
  options: {
    env: { type: 'string' },
    image: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    proxy: { type: 'boolean' },
    help: { type: 'boolean' },
  },
})
const rounds = Number(values.rounds)
if (values.help || !values.env || !values.image || !Number.isInteger(rounds) || rounds < 1 || rounds > 10) {
  console.log(
    'node scripts/benchmark-deepseek-input.mjs --env .env --image out/slots.jpg [--rounds 1..10] [--proxy]',
  )
  console.log(
    'Billable. Sends the supplied JPEG and its OCR to DeepSeek. --proxy also sends OCR to the configured text provider.',
  )
  process.exit(values.help ? 0 : 1)
}
const config = loadConfig(values.env, {})
const native = selectModel(config, 'deepseek')
const official = {
  model: native.model,
  token: native.deepseekKey,
  responses: new URL('https://api.deepseek.com/v1/responses'),
}
const proxy = values.proxy && selectModel(config, config.textOnly ? 'primary' : 'alternate')
if (values.proxy && (!proxy.token || !proxy.textOnly)) throw Error('DeepSeek text profile required')
const bytes = await readFile(values.image)
if (bytes.length > 3e6 || bytes[0] !== 255 || bytes[1] !== 216)
  throw Error('Use the synthetic JPEG in docs/testing.md')
const image = 'data:image/jpeg;base64,' + bytes.toString('base64')
const task = {
  goal: 'Click Morning slot',
  rounds: 1,
  memory: [],
  history: [],
  voice: true,
  config: { desktop: true, instructions: '', speed: 'normal' },
}
const names = values.proxy ? ['vision', 'ocr', 'proxy'] : ['vision', 'ocr']
const data = []
async function run(name, round) {
  const record = { name, round }
  const signal = AbortSignal.timeout(30000)
  const start = performance.now()
  const send = async (url, options) => {
    if (name !== 'proxy' && new URL(url).origin !== 'https://api.deepseek.com')
      throw Error('Unexpected origin')
    const body = JSON.parse(options.body)
    // Match native vision settings on the official OCR control. Use the same
    // endpoint for both. Keep the configured text gateway unmodified.
    if (name === 'ocr') {
      url = 'https://api.deepseek.com/chat/completions'
      body.thinking = { type: 'disabled' }
      body.max_tokens = 1400
      options = { ...options, body: JSON.stringify(body) }
    }
    record.bodyBytes = Buffer.byteLength(options.body)
    const response = await fetch(url, options)
    record.status = response.status
    return response
  }
  try {
    let actions
    if (name === 'vision') actions = await planDeepSeek(native, task, image, signal, send)
    else {
      const labels = await recognize(image, signal, 'eng')
      record.ocr = Math.round(performance.now() - start)
      actions = await textPlan(name === 'ocr' ? official : proxy, task, labels, signal, send)
    }
    const [a] = actions
    record.hit =
      actions.filter((item) => item.name !== 'done').length === 1 &&
      a.name === 'click' &&
      a.x >= 80 &&
      a.x <= 470 &&
      a.y >= 400 &&
      a.y <= 650
  } catch {
    record.hit = false
  }
  record.ms = Math.round(performance.now() - start)
  data.push(record)
  console.log(JSON.stringify(record))
}
for (let i = 0; i < rounds; i++) {
  const order = i % 2 ? [...names].reverse() : names
  for (const name of order) await run(name, i + 1)
}
const median = (values) => {
  const sorted = values.sort((a, b) => a - b)
  const n = sorted.length
  return n ? (sorted[Math.floor((n - 1) / 2)] + sorted[Math.floor(n / 2)]) / 2 : null
}
for (const name of names) {
  const rows = data.filter((d) => d.name === name && d.hit)
  console.log(
    JSON.stringify({
      name,
      hits: rows.length,
      rounds,
      medianMs: median(rows.map((d) => d.ms)),
      medianOcrMs: median(rows.map((d) => d.ocr ?? 0)),
      medianAfterOcrMs: median(rows.map((d) => d.ms - (d.ocr ?? 0))),
    }),
  )
}
if (data.some((d) => !d.hit)) process.exitCode = 1
