// Opt-in live experiment on a fixed synthetic image. Does not control your computer.
import { readFileSync } from 'node:fs'
import { loadConfig } from '../desktop/config.mjs'
import { Activity } from '../src/activity.mjs'
import { infer } from '../desktop/vision.mjs'
import { recognize } from '../desktop/ocr.mjs'
import { textPlan } from '../desktop/text-model.mjs'

const config = loadConfig('.env')
if (!config.token || process.env.SKYDIVE_TEST_MODEL !== '1')
  throw Error('Configure a provider in .env, then set SKYDIVE_TEST_MODEL=1 to allow API calls')
const cliArgs = process.argv.slice(2)
const matrix = cliArgs.includes('--matrix') || process.env.SKYDIVE_BENCH_MATRIX === '1'
const countArg = cliArgs.find((a) => !a.startsWith('-'))
const n = Number(countArg ?? 3)
if (!Number.isInteger(n) || n < 1 || n > 10) throw Error('Expected 1–10 trials')
const image = 'data:image/jpeg;base64,' + readFileSync('tests/note.jpg').toString('base64')
const baseTask = {
  goal: 'Click the Save note button.',
  rounds: 1,
  config: { guide: false, instructions: '' },
  memory: [],
  history: [],
}
const variants = matrix
  ? [
      {
        label: config.model + ' [ocr, thinking=disabled]',
        textOnly: true,
        options: { ...config, textOnly: true, thinking: 'disabled', effort: undefined },
      },
      {
        label: config.model + ' [ocr, reasoning_effort=low]',
        textOnly: true,
        options: { ...config, textOnly: true, thinking: 'enabled', effort: 'low' },
      },
      {
        label: config.model + ' [vision/chat, thinking=disabled]',
        textOnly: false,
        options: { ...config, textOnly: false, visionApi: 'chat', thinking: 'disabled', effort: undefined },
      },
      {
        label: config.model + ' [vision/chat, reasoning_effort=low]',
        textOnly: false,
        options: { ...config, textOnly: false, visionApi: 'chat', thinking: 'enabled', effort: 'low' },
      },
    ]
  : [
      {
        label: config.model,
        textOnly: config.textOnly,
        options: { ...config },
      },
      ...(config.alternate
        ? [
            {
              label: config.alternate.model + (config.alternate.textOnly ? ' [ocr]' : ' [vision]'),
              textOnly: config.alternate.textOnly,
              options: { ...config, ...config.alternate },
            },
          ]
        : [
            {
              label: 'gpt-6-luna',
              textOnly: false,
              options: { ...config, model: 'gpt-6-luna', textOnly: false, visionApi: 'responses', effort: 'low' },
            },
          ]),
    ]

const rows = []
for (let trial = 0; trial < n; trial++) {
  for (const v of trial % 2 ? variants.slice().reverse() : variants) {
    const signal = AbortSignal.timeout(45000)
    const start = performance.now()
    const activity = new Activity()
    const task = { ...baseTask, activity }
    let ocr = 0
    try {
      const labels = v.textOnly ? await recognize(image, signal, config.ocrLang) : null
      if (v.textOnly) ocr = performance.now() - start
      const [a] = await (v.textOnly
        ? textPlan(v.options, task, labels, signal)
        : infer(v.options, task, image, signal))
      const total = performance.now() - start
      const hit = a.name === 'click' && Math.abs(a.x - 260) <= 89 && Math.abs(a.y - 659) <= 42
      const endpoint =
        v.textOnly || v.options.visionApi === 'chat'
          ? config.chatCompletions.href
          : config.responses.href
      rows.push({
        trial: trial + 1,
        variant: v.label,
        model: v.options.model,
        path: v.textOnly ? 'ocr-text' : v.options.visionApi === 'chat' ? 'vision-chat' : 'vision-responses',
        endpoint,
        ocr: Math.round(ocr),
        api: Math.round(total - ocr),
        total: Math.round(total),
        tokens: activity.report().tokens,
        hit,
      })
    } catch (e) {
      rows.push({
        trial: trial + 1,
        variant: v.label,
        model: v.options.model,
        total: Math.round(performance.now() - start),
        error: e.message || e.name,
        hit: false,
      })
    }
    console.log(JSON.stringify(rows.at(-1)))
  }
}
for (const v of variants) {
  const times = rows
    .filter((row) => row.variant === v.label && row.hit)
    .map((row) => row.total)
    .sort((a, b) => a - b)
  console.log(
    v.label,
    times.length + '/' + n,
    'median of successful runs, ms',
    times.length
      ? (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2
      : 'n/a',
  )
}
