const params = new URLSearchParams(location.search)
const langParam = (params.get('lang') || '').toLowerCase()
const lang = langParam.startsWith('zh')
  ? 'zh'
  : langParam.startsWith('es')
    ? 'es'
    : langParam.startsWith('pt')
      ? 'pt'
      : 'en'
const pick = (en, zh, es, pt) => (lang === 'zh' ? zh : lang === 'es' ? es : lang === 'pt' ? pt : en)
const displayLabel = params.get('display') || ''
const prefix = displayLabel ? displayLabel + ' · ' : ''
const hint = document.getElementById('hint')
const fullScreenBtn = document.getElementById('fullScreenBtn')
const box = document.getElementById('box')

hint.textContent =
  prefix +
  pick(
    'Drag to select workspace · Esc cancels',
    '拖动框选工作区 · 按 Esc 取消',
    'Arrastra para elegir un área · Esc cancela',
    'Arraste para selecionar a área · Esc cancela',
  )
fullScreenBtn.textContent = pick('Full Screen', '恢复全屏', 'Pantalla completa', 'Tela cheia')

fullScreenBtn.addEventListener('pointerdown', (e) => {
  e.stopPropagation()
})
fullScreenBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  window.selection.finish({ fullScreen: true })
})

let start = null

function point(e) {
  return {
    x: Math.round(Math.max(0, Math.min(innerWidth, e.clientX))),
    y: Math.round(Math.max(0, Math.min(innerHeight, e.clientY))),
  }
}

function draw(e) {
  const end = point(e)
  const region = {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  }
  Object.assign(box.style, {
    left: region.x + 'px',
    top: region.y + 'px',
    width: region.width + 'px',
    height: region.height + 'px',
  })
  hint.textContent =
    region.width +
    ' × ' +
    region.height +
    '  ·  ' +
    pick('Esc cancels', '按 Esc 取消', 'Esc cancela', 'Esc cancela')
  return region
}

document.body.onpointerdown = (e) => {
  if (e.button !== 0 || e.target.closest('.bar')) return
  start = point(e)
  document.body.setPointerCapture(e.pointerId)
  document.body.classList.add('drag')
  box.hidden = false
  draw(e)
}

document.body.onpointermove = (e) => {
  if (start) draw(e)
}

document.body.onpointerup = (e) => {
  if (!start) return
  const region = draw(e)
  start = null
  if (region.width < 120 || region.height < 80) {
    hint.textContent = pick(
      'Select at least 120 × 80',
      '请至少框选 120 × 80 的区域',
      'Selecciona al menos 120 × 80',
      'Selecione pelo menos 120 × 80',
    )
    return
  }
  window.selection.finish(region)
}

document.onkeydown = (e) => {
  if (e.key === 'Escape') window.selection.finish(null)
}
