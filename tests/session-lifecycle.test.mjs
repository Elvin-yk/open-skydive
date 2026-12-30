import test from 'node:test'
import assert from 'node:assert/strict'
import { Session, defaults } from '../src/session.mjs'
import { parseResult } from '../src/actions.mjs'

// Model and desktop are fixtures. Session owns all stop, retry and completion decisions.
const response = a => parseResult(JSON.stringify({ actions: [a] }))
const create = (host, onReview = (s, id) => s.review(id, true), policy = 'smart') => {
  const session = new Session({ focusToken: () => 42, ...host }, state => {
    if (state.phase === 'review') queueMicrotask(() => onReview(session, state.id))
  })
  session.config = { ...defaults, desktop: true, mode: 'vision', quick: false, countdown: false, askPolicy: policy }
  return session
}

test('只读问题可以在没有输入动作时回答', async () => {
  const session = create({
    async plan(task) {
      await task.observeAfterInput(async () => 'title-july', String)
      return response({ name: 'done', text: '当前标题是七月报表' })
    },
    perform() { assert.fail('只读问题不应执行输入') },
  })
  await session.submit('当前表格标题是什么？')
  assert.equal(session.state.phase, 'done')
  assert.match(session.state.text, /七月报表/)
})

for (const [goal, text] of [
  ['点击保存按钮', '已完成'],
  ['把这个文档保存一下', '已完成'],
  ['请把表格的标题改成八月报表', '已完成'],
  ['Could you save this file?', 'Done'],
  ['Could you delete this file?', '已完成'],
  ['Type "Ready?"', 'Typed it.'],
  ['请点击“继续？”', '已点击'],
  ['Haz clic en Guardar', 'Listo'],
  ['Clique em Salvar', 'Concluído'],
]) {
  test('reject an unsupported completion and keep it out of memory · ' + goal, async () => {
    const session = create({
      async plan(task) {
        await task.observeAfterInput(async () => 'sheet', String)
        return response({ name: 'done', text })
      },
      perform() { assert.fail('unexpected dispatch') },
    })
    await session.submit(goal)
    assert.equal(session.state.phase, 'error')
    assert.match(session.state.text, /尚未执行操作/)
    assert.deepEqual(session.memory, [])
  })
}

for (const mode of ['dx', 'dy', 'keys']) {
  test('stop alternating inputs before dispatch and wait for explicit resume · ' + mode, async () => {
    let calls = 0
    let resumed = false
    const sent = []
    const session = create({
      async plan(task) {
        calls++
        await task.observeAfterInput(async () => resumed ? 'correct' : 'page-' + (sent.length % 2), String)
        if (resumed || calls > 8) return response({ name: 'done', text: 'Finished' })
        return response(mode === 'keys'
          ? { name: 'key', key: sent.length % 2 ? 'down' : 'up' }
          : { name: 'scroll', [mode]: sent.length % 2 ? 300 : -300 })
      },
      perform(a) { sent.push(a) },
    })
    await session.submit('Find July totals')
    assert.equal(session.state.phase, 'paused')
    assert.equal(session.state.stall.status, 'pause')
    assert.equal(calls, 4)
    assert.equal(sent.length, 2)
    resumed = true
    await session.resume()
    assert.equal(session.state.phase, 'done')
    assert.equal(sent.length, 2)
  })
}

test('a read-only answer beginning with a past participle is preserved', async () => {
  const session = create({
    async plan() { return response({ name: 'done', text: 'Saved searches and Downloads' }) },
  })
  await session.submit('List the folders')
  assert.equal(session.state.progress.receipt.answerText, 'Saved searches and Downloads')
})

test('preview mode never turns a model receipt into a successful memory', async () => {
  const session = create({
    async plan() { return response({ name: 'done', text: 'Done' }) },
    perform() { assert.fail('unexpected input') },
  })
  session.config.dryRun = true
  await session.submit('Click Save')
  assert.match(session.state.text, /未执行真实输入/)
  assert.equal(session.state.progress.receipt.verification, 'preview')
  assert.deepEqual(session.memory, [])
})

test('a literal button label stays an answer in desktop and preview modes', async () => {
  for (const [dryRun, goal] of [
    [false, 'What does the button say?'], [true, 'What does the button say?'],
    [false, '这个按钮上写着什么？'], [true, '¿Qué dice el botón?'], [false, 'O que diz o botão?'],
  ]) {
    const session = create({ plan: async () => response({ name: 'done', text: '已完成' }) })
    session.config.dryRun = dryRun
    await session.submit(goal)
    assert.equal(session.state.text, '已完成')
    assert.equal(session.state.fromModel, true)
    assert.equal(session.state.progress.receipt.mode, 'answer')
    assert.equal(session.state.progress.receipt.answerText, '已完成')
    assert.notEqual(session.state.progress.receipt.verification, 'verified')
  }
})

test('a polite request is not a label even when the verb is unfamiliar', async () => {
  for (const [dryRun, goal] of [
    [true, 'Could you delete this file?'], [true, 'Can you archive it?'], [false, 'Can you archive it?'],
  ]) {
    const session = create({ plan: async () => response({ name: 'done', text: '已完成' }) })
    session.config.dryRun = dryRun
    await session.submit(goal)
    assert.match(session.state.text, dryRun ? /未执行真实输入/ : /未执行操作/)
    assert.equal(session.state.answer, undefined)
    assert.ok(!session.memory.some(entry => entry.result === '已完成'))
  }
})
