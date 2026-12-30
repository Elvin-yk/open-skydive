import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { PttSession } from '../desktop/ptt.mjs'
import { SpeechPool } from '../desktop/speech-pool.mjs'

class FakeWorker extends EventEmitter {
  postMessage(message) {
    if (message.type === 'drain') queueMicrotask(() => this.emit('message', { generation: message.generation, drained: true }))
    if (message.type === 'close') queueMicrotask(() => this.emit('exit', 0))
  }
}

test('offline Portuguese PTT retains the lexical numeral um instead of suppressing an English filler', async () => {
  for (const fixture of [
    { language: 'pt', parts: ['dois'], expected: ['dois'] },
    { language: 'pt', parts: ['um'], expected: ['um'] },
    { language: 'pt', parts: ['um', 'um'], expected: ['um um'] },
    { language: 'pt-BR', parts: ['capítulo', 'Um.'], expected: ['capítulo Um.'] },
    { language: 'en', parts: ['um'], expected: [] },
    { language: 'pt', parts: ['umm'], expected: [] },
    { language: 'pt', parts: ['[BLANK_AUDIO]'], expected: [] },
  ]) {
    const literal = []
    const pool = new SpeechPool(FakeWorker)
    const ptt = new PttSession()
    const id = ptt.begin(1, null, (text) => { literal.push(text); return true })
    try {
      pool.start({ path: 'fixture', pack: 'multilingual', language: fixture.language, onText: (...args) => ptt.onTranscript(...args) })
      for (const text of fixture.parts) {
        const onsetId = ptt.onset()
        pool.push(new Float32Array(320).fill(0.03), onsetId)
        pool.worker.emit('message', { generation: pool.run.generation, text, final: true, onsetId })
      }
      const result = await ptt.commit(id, { drain: () => pool.drain() })
      assert.deepEqual(literal, fixture.expected, JSON.stringify(fixture))
      assert.equal(result.committed, fixture.expected.length > 0)
    } finally {
      await pool.shutdown()
    }
  }
})
