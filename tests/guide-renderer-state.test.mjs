import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideRenderer } from './fixtures/guide/renderer.mjs'

test('the browser guide shows a next-step instruction when the goal is submitted', async () => {
  const f = await guideRenderer({ native: false })
  f.toggle()
  f.button('teachNext').dispatch('click')
  f.find((node) => node.tagName === 'INPUT').value = 'Show me how to switch the theme'
  f.find((node) => node.tagName === 'FORM').dispatch('submit', { preventDefault() {} })
  assert.equal(f.find((node) => node.className === 'osg-status-line').hidden, false)
  assert.match(f.find((node) => node.className === 'osg-message').textContent, /Guide mode highlights/)
})

test('stopping a guide closes it and the native acknowledgement does not reopen it', async () => {
  const f = await guideRenderer()
  f.toggle()
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  assert.equal(f.ui.getState().status, 'suggestions')
  f.button('stop').dispatch('click')
  assert.equal(f.slot.hidden, true)
  await f.settle()
  assert.equal(f.guide.getState().active, false)
  assert.equal(f.slot.hidden, true)
  f.toggle()
  assert.equal(f.slot.hidden, false)
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  assert.equal(f.ui.getState().status, 'suggestions')
})

test('external exits remain visible and dismissing an exit keeps the panel closed', async () => {
  const f = await guideRenderer()
  f.toggle()
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  f.toggle() // Manually collapse the still-active suggestion panel.
  f.guide.revoke('revoked')
  f.deliver()
  assert.equal(f.slot.hidden, false)
  assert.equal(f.ui.getState().reason, 'revoked')
  f.button('stop').dispatch('click') // Inactive: this is the Dismiss action.
  await f.settle()
  assert.equal(f.slot.hidden, true)
})


test('Escape closes the guide and the native exit does not reopen it', async () => {
  const f = await guideRenderer()
  f.toggle()
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  f.escape()
  assert.equal(f.slot.hidden, true)
  await f.settle()
  assert.equal(f.slot.hidden, true)
  assert.equal(f.guide.getState().active, false)
})

test('an unexpected request error still opens the guide and shows its status', async () => {
  const f = await guideRenderer({ suggestionError: Error('Model unavailable') })
  await assert.rejects(f.guide.askWindowSuggestions({ language: 'en' }), /Model unavailable/)
  f.deliver()
  assert.equal(f.slot.hidden, false)
  assert.equal(f.ui.getState().status, 'error')
  assert.equal(f.find((node) => node.className === 'osg-message').textContent, 'Model unavailable')
})

test('an explicit reopen before the dismissal acknowledgement stays open and ready', async () => {
  const f = await guideRenderer()
  f.toggle()
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  f.button('stop').dispatch('click')
  assert.equal(f.slot.hidden, true)
  f.toggle()
  assert.equal(f.slot.hidden, false)
  await f.settle()
  assert.equal(f.slot.hidden, false)
  assert.equal(f.ui.getState().status, 'ready')
  assert.equal(f.ui.getState().active, false)
  assert.equal(f.guide.getState().active, false)
  assert.equal(f.requests.length, 1, 'reopening does not request suggestions again')
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  assert.equal(f.requests.length, 2)
  assert.equal(f.ui.getState().status, 'suggestions')
})

test('a late dismissal leaves practice available after desktop access is revoked', async () => {
  const f = await guideRenderer({ desktop: false })
  f.guide.revoke('revoked')
  await f.settle()
  f.button('stop').dispatch('click')
  f.toggle()
  await f.settle()
  assert.equal(f.slot.hidden, false)
  assert.equal(f.button('teachNext').disabled, false)
  assert.equal(f.button('suggestWindow').disabled, false)
  f.button('suggestWindow').dispatch('click')
  assert.equal(f.ui.getState().status, 'suggestions')
  assert.equal(f.requests.length, 0)
})

test('an external revocation after a dismissal and explicit reopen is still visible', async () => {
  const f = await guideRenderer()
  f.toggle()
  f.button('suggestWindow').dispatch('click')
  await f.settle()
  f.button('stop').dispatch('click')
  f.toggle()
  f.guide.revoke('revoked')
  await f.settle()
  assert.equal(f.slot.hidden, false)
  assert.equal(f.ui.getState().reason, 'revoked')
})
