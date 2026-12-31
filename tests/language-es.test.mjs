import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actionFormatError } from '../src/actions.mjs'
import { buildTrayMenuTemplate } from '../desktop/tray.mjs'
import { voiceIntent, voiceLabel, voicePreview, cancelled, unfinished } from '../desktop/voice-intent.mjs'
import { pendingRepair } from '../desktop/speech.mjs'
import { shortcut, withdrawn, planLocal } from '../src/local.mjs'

async function loadLanguage(searchLang, navLang = 'en-US') {
  const prev = {
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  }
  const restore = (name, desc) => {
    if (desc) Object.defineProperty(globalThis, name, desc)
    else delete globalThis[name]
  }
  try {
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { search: searchLang ? '?lang=' + searchLang : '' },
    })
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: () => null },
    })
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { language: navLang },
    })
    return await import(`../ui/language.mjs?es-test=${searchLang}-${navLang}-${Math.random()}`)
  } finally {
    restore('location', prev.location)
    restore('localStorage', prev.localStorage)
    restore('navigator', prev.navigator)
  }
}

test('model compatibility messages explain what to do in the selected language', async () => {
  for (const [locale, next] of [
    ['zh-CN', '请尝试其他模型'],
    ['en', 'Try another model'],
    ['es-419', 'Prueba otro'],
    ['pt-BR', 'Tente outro'],
  ]) {
    const { t, probeMessage } = await loadLanguage(locale)
    const setup = probeMessage('actionFormat', 'proxy', 'chat')
    const task = t(actionFormatError)
    assert.notEqual(setup, task)
    for (const message of [setup, task]) {
      assert.ok(message.includes(next), message)
      assert.doesNotMatch(message, /actions|json/i)
    }
  }
})

test('an incompatible CLI is not reported as a network problem in any language', async () => {
  for (const [locale, next] of [
    ['zh-CN', '更新'],
    ['en', 'Update both'],
    ['es-419', 'Actualiza ambos'],
    ['pt-BR', 'Atualize ambos'],
  ]) {
    const { probeMessage } = await loadLanguage(locale)
    assert.ok(probeMessage('cliIncompatible', 'opencode-cli').includes(next), locale)
  }
})

test('numbered control feedback and the last hit-test failure keep the UI language and reason', async () => {
  const feedback = '已标出 2 个控件编号，请说“点击编号 1”或“圈出编号 1”'
  const blocked = '目标实时复检未通过 (context_mismatch)'
  const partial = feedback.replace('控件编号', '控件编号（已按阅读顺序显示前 2 个）')
  for (const [locale, failure, first] of [
    ['en', 'Could not verify', 'First 2'],
    ['es-419', 'No se pudo verificar', 'Primeros 2'],
    ['pt-BR', 'Não foi possível verificar', 'Primeiros 2'],
  ]) {
    const { t } = await loadLanguage(locale)
    assert.ok(t(blocked).startsWith(failure))
    assert.ok(t(blocked).endsWith('(context_mismatch)'))
    assert.match(t(feedback), /2.*click 1.*mark 1/)
    assert.doesNotMatch(t(feedback), /\p{Script=Han}/u)
    assert.ok(t(partial).startsWith(first))
    assert.equal(t('Quoted ' + blocked), 'Quoted ' + blocked)
  }
  const { t } = await loadLanguage('zh')
  assert.equal(t(feedback), feedback)
  assert.equal(t(blocked), blocked)
})

test('es-419 locale detection supports es, es-419, es-AR and navigator fallback', async () => {
  const esExplicit = await loadLanguage('es')
  assert.equal(esExplicit.lang, 'es')
  assert.equal(esExplicit.es, true)
  assert.equal(esExplicit.en, true)

  const esLatam = await loadLanguage('es-419')
  assert.equal(esLatam.lang, 'es')
  assert.equal(esLatam.es, true)

  const esNav = await loadLanguage('', 'es-AR')
  assert.equal(esNav.lang, 'es')
  assert.equal(esNav.es, true)

  const enMod = await loadLanguage('en', 'en-US')
  assert.equal(enMod.lang, 'en')
  assert.equal(enMod.es, false)
  assert.equal(enMod.en, true)

  const zhMod = await loadLanguage('zh-CN', 'es-MX')
  assert.equal(zhMod.lang, 'zh')
  assert.equal(zhMod.es, false)
  assert.equal(zhMod.en, false)
})

test('es-419 translates core UI copy, dynamic messages, and falls back without leaking Chinese', async () => {
  const es = await loadLanguage('es-419')
  assert.equal(es.t('欢迎使用'), 'Bienvenido a')
  assert.equal(es.t('一键体验'), 'Probar la demo')
  assert.equal(es.t('正在聆听…'), 'Escuchando…')
  assert.equal(es.t('DeepSeek 请求失败 (HTTP 401)'), 'Falló la solicitud a DeepSeek (HTTP 401). Revisa la clave de API, acceso y cuota.')
  assert.equal(es.t('点击 100,200'), 'Clic 100,200')
  assert.equal(es.connectionMessage('Enter a valid API key.'), 'Ingresa una clave de API válida.')
  assert.equal(es.probeMessage('key'), 'El proveedor rechazó esta clave. Pega una clave de API válida.')
  assert.equal(
    es.probeMessage('visionRequest', 'proxy', 'responses'),
    'El endpoint personalizado rechazó la prueba de imagen de Responses. Revisa el ID del modelo o cambia el protocolo de API a Chat Completions e inténtalo de nuevo.',
  )
  assert.equal(es.pick('EN', 'ZH', 'ES'), 'ES')
})

test('es-419 translates errors built at runtime, including their field names', async () => {
  const { t } = await loadLanguage('es-419')
  assert.equal(t('第 3 步目标控件不能为空'), 'Completa «Control de destino (paso 3)».')
  assert.equal(t('第 2 步格式无效'), 'El paso 2 tiene un formato no válido.')
  assert.equal(t('模型请求失败 (HTTP 429)，请检查模型名称、权限和额度'), 'Falló la solicitud al modelo (HTTP 429). Revisa el nombre del modelo, el acceso y la cuota.')
  assert.equal(t('风险护栏已拦下：高风险操作'), 'La protección de riesgos bloqueó esta acción: acción de alto riesgo')
  assert.equal(t('编号 12 超出有效范围（1–9），请重新确认或说“显示编号”'), 'El número 12 está fuera de rango (1–9). Revísalo o di «show numbers».')
  assert.equal(t('Anthropic 45 秒内没有响应'), 'Anthropic no respondió en 45 segundos.')
  // An unknown field name is left alone rather than half translated.
  assert.equal(t('未知字段不能为空'), '未知字段不能为空')
})

test('es-419 covers every English translation entry in ui/language.mjs', () => {
  const src = readFileSync(new URL('../ui/language.mjs', import.meta.url), 'utf8')
  const enMatch = src.match(/const translations = \{([\s\S]*?)\r?\n\}/)
  const esMatch = src.match(/const spanishTranslations = \{([\s\S]*?)\r?\n\}/)
  assert.ok(enMatch, 'translations block missing')
  assert.ok(esMatch, 'spanishTranslations block missing')
  const enMap = new Function('return {' + enMatch[1] + '\n}')()
  const esMap = new Function('return {' + esMatch[1] + '\n}')()
  const missing = [...new Set(Object.values(enMap))].filter((val) => !Object.hasOwn(esMap, val))
  assert.deepEqual(missing, [])
})

test('tray menu renders 4-row Spanish labels when language is es', () => {
  const items = buildTrayMenuTemplate({ en: 'es' })
  assert.deepEqual(
    items.map((i) => i.label),
    ['Mostrar / Ocultar Valen Skydive', 'Seleccionar área…', 'Ajustes…', 'Salir'],
  )
})

test('Spanish voice intents, safety filters, local shortcuts, and repairs work across regional variants', () => {
  // Neutral LatAm, Argentine voseo, and Spain phrasings
  assert.equal(voiceIntent('haz clic en Favorito')?.target, 'star')
  assert.equal(voiceIntent('hacé clic en Favorito')?.target, 'star')
  assert.equal(voiceIntent('pincha en Favorito')?.target, 'star')
  assert.equal(voiceIntent('encierra Favorito')?.gesture, 'mark')
  assert.equal(voiceIntent('encerrá Favorito')?.gesture, 'mark')
  assert.equal(voiceIntent('poné atardecer')?.target, 'dusk')
  assert.equal(voiceIntent('cambia el tema a bosque')?.target, 'forest')
  assert.equal(voiceIntent('usa cielo')?.target, 'sea')
  assert.equal(voiceLabel('clic en Configuración')?.label, 'Configuración')
  assert.equal(voicePreview('haz clic en Favorito y luego en Configuración')?.key.startsWith('sequence:'), true)

  // Sensitive Spanish terms must never bypass review via localOnly
  for (const risky of ['clic en Contraseña', 'hacé clic en Pagar', 'pincha en Eliminar cuenta', 'pulsa Enviar', 'tocá Borrar', 'clic en Dirección', 'clic en Código']) {
    assert.equal(voiceLabel(risky), null, 'Expected safety block for: ' + risky)
  }

  // Shortcuts, Unicode word boundaries, and repair cues
  assert.deepEqual(shortcut('nueva pestaña'), { name: 'key', key: 'primary+t' })
  assert.deepEqual(shortcut('deshacer'), { name: 'key', key: 'primary+z' })
  assert.deepEqual(shortcut('bajá un poco'), { name: 'scroll', dy: 200 })
  assert.deepEqual(shortcut('sube'), { name: 'scroll', dy: -380 })
  assert.deepEqual(shortcut('limpiar marcas'), { name: 'clear' })
  assert.equal(withdrawn('pará'), true)
  assert.equal(withdrawn('esperá'), true)
  assert.equal(withdrawn('cancelá'), true)
  assert.equal(withdrawn('mejor no'), true)
  assert.equal(cancelled('esperá'), true)
  assert.equal(unfinished('hacé clic en'), true)
  assert.equal(pendingRepair('en realidad', 1000, 0), true)
  assert.equal(pendingRepair('perdón', 1000, 0), true)
})

test('mar selects the sea theme only as a separate word', () => {
  const anchors = { sea: { x: 100, y: 120 }, forest: { x: 800, y: 120 } }
  for (const text of ['Mark the forest theme', 'Marca el tema bosque', 'Marcá el tema bosque']) {
    const [action] = planLocal(text, anchors)
    assert.equal(action.name, 'mark', text)
    assert.equal(action.x, anchors.forest.x, text)
  }
  assert.equal(planLocal('Cambia a mar', anchors)[0].x, anchors.sea.x)
})

test('Spanish demo runs all three steps (theme, title, and Favorite ring) via planLocal', async () => {
  const es = await loadLanguage('es-419')
  const anchors = {
    dusk: { x: 120, y: 120 },
    forest: { x: 160, y: 120 },
    title: { x: 300, y: 200 },
    star: { x: 420, y: 120 },
  }
  const sunsetPrompt = [es.t('把配色换成日落'), es.t('把标题改成 Golden Hour'), es.t('圈出收藏按钮')].join(' y luego ')
  const sunsetActions = planLocal(sunsetPrompt, anchors)
  assert.deepEqual(
    sunsetActions.map((a) => (a.name === 'type' ? `${a.name}:${a.text}` : a.name)),
    ['click', 'click', 'key', 'type:Golden Hour', 'mark', 'done'],
  )
  assert.equal(sunsetActions[0].x, anchors.dusk.x)
  assert.equal(sunsetActions[4].x, anchors.star.x)

  const forestPrompt = [es.t('把配色换成森林'), es.t('把标题改成 Pine Trails'), es.t('圈出收藏按钮')].join(' y luego ')
  const forestActions = planLocal(forestPrompt, anchors)
  assert.deepEqual(
    forestActions.map((a) => (a.name === 'type' ? `${a.name}:${a.text}` : a.name)),
    ['click', 'click', 'key', 'type:Pine Trails', 'mark', 'done'],
  )
  assert.equal(forestActions[0].x, anchors.forest.x)
  assert.equal(forestActions[4].x, anchors.star.x)
})

test('ordinary uses of "para" do not cancel commands while standalone stops still do', () => {
  for (const innocent of [
    'Busca un vuelo para mañana',
    'Escribe una nota para Ana',
    'Abre la configuración para cambiar el idioma',
    'Busca un vuelo para',
  ]) {
    assert.equal(withdrawn(innocent), false, 'withdrawn falsely matched: ' + innocent)
    assert.equal(cancelled(innocent), false, 'cancelled falsely matched: ' + innocent)
  }
  for (const stop of ['para', 'Para.', 'pará', 'por favor pará', 'no, para']) {
    assert.equal(withdrawn(stop), true, 'withdrawn missed stop: ' + stop)
    assert.equal(cancelled(stop), true, 'cancelled missed stop: ' + stop)
  }
})
