// Exercise Spotlight PTT with synthetic audio. Observe the actual request before
// any planner action, including the absence of a request after cancellation.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron } from 'playwright-core'
import sherpa from 'sherpa-onnx-node'
import { Speech } from '../desktop/speech.mjs'
import { createRequire } from 'node:module'
import { voiceIntent } from '../desktop/voice-intent.mjs'
import { modelName, resolveVoicePack } from '../desktop/speech-packs.mjs'
import { configureDesktop, fixtureModel, waitForSpeech } from './x11-desktop.mjs'

assert.equal(process.platform, 'linux')
assert.match(process.env.DISPLAY, /^:\d+$/)
assert.equal(process.env.DISPLAY, process.env.SKYDIVE_PRIVATE_XVFB)
const packaged = process.env.SKYDIVE_TEST_EXECUTABLE
const root = process.env.SKYDIVE_TEST_KOKORO
assert.ok(root, 'Set SKYDIVE_TEST_KOKORO to the extracted Kokoro v1.1-zh directory')
const tts = new sherpa.OfflineTts({
  model: {
    kokoro: {
      model: join(root, 'model.int8.onnx'),
      voices: join(root, 'voices.bin'),
      tokens: join(root, 'tokens.txt'),
      lexicon: join(root, 'lexicon-zh.txt'),
    },
    numThreads: 2,
    provider: 'cpu',
  },
})
const finals = []
const voiceDir = packaged ? join('/opt/open-skydive/resources/voice', modelName) : resolveVoicePack().dir
const speech = new Speech(voiceDir, (text, final) => {
  if (final) finals.push(text)
})

function fixture(dir, phrase, speed) {
  const raw = join(dir, 'raw.wav')
  const wav = join(dir, 'input.wav')
  if (speed) sherpa.writeWave(raw, tts.generate({ text: phrase, sid: 3, speed }))
  else execFileSync('espeak-ng', ['-v', 'en-us', '-s', '145', '-w', raw, phrase])
  execFileSync('sox', ['-D', raw, '-r', '16000', '-c', '1', '-b', '16', wav, 'pad', '1', '4'])
  const { samples, sampleRate } = sherpa.readWave(wav)
  assert.equal(sampleRate, 16000)
  speech.reset()
  finals.length = 0
  for (let i = 0; i < samples.length; i += 320) speech.push(samples.subarray(i, i + 320))
  console.log('Direct recognition', phrase, speed, finals)
  const normalize = (s) => s.toLowerCase().replace(/[\s，,。.!！]/g, '')
  assert.deepEqual(finals.map(normalize), [normalize(phrase)])
  return { wav, duration: Math.ceil(samples.length / 16) }
}

async function trial(dir, phrase, expected, speed) {
  const { wav, duration } = fixture(dir, phrase, speed)
  const model = await fixtureModel({ observeOnly: true })
  const app = await _electron.launch({
    env: { ...model.env, SKYDIVE_SPEECH_WARMUP: '1' },
    executablePath: packaged || createRequire(import.meta.url)('electron'),
    chromiumSandbox: true,
    args: [
      '--disable-gpu',
      '--user-data-dir=' + join(dir, 'profile'),
      '--use-fake-device-for-media-stream',
      '--use-file-for-fake-audio-capture=' + wav + '%noloop',
      ...(packaged ? [] : ['.']),
    ],
  })
  try {
    const page = await app.firstWindow()
    await configureDesktop(app, page)
    await page.bringToFront()
    await page.locator('#prompt').focus()
    await waitForSpeech(page)
    await page.evaluate(() => {
      window.sample = { cancellations: 0, errors: [], done: 0 }
      window.sky.listen((op, data) => {
        if (op === 'transcript' && data.ptt && data.final && data.text === '已取消语音输入') window.sample.cancellations++
        if (op === 'error' || (op === 'state' && data.phase === 'error')) window.sample.errors.push(data)
        if (op === 'state' && data.phase === 'done') window.sample.done++
      })
    })
    const key = (op) => execFileSync('xdotool', [op, 'Control_L', op, 'Shift_L', op, 'space'])
    key('keydown')
    try {
      await page.waitForSelector('#mic[aria-pressed=true]')
      await page.waitForTimeout(duration)
      assert.deepEqual(model.requests, [], 'nothing may be submitted while held')
    } finally {
      key('keyup')
    }
    await page.waitForFunction(() => window.sample.done || window.sample.cancellations || window.sample.errors.length)
    await page.waitForTimeout(2200)
    const sample = await page.evaluate(() => window.sample)
    console.log('Spotlight PTT', expected, sample, model.requests)
    assert.deepEqual(sample.errors, [])
    assert.equal(sample.cancellations, expected === 'stop' ? 1 : 0)
    assert.equal(sample.done, expected === 'stop' ? 0 : 1)
    assert.deepEqual(model.requests.map((goal) => voiceIntent(goal)?.target), expected === 'stop' ? [] : [expected])
  } finally {
    model.close()
    await app.close()
  }
}

const cases = [
  ['Change the color to Sunset', 'dusk'],
  ['把配色改成日落', 'dusk', 1],
  ['把配色改成日落，算了取消', 'stop', 1],
  ['把配色改成日落算了取消', 'stop', 1],
  ['把配色改成日落，算了取消', 'stop', 1.2],
  ['把配色改成日落，别改了', 'stop', 1],
  ['把配色改成日落，不对，改成森林', 'forest', 1],
]
for (const args of cases) {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-speech-'))
  try {
    await trial(dir, ...args)
  } catch (error) {
    console.error(args, error.message)
    process.exitCode = 1
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
