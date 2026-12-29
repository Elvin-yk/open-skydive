import { t } from './language.mjs'
import { paint } from './art.mjs'
import { toPoint, delay, tween } from '../src/actions.mjs'
import { defaultPoster } from '../src/canvas-state.mjs'
import { ink } from './ink.mjs'

const byId = (id) => document.getElementById(id)
const scene = byId('scene'),
  title = byId('title'),
  cursor = byId('cursor')
const star = byId('star'),
  layer = byId('ink')
const poster = document.querySelector('.poster')
let position = { x: 110, y: 100 },
  focused = null,
  resetVersion = 0,
  cursorTimer

function setTitle() {
  const units = Array.from(title.value).reduce((n, c) => n + (/[\u2e80-\uffff]/.test(c) ? 1 : 0.52), 0)
  title.style.fontSize = 'min(' + Math.min(9.3, 54 / Math.max(units, 1)) + 'cqw,23cqh)'
}
function setStar(on) {
  star.setAttribute('aria-pressed', on)
  star.querySelector('span').textContent = t(on ? '已收藏' : '收藏')
}
function theme(name) {
  poster.dataset.theme = name
  for (const b of scene.querySelectorAll('.swatches button')) {
    b.setAttribute('aria-pressed', String(b.dataset.target === name))
  }
  paint(byId('art'), name)
  const firstIdea = byId('ideas')?.firstElementChild
  if (firstIdea) {
    firstIdea.dataset.prompt = t('把配色换成' + (name === 'dusk' ? '松林' : '日落'))
    if (firstIdea.lastChild) firstIdea.lastChild.textContent = t(name === 'dusk' ? '换成松林' : '换成日落')
  }
  const firstSceneChip = byId('sceneExamples')?.firstElementChild
  if (firstSceneChip && byId('stage') && !byId('stage').hidden) {
    const prompt = t('把配色换成' + (name === 'dusk' ? '松林' : '日落'))
    firstSceneChip.dataset.prompt = prompt
    firstSceneChip.textContent = prompt
  }
}

export function anchors() {
  const box = scene.getBoundingClientRect()
  if (!box.width) return
  return Object.fromEntries(
    [...scene.querySelectorAll('[data-target]')].map((el) => {
      const r = el.getBoundingClientRect()
      return [
        el.dataset.target,
        {
          x: Math.round((1000 * (r.left + r.width / 2 - box.left)) / box.width),
          y: Math.round((1000 * (r.top + r.height / 2 - box.top)) / box.height),
          width: Math.round((1000 * (r.width + 7)) / box.width),
          height: Math.round((1000 * (r.height + 7)) / box.height),
        },
      ]
    }),
  )
}
export function canvasControls() {
  return {
    ...anchors(),
    selected: poster.dataset.theme,
    themeLabel: scene.querySelector('.swatches button[aria-pressed="true"]')?.textContent.trim(),
    currentTitle: title.value,
    titleLimit: title.maxLength,
    favorite: star.getAttribute('aria-pressed') === 'true',
    hasAnnotations: layer.childElementCount > 0,
    resetVersion,
    focusedTarget: focused?.dataset.target ?? null,
  }
}

export function bounds() {
  const { x, y, width, height } = scene.getBoundingClientRect()
  return { x: Math.ceil(x), y: Math.ceil(y), width: Math.floor(width), height: Math.floor(height) }
}

export function setupLab(takeover, update) {
  theme(defaultPoster.selected)
  setTitle()
  for (const b of scene.querySelectorAll('.swatches button')) b.onclick = () => theme(b.dataset.target)
  star.onclick = () => {
    setStar(star.getAttribute('aria-pressed') !== 'true')
    update(anchors())
  }
  byId('reset').onclick = () => {
    title.value = defaultPoster.currentTitle
    setTitle()
    theme(defaultPoster.selected)
    setStar(defaultPoster.favorite)
    layer.replaceChildren()
    cursor.hidden = true
    focused = null
    resetVersion++
    update(anchors())
  }
  byId('clear').onclick = () => layer.replaceChildren()
  title.oninput = setTitle
  title.onfocus = () => {
    focused = title
  }
  new MutationObserver(() => {
    byId('clear').hidden = !layer.childElementCount
  }).observe(layer, { childList: true })
  new ResizeObserver(() => update(anchors())).observe(scene)
  for (const event of ['pointerdown', 'pointermove', 'keydown', 'wheel']) {
    scene.addEventListener(
      event,
      (e) => {
        if (e.isTrusted && (event !== 'pointermove' || Math.hypot(e.movementX, e.movementY) > 1)) takeover()
      },
      { passive: true },
    )
  }
}

export function cancelLab() {
  cursor.hidden = true
  clearTimeout(cursorTimer)
}
export async function perform(a, cfg, signal) {
  signal.throwIfAborted()
  if (['mark', 'arrow', 'draw', 'clear'].includes(a.name)) {
    ink(layer, a, 18000)
    return
  }
  const box = bounds()
  if (a.x != null) {
    const dest = toPoint(a, { ...box, x: 0, y: 0 })
    clearTimeout(cursorTimer)
    cursor.hidden = false
    cursor.classList.remove('flash')
    const place = (p) => {
      cursor.style.left = p.x + 'px'
      cursor.style.top = p.y + 'px'
      position = p
    }
    // Fast clicks match the native driver's direct movement. Explicit move
    // actions and the teaching speeds still show the cursor's full path.
    if (cfg.speed === 'fast' && a.name === 'click') {
      place(dest)
      await delay(12, signal)
    } else await tween(position, dest, cfg.speed, signal, place)
    signal.throwIfAborted()
    cursorTimer = setTimeout(() => {
      cursor.hidden = true
    }, 650)
    if (a.name === 'move') return
    const hit = document
      .elementsFromPoint(dest.x + box.x, dest.y + box.y)
      .find((el) => scene.contains(el) && el.matches('button[data-target],input[data-target]'))
    if (!hit) throw Error('位置没有可操作的控件，请重试')
    if (!['click', 'doubleClick'].includes(a.name)) throw Error('此操作仅适用于主屏幕')
    cursor.classList.add('flash')
    focused = hit
    hit.click()
    if (hit === title) {
      const end = title.value.length
      title.setSelectionRange(end, end)
      if (a.name === 'doubleClick') title.setSelectionRange(0, end)
    }
    await delay(140, signal)
    return
  }
  if (focused !== title) throw Error('请先点击海报标题')
  if (a.name === 'key' && a.key === 'primary+a') title.setSelectionRange(0, title.value.length)
  else if (a.name === 'type') {
    const { value, selectionStart, selectionEnd, maxLength } = title
    const next = value.slice(0, selectionStart) + a.text + value.slice(selectionEnd)
    if (Array.from(next).length > maxLength) throw Error('海报标题太长，请缩短后重试')
    title.setRangeText(a.text, selectionStart, selectionEnd, 'end')
    setTitle()
  } else if (a.name === 'key' && a.key === 'enter') {
    focused = null
  } else throw Error('此操作仅适用于主屏幕')
}
