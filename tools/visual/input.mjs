import { setTimeout as delay } from 'node:timers/promises'
import { toPoint } from '../../src/actions.mjs'
import { shortcuts } from './plan.mjs'
import { batchBoundary } from './view.mjs'

async function pressGameKey(keyboard, keyName, check) {
  await keyboard.down(keyName)
  try {
    await delay(55)
    check()
  } finally {
    await keyboard.up(keyName).catch(() => {})
  }
}

async function press(page, rect, a, board, check) {
  const { mouse, keyboard } = page
  const point = toPoint(a, rect)
  switch (a.name) {
    case 'key':
      return board ? pressGameKey(keyboard, shortcuts[a.key], check) : keyboard.press(shortcuts[a.key])
    case 'type':
      return board ? pressGameKey(keyboard, a.text, check) : keyboard.insertText(a.text)
    case 'move':
      return mouse.move(point.x, point.y)
    case 'click':
    case 'rightClick':
    case 'doubleClick':
      return mouse.click(point.x, point.y, {
        button: a.name === 'rightClick' ? 'right' : 'left',
        clickCount: a.name === 'doubleClick' ? 2 : 1,
      })
    case 'scroll': {
      if (a.x != null) {
        await mouse.move(point.x, point.y)
        await delay(15)
      }
      check()
      const dx = a.dx || 0,
        dy = a.dy || 0
      if (Math.abs(dx) < 120 && Math.abs(dy) < 120) return mouse.wheel(dx, dy)
      for (let s = 0; s < 3; s++) {
        check()
        await mouse.wheel(Math.round(dx / 3), Math.round(dy / 3))
        if (s < 2) await delay(20)
      }
      return
    }
    case 'drag': {
      const end = toPoint({ x: a.x2, y: a.y2 }, rect)
      await mouse.move(point.x, point.y)
      check()
      await mouse.down()
      try {
        check()
        await mouse.move(end.x, end.y, { steps: 6 })
      } finally {
        await mouse.up()
      }
      return
    }
    default:
      throw Error('Unsupported tab input')
  }
}

export async function execute({ page, rect, steps, board, frame, capture, check, signal, synchronize, recheckTarget, record }) {
  if (synchronize) await synchronize()
  let prevFrame = frame
  let anchor = null
  for (const [i, a] of steps.entries()) {
    if (i) await delay(55, undefined, { signal })
    check()
    if (!board && i > 0) {
      const latest = await capture()
      const reason = batchBoundary(frame, prevFrame, latest, a, anchor)
      if (reason) return { reason, frame: latest }
      prevFrame = latest
    }
    if (recheckTarget && !(await recheckTarget(a))) return { reason: 'stale AX target', frame: await capture() }
    check()
    await press(page, rect, a, board, check)
    if (a.x != null && a.y != null) anchor = { x: a.x, y: a.y }
    record(a)
    if (!board && (a.name === 'scroll' || a.key === 'enter' || a.name === 'drag')) break
  }
  return null
}
