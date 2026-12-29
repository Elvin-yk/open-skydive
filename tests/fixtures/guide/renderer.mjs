// Evaluate the actual app renderer bindings and native oneShotGuide IPC handler
// with the same lightweight DOM/screen fixtures used by guide.test.mjs.
// No Electron, provider requests, desktop input, or screen capture are required.
import { readFileSync } from 'node:fs'
import { controlHandlers } from '../../helpers/control-handlers.mjs'
import { createOneShotGuide } from '../../../desktop/one-shot-guide.mjs'
import { mountOneShotGuide } from '../../../ui/one-shot-guide.mjs'
import { createGuideFixture, createMockDocument } from './scenarios.mjs'

const renderer = readFileSync(new URL('../../../ui/app.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
const host = readFileSync(new URL('../../../desktop/main.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
function between(src, start, end) {
  const from = src.indexOf(start)
  const to = src.indexOf(end, from + start.length)
  if (from < 0 || to < 0) throw Error('One-shot guide wiring changed; update fixture')
  return src.slice(from + start.length, to)
}
const bindings = between(renderer, 'function bindOneShotGuide() {', '\n}\n\nfunction bindMicStatus()')
const event = between(renderer, "case 'oneShotGuideState':", "case 'voiceReadiness':").replace(/\bbreak\s*$/, '')
const escapeGuide = between(renderer, "if ($('oneShotGuideSlot') && !$('oneShotGuideSlot').hidden) {", 'if (workflowsOpen) {').trim()
const handleEscape = new Function('$', 'native', 'call', 'e', escapeGuide.slice(0, escapeGuide.lastIndexOf('}')))
const mount = new Function('$', 'mountOneShotGuide', 'lang', 'en', 'native', 'call', 'pick', 't', 'cfg', 'field', 'shellMode',
  'let oneShotGuideUi;\n' + bindings + '\nreturn oneShotGuideUi;')
const applyEvent = new Function('$', 'data', 'oneShotGuideUi', 'lang', 'en', 'shellMode', 'cfg', event)
const tray = between(host, "trayController.registerMenuContributor?.('suggestions',", '\n  )')
const trayItems = new Function('oneShotGuide', 'updateLanguage', 'en', 'return (' + tray.replace(/,\s*$/, '') + ')({ en })')

export async function guideRenderer({ locale = 'en', osLocale = locale, native = true, desktop = true, suggestionError = null } = {}) {
  const previous = globalThis.location
  globalThis.location = { search: '?lang=' + locale }
  let language
  try {
    language = await import('../../../ui/language.mjs?' + encodeURIComponent(locale))
  } finally {
    if (previous === undefined) delete globalThis.location
    else globalThis.location = previous
  }
  const { lang, en, pick, t } = language
  const doc = createMockDocument()
  for (const id of ['oneShotGuideSlot', 'oneShotToggle', 'selectionPreview', 'prompt']) {
    const node = doc.createElement('div')
    node.id = id
    node.hidden = true
    doc.body.append(node)
  }
  const $ = (id) => doc.getElementById(id)
  const slot = $('oneShotGuideSlot')
  const fx = createGuideFixture()
  const requests = []
  const calls = []
  const events = []
  let pending = Promise.resolve()
  const guide = createOneShotGuide({
    getScope: () => fx.scope,
    observe: fx.observe,
    inspect: fx.inspect,
    overlay: () => {},
    bindSelection: () => ({ original: 'Export as PDF', current: () => true, close() {} }),
    suggestWindow: async (request) => {
      if (suggestionError) throw suggestionError
      requests.push(request)
      return [{ title: 'PDF', goal: 'PDF' }]
    },
    suggestSelection: async (request) => {
      requests.push(request)
      return [{ title: 'PDF', goal: 'PDF' }]
    },
    onStateChange: (state) => events.push(state),
  })
  const call = (_op, data) => {
    calls.push(data)
    return (pending = controlHandlers({
      app: { getLocale: () => osLocale }, oneShotGuide: guide, updateLanguage: lang,
    }).oneShotGuide(data))
  }
  const cfg = { desktop }
  const shellMode = 'panel'
  const ui = mount($, mountOneShotGuide, lang, en, native, call, pick, t, cfg, $('prompt'), shellMode)
  // IPC messages arrive asynchronously after the renderer callback returns.
  const deliver = () => {
    while (events.length) applyEvent($, events.shift(), ui, lang, en, shellMode, cfg)
  }
  const find = (predicate) => slot.findAll(predicate)[0]
  return {
    lang, slot, guide, ui, requests, calls, fx, deliver, find,
    call: (payload) => call('oneShotGuide', payload),
    button: (name) => find((node) => node.dataset.osgAction === name),
    toggle: () => $('oneShotToggle').onclick(),
    escape: () => handleEscape($, native, call, { preventDefault() {} }),
    tray: () => trayItems(guide, lang, lang),
    async settle() { await pending; deliver() },
  }
}
