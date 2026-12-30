import test from 'node:test'
import assert from 'node:assert/strict'
import { standardTerm, termHints, termPairs } from '../src/terms.mjs'
import { requestText } from '../desktop/vision.mjs'
import { defaults } from '../src/session.mjs'

test('standardTerm maps a colloquial Windows app name and leaves real names alone', () => {
  assert.equal(standardTerm('画板', 'win32'), '画图')
  assert.equal(standardTerm(' 黑窗口 ', 'win32'), '命令提示符')
  assert.equal(standardTerm('我的电脑', 'win32'), '此电脑')
  assert.equal(standardTerm('画图', 'win32'), undefined)
  assert.equal(standardTerm('不存在的东西', 'win32'), undefined)
})

test('termHints surfaces colloquial words present in the goal, with notes', () => {
  const hints = termHints('打开画板，在黑窗口里看 ipconfig', 'win32')
  assert.ok(hints.some((h) => h.startsWith('画图')))
  assert.ok(hints.some((h) => h.startsWith('命令提示符')))
  assert.match(hints.find((h) => h.startsWith('画图')), /mspaint/)
})

test('termHints is suppressed when the goal already uses the standard name', () => {
  assert.deepEqual(termHints('打开画图', 'win32'), [])
  assert.deepEqual(termHints('打开画板，也就是画图', 'win32'), [])
  assert.deepEqual(termHints(''), [])
})

test('only app references produce planner hints, including longer aliases', () => {
  assert.deepEqual(termHints('打开画图板', 'win32'), ['画图'])
  assert.deepEqual(termPairs('打开画图板，在黑窗口里看 ipconfig', 'win32'), ['画图板→画图', '黑窗口→命令提示符'])
  assert.deepEqual(termPairs('打开画板', 'win32'), ['画板→画图'])
  assert.deepEqual(termPairs('打开画板', 'darwin'), [])
  for (const goal of ['选中画笔', '回复邮件', '打开邮件附件', '输入「打开画板」', '搜索名为“画板”的文件', 'type "open snip"']) {
    assert.deepEqual(termHints(goal, 'win32'), [], goal)
    assert.deepEqual(termPairs(goal, 'win32'), [], goal)
  }
})

test('termHints is a no-op off Windows and capped to stay cheap', () => {
  assert.deepEqual(termHints('打开画板', 'darwin'), [])
  assert.deepEqual(termHints('打开画板', 'linux'), [])
  assert.equal(termHints('画板 便签 邮箱 壁纸 计划任务 黑窗口', 'win32').length, 4)
})

test('only the most recent request supplies app names after a correction', () => {
  const goal = { originalRequest: '打开画板', revisions: ['打开便签', '改为打开黑窗口'] }
  assert.deepEqual(termHints(goal, 'win32'), ['命令提示符'])
  const payload = JSON.parse(requestText({ goal, config: defaults, history: [], memory: [], rounds: 1 }))
  assert.deepEqual(payload.currentRequest, goal)
  assert.deepEqual(payload.termHints, process.platform === 'win32' ? ['命令提示符'] : undefined)
})

test('requestText injects termHints for the normal planner only, never reviewers', () => {
  const base = { config: defaults, history: [], memory: [], rounds: 1 }
  const winOnly = process.platform === 'win32'
  const normal = JSON.parse(requestText({ ...base, goal: '打开画板' }))
  assert.equal(Array.isArray(normal.termHints), winOnly)
  if (winOnly) assert.ok(normal.termHints.some((h) => h.startsWith('画图')))

  const reviewer = JSON.parse(requestText({ ...base, goal: '打开画板', reviewing: true }))
  assert.equal(reviewer.termHints, undefined)
})
