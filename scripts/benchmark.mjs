// Opt-in live experiment on a fixed synthetic image. Does not control your computer.
import { readFileSync } from 'node:fs'
import { loadConfig } from '../desktop/config.mjs'
import { infer } from '../desktop/vision.mjs'
import { recognize } from '../desktop/ocr.mjs'
import { textPlan } from '../desktop/text-model.mjs'

const config = loadConfig('.env')
if (!config.token || process.env.SKYDIVE_TEST_MODEL !== '1')
  throw Error('Configure a proxy, then set SKYDIVE_TEST_MODEL=1 to allow API calls')
const n = Number(process.argv[2] ?? 3)
if (!Number.isInteger(n) || n < 1 || n > 10) throw Error('Expected 1–10 trials')
const image = 'data:image/jpeg;base64,' + readFileSync('tests/note.jpg').toString('base64')
const task = {
  goal: 'Click the Save note button.',
  rounds: 1,
  config: { guide: false, instructions: '' },
  memory: [],
  history: [],
}
const rows = []
const models = ['deepseek-v4.1-flash', 'gpt-6-luna']
for (let trial = 0; trial < n; trial++) {
  for (const model of trial % 2 ? models.slice().reverse() : models) {
    const signal = AbortSignal.timeout(30000)
    const start = performance.now()
    let ocr = 0
    try {
      const options = { ...config, model, effort: 'low' }
      const useText = model === models[0]
      const labels = useText ? await recognize(image, signal) : null
      if (useText) ocr = performance.now() - start
      const [a] = await (useText
        ? textPlan(options, task, labels, signal)
        : infer(options, task, image, signal))
      const total = performance.now() - start
      const hit = a.name === 'click' && Math.abs(a.x - 260) <= 89 && Math.abs(a.y - 659) <= 42
      rows.push({
        trial: trial + 1,
        model,
        ocr: Math.round(ocr),
        api: Math.round(total - ocr),
        total: Math.round(total),
        hit,
      })
    } catch (e) {
      rows.push({
        trial: trial + 1,
        model,
        total: Math.round(performance.now() - start),
        error: e.name,
        hit: false,
      })
    }
    console.log(JSON.stringify(rows.at(-1)))
  }
}
for (const name of models) {
  const times = rows
    .filter((row) => row.model === name && row.hit)
    .map((row) => row.total)
    .sort((a, b) => a - b)
  console.log(
    name,
    times.length + '/' + n,
    'median of successful runs, ms',
    times.length
      ? (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2
      : 'n/a',
  )
}
