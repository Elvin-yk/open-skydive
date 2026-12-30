import { en, lang, pick, t, connectionMessage, probeMessage } from './language.mjs'
import { createDesktopTrial } from './desktop-trial.mjs'
import {
  clearSavedConnectionMeta,
  createMacStart,
  isOnboardingDone,
  markOnboardingDone,
  markPermCheckedOnce,
  readSavedConnectionMeta,
  writeSavedConnectionMeta,
} from './mac-start.mjs'
import { formatAccelerator } from '../src/shortcuts.mjs'
import { defaults } from '../src/session.mjs'
import { phraseMatch, testPhraseFor } from '../src/voice-test.mjs'
import { codexEffortFor, DEFAULT_OPENAI_MODEL, OPENAI_MODELS } from '../src/openai-models.mjs'
import { inspectApiKey, isLoopbackUrl, providerHost, requiresProviderConfirmation } from '../src/key-detect.mjs'
import { migrateAskPolicy } from '../src/safety-floor.mjs'
import { openMic, endMic } from './media.mjs'

export function describeActiveModel(capsSnapshot) {
  const slot = capsSnapshot?.defaultVisionSlot
  if (!slot) return ''
  const model = slot === 'primary' ? capsSnapshot : capsSnapshot?.[slot]
  if (!model) return ''
  if (slot === 'deepseek') return 'DeepSeek · ' + (model.model || 'deepseek-flash')
  if (slot === 'gemini') return 'Google · ' + model.model
  if (slot === 'anthropic') return 'Anthropic · ' + model.model
  if (slot === 'codex') {
    return model.model && model.model !== 'codex' ? 'Codex CLI · ' + model.model : 'Codex CLI'
  }
  if (CLI_PROVIDER_SPECS[slot]) {
    return CLI_PROVIDER_SPECS[slot].label + (model.model ? ' · ' + model.model : '')
  }
  const ep = String((['primary', 'alternate'].includes(slot) ? capsSnapshot.endpoint : model.endpoint) || '')
  let vendor = ''
  if (/api\.openai\.com/i.test(ep)) vendor = 'OpenAI'
  else if (/moonshot\./i.test(ep)) vendor = 'Moonshot'
  else if (/z\.ai|bigmodel\.cn/i.test(ep)) vendor = 'Z.ai'
  else if (/volces\.com|bytepluses\.com/i.test(ep)) vendor = 'ByteDance'
  else if (/openrouter\.ai/i.test(ep)) vendor = 'OpenRouter'
  else if (/nvidia\.com/i.test(ep)) vendor = 'NVIDIA'
  else if (/:11434\b/.test(ep)) vendor = 'Ollama'
  else if (/:1234\b/.test(ep)) vendor = 'LM Studio'
  else if (model.local) vendor = pick('Local', '本机', 'Local')
  else if (ep) {
    try {
      vendor = new URL(ep).host
    } catch {
      vendor = ep
    }
  }
  return vendor && model.model ? `${vendor} · ${model.model}` : model.model || vendor
}

export function syncSavedConnectionMeta(capsSnapshot) {
  const src = capsSnapshot?.connection?.source
  if (src === 'saved') {
    const label = describeActiveModel(capsSnapshot)
    if (label) writeSavedConnectionMeta({ label })
  } else if (src === 'default' && !capsSnapshot?.connection?.hasSaved) {
    clearSavedConnectionMeta()
  }
}

let activeTrialOpener = null

export function openKeylessTrial(options) {
  if (typeof activeTrialOpener === 'function') return activeTrialOpener(options)
  return false
}

const $ = (id) => document.getElementById(id)

const intentButtons = {
  launchApiKey: 'apikey',
  launchCodex: 'cli',
}

const apiProviderButtons = {
  launchOpenAI: 'openai',
  launchAnthropic: 'anthropic',
  launchGemini: 'gemini',
  launchDeepSeek: 'deepseek',
  launchKimi: 'kimi',
  launchGlm: 'glm',
  launchDoubao: 'doubao',
  launchOpenRouter: 'openrouter',
  launchLocal: 'ollama',
  launchLmStudio: 'lmstudio',
  launchCustom: 'proxy',
  launchNvidia: 'nvidia',
}

const cliProviderButtons = {
  launchCliCodex: 'codex',
  launchCliClaude: 'claude-cli',
  launchCliAgy: 'agy-cli',
  launchCliOpencode: 'opencode-cli',
}

export const PROXY_PROTOCOL_ENDPOINTS = Object.freeze({
  chat: 'https://your-gateway.example.com/v1/chat/completions',
  responses: 'https://your-gateway.example.com/v1/responses',
  anthropic: 'https://your-gateway.example.com/v1/messages',
})

const PROXY_PROTOCOL_PATHS = Object.freeze({
  chat: 'chat/completions',
  responses: 'responses',
  anthropic: 'messages',
})

export function rewriteProxyEndpointSuffix(rawUrl, nextProto) {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!text) return ''
  const targetPath = PROXY_PROTOCOL_PATHS[nextProto] || PROXY_PROTOCOL_PATHS.chat
  if (/\/(v\d+\/)?(?:chat\/completions|responses|messages)\/?$/i.test(text)) {
    return text.replace(
      /\/(v\d+\/)?(?:chat\/completions|responses|messages)\/?$/i,
      (_, ver) => `/${ver || ''}${targetPath}`,
    )
  }
  if (/\/(v\d+)\/?$/i.test(text)) {
    return text.replace(/\/(v\d+)\/?$/i, (_, ver) => `/${ver}/${targetPath}`)
  }
  return text
}

export const LAUNCH_MODELS = {
  openai: DEFAULT_OPENAI_MODEL,
  anthropic: 'claude-sonnet-5-6',
  gemini: 'gemini-helium',
  deepseek: 'deepseek-flash',
  kimi: 'kimi-k3.2-flash',
  glm: 'glm-5.3-flash',
  doubao: 'doubao-seed-2-1-lite-260915',
  openrouter: 'google/gemini-helium',
  ollama: 'Qwen4-35B-A3B',
  lmstudio: 'Qwen4-35B-A3B',
  nvidia: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
}

export const API_PROVIDER_SPECS = Object.freeze({
  openai: {
    label: 'OpenAI',
    protocolBadge: 'Responses API (OpenAI)',
    bases: [{ label: 'Official', displayUrl: 'https://api.openai.com/v1/responses', baseUrl: '' }],
    editableBase: false,
    presets: OPENAI_MODELS,
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'sk-…',
    cliJump: { cli: 'codex', label: '改用 Codex CLI 免密 →' },
  },
  anthropic: {
    label: 'Anthropic',
    protocolBadge: 'Messages API (Anthropic)',
    bases: [{ label: 'Official', displayUrl: 'https://api.anthropic.com/v1/messages', baseUrl: '' }],
    editableBase: false,
    presets: ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-4-6'],
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'sk-ant-…',
    cliJump: { cli: 'claude-cli', label: '改用 Claude Code 免密 →' },
  },
  gemini: {
    label: 'Google Gemini',
    protocolBadge: 'Google Native v1beta',
    bases: [{ label: 'Official', displayUrl: 'https://generativelanguage.googleapis.com/v1beta', baseUrl: '' }],
    editableBase: false,
    presets: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'],
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'AIza…',
    cliJump: { cli: 'agy-cli', label: '改用 Antigravity CLI 免密 →' },
  },
  deepseek: {
    label: 'DeepSeek',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [{ label: 'Official', displayUrl: 'https://api.deepseek.com/chat/completions', baseUrl: '' }],
    editableBase: false,
    presets: ['deepseek-flash'],
    allowCustomModel: false,
    needsKey: true,
    keyPlaceholder: 'sk-…',
  },
  kimi: {
    label: 'Moonshot',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [
      { label: 'Global (.ai)', displayUrl: 'https://api.moonshot.ai/v1/chat/completions', baseUrl: 'https://api.moonshot.ai/v1' },
      { label: 'China (.cn)', displayUrl: 'https://api.moonshot.cn/v1/chat/completions', baseUrl: 'https://api.moonshot.cn/v1' },
    ],
    editableBase: false,
    presets: ['kimi-k3.2-flash'],
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'sk-…',
  },
  glm: {
    label: 'Z.ai',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [
      { label: 'Global (z.ai)', displayUrl: 'https://api.z.ai/api/paas/v4/chat/completions', baseUrl: 'https://api.z.ai/api/paas/v4' },
      { label: 'China (bigmodel)', displayUrl: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
    ],
    editableBase: false,
    presets: ['glm-5.3-flash'],
    allowCustomModel: true,
    needsKey: true,
  },
  doubao: {
    label: 'ByteDance',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [
      { label: 'Volcengine', displayUrl: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
      { label: 'BytePlus', displayUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions', baseUrl: 'https://ark.ap-southeast.bytepluses.com/api/v3' },
    ],
    editableBase: false,
    presets: ['doubao-seed-2-1-lite-260915'],
    allowCustomModel: true,
    needsKey: true,
  },
  openrouter: {
    label: 'OpenRouter',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [{ label: 'Official', displayUrl: 'https://openrouter.ai/api/v1/chat/completions', baseUrl: '' }],
    editableBase: false,
    presets: ['google/gemini-helium', 'anthropic/claude-sonnet-5.6', 'deepseek/deepseek-v4.1-flash'],
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'sk-or-v1-…',
  },
  ollama: {
    label: 'Ollama',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [{ label: 'Local', displayUrl: 'http://127.0.0.1:11434/v1/chat/completions', baseUrl: 'http://127.0.0.1:11434/v1' }],
    editableBase: true,
    local: true,
    presets: ['Qwen4-35B-A3B'],
    allowCustomModel: true,
    needsKey: false,
  },
  lmstudio: {
    label: 'LM Studio',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [{ label: 'Local', displayUrl: 'http://127.0.0.1:1234/v1/chat/completions', baseUrl: 'http://127.0.0.1:1234/v1' }],
    editableBase: true,
    local: true,
    presets: ['Qwen4-35B-A3B'],
    allowCustomModel: true,
    needsKey: false,
  },
  proxy: {
    label: 'Third-party Proxy',
    editableBase: true,
    proxy: true,
    presets: ['deepseek-v4.1-flash-1214', 'gpt-6.1-terra', 'claude-sonnet-5-6', 'kimi-k3.2-flash', 'Qwen4-35B-A3B'],
    allowCustomModel: true,
    needsKey: true,
  },
  nvidia: {
    label: 'NVIDIA NIM',
    protocolBadge: 'Chat Completions (OpenAI)',
    bases: [{ label: 'Official', displayUrl: 'https://integrate.api.nvidia.com/v1/chat/completions', baseUrl: '' }],
    editableBase: false,
    presets: ['nvidia/nemotron-3.5-super-vl-120b-a12b'],
    allowCustomModel: true,
    needsKey: true,
    keyPlaceholder: 'nvapi-…',
  },
})

export const CLI_PROVIDER_SPECS = Object.freeze({
  'claude-cli': {
    label: 'Claude Code',
    transport: 'claude -p --input-format stream-json --tools ""',
    presets: ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-4-6'],
  },
  'agy-cli': {
    label: 'Antigravity CLI',
    transport: 'agy acp --sandbox --include-default-customizations=false',
    presets: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'],
  },
  'opencode-cli': {
    label: 'OpenCode',
    transport: 'opencode acp (JSON-RPC 2.0 stdio)',
    presets: ['anthropic/claude-sonnet-5-6', 'openai/gpt-6.1-terra', 'google/gemini-helium'],
  },
})

const PROVIDER_LABELS = {
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  anthropic: 'Anthropic',
  kimi: 'Moonshot',
  glm: 'Z.ai',
  doubao: 'ByteDance',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  nvidia: 'NVIDIA NIM',
  proxy: 'Third-party Proxy',
}

export function hasValidCustomBaseUrl(rawValue) {
  const raw = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (!raw || raw.length > 2048 || !/^https?:\/\/[^/\\?#@]+(?:\/|$)/i.test(raw) || /[?#\\\s\x00-\x1f\x7f]/.test(raw)) {
    return false
  }
  try {
    const u = new URL(raw)
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && u.port !== '0' && !!u.hostname
  } catch {
    return false
  }
}

export function formatCodexAssetMeta(asset, isEn = en) {
  if (!asset) return t('当前平台暂不支持自动准备官方登录组件。')
  const mb = (Number(asset.bytes || 0) / 1048576).toFixed(1)
  const exactBytes = Number(asset.bytes || 0).toLocaleString('en-US')
  return isEn
    ? `Source: ${asset.source} · Version: ${asset.tag} · File: ${asset.file} · Size: ${mb} MB (${exactBytes} bytes)`
    : `来源：${asset.source} · 固定版本：${asset.tag} · 文件：${asset.file} · 大小：${mb} MB（${exactBytes} 字节）`
}

export function formatCodexProgress(progress, isEn = en) {
  if (!progress || typeof progress !== 'object') return ''
  if (progress.phase === 'downloading') {
    const rec = (Number(progress.received || 0) / 1048576).toFixed(1)
    const tot = progress.total ? (Number(progress.total) / 1048576).toFixed(1) : ''
    const pct = Number.isFinite(progress.percent) ? `${progress.percent}%` : ''
    const src = progress.source ? (isEn ? ` (${progress.source})` : `（${progress.source}）`) : ''
    if (tot) {
      return isEn
        ? `Downloading${src}: ${rec} / ${tot} MB (${pct})`
        : `正在下载${src}：${rec} / ${tot} MB（${pct}）`
    }
    return isEn ? `Downloading${src}: ${rec} MB` : `正在下载${src}：${rec} MB`
  }
  if (progress.phase === 'verifying') return t('正在验证 SHA-256 校验值…')
  if (progress.phase === 'extracting') return t('正在安全解压组件…')
  if (progress.phase === 'checking') return t('正在验证组件可执行性…')
  if (progress.phase === 'ready') return t('官方登录组件已就绪。')
  return ''
}

export function confirmCodexLogin() {
  return window.confirm(t('登录会更新本机 Codex 的共享账号，可能影响终端和其他应用。如果原有 Codex 配置无法使用，则只登录本应用。即使选择“仅本次”或取消切换，登录状态仍会保留。继续登录吗？'))
}

export function codexConnectionError(info) {
  const cli = ['Codex CLI', info?.cliVersion].filter(Boolean).join(' ')
  if (info?.check === 'app-server') {
    const advice = info.binarySource === 'env'
      ? pick('Update or unset SKYDIVE_CODEX_PATH.', '请更新或取消设置 SKYDIVE_CODEX_PATH。', 'Actualiza o elimina SKYDIVE_CODEX_PATH.')
      : pick('Update Codex CLI or prepare the official component.', '请更新 Codex CLI 或准备官方登录组件。', 'Actualiza Codex CLI o prepara el componente oficial.')
    return cli + pick(' could not start its local app-server. ', ' 无法启动本机 app-server。', ' no pudo iniciar el app-server local. ') + advice
  }
  const message = probeMessage(info?.code || 'network', 'codex')
  return info?.check ? cli + ' · ' + info.check + ' · ' + message : message
}

export function codexPrepareErrorMessage(code) {
  if (code === 'cancelled') return t('已取消准备登录组件。原有配置保持不变。')
  if (code === 'checksumMismatch') return t('组件包 SHA-256 校验失败，已丢弃，未改动已有配置。')
  if (code === 'unsafeArchive' || code === 'extractFailed' || code === 'invalidArchive')
    return t('组件解压失败或包含不安全路径，未改动已有配置。')
  if (code === 'selfCheckFailed') return t('登录组件自检失败，未改动已有配置。')
  if (code === 'unsupportedPlatform') return t('当前平台暂不支持自动准备官方登录组件。')
  return t('官方登录组件下载失败，请重试或选择离线导入组件包。')
}

export function preferredBrain() {
  return localStorage.getItem('brain') === 'dual' ? 'dual' : 'single'
}

export function askPolicyPreference(storage = localStorage) {
  return migrateAskPolicy(storage)
}

export function preferredAskPolicy(storage = localStorage) {
  return migrateAskPolicy(storage).policy
}

export function saveAskPolicy(policy, storage = localStorage) {
  // Never persist Turbo across sessions.
  if (policy !== 'always' && policy !== 'smart') return
  try {
    storage.setItem('askPolicy', policy)
  } catch {}
}

export function askPolicyNote(policy, { dual = false, migrated = false } = {}) {
  const base =
    policy === 'turbo'
      ? dual
        ? 'Turbo 仅本次会话生效（双脑）。点击须独立定位，操作须通过低风险复核。文字指令可自动执行点击、双击、右击、输入、拖动、Enter 和 Shift+Enter，也可自动发送普通单行消息。离线语音结束后，明确说出收件人和正文且与本次输入的单行草稿匹配时，可自动发送一次。其他语音发送、多行消息、密码字段、终端、删除、支付、发布和授权仍需确认。切换共享范围、结束控制或重启即清除。'
        : 'Turbo 仅本次会话生效。单脑模式下，文字指令可自动执行点击、输入、拖动、Enter 和 Shift+Enter，也可自动发送普通单行消息。离线语音结束后，明确说出收件人和正文且与本次输入的单行草稿匹配时，可自动发送一次。其他语音发送、多行消息、密码字段、终端、删除、支付、发布和授权仍需确认。切换共享范围、结束控制或重启即清除。'
      : policy === 'smart'
        ? dual
          ? '智能审批（双脑）：仅在独立定位同意、当前动作获低风险票且画面与焦点仍有效时自动执行；复核失败绝不降级，发送与高风险操作始终确认。'
          : '智能审批（推荐）：仅自动执行控件与后果可判定的低风险操作；无标签图标、发送、删除、支付、发布、授权、终端及密码字段始终确认。'
        : '每次询问：每次真实点击、拖动、键入和按键都需明确确认，禁用自动倒计时与合并批准。'
  if (!migrated) return t(base)
  const prefix = en
    ? 'Migrated from your previous approval setting. '
    : '已按原有确认习惯迁移当前档位，可随时切换。'
  return prefix + t(base)
}

export function preferredMoveTakeover() {
  return localStorage.getItem('moveTakeover') === 'on'
}

export function formatDisplayOption(display, index, isEn = en) {
  const base = display.primary
    ? isEn
      ? pick('Primary display', 'Primary display')
      : '主屏幕'
    : display.label || pick(`Display ${index + 1}`, `显示器 ${index + 1}`, `Pantalla ${index + 1}`)
  const pos = []
  if (!display.primary && display.bounds) {
    if (display.bounds.x < 0) pos.push(pick('Left', '左侧', 'Izquierda'))
    if (display.bounds.y < 0) pos.push(pick('Top', '上方', 'Arriba'))
  }
  const size = display.bounds ? `${display.bounds.width}×${display.bounds.height}` : ''
  const scale = display.scaleFactor && display.scaleFactor !== 1 ? ` · ${display.scaleFactor}x` : ''
  const detail = [...pos, size].filter(Boolean).join(' · ') + scale
  return detail ? `${base} (${detail})` : base
}

// null selects the initial primary display. An empty selection after unplugging
// stays empty until the user explicitly chooses a screen, even on reconnect.
export function syncDisplayOptions(select, displays, id) {
  if (!Array.isArray(displays)) return id
  const selected = displays.find((d) => (id == null ? d.primary : String(d.id) === String(id)))
  select.replaceChildren(...displays.map((d, i) => new Option(formatDisplayOption(d, i), String(d.id))))
  if (!selected) {
    const prompt = new Option(pick('Select a display', '请重新选择屏幕', 'Selecciona una pantalla'), '')
    prompt.disabled = true
    select.prepend(prompt)
  }
  select.value = selected ? String(selected.id) : ''
  return selected?.id ?? ''
}

export function revokeScopeConsent(ax, policy, prelocate, localAx = null) {
  ax.checked = prelocate.checked = false
  if (localAx) localAx.checked = false
  if (policy.value === 'turbo') policy.value = preferredAskPolicy()
}

export function displayShortName(displays, displayId, isEn = en) {
  const list = Array.isArray(displays) ? displays : []
  const idx =
    displayId != null
      ? list.findIndex((d) => d && String(d.id) === String(displayId))
      : list.findIndex((d) => d?.primary)
  const found = idx >= 0 ? list[idx] : null
  if (!found || found.primary) return isEn ? pick('Primary screen', 'Primary screen', 'Pantalla principal') : '主屏幕'
  return found.label || pick(`Display ${idx + 1}`, `副屏 ${idx}`, `Pantalla ${idx + 1}`)
}

export function dualDisclosure(fast, localPlanner = false) {
  if (!fast) {
    return localPlanner
      ? t('同一个本机服务独立核对点击位置，不回退云端。')
      : t('同一模型独立核对点击位置，共用密钥，可能额外计费。')
  }
  const name = [fast.name, fast.model].filter(Boolean).join(' · ')
  const remoteFast = !isLoopbackUrl(fast.endpoint)
  const notice =
    localPlanner && remoteFast
      ? pick(
          `Note: Dual-brain review is enabled. Screenshots and speech transcripts are also sent to remote verifier ${name} (${fast.endpoint}). Switch to Single mode to disable remote review.`,
          `注意：已开启双脑复核，截图和语音转写也会发往远端核验服务 ${name}（${fast.endpoint}）。切换为单脑可关闭远端复核。`,
          `Nota: la revisión Dual está activa. Capturas y transcripciones también se envían al verificador remoto ${name} (${fast.endpoint}). Cambia a Simple para desactivarla.`,
        )
      : pick(
          `${name} (${fast.endpoint}) also receives screenshots and speech transcripts to check actions.`,
          `快脑 ${name}（${fast.endpoint}）也会收到截图和语音转写，用于核对指令和动作。`,
          `${name} (${fast.endpoint}) también recibe capturas y transcripciones para verificar acciones.`,
        )
  return fast.endpoint?.startsWith('http:') ? notice + ' ' + t('当前连接使用明文 HTTP。') : notice
}

export function axSlotSupported(slot, model) {
  return (
    ['primary', 'alternate', 'deepseek', 'gemini', 'anthropic', 'chat'].includes(slot) &&
    !!model &&
    !model.textOnly
  )
}

export function axPlatformName(caps) {
  const platform = caps?.axTree?.platform || caps?.platform || 'darwin'
  if (platform === 'win32') {
    return en ? 'Windows UI Automation' : 'Windows 界面自动化（UIA）'
  }
  if (platform === 'linux') {
    const wayland = Boolean(caps?.axTree?.wayland || caps?.linuxSession?.wayland)
    return wayland
      ? en
        ? 'Linux AT-SPI (Wayland, read-only observation)'
        : 'Linux AT-SPI（Wayland 只读观察）'
      : en
        ? 'Linux AT-SPI (X11)'
        : 'Linux AT-SPI（X11）'
  }
  return en ? 'macOS Accessibility' : 'macOS 辅助功能'
}

export function localAxDisclosure(caps, { area } = {}) {
  const backend = axPlatformName(caps)
  const wayland = Boolean(caps?.axTree?.wayland || caps?.linuxSession?.wayland)
  const parts = [
    en
      ? `Reads visible control names, roles, states and geometry locally inside ${area} via ${backend} without requiring any vision model. Supports offline control numbers (1–48) and by-name actions. Turning this on never enables model sharing and never sends control text, focus, or screenshots to any remote model. Password fields are excluded; turning this off stops the AX worker and clears cached snapshots.`
      : `通过 ${backend} 仅在本机读取${area}内可见控件的名称、角色、状态与几何位置，无需配置视觉模型。支持离线控件编号（1–48）和按名称操作。开启本地读取绝不会自动开启向模型共享，也不会将控件文本、焦点信息或截图发往远端模型。密码框始终排除；关闭后立即停止 AX Worker 并清空缓存快照。`,
  ]
  if (wayland) {
    parts.push(
      en
        ? 'On Wayland, top-level window occlusion cannot be reliably verified, so controls stay read-only while preserving password protection.'
        : 'Wayland 会话无法可靠确认跨顶层窗口遮挡，仅保持只读观察并保留密码区域保护，不作为自动点击目标。',
    )
  }
  if (caps?.axTree?.trusted === false) {
    parts.push(
      en
        ? 'Accessibility permission is currently unavailable; local control reading stops safely and local commands remain available.'
        : '当前未授予辅助功能权限，本地控件读取将安全停下，仍可使用本地命令。',
    )
  }
  return parts.join(' ')
}

export function axDisclosure(caps, { modelName, endpoint, area, dual = false } = {}) {
  if (dual) {
    return pick(
      'Accessibility control sharing is currently single-brain only. Dual + AX remains unavailable until independent verification is isolated from AX bindings and protected regions.',
      '共享可见控件信息目前仅支持单脑模式。双脑 + AX 需进一步确保核验侧不接触 AX 绑定与受保护内容，暂保持不可选。',
      'Compartir controles de accesibilidad solo está disponible en modo Simple por ahora.',
    )
  }
  const backend = axPlatformName(caps)
  const wayland = Boolean(caps?.axTree?.wayland || caps?.linuxSession?.wayland)
  const target = [modelName, endpoint].filter(Boolean).join(' · ') || endpoint || 'model'
  if (wayland) {
    return pick(
      `On Wayland, only screenshots of ${area} are sent to ${target}. Control names stay local because the active window cannot be matched to a screenshot. Password regions remain protected.`,
      `Wayland 无法确认控件与截图属于同一窗口，因此仅向 ${target} 发送${area}的截图。控件名称保留在本机，密码区域仍受保护。`,
      `En Wayland, solo se envían capturas de ${area} a ${target}. Los nombres de los controles se quedan locales porque no se puede asociar la ventana activa a una captura. Las áreas de contraseña siguen protegidas.`,
    )
  }
  const parts = [
    pick(
      `Using ${backend}, in addition to screenshots, sends visible control names, parent context, roles, states and geometry in ${area} to ${target}. Speech fragments are matched locally. Each continuous step uses a fresh screen and control snapshot instead of numbered landmarks. AX clicks require a target lock, screen recheck and live hit-test.`,
      `通过 ${backend}，除截图外，还会向 ${target} 发送${area}内可见控件的名称、父级上下文、角色、状态与几何位置。语音片段先在本机匹配。连续语音的每一步都重新获取画面和控件信息，不复用提前定位的编号。AX 点击须通过控件锁定、画面复核与实时命中检查。`,
      `Con ${backend}, además de las capturas, envía nombres, roles, estados y posición de los controles visibles en ${area} a ${target}. La voz se procesa localmente. Los clics AX requieren verificación de destino e impacto en vivo.`,
    ),
  ]
  if (caps?.axTree?.trusted === false) {
    parts.push(
      pick(
        'Accessibility permission is currently unavailable; sessions fall back to vision-only without prompting.',
        '当前未授予辅助功能权限，将自动降级为纯视觉模式，不会反复弹窗。',
        'El permiso de accesibilidad no está disponible; se usará solo visión sin volver a preguntar.',
      ),
    )
  }
  return parts.join(' ')
}

// Keep setup separate from the active desktop. Editing the draft, unlocking
// a key and installing speech must never open a mic or start screen sharing.
export function createLaunch({ call, connected, settings, practice, micDevice, getCfg, closeSettings, refreshSettings, listen }) {
  let caps,
    brain,
    intent = 'apikey',
    provider = 'openai',
    cliProvider = 'codex',
    regionIndex = 0,
    proxyProtocol = 'chat',
    customBaseDraft = '',
    lastCustomOrigin = '',
    selectedPreset = DEFAULT_OPENAI_MODEL,
    customModelDraft = '',
    cliSelectedPreset = 'claude-sonnet-5-6',
    cliCustomModelDraft = '',
    switching = false,
    compact = false,
    waylandPointerRequested = false,
    micCheck,
    busy = false,
    confirmedKeyProvider = null,
    localScan = null,
    localScanning = false,
    localScanVersion = 0,
    codexInfo = null,
    codexAsset = null,
    codexStatusVersion = 0,
    codexChecking = false,
    codexPreparing = false,
    codexPrepareFailed = false,
    codexLoggingIn = false,
    codexLoginConfirmed = false,
    codexLoginNotice = null,
    genericCliInfo = null,
    genericCliStatusVersion = 0,
    genericCliChecking = false,
    genericCliLoggingIn = false,
    genericCliNotice = null,
    selectedDisplayId = null,
    launchRegion = null

  const mac = createMacStart({ call, show, getCaps: () => caps })
  const trial = createDesktopTrial({
    call,
    getCaps: () => caps,
    getCfg: () => getCfg?.() ?? {},
    syncDisplays: syncDisplayOptions,
    displayName: displayShortName,
    onConnectModel: () => show(true, 'desktop'),
    onOpenPractice: () => show(true, 'welcome'),
    onEndTrial: () => show(true, 'welcome'),
  })

  let checkId = 0
  let lastPhraseKey = ''
  const currentSpeechLanguage = () => caps?.speechLanguage || (en ? 'en' : 'zh')
  const currentSpeechPack = () => caps?.speechPack || 'zh-en'
  const currentPhrase = () => testPhraseFor(currentSpeechLanguage(), en)
  const phraseHint = () => {
    const lang = currentSpeechLanguage()
    const phrase = currentPhrase()
    const seconds = currentSpeechPack() === 'zh-en' ? 12 : 15
    const example = lang === 'auto'
    return pick(
      (example ? `Say a short phrase (e.g. “${phrase}”).` : `Say “${phrase}”.`) +
        ` This local test sends no audio and runs no commands. It stops after ${seconds} seconds.`,
      (example ? `请说一句短语（如「${phrase}」）。` : `请说「${phrase}」。`) +
        `仅在本机识别，不上传音频，不执行指令，${seconds} 秒后自动停止。`,
      (example ? `Di una frase corta (por ejemplo, «${phrase}»).` : `Di «${phrase}».`) +
        ` Esta prueba local no envía audio ni ejecuta comandos. Se detiene a los ${seconds} segundos.`,
    )
  }
  const missingPack = () => {
    const pack = currentSpeechPack()
    if (pack === 'qwen3') return t('请先下载或导入高精度离线语音包 (Qwen3-ASR)')
    if (pack === 'multilingual') return t('请先下载或导入多语言离线语音包')
    return t('请先安装离线语音包，再测试短语。')
  }
  const noSound = t('未检测到声音，请检查静音开关或更换输入设备。')
  const missed = t('没有听到测试短语，请靠近麦克风再说一次。')

  function clearSecrets() {
    $('launchKey').value = ''
    confirmedKeyProvider = null
  }

  function cancelPendingCodexOps() {
    codexStatusVersion++
    genericCliStatusVersion++
    codexChecking = false
    genericCliChecking = false
    codexLoginConfirmed = false
    codexLoginNotice = null
    genericCliNotice = null
    if (codexPreparing) call('codexCancelPrepare').catch(() => {})
    if (codexLoggingIn) call('codexCancelLogin').catch(() => {})
    if (genericCliLoggingIn) call('cliCancelLogin').catch(() => {})
  }

  function stopCheck(message = '') {
    if (!micCheck) return
    const { id, timer, test, capturing } = micCheck
    micCheck = null
    clearTimeout(timer)
    if (capturing) endMic()
    $('micLevel').value = 0
    if (test) {
      call('voiceTest', { id, stop: true })
      $('checkPhraseLabel').textContent = t('开始测试')
      $('phraseResult').textContent = message || (caps?.voice ? phraseHint() : missingPack())
    } else {
      call('testMic', false)
      $('checkMicLabel').textContent = t('开始检测')
      $('micResult').textContent = message || t('点击检测后，请允许麦克风访问并说几句话。只检测音量，6 秒后自动停止。')
    }
  }

  function micFailure(denied) {
    stopCheck(t(denied ? '请在系统隐私设置中允许麦克风访问，然后重试。' : '无法使用麦克风，请检查设备连接后重试。'))
    $('micPermission').hidden = !denied || !['darwin', 'win32'].includes(caps.platform)
  }

  async function capture(check) {
    try {
      check.capturing = true
      const opened = await openMic(16000, {
        deviceId: micDevice(),
        onSamples(samples) {
          if (check !== micCheck) return
          let peak = 0
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
          if (peak > 0.015) check.heard = true
          $('micLevel').value = Math.max($('micLevel').value * 0.93, Math.sqrt(peak))
          if (check.test) window.sky.audio(samples, check.id)
        },
        onEnded() {
          if (check === micCheck) stopCheck(t('麦克风已断开，请重新检测。'))
        },
      })
      if (check !== micCheck) return
      if (!opened) return stopCheck()
      if (check.test) {
        const phrase = currentPhrase()
        $('phraseResult').textContent = pick(`Say “${phrase}” now.`, `请说「${phrase}」。`, `Di «${phrase}» ahora.`)
      } else {
        $('micResult').textContent = t('请说几句话，看看音量条是否移动。')
        check.timer = setTimeout(() => stopCheck(check.heard ? t('已检测到声音，麦克风可用。') : noSound), 6000)
      }
    } catch (error) {
      if (check === micCheck) micFailure(error.name === 'NotAllowedError')
    }
  }

  function phraseTranscript(data) {
    const check = micCheck
    if (!check?.test || data.id !== check.id) return
    if (data.cancelled) return stopCheck()
    if (data.denied) return micFailure(true)
    if (data.error) return stopCheck(t('本地语音识别失败，请检查语音包后重试。'))
    if (data.ready) return capture(check)
    if (data.timeout) return stopCheck(check.heard ? missed : noSound)
    check.heard = true
    if (!data.final) {
      $('phraseResult').textContent = '… ' + data.text
      return
    }
    const lang = currentSpeechLanguage()
    const result =
      lang === 'auto'
        ? t('已在本机识别，未触发任何操作。')
        : phraseMatch(data.text, currentPhrase())
          ? t('识别正确，本地语音可用。')
          : missed
    stopCheck(en ? `“${data.text}” ${result}` : `「${data.text}」${result}`)
  }

  async function startCheck(test) {
    const toggleOff = micCheck?.test === test
    stopCheck()
    if (toggleOff) return
    const check = (micCheck = { id: ++checkId, test })
    $('micPermission').hidden = true
    $(test ? 'checkPhraseLabel' : 'checkMicLabel').textContent = t(test ? '停止测试' : '停止检测')
    $(test ? 'phraseResult' : 'micResult').textContent = t(test ? '正在准备本地语音识别…' : '请允许使用麦克风…')
    try {
      const allowed = test ? await call('voiceTest', { id: check.id }) : await call('testMic', true)
      if (check !== micCheck) return
      if (allowed === 'missing') return stopCheck(missingPack())
      if (!allowed) return stopCheck(t('请先停止当前的语音或桌面控制'))
      if (!test) return capture(check)
    } catch (error) {
      if (check === micCheck) micFailure(error.name === 'NotAllowedError')
    }
  }
  $('checkMic').onclick = () => startCheck(false)
  $('checkPhrase').onclick = () => startCheck(true)
  $('micPermission').onclick = () => call('openSettings', 'microphone')
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCheck()
  })
  window.addEventListener('pagehide', () => {
    stopCheck()
    cancelPendingCodexOps()
  })
  window.addEventListener('blur', () => {
    if (micCheck?.test || micCheck?.timer) stopCheck()
  })

  let permissionRequest = 0
  const triedPerm = new Set()
  let requestingPerm = false

  async function requestWizardPerm(kind, reset = false) {
    if (requestingPerm || caps?.platform !== 'darwin') return
    requestingPerm = true
    try {
      if (!reset && triedPerm.has(kind)) {
        await call('openSettings', kind)
      } else if (await call(reset ? 'macReauthorize' : 'macRequestPermission', { kind, lang })) {
        triedPerm.add(kind)
      }
      requestingPerm = false
      await permissions()
    } catch {
      const notice = $('wizPermNotice')
      if (notice) {
        notice.hidden = false
        notice.textContent = pick(
          'Could not request access. Open System Settings → Privacy & Security to enable Open Skydive.',
          '暂时无法调起授权弹窗，请在「系统设置 → 隐私与安全性」中开启 Open Skydive。',
          'No se pudo solicitar el permiso. Abre Ajustes del Sistema → Privacidad y seguridad.',
        )
      }
    } finally {
      requestingPerm = false
    }
  }

  function renderWizardPermRow(kind, allowed, { btnId, repairId, badgeId, canReauthorize, optional = false }) {
    const btn = $(btnId)
    const repair = $(repairId)
    const badge = badgeId ? $(badgeId) : null
    if (!btn) return
    if (badge) badge.hidden = Boolean(allowed)
    if (allowed) {
      btn.textContent = pick('✓ Ready', '✓ 已授权', '✓ Listo')
      btn.disabled = true
      btn.dataset.ready = 'yes'
      btn.classList.remove('solid')
      btn.classList.add('outline')
    } else {
      btn.disabled = false
      btn.dataset.ready = 'no'
      btn.classList.toggle('solid', !optional)
      btn.classList.toggle('outline', optional)
      btn.textContent = triedPerm.has(kind)
        ? pick('Open Settings', '打开设置', 'Abrir ajustes')
        : optional
          ? pick('Allow', '允许', 'Permitir')
          : pick('Grant', '授权', 'Autorizar')
    }
    if (repair) {
      repair.hidden = Boolean(allowed || !canReauthorize || !triedPerm.has(kind))
    }
  }

  async function permissions() {
    const request = ++permissionRequest
    const onWelcome = !$('welcome').hidden && !$('launch').hidden
    const onDesktop = !$('launchDesktop').hidden && !compact
    if (!caps?.platform || (!onWelcome && !onDesktop && ($('settings').hidden || caps.platform !== 'darwin'))) return
    const box = $('launchPermissions')
    if (caps.platform !== 'darwin') {
      const wayland = Boolean(caps.linuxSession?.wayland)
      const waylandBlocked = wayland && !caps.linuxSession?.canRequestStop && !caps.linuxSession?.emergencyStop
      renderWizardPermRow('accessibility', !waylandBlocked, { btnId: 'wizAccBtn', repairId: 'wizAccRepair', badgeId: 'wizAccReqBadge', canReauthorize: false })
      renderWizardPermRow('screen', !(wayland && caps.linuxSession?.portalDisabled), { btnId: 'wizScreenBtn', repairId: 'wizScreenRepair', badgeId: 'wizScreenReqBadge', canReauthorize: false })
      renderWizardPermRow('microphone', true, { btnId: 'wizMicBtn', repairId: 'wizMicRepair', badgeId: 'wizMicOptBadge', canReauthorize: false, optional: true })
      if ($('wizRecheckPerm')) $('wizRecheckPerm').hidden = true
      box.textContent =
        caps.platform === 'linux'
          ? wayland
            ? caps.linuxSession.portalDisabled
              ? t('Wayland Portal 已通过 SKYDIVE_WAYLAND_PORTAL=0 关闭。请取消该环境变量或切换至 X11 会话。')
              : caps.linuxSession.canRequestStop
                ? pick(
                    'Wayland: confirm the system stop shortcut and select the same monitor in the portal dialog.',
                    'Wayland 会话：首次启动控制时请在系统弹窗确认急停快捷键并选择同一显示器。',
                    'Wayland: confirma el atajo de parada y elige el mismo monitor en el diálogo del sistema.',
                  )
                : caps.linuxSession.emergencyStop
                  ? t('Wayland 指针操作会移动系统光标，无法自动归位，键盘输入已禁用。')
                  : t('Wayland 未确认全局停止快捷键，仅申请屏幕共享用于标注，不申请鼠标或键盘权限。')
            : ''
          : ''
      box.hidden = !box.textContent
      return
    }
    const current = caps
    const access = await call('permissions')
    if (request !== permissionRequest || current !== caps || !access) return
    if (caps.axTree?.supported && caps.axTree.trusted !== access.accessibility) {
      caps.axTree.trusted = access.accessibility
      if (onDesktop) update()
      if (!$('settings').hidden) refreshSettings()
    }
    if (access.microphone === 'denied') triedPerm.add('microphone')
    const reqGranted = Boolean(access.accessibility && access.screen)
    if (reqGranted) markPermCheckedOnce()
    if ($('wizRecheckPerm')) $('wizRecheckPerm').hidden = reqGranted
    renderWizardPermRow('accessibility', Boolean(access.accessibility), {
      btnId: 'wizAccBtn',
      repairId: 'wizAccRepair',
      badgeId: 'wizAccReqBadge',
      canReauthorize: Boolean(access.canReauthorize),
    })
    renderWizardPermRow('screen', Boolean(access.screen), {
      btnId: 'wizScreenBtn',
      repairId: 'wizScreenRepair',
      badgeId: 'wizScreenReqBadge',
      canReauthorize: Boolean(access.canReauthorize),
    })
    renderWizardPermRow('microphone', access.microphone === 'granted', {
      btnId: 'wizMicBtn',
      repairId: 'wizMicRepair',
      badgeId: 'wizMicOptBadge',
      canReauthorize: Boolean(access.canReauthorize),
      optional: true,
    })
    if ($('wizPermNotice')) {
      const needsRestartHint =
        (!access.accessibility && triedPerm.has('accessibility')) ||
        (!access.screen && triedPerm.has('screen'))
      $('wizPermNotice').hidden = !needsRestartHint
      $('wizPermNotice').textContent = needsRestartHint
        ? pick(
            'Turn on Open Skydive in System Settings. Restart the app if prompted.',
            '请在系统设置中开启 Open Skydive 开关；若系统提示重启，请选择「退出并重新打开」。',
            'Activa Open Skydive en Ajustes del Sistema. Reinicia la app si se solicita.',
          )
        : ''
    }
    const error = $('launchError')
    if (access.accessibility && error.textContent === t('请在“隐私与安全性 → 辅助功能”中授权当前应用，然后重试'))
      error.hidden = true
    if (!onDesktop) return
    box.replaceChildren()
    if ($('launchDesktop').classList.contains('connecting')) {
      box.hidden = true
      return
    }
    if (!access.screen || !access.accessibility) {
      box.hidden = false
      for (const [name, label] of [['accessibility', '辅助功能'], ['screen', '屏幕录制']]) {
        const item = document.createElement(access[name] ? 'span' : 'button')
        item.textContent = access[name] ? '✓ ' + t(label) : t(label) + ' ↗'
        if (!access[name]) item.onclick = () => call('openSettings', name)
        box.append(item)
      }
      const recheck = document.createElement('button')
      recheck.textContent = t('重新检查')
      recheck.onclick = permissions
      box.append(recheck)
      if (!access.accessibility && access.canRevealApp) {
        const reveal = document.createElement('button')
        reveal.textContent = pick('Show in Finder', '在访达中显示应用', 'Mostrar en Finder')
        reveal.onclick = () => call('revealMacApp')
        box.append(reveal)
      }
    } else {
      box.hidden = true
    }
  }
  window.addEventListener('focus', permissions)
  if ($('wizAccBtn')) $('wizAccBtn').onclick = () => requestWizardPerm('accessibility')
  if ($('wizScreenBtn')) $('wizScreenBtn').onclick = () => requestWizardPerm('screen')
  if ($('wizMicBtn')) $('wizMicBtn').onclick = () => requestWizardPerm('microphone')
  if ($('wizAccRepair')) $('wizAccRepair').onclick = () => requestWizardPerm('accessibility', true)
  if ($('wizScreenRepair')) $('wizScreenRepair').onclick = () => requestWizardPerm('screen', true)
  if ($('wizMicRepair')) $('wizMicRepair').onclick = () => requestWizardPerm('microphone', true)
  if ($('wizRecheckPerm')) $('wizRecheckPerm').onclick = () => permissions()

  function syncWizardHeader(name) {
    const wizBar = $('wizardSteps')
    if (!wizBar) return
    const isWizardPage = !compact && (name === 'welcome' || name === 'desktop' || name === 'shortcuts')
    wizBar.hidden = !isWizardPage
    const stepNum = name === 'welcome' ? '1' : name === 'desktop' ? '2' : name === 'shortcuts' ? '3' : ''
    for (const btn of wizBar.querySelectorAll('[data-wizard-step]')) {
      const s = btn.dataset.wizardStep
      if (s === stepNum) btn.setAttribute('aria-current', 'step')
      else btn.removeAttribute('aria-current')
      btn.dataset.done = Number(s) < Number(stepNum || 0) ? 'yes' : 'no'
    }
  }

  function step(name, trialOptions) {
    stopCheck()
    if (trial.isActive() && name !== 'trial') trial.leaveView()
    cancelPendingCodexOps()
    $('phraseResult').textContent = caps.voice ? phraseHint() : missingPack()
    if (compact && name !== 'compact') call('expand')
    compact = name === 'compact'
    if (name === 'intro' || name === 'tools' || name === 'bar') name = 'welcome'
    switching = false
    codexLoginConfirmed = false
    document.body.classList.toggle('standby', compact)
    syncWizardHeader(name)
    $('welcome').hidden = name !== 'welcome'
    if ($('welcomeSetupJourney')) $('welcomeSetupJourney').hidden = true
    $('launchTrial').hidden = name !== 'trial'
    $('launchAudio').hidden = name !== 'voice'
    $('launchDesktop').hidden = !compact && name !== 'desktop'
    if ($('wizardStep3')) $('wizardStep3').hidden = name !== 'shortcuts'
    $('launchBack').hidden = !compact && name !== 'trial' && name !== 'voice'
    $('launchBack').title = t('返回上一步')
    mac.render(name)
    clearSecrets()
    $('quickCommand').value = ''
    $('launchError').hidden = true
    $('launchOptions').open = !compact && brain === 'dual'
    resetTest()
    $('launch').scrollTop = document.querySelector('.launchPane').scrollTop = 0
    if (name === 'trial') trial.enter(trialOptions)
    if (name) {
      update()
      permissions()
    }
  }
  $('launchBack').onclick = () => {
    if (trial.isActive()) {
      void trial.end({ exitDesktop: true, notify: true })
      return
    }
    if (!$('launchAudio').hidden) step('shortcuts')
    else step('welcome')
  }
  $('welcomeTrial').onclick = () => step('trial')
  $('welcomeVoice').onclick = () => step('voice')
  $('welcomeDesktop').onclick = () => {
    markPermCheckedOnce()
    step('desktop')
  }
  $('voiceDesktop').onclick = () => step('desktop')
  if ($('wizStepTab1')) $('wizStepTab1').onclick = () => step('welcome')
  if ($('wizStepTab2')) $('wizStepTab2').onclick = () => step('desktop')
  if ($('wizStepTab3')) $('wizStepTab3').onclick = () => step('shortcuts')
  if ($('wizBackToStep1')) $('wizBackToStep1').onclick = () => step('welcome')
  if ($('wizReadyBackToStep1')) $('wizReadyBackToStep1').onclick = () => step('welcome')
  if ($('wizSkipModel')) $('wizSkipModel').onclick = () => step('shortcuts')
  if ($('wizLockedSkipModel')) $('wizLockedSkipModel').onclick = () => step('shortcuts')
  if ($('wizStep2ToStep3')) $('wizStep2ToStep3').onclick = () => step('shortcuts')
  if ($('wizBackToStep2')) $('wizBackToStep2').onclick = () => step('desktop')
  if ($('wizOpenFullVoice')) $('wizOpenFullVoice').onclick = () => step('voice')

  function currentSpec() {
    return API_PROVIDER_SPECS[provider] || API_PROVIDER_SPECS.openai
  }

  function selectProviderDefaults(nextProvider, preserveKey = false) {
    provider = nextProvider
    if (nextProvider === 'nvidia') $('launchNvidia').hidden = false
    regionIndex = 0
    const spec = currentSpec()
    selectedPreset = spec.presets[0] || '__custom__'
    customModelDraft = ''
    customBaseDraft = spec.local ? spec.bases[0].displayUrl : ''
    lastCustomOrigin = spec.local ? new URL(spec.bases[0].displayUrl).origin : ''
    if (!preserveKey) {
      $('launchKey').value = ''
      confirmedKeyProvider = null
    }
  }

  function selectedModel() {
    const spec = currentSpec()
    if (!spec.allowCustomModel) return spec.presets[0]
    return selectedPreset === '__custom__' ? customModelDraft.trim() : selectedPreset
  }

  function activeBaseUrl() {
    const spec = currentSpec()
    if (spec.proxy) return customBaseDraft.trim()
    if (spec.local) return (customBaseDraft || spec.bases[0].baseUrl).trim()
    const entry = spec.bases[regionIndex] || spec.bases[0]
    return entry?.baseUrl || ''
  }

  function activeDisplayHost() {
    const spec = currentSpec()
    if (spec.proxy || spec.local) {
      const candidate = spec.proxy ? customBaseDraft : customBaseDraft || spec.bases[0].displayUrl
      return hasValidCustomBaseUrl(candidate) ? new URL(candidate.trim()).origin : ''
    }
    const entry = spec.bases[regionIndex] || spec.bases[0]
    try {
      return new URL(entry.displayUrl).host
    } catch {
      return providerHost(provider).replace(/^https?:\/\//, '')
    }
  }

  function renderApiBase(active) {
    if (!active) return
    const spec = currentSpec()
    const input = $('launchBaseUrl')
    const protoBar = $('launchProtocolBar')
    const regionBar = $('launchRegionBar')
    const badge = $('launchProtocolBadge')

    protoBar.hidden = !spec.proxy
    if (spec.proxy) {
      for (const btn of protoBar.querySelectorAll('[data-proto]')) {
        btn.disabled = busy
        btn.setAttribute('aria-pressed', String(btn.dataset.proto === proxyProtocol))
      }
    }

    const multiRegion = !spec.proxy && spec.bases.length > 1
    regionBar.hidden = !multiRegion
    if (multiRegion) {
      regionBar.replaceChildren(
        ...spec.bases.map((b, idx) => {
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.className = 'protoPill'
          btn.disabled = busy
          btn.textContent = b.label
          btn.setAttribute('aria-pressed', String(regionIndex === idx))
          btn.onclick = () => {
            if (regionIndex !== idx) {
              regionIndex = idx
              $('launchError').hidden = true
              resetTest()
              update()
            }
          }
          return btn
        }),
      )
    } else {
      regionBar.replaceChildren()
    }

    badge.hidden = Boolean(spec.proxy)
    badge.textContent = spec.protocolBadge || ''

    input.disabled = busy
    input.readOnly = !spec.editableBase
    if (spec.proxy) {
      input.placeholder = PROXY_PROTOCOL_ENDPOINTS[proxyProtocol] || PROXY_PROTOCOL_ENDPOINTS.chat
      if (document.activeElement !== input) input.value = customBaseDraft
    } else if (spec.local) {
      input.placeholder = spec.bases[0].displayUrl
      if (document.activeElement !== input) input.value = customBaseDraft || spec.bases[0].displayUrl
    } else {
      const entry = spec.bases[regionIndex] || spec.bases[0]
      input.placeholder = entry.displayUrl
      input.value = entry.displayUrl
    }
  }

  function renderModels(active) {
    if (!active) return
    const spec = currentSpec()
    const input = $('launchModelId')
    const scanBtn = $('launchLocalScan')
    scanBtn.hidden = !spec.local
    scanBtn.disabled = busy || localScanning

    const discovered = spec.local
      ? (localScan?.services?.find((s) => s.provider === provider)?.models ?? []).map((m) => m.id)
      : []
    const choices = [...new Set([...spec.presets, ...discovered])]
    if (selectedPreset !== '__custom__' && !choices.includes(selectedPreset)) {
      selectedPreset = choices[0] || '__custom__'
    }

    const isCustom = spec.allowCustomModel && selectedPreset === '__custom__'
    input.disabled = busy
    input.readOnly = !isCustom
    input.placeholder = isCustom ? t('输入模型 ID') : choices[0] || ''
    if (!isCustom) {
      input.value = selectedPreset
    } else if (document.activeElement !== input) {
      input.value = customModelDraft
    }

    const group = $('launchPresets')
    const items = spec.allowCustomModel ? [...choices, '__custom__'] : choices
    group.replaceChildren(
      ...items.map((id) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.disabled = busy
        button.textContent = id === '__custom__' ? t('自定义') : id
        button.setAttribute('aria-pressed', String(selectedPreset === id))
        button.onclick = () => {
          selectedPreset = id
          $('launchError').hidden = true
          resetTest()
          update()
          if (id === '__custom__') {
            input.value = customModelDraft
            input.focus()
          }
        }
        return button
      }),
    )
  }

  $('launchModelId').oninput = () => {
    if (selectedPreset === '__custom__') {
      customModelDraft = $('launchModelId').value
      $('launchError').hidden = true
      resetTest()
      update()
    }
  }

  $('launchBaseUrl').oninput = () => {
    const spec = currentSpec()
    if (!spec.editableBase) return
    customBaseDraft = $('launchBaseUrl').value
    const nextOrigin = hasValidCustomBaseUrl(customBaseDraft) ? new URL(customBaseDraft.trim()).origin : ''
    if (nextOrigin !== lastCustomOrigin) {
      if (lastCustomOrigin || spec.proxy) {
        $('launchKey').value = ''
        confirmedKeyProvider = null
      }
      lastCustomOrigin = nextOrigin
    }
    $('launchError').hidden = true
    resetTest()
    update()
  }

  for (const btn of $('launchProtocolBar').querySelectorAll('[data-proto]')) {
    btn.onclick = () => {
      const nextProto = btn.dataset.proto
      if (proxyProtocol !== nextProto) {
        proxyProtocol = nextProto
        if (customBaseDraft.trim()) {
          customBaseDraft = rewriteProxyEndpointSuffix(customBaseDraft, nextProto)
          $('launchBaseUrl').value = customBaseDraft
        }
        $('launchError').hidden = true
        resetTest()
        update()
      }
    }
  }

  const apiDraft = () => {
    const spec = currentSpec()
    const token = $('launchKey').value.trim()
    const model = selectedModel()
    if (spec.proxy) {
      return {
        provider: 'proxy',
        baseUrl: customBaseDraft.trim(),
        protocol: proxyProtocol,
        model,
        token,
      }
    }
    if (spec.local) {
      return {
        provider,
        baseUrl: activeBaseUrl(),
        model,
        token,
      }
    }
    if (provider === 'deepseek') {
      return { provider: 'deepseek', token }
    }
    const baseUrl = activeBaseUrl()
    return {
      provider,
      token,
      model,
      ...(baseUrl ? { baseUrl } : {}),
    }
  }

  function keyNeedsConfirmation() {
    const spec = currentSpec()
    const rawKey = $('launchKey').value
    if (spec.local) {
      if (!rawKey.trim()) return false
      return !hasValidCustomBaseUrl(activeBaseUrl()) || confirmedKeyProvider !== provider
    }
    const det = inspectApiKey(rawKey)
    if (spec.proxy && confirmedKeyProvider === 'proxy' && !hasValidCustomBaseUrl(customBaseDraft)) {
      return true
    }
    return requiresProviderConfirmation(det, provider, confirmedKeyProvider)
  }

  function renderKeyDetect(active) {
    const box = $('launchKeyDetect')
    if (!active) {
      box.hidden = true
      box.replaceChildren()
      return false
    }
    const spec = currentSpec()
    const rawKey = $('launchKey').value
    if (spec.local) {
      box.replaceChildren()
      if (!rawKey.trim()) {
        box.hidden = true
        return false
      }
      const validBase = hasValidCustomBaseUrl(activeBaseUrl())
      const needsConfirm = !validBase || confirmedKeyProvider !== provider
      box.hidden = false
      box.dataset.state = needsConfirm ? 'warn' : 'ok'
      if (!validBase) {
        box.textContent = pick('Enter a valid local endpoint first.', '请先填写有效的本机或内网地址。', 'Ingresa primero una dirección local válida.')
        return true
      }
      const origin = new URL(activeBaseUrl()).origin
      if (needsConfirm) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.disabled = busy
        btn.textContent = pick(`Send this key to ${origin}`, `确认将密钥发往 ${origin}`, `Enviar esta clave a ${origin}`)
        btn.onclick = () => {
          confirmedKeyProvider = provider
          resetTest()
          update()
        }
        box.append(btn)
        return true
      }
      box.textContent = pick(`Destination confirmed: ${origin}`, `已确认密钥接收地址：${origin}`, `Destino confirmado: ${origin}`)
      return false
    }

    if (spec.proxy && !hasValidCustomBaseUrl(customBaseDraft)) confirmedKeyProvider = null
    const det = inspectApiKey(rawKey)
    const needsConfirm = requiresProviderConfirmation(det, provider, confirmedKeyProvider)
    box.replaceChildren()

    if (det.kind === 'ambiguous' && needsConfirm) {
      box.hidden = false
      box.dataset.state = 'warn'
      const text = document.createElement('p')
      text.textContent = spec.proxy && !hasValidCustomBaseUrl(customBaseDraft)
        ? pick('Enter a valid API Base URL first before confirming this key.', '请先填写有效的 API Base 地址，再确认发送此密钥。', 'Ingresa primero una URL válida antes de confirmar esta clave.')
        : en
          ? 'This sk- prefix is shared by multiple providers. Choose a destination before testing or saving (nothing is sent until you confirm):'
          : '此 sk- 前缀可能属于多个服务商。请先确认目标服务商（确认前不会发送密钥）：'
      const actions = document.createElement('div')
      actions.className = 'keyDetectActions'
      const candidates = det.candidates.includes(provider) ? det.candidates : [provider, ...det.candidates]
      for (const candidate of candidates) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.disabled = busy
        if (candidate === 'proxy') {
          const proxyOrigin = spec.proxy && hasValidCustomBaseUrl(customBaseDraft) ? new URL(customBaseDraft.trim()).origin : ''
          btn.textContent = proxyOrigin ? `${t('第三方 API 代理')} (${proxyOrigin})` : t('第三方 API 代理')
          btn.onclick = () => {
            if (provider === 'proxy') {
              if (!hasValidCustomBaseUrl(customBaseDraft)) {
                $('launchBaseUrl').focus()
                return
              }
              confirmedKeyProvider = 'proxy'
              lastCustomOrigin = new URL(customBaseDraft.trim()).origin
            } else {
              const savedKey = $('launchKey').value
              selectProviderDefaults('proxy', true)
              $('launchKey').value = savedKey
            }
            resetTest()
            update()
            if (provider === 'proxy' && !hasValidCustomBaseUrl(customBaseDraft)) $('launchBaseUrl').focus()
          }
        } else {
          const host = candidate === provider ? activeDisplayHost() : providerHost(candidate).replace(/^https?:\/\//, '')
          btn.textContent = `${PROVIDER_LABELS[candidate] || candidate} (${host})`
          btn.onclick = () => {
            const savedKey = $('launchKey').value
            if (provider !== candidate) selectProviderDefaults(candidate, true)
            $('launchKey').value = savedKey
            confirmedKeyProvider = candidate
            resetTest()
            update()
          }
        }
        actions.append(btn)
      }
      box.append(text, actions)
      return true
    }

    if (det.kind === 'suggested' && needsConfirm) {
      box.hidden = false
      box.dataset.state = 'warn'
      const suggestedLabel = PROVIDER_LABELS[det.provider] || det.provider
      const suggestedHost = det.endpoint.replace(/^https?:\/\//, '')
      const curLabel = spec.proxy ? t('第三方 API 代理') : PROVIDER_LABELS[provider] || provider
      const curHost = activeDisplayHost()
      const text = document.createElement('p')
      text.textContent = en
        ? `Locally recognized as a ${suggestedLabel} key (${suggestedHost}). Confirm destination before sending:`
        : `本地识别为 ${suggestedLabel} 密钥（将发往 ${suggestedHost}）。请先确认目标服务商：`
      const actions = document.createElement('div')
      actions.className = 'keyDetectActions'
      const useSuggested = document.createElement('button')
      useSuggested.type = 'button'
      useSuggested.disabled = busy
      useSuggested.textContent = en
        ? `Use ${suggestedLabel} (${suggestedHost})`
        : `使用 ${suggestedLabel}（${suggestedHost}）`
      useSuggested.onclick = () => {
        const savedKey = $('launchKey').value
        selectProviderDefaults(det.provider, true)
        $('launchKey').value = savedKey
        confirmedKeyProvider = det.provider
        resetTest()
        update()
      }
      const keepCurrent = document.createElement('button')
      keepCurrent.type = 'button'
      keepCurrent.disabled = busy
      keepCurrent.textContent = curHost
        ? en
          ? `Keep ${curLabel} (${curHost})`
          : `仍发往 ${curLabel}（${curHost}）`
        : en
          ? `Enter API Base`
          : t('填写 API Base')
      keepCurrent.onclick = () => {
        if (spec.proxy && !hasValidCustomBaseUrl(customBaseDraft)) {
          $('launchBaseUrl').focus()
          return
        }
        confirmedKeyProvider = provider
        if (spec.proxy) lastCustomOrigin = new URL(customBaseDraft.trim()).origin
        resetTest()
        update()
      }
      actions.append(useSuggested, keepCurrent)
      box.append(text, actions)
      return true
    }

    if (det.kind === 'suggested' && det.provider === provider) {
      box.hidden = false
      box.dataset.state = 'ok'
      const label = PROVIDER_LABELS[det.provider] || det.provider
      const host = det.endpoint.replace(/^https?:\/\//, '')
      box.textContent = en
        ? `Locally recognized as ${label} key · Destination: ${host}`
        : `本地识别为 ${label} 密钥 · 将发往 ${host}`
      return false
    }
    if ((det.kind === 'ambiguous' || det.kind === 'suggested') && confirmedKeyProvider === provider) {
      const host = activeDisplayHost()
      if (!host) {
        box.hidden = true
        return true
      }
      box.hidden = false
      box.dataset.state = 'ok'
      const label = spec.proxy ? t('第三方 API 代理') : PROVIDER_LABELS[provider] || provider
      box.textContent = en
        ? `Destination confirmed: ${label} (${host})`
        : `已确认目标服务商：${label}（${host}）`
      return false
    }
    box.hidden = true
    return false
  }

  function renderCodexPanel(active) {
    $('launchCodexPanel').hidden = !active
    if (!active) return
    const status = $('launchCodexStatus')
    const prepBox = $('launchCodexPrepBox')
    const reuseBox = $('launchCodexReuseBox')
    const testBox = $('launchCodexTestBox')
    const applyBox = $('launchCodexApplyBox')
    const loginBtn = $('launchCodexLogin')
    const refreshBtn = $('launchCodexRefresh')
    const progressEl = $('launchCodexProgress')

    $('launchCodexRememberRow').hidden = !caps?.connection?.canPersist
    $('launchCodexApply').textContent = t('保存并应用')

    const info = codexInfo
    const asset = info?.asset || codexAsset
    $('launchCodexAssetMeta').textContent = formatCodexAssetMeta(asset)
    $('launchCodexPrepare').textContent = codexPrepareFailed ? t('重试下载') : t('准备官方登录组件')
    $('launchCodexCancelPrepare').hidden = !codexPreparing
    $('launchCodexPrepare').disabled = busy || codexPreparing || codexChecking || !asset
    $('launchCodexImport').disabled = busy || codexPreparing || codexChecking || !asset
    $('launchCodexCancelPrepare').disabled = !codexPreparing

    if (codexPreparing) {
      status.dataset.error = 'no'
      status.textContent = t('正在准备官方登录组件…')
      prepBox.hidden = false
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = true
      refreshBtn.disabled = true
      return
    }

    if (codexChecking) {
      status.dataset.error = 'no'
      status.textContent = t('正在检查本机 Codex CLI…')
      prepBox.hidden = true
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = true
      refreshBtn.disabled = true
      return
    }

    refreshBtn.disabled = busy || codexLoggingIn

    if (codexLoggingIn) {
      status.dataset.error = 'no'
      status.textContent = t('正在等待浏览器完成 Codex 登录…')
      prepBox.hidden = true
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = false
      loginBtn.disabled = false
      loginBtn.textContent = t('取消登录')
      return
    }

    if (!info || !info.installed || info.code === 'codexMissing') {
      status.dataset.error = 'no'
      status.textContent = probeMessage('codexMissing', 'codex') + ' ' + t('也可以在下方下载或离线导入官方登录组件。')
      prepBox.hidden = false
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = true
      return
    }

    prepBox.hidden = true
    if (!progressEl.dataset.error || progressEl.dataset.error !== 'yes') progressEl.hidden = !progressEl.textContent

    if (!info.isolated) {
      status.dataset.error = 'yes'
      status.textContent = codexConnectionError(info)
      prepBox.hidden = info.check !== 'app-server' || info.binarySource === 'env'
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = true
      return
    }

    const plan = info.planType ? ` (${info.planType})` : ''
    status.dataset.error = codexLoginNotice?.error ? 'yes' : 'no'
    if (codexLoginNotice) {
      status.textContent = codexLoginNotice.message
    } else if (!info.loggedIn) {
      status.textContent =
        (en ? `Official component ${info.cliVersion} ready (isolated). ` : `官方登录组件 ${info.cliVersion} 已就绪（只读隔离已验证）。`) +
        probeMessage('codexUnauthenticated', 'codex')
    } else {
      status.textContent = en
        ? `Official component ${info.cliVersion} ready${plan}.`
        : `官方登录组件 ${info.cliVersion} 已就绪${plan}。`
    }

    if (!info.loggedIn) {
      reuseBox.hidden = true
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = false
      loginBtn.disabled = busy
      loginBtn.textContent = t('登录 ChatGPT 账号')
      return
    }

    // Logged in: require explicit confirmation if existing login was detected before unlocking test & apply.
    if (!codexLoginConfirmed) {
      $('launchCodexReuseText').textContent =
        t('检测到本机已有 ChatGPT 登录状态，是否沿用？') + (plan ? ` ${plan}` : '')
      reuseBox.hidden = false
      $('launchCodexReuseConfirm').disabled = busy
      $('launchCodexRelogin').disabled = busy
      testBox.hidden = true
      applyBox.hidden = true
      loginBtn.hidden = true
      return
    }

    status.dataset.error = 'no'
    status.textContent = t('ChatGPT 账号已登录。请按需测试兼容性，确认后再切换或保存连接。')
    reuseBox.hidden = true
    loginBtn.hidden = true
    testBox.hidden = false
    applyBox.hidden = false
    $('launchCodexTest').disabled = busy
    $('launchCodexApply').disabled = busy
    $('launchCodexPersist').disabled = busy
  }

  async function refreshLaunchCodexStatus({ preserveConfirmed = false } = {}) {
    const version = ++codexStatusVersion
    codexLoginNotice = null
    $('launchCodexMirrorOption').hidden = true
    codexChecking = true
    if (!preserveConfirmed) codexLoginConfirmed = false
    update()
    try {
      const info = await call('codexStatus')
      if (version !== codexStatusVersion) return
      codexInfo = info
      if (info?.asset) codexAsset = info.asset
      if (!info?.loggedIn) codexLoginConfirmed = false
    } catch {
      if (version !== codexStatusVersion) return
      codexInfo = { ok: false, code: 'network', installed: false, isolated: false, loggedIn: false }
      codexLoginConfirmed = false
    } finally {
      if (version === codexStatusVersion) {
        codexChecking = false
        update()
      }
    }
  }

  async function runCodexPrepare(source) {
    if (codexPreparing || busy) return
    const isImport = source === 'offline'
    codexPreparing = true
    codexPrepareFailed = false
    $('launchCodexMirrorOption').hidden = true
    $('launchError').hidden = true
    const progressEl = $('launchCodexProgress')
    progressEl.dataset.error = 'no'
    progressEl.textContent = isImport ? t('正在验证 SHA-256 校验值…') : t('正在准备官方登录组件…')
    progressEl.hidden = false
    update()
    try {
      const res = await (isImport ? call('codexImportArchive') : call('codexPrepare', source))
      if (res?.ok) {
        progressEl.dataset.error = 'no'
        progressEl.textContent = t('官方登录组件已就绪。')
        codexPreparing = false
        await refreshLaunchCodexStatus()
      } else {
        codexPrepareFailed = res?.code !== 'cancelled'
        $('launchCodexMirrorOption').hidden = !res?.offerMirrors
        progressEl.dataset.error = res?.code === 'cancelled' ? 'no' : 'yes'
        progressEl.textContent = codexPrepareErrorMessage(res?.code)
      }
    } catch (e) {
      codexPrepareFailed = true
      progressEl.dataset.error = 'yes'
      progressEl.textContent = connectionMessage(e.message)
    } finally {
      codexPreparing = false
      update()
    }
  }

  async function runCodexLogin() {
    if (codexLoggingIn) {
      await call('codexCancelLogin').catch(() => {})
      return
    }
    if (busy || codexPreparing || !confirmCodexLogin()) return
    const version = codexStatusVersion
    codexLoggingIn = true
    codexLoginNotice = null
    codexLoginConfirmed = false
    $('launchError').hidden = true
    $('launchCodexTestResult').hidden = true
    $('launchCodexTestResult').textContent = ''
    update()
    try {
      const outcome = await call('codexLogin')
      if (version !== codexStatusVersion) return
      if (outcome?.ok) {
        codexLoginConfirmed = true
        await refreshLaunchCodexStatus({ preserveConfirmed: true })
      } else if (outcome?.code === 'cancelled') {
        codexLoginNotice = { message: t('已取消 Codex 登录。') }
      } else {
        codexLoginNotice = { error: true, message: codexConnectionError(outcome) }
      }
    } catch (e) {
      if (version === codexStatusVersion) codexLoginNotice = { error: true, message: connectionMessage(e.message) }
    } finally {
      codexLoggingIn = false
      update()
    }
  }

  function codexDraft() {
    const model = caps.connection.codexModel || ''
    const entry = codexInfo.models?.find((m) => model ? m.id === model : m.isDefault)
    return { provider: 'codex', model, effort: codexEffortFor(entry, caps.connection.codexEffort) }
  }

  async function runCodexTest() {
    if (busy || !codexLoginConfirmed) return
    busy = true
    $('launchError').hidden = true
    const result = $('launchCodexTestResult')
    result.dataset.error = 'no'
    result.textContent = t('正在测试连接…')
    result.hidden = false
    update()
    try {
      const code = await call('testConnection', codexDraft())
      const ok = code === 'vision'
      result.dataset.error = ok ? 'no' : 'yes'
      result.textContent = ok
        ? t('兼容性测试通过（仅表示能处理测试请求）。确认后即可切换或保存连接。')
        : probeMessage(code, 'codex')
    } catch (e) {
      result.dataset.error = 'yes'
      result.textContent = connectionMessage(e.message)
    } finally {
      busy = false
      update()
    }
  }

  async function applyCodexConnection() {
    if (busy || !codexLoginConfirmed) return
    busy = true
    $('launchError').hidden = true
    update()
    try {
      const wasSwitching = switching
      const persist = !$('launchCodexRememberRow').hidden && $('launchCodexPersist').checked
      const next = await call('saveConnection', {
        ...codexDraft(),
        persist,
      })
      syncSavedConnectionMeta(next)
      switching = false
      codexLoginConfirmed = false
      connected(next)
      if (!wasSwitching) step('shortcuts')
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

  function selectedGenericCliModel() {
    return cliSelectedPreset === '__custom__' ? cliCustomModelDraft.trim() : cliSelectedPreset
  }

  function genericCliDraft() {
    return {
      provider: cliProvider,
      model: selectedGenericCliModel(),
      effort: 'low',
    }
  }

  function renderGenericCliPanel(active) {
    $('launchGenericCliPanel').hidden = !active
    if (!active) return
    const spec = CLI_PROVIDER_SPECS[cliProvider] || CLI_PROVIDER_SPECS['claude-cli']
    $('launchGenericCliRememberRow').hidden = !caps?.connection?.canPersist
    $('launchGenericCliTransport').textContent = spec.transport

    const status = $('launchGenericCliStatus')
    const loginBtn = $('launchGenericCliLogin')
    const refreshBtn = $('launchGenericCliRefresh')
    refreshBtn.disabled = busy || genericCliChecking || genericCliLoggingIn

    if (genericCliChecking) {
      status.dataset.error = 'no'
      status.textContent = t('正在检查本机 CLI 状态…')
      loginBtn.hidden = true
    } else if (genericCliLoggingIn) {
      status.dataset.error = 'no'
      status.textContent = pick('Waiting for CLI sign-in…', '正在等待完成 CLI 登录…', 'Esperando inicio de sesión de la CLI…')
      loginBtn.hidden = false
      loginBtn.disabled = false
      loginBtn.textContent = t('取消登录')
    } else if (!genericCliInfo || !genericCliInfo.installed || genericCliInfo.code === 'cliMissing') {
      status.dataset.error = 'yes'
      status.textContent = probeMessage('cliMissing', cliProvider)
      loginBtn.hidden = true
    } else if (genericCliNotice) {
      status.dataset.error = genericCliNotice.error ? 'yes' : 'no'
      status.textContent = genericCliNotice.message
      loginBtn.hidden = genericCliInfo.loggedIn || cliProvider === 'opencode-cli'
      loginBtn.disabled = busy
      loginBtn.textContent = t('登录账号')
    } else if (!genericCliInfo.loggedIn) {
      status.dataset.error = 'no'
      const ver = genericCliInfo.cliVersion ? ` ${genericCliInfo.cliVersion}` : ''
      status.textContent =
        `${spec.label}${ver} · ` +
        probeMessage(cliProvider === 'opencode-cli' ? 'cliTerminalLogin' : 'cliUnauthenticated', cliProvider)
      loginBtn.hidden = cliProvider === 'opencode-cli'
      loginBtn.disabled = busy
      loginBtn.textContent = t('登录账号')
    } else {
      status.dataset.error = 'no'
      const ver = genericCliInfo.cliVersion ? ` ${genericCliInfo.cliVersion}` : ''
      const acct = genericCliInfo.accountLabel ? ` · ${genericCliInfo.accountLabel}` : ''
      status.textContent = `✓ ${spec.label}${ver}${acct}`
      loginBtn.hidden = true
    }

    const choices = [...new Set([...spec.presets, ...(genericCliInfo?.models ?? [])])]
    if (cliSelectedPreset !== '__custom__' && !choices.includes(cliSelectedPreset)) {
      cliSelectedPreset = choices[0] || '__custom__'
    }
    const input = $('launchCliModelId')
    const isCustom = cliSelectedPreset === '__custom__'
    input.disabled = busy
    input.readOnly = !isCustom
    input.placeholder = isCustom ? t('输入模型 ID') : choices[0] || ''
    if (!isCustom) input.value = cliSelectedPreset
    else if (document.activeElement !== input) input.value = cliCustomModelDraft

    const group = $('launchCliPresets')
    group.replaceChildren(
      ...[...choices, '__custom__'].map((id) => {
        const button = document.createElement('button')
        button.type = 'button'
        button.disabled = busy
        button.textContent = id === '__custom__' ? t('自定义') : id
        button.setAttribute('aria-pressed', String(cliSelectedPreset === id))
        button.onclick = () => {
          cliSelectedPreset = id
          $('launchError').hidden = true
          resetTest()
          update()
          if (id === '__custom__') {
            input.value = cliCustomModelDraft
            input.focus()
          }
        }
        return button
      }),
    )

    const readyToUse = Boolean(genericCliInfo?.installed && genericCliInfo?.loggedIn) && !genericCliChecking && !genericCliLoggingIn
    $('launchGenericCliTest').disabled = busy || !readyToUse
    $('launchGenericCliApply').disabled = busy || !readyToUse
    $('launchGenericCliPersist').disabled = busy
  }

  $('launchCliModelId').oninput = () => {
    if (cliSelectedPreset === '__custom__') {
      cliCustomModelDraft = $('launchCliModelId').value
      $('launchError').hidden = true
      resetTest()
      update()
    }
  }

  async function refreshGenericCliStatus() {
    if (cliProvider === 'codex') return refreshLaunchCodexStatus()
    const target = cliProvider
    const version = ++genericCliStatusVersion
    genericCliChecking = true
    genericCliNotice = null
    update()
    try {
      const info = await call('cliStatus', target)
      if (version !== genericCliStatusVersion || cliProvider !== target) return
      genericCliInfo = info
    } catch {
      if (version !== genericCliStatusVersion || cliProvider !== target) return
      genericCliInfo = { ok: false, code: 'network', installed: false, loggedIn: false }
    } finally {
      if (version === genericCliStatusVersion) {
        genericCliChecking = false
        update()
      }
    }
  }

  async function runGenericCliLogin() {
    if (genericCliLoggingIn) {
      await call('cliCancelLogin').catch(() => {})
      return
    }
    if (busy || cliProvider === 'codex') return
    const target = cliProvider
    const version = genericCliStatusVersion
    genericCliLoggingIn = true
    genericCliNotice = null
    $('launchError').hidden = true
    $('launchGenericCliTestResult').hidden = true
    update()
    try {
      const outcome = await call('cliLogin', target)
      if (version !== genericCliStatusVersion || cliProvider !== target) return
      if (outcome?.ok) {
        await refreshGenericCliStatus()
      } else if (outcome?.code === 'cancelled') {
        genericCliNotice = { message: t('已取消操作。') }
      } else {
        genericCliNotice = { error: true, message: probeMessage(outcome?.code || 'cliUnauthenticated', target) }
      }
    } catch (e) {
      if (version === genericCliStatusVersion) {
        genericCliNotice = { error: true, message: connectionMessage(e.message) }
      }
    } finally {
      genericCliLoggingIn = false
      update()
    }
  }

  async function runGenericCliTest() {
    if (busy || !genericCliInfo?.loggedIn) return
    busy = true
    $('launchError').hidden = true
    const result = $('launchGenericCliTestResult')
    result.dataset.error = 'no'
    result.textContent = t('正在测试连接…')
    result.hidden = false
    update()
    try {
      const code = await call('testConnection', genericCliDraft())
      const ok = code === 'vision'
      result.dataset.error = ok ? 'no' : 'yes'
      result.textContent = ok
        ? t('兼容性测试通过（仅表示能处理测试请求）。确认后即可切换或保存连接。')
        : probeMessage(code, cliProvider)
    } catch (e) {
      result.dataset.error = 'yes'
      result.textContent = connectionMessage(e.message)
    } finally {
      busy = false
      update()
    }
  }

  async function applyGenericCliConnection() {
    if (busy || !genericCliInfo?.loggedIn) return
    busy = true
    $('launchError').hidden = true
    update()
    try {
      const wasSwitching = switching
      const persist = !$('launchGenericCliRememberRow').hidden && $('launchGenericCliPersist').checked
      const next = await call('saveConnection', {
        ...genericCliDraft(),
        persist,
      })
      syncSavedConnectionMeta(next)
      switching = false
      connected(next)
      if (!wasSwitching) step('shortcuts')
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

  async function scanLocal() {
    if (localScanning) return
    const version = ++localScanVersion
    localScanning = true
    const status = $('launchLocalStatus')
    status.dataset.error = 'no'
    status.textContent = t('正在检测本机 Ollama 与 LM Studio…')
    status.hidden = false
    update()
    try {
      const found = await call('discoverLocalModels')
      if (version !== localScanVersion) return
      localScan = found
      const svc = found?.services?.find((s) => s.provider === provider)
      const count = svc?.models?.length || 0
      status.dataset.error = 'no'
      status.textContent = count
        ? pick(`Detected ${count} local model(s).`, `已检测到 ${count} 个本机模型。`, `Se detectaron ${count} modelos locales.`)
        : ''
      status.hidden = !count
    } catch (e) {
      if (version !== localScanVersion) return
      localScan = { services: [] }
      status.dataset.error = 'yes'
      status.textContent = connectionMessage(e.message)
      status.hidden = false
    } finally {
      if (version === localScanVersion) {
        localScanning = false
        update()
      }
    }
  }

  function setBrain(value) {
    brain = value
    const dual = value === 'dual'
    $('brainSingle').setAttribute('aria-pressed', String(!dual))
    $('brainDual').setAttribute('aria-pressed', String(dual))
    const slot = caps?.defaultVisionSlot
    const currentModel = slot === 'primary' ? caps : caps?.[slot]
    const localPlanner = Boolean(slot === 'chat' && currentModel?.local)
    $('brainHint').textContent = dual
      ? dualDisclosure(caps?.fastDecider, localPlanner)
      : t('一个视觉模型直接定位目标，响应更快。')
    update()
  }
  $('brainSingle').onclick = () => setBrain('single')
  $('brainDual').onclick = () => setBrain('dual')

  function update(voiceState) {
    const slot = caps.defaultVisionSlot
    const { source, unreadable, canPersist } = caps.connection
    const locked = source === 'locked'
    const needsKey = !slot && (source === 'default' || unreadable)
    const ready = !!slot && !locked && !unreadable
    const editing = !compact && (needsKey || switching)
    const cliMode = editing && intent === 'cli'
    const keyMode = editing && intent !== 'cli'
    const spec = currentSpec()

    if ($('launchUnreadableNotice')) $('launchUnreadableNotice').hidden = !unreadable || !editing
    const summary = $('launchSummary')
    if (summary) {
      const conflicts = caps?.shortcutConflicts || {}
      const hasConflict = Boolean(
        conflicts.toggle || conflicts.voice || conflicts.globalPtt || conflicts.emergencyStop,
      )
      summary.hidden = !hasConflict || compact
      if (hasConflict) {
        const chip = document.createElement('span')
        chip.className = 'summaryChip'
        chip.dataset.tone = 'warn'
        chip.textContent = t('全局快捷键存在冲突，请使用面板或托盘操作。')
        summary.replaceChildren(chip)
      } else {
        summary.replaceChildren()
      }
    }
    if ($('launchDesktopTitle')) {
      $('launchDesktopTitle').textContent = !editing && ready ? t('桌面控制就绪') : t('连接模型')
    }
    $('launchAuthSwitch').hidden = !editing
    $('launchCliSection').hidden = !cliMode
    $('launchCredentials').hidden = !keyMode
    if (!spec.local) $('launchLocalStatus').hidden = true

    renderApiBase(keyMode)
    renderModels(keyMode)

    const choosingModel = editing
    const showScopeFooter = !editing && ready
    const showLockedNav = !editing && locked && !compact
    if ($('launchScopeFooter')) $('launchScopeFooter').hidden = !(showScopeFooter || showLockedNav)
    if ($('wizReadyBackToStep1')) $('wizReadyBackToStep1').hidden = compact || !(showScopeFooter || showLockedNav)
    if ($('wizLockedSkipModel')) $('wizLockedSkipModel').hidden = !showLockedNav
    if ($('wizStep2ToStep3')) $('wizStep2ToStep3').hidden = compact || !(showScopeFooter || showLockedNav)
    if ($('launchScopeGrid')) $('launchScopeGrid').hidden = !showScopeFooter
    $('launchStart').hidden = !showScopeFooter
    $('launchDesktop').classList.toggle('connecting', choosingModel)
    if (choosingModel && $('launchPermissions')) $('launchPermissions').hidden = true
    $('launchOptions').hidden = !showScopeFooter
    $('quickCommand').hidden = !ready
    const saveBtnLabel = switching ? t('保存并应用') : t('保存并下一步')
    $('launchSaveApiKey').textContent = saveBtnLabel
    $('launchCodexApply').textContent = saveBtnLabel
    $('launchGenericCliApply').textContent = saveBtnLabel

    for (const [id, name] of Object.entries(intentButtons)) {
      $(id).setAttribute('aria-pressed', String(editing && (name === 'cli' ? cliMode : keyMode)))
    }
    for (const [id, name] of Object.entries(cliProviderButtons)) {
      $(id).disabled = busy
      $(id).setAttribute('aria-pressed', String(cliMode && cliProvider === name))
    }
    for (const [id, name] of Object.entries(apiProviderButtons)) {
      $(id).setAttribute('aria-pressed', String(keyMode && provider === name))
    }

    $('launchKeyLabel').textContent = t('密钥')
    $('launchCreateKey').hidden = Boolean(spec.local || spec.proxy)
    $('launchCreateKey').textContent = t('获取密钥 ↗')
    if (spec.cliJump) {
      $('launchJumpCli').hidden = false
      $('launchJumpCli').textContent = t(spec.cliJump.label)
      $('launchJumpCli').onclick = () => {
        intent = 'cli'
        cliProvider = spec.cliJump.cli
        const cliSpec = CLI_PROVIDER_SPECS[cliProvider]
        if (cliSpec) cliSelectedPreset = cliSpec.presets[0]
        clearSecrets()
        resetTest()
        update()
        if (cliProvider === 'codex') refreshLaunchCodexStatus()
        else refreshGenericCliStatus()
      }
    } else {
      $('launchJumpCli').hidden = true
      $('launchJumpCli').onclick = null
    }

    const proxyLoopbackKeyless =
      spec.proxy && (proxyProtocol === 'chat' || proxyProtocol === 'anthropic') && isLoopbackUrl(customBaseDraft)
    $('launchKey').placeholder = spec.local
      ? t('本机推理无需 API 密钥（内网可选填）')
      : proxyLoopbackKeyless
        ? pick('Optional for 127.0.0.1 / localhost', '本机 127.0.0.1 可留空', 'Opcional para 127.0.0.1 / localhost')
        : spec.keyPlaceholder || t('粘贴 API 密钥')

    $('launchTestNote').textContent =
      provider === 'anthropic' || provider === 'openrouter'
        ? t('测试会给主模型发送固定短文本，不含画面或声音。可能产生费用。兼容性测试通过只表示能处理测试请求。')
        : t('测试只发送内置图片和固定短文本，可能产生 API 费用。兼容性测试通过只表示能处理测试请求。')

    const needsKeyConfirm = renderKeyDetect(keyMode)
    renderCodexPanel(cliMode && cliProvider === 'codex')
    renderGenericCliPanel(cliMode && cliProvider !== 'codex')

    $('rememberRow').hidden = !canPersist
    $('launchFallbackRow').hidden = !editing
    $('launchCancelSwitch').hidden = !switching

    if (caps.platform === 'darwin') {
      $('rememberRow').title =
        $('launchCodexRememberRow').title =
        $('launchGenericCliRememberRow').title =
        $('launchUnlock').title =
          t('保存或解锁可能需要允许访问钥匙串。')
    }

    if ($('wizBackToStep1')) $('wizBackToStep1').hidden = Boolean(switching)
    if ($('wizSkipModel')) $('wizSkipModel').hidden = Boolean(switching)
    $('launchConnected').hidden = needsKey || editing
    $('launchConnected').dataset.locked = locked ? 'yes' : 'no'
    $('launchReady').hidden = !ready
    if ($('launchConnDot')) $('launchConnDot').hidden = !ready
    if ($('launchLockedBadge')) $('launchLockedBadge').hidden = !locked
    if ($('launchLockedHint')) $('launchLockedHint').hidden = !locked || compact
    $('launchSwitchConnection').hidden = needsKey || compact || switching
    $('launchUnlock').hidden = !locked

    const model = slot === 'primary' ? caps : caps[slot]
    const localPlanner = ready && slot === 'chat' && !!model?.local
    $('brainHint').textContent =
      brain === 'dual'
        ? dualDisclosure(caps?.fastDecider, localPlanner)
        : t('一个视觉模型直接定位目标，响应更快。')
    const savedMeta = locked ? readSavedConnectionMeta() : null
    $('launchModel').textContent = locked
      ? savedMeta?.label || t('已保存的模型连接')
      : ready
        ? describeActiveModel(caps) || model?.model || ''
        : t('请选择视觉模型')
    const endpoint = ['primary', 'alternate'].includes(slot) ? caps.endpoint : model?.endpoint
    const recipient = needsKey
      ? PROVIDER_LABELS[provider] || 'OpenAI'
      : slot === 'deepseek'
        ? 'DeepSeek (' + endpoint + ')'
        : slot === 'gemini'
          ? 'Gemini (' + endpoint + ')'
          : slot === 'codex'
            ? pick('OpenAI (Codex CLI)', 'OpenAI（Codex CLI）', 'OpenAI (Codex CLI)')
            : CLI_PROVIDER_SPECS[slot]
              ? `${CLI_PROVIDER_SPECS[slot].label} (${endpoint})`
              : model?.ollamaCloud
                ? 'Ollama Cloud (' + endpoint + ')'
                : endpoint
    const canGuide = !editing && ready
    const displays = Array.isArray(caps.displays) ? caps.displays : []
    if (selectedDisplayId == null && displays.length) {
      try {
        const savedDisplay = localStorage.getItem('lastDisplayId')
        if (savedDisplay && displays.some((d) => String(d.id) === savedDisplay)) selectedDisplayId = savedDisplay
      } catch {}
    }
    selectedDisplayId = syncDisplayOptions($('launchDisplay'), caps.displays, selectedDisplayId)
    const missingDisplay = selectedDisplayId === ''
    if (missingDisplay) {
      launchRegion = null
      revokeScopeConsent($('launchAx'), $('launchAskPolicy'), $('launchPrelocate'))
    }
    $('launchDisplayRow').hidden = !canGuide || (compact && !missingDisplay) || !Array.isArray(caps.displays)
    $('launchRegionRow').hidden = !canGuide || compact || missingDisplay
    const screenName = displayShortName(displays, selectedDisplayId)
    const launchArea = launchRegion
      ? pick(`the selected area on ${screenName}`, `${screenName}所选区域`)
      : pick(
          `the ${selectedDisplayId != null && displays.find((d) => String(d.id) === String(selectedDisplayId))?.primary === false ? screenName : 'main screen'}`,
          `整个${screenName}`,
        )
    $('launchFullScreen').hidden = !launchRegion
    $('launchRegionLabel').textContent = launchRegion
      ? `${launchRegion.width} × ${launchRegion.height}`
      : pick(`Full ${screenName}`, `整个${screenName}`)
    $('launchGuideRow').hidden = !canGuide
    const wayland = caps.linuxSession?.wayland
    const guideRequired = wayland && !caps.linuxSession.emergencyStop && !caps.linuxSession.canRequestStop
    if (!canGuide) $('launchGuide').checked = false
    else if (wayland && (guideRequired || !waylandPointerRequested)) $('launchGuide').checked = true
    const guideEnabled = canGuide && $('launchGuide').checked
    const axPlatformReady = !!caps?.axTree?.supported && !editing && ready && axSlotSupported(slot, model)
    const canAx = axPlatformReady && brain === 'single' && !missingDisplay
    $('launchAxRow').hidden = !axPlatformReady
    if (!canAx) $('launchAx').checked = false
    $('launchAxNote').hidden = !axPlatformReady || brain !== 'dual'
    $('launchAxNote').textContent = axPlatformReady && brain === 'dual' ? axDisclosure(caps, { dual: true }) : ''
    const axEnabled = canAx && $('launchAx').checked
    const canPolicy = !guideEnabled && !editing && ready
    $('launchAskPolicyRow').hidden = !canPolicy
    const canLaunchTurbo = brain !== 'dual' || (slot !== 'valen' && !!caps?.fastDecider)
    const turboOpt = $('launchAskPolicy').querySelector('[value=turbo]')
    if (turboOpt) turboOpt.disabled = !canLaunchTurbo
    if (!canLaunchTurbo && $('launchAskPolicy').value === 'turbo') $('launchAskPolicy').value = 'smart'
    const askPolicy = canPolicy ? $('launchAskPolicy').value : 'always'
    const pref = askPolicyPreference()
    const fullPolicyNote = canPolicy
      ? askPolicyNote(askPolicy, { dual: brain === 'dual', migrated: pref.migrated && askPolicy === pref.policy })
      : ''
    $('launchAskPolicy').title = fullPolicyNote
    $('launchPolicyHint').textContent = !canPolicy
      ? ''
      : askPolicy === 'always'
        ? t('每步动作前暂停等你确认')
        : askPolicy === 'turbo'
          ? t('本次会话普通与发送操作均自动执行')
          : t('普通点击自动执行，发送/删除/支付前必询问')
    $('launchPolicyHint').title = fullPolicyNote
    $('launchDisclosure').hidden = editing || !ready
    const modelLabel = ready ? model?.model || recipient : recipient
    const clickFocusNote = wayland
      ? t('Wayland 指针操作会移动系统光标，无法自动归位，键盘输入已禁用。')
      : en
        ? 'Actual clicks briefly borrow the cursor and may switch the foreground window.'
        : '实际点击会短暂借用光标并可能切换目标前台窗口。'
    const endpointNote = localPlanner
      ? t('请确认该服务在本机推理，服务本身可能转发数据。')
      : slot === 'codex' || CLI_PROVIDER_SPECS[slot]
        ? pick('Uses your signed-in CLI subscription.', '使用已登录的 CLI 订阅额度。', 'Usa la suscripción iniciada en la CLI.')
        : pick('API fees may apply.', '可能计费。', 'Pueden aplicarse cargos de API.')
    const sharesPartials = !axEnabled && currentSpeechPack() === 'zh-en'
    const shared = pick(
      `Microphone audio stays local with offline speech recognition. ${recipient} receives ${sharesPartials ? 'partial transcripts, ' : ''}transcribed and typed commands, recent actions and images of ${launchArea}. ${endpointNote}`,
      `离线识别时，麦克风音频留在本机。${recipient} 接收${sharesPartials ? '转写片段、' : ''}语音转写和键入的指令、近期操作和${launchArea}截图。${endpointNote}`,
      `Con el reconocimiento sin conexión, el audio del micrófono se queda en el dispositivo. ${recipient} recibe ${sharesPartials ? 'transcripciones parciales, ' : ''}comandos transcritos y escritos, acciones recientes e imágenes de ${launchArea}. ${endpointNote}`,
    )
    const controlNote = guideEnabled
      ? en
        ? 'Open Skydive will only draw annotations on screen without clicking or typing.'
        : 'Open Skydive 只会在屏幕上绘制标注，不会点击或输入。'
      : pick('Steps can run as you speak. ', '边说边执行。', 'Los pasos pueden ejecutarse mientras hablas. ') + clickFocusNote
    const fullDisclosure = [
      shared,
      localPlanner && !guideEnabled && brain === 'dual' && dualDisclosure(caps.fastDecider, true),
      controlNote,
      wayland ? t('可在系统共享指示器中停止共享。') : pick('Press Esc twice to exit.', '双按 Esc 退出。', 'Pulsa Esc dos veces para salir.'),
      !guideEnabled && fullPolicyNote,
      axEnabled && axDisclosure(caps, { modelName: modelLabel, endpoint: recipient, area: launchArea }),
    ]
      .filter(Boolean)
      .join(' ')
    $('launchDisclosure').title = fullDisclosure
    $('launchDisclosure').textContent = pick(
      `Offline audio stays local · Sends ${launchArea} screenshots & current command to ${recipient} · Double-Esc to stop anytime.`,
      `离线语音留在本机 · 每步仅向 ${recipient} 发送${launchArea}截图与当前指令 · 双按 Esc 随时急停。`,
      `El audio sin conexión queda local · Envía capturas de ${launchArea} y tu comando a ${recipient} · Pulsa Esc dos veces para parar.`,
    )
    if (ready && endpoint?.startsWith('http:')) {
      $('launchDisclosure').textContent += ' ' + t('当前连接使用明文 HTTP。')
    }
    $('launchStartLabel').textContent = t(
      guideEnabled ? '开启桌面仅标注模式' : '开启桌面控制',
    )
    if (!localPlanner && brain === 'dual' && !$('launchOptions').open)
      $('launchDisclosure').textContent += ' ' + dualDisclosure(caps.fastDecider, false)
    $('launchPrelocateRow').hidden = guideEnabled || axEnabled || editing || slot !== 'deepseek'
    if ($('launchPrelocateRow').hidden) $('launchPrelocate').checked = false

    const hasKey = !!$('launchKey').value.trim()
    const hasModel = !!selectedModel()
    const validBase = !spec.editableBase || hasValidCustomBaseUrl(activeBaseUrl())
    const keyReady = Boolean(spec.local || proxyLoopbackKeyless || hasKey)
    const apiFormReady = hasModel && validBase && keyReady && !needsKeyConfirm

    if (missingDisplay) {
      $('launchDisclosure').textContent = en
        ? 'Select a display to continue. Screen sharing is paused.'
        : '请重新选择要共享的屏幕。'
    }
    $('launchStart').disabled = busy || choosingModel || editing || missingDisplay || !ready
    $('launchTest').disabled = busy || !apiFormReady
    $('launchSaveApiKey').disabled = busy || !apiFormReady

    for (const id of [
      'launchKey',
      'launchBaseUrl',
      ...Object.keys(intentButtons),
      ...Object.keys(apiProviderButtons),
      'launchCreateKey',
      'launchJumpCli',
      'launchPersist',
      'launchGenericCliPersist',
      'launchUnlock',
      'launchSwitchConnection',
      'launchFallbackTrial',
      'launchReselectIntent',
      'launchCancelSwitch',
      'brainSingle',
      'brainDual',
      'launchGuide',
      'launchDisplay',
      'launchCrop',
      'launchFullScreen',
      'launchPrelocate',
      'launchAskPolicy',
      'launchSettings',
      'launchBack',
      'quickCommand',
      'language',
    ])
      if ($(id)) $(id).disabled = busy
    $('launchGuide').disabled = busy || Boolean(guideRequired)
    $('launchLocalScan').disabled = busy || localScanning
    $('launchAx').disabled = busy || !canAx
    $('launchAskPolicy').disabled = busy || missingDisplay
    const speechLang = currentSpeechLanguage()
    const speechPack = currentSpeechPack()
    if ($('launchSpeechLang').value !== speechLang) $('launchSpeechLang').value = speechLang
    if ($('launchSpeechPack').value !== speechPack) $('launchSpeechPack').value = speechPack
    if ($('wizSpeechPack') && $('wizSpeechPack').value !== speechPack) $('wizSpeechPack').value = speechPack
    if ($('wizSummonKey')) {
      $('wizSummonKey').textContent =
        formatAccelerator(caps.hotkey, caps.platform || 'darwin') ||
        (caps.platform === 'darwin' ? '⌃ + Space' : 'Ctrl + Shift + Space')
    }
    if ($('wizVoiceBadge')) {
      $('wizVoiceBadge').textContent = t(
        caps.voice
          ? '已就绪'
          : voiceState === 'loading'
            ? '下载中…'
            : voiceState === 'importing'
              ? '导入中…'
              : '未安装（可跳过）',
      )
      $('wizVoiceBadge').dataset.policy = caps.voice ? 'smart' : ''
    }
    if ($('wizDownloadVoice')) {
      const loading = voiceState === 'loading' || voiceState === 'importing'
      $('wizDownloadVoice').hidden = Boolean(caps.voice || voiceState === 'importing' || !caps.canInstallVoice)
      $('wizDownloadVoice').textContent = voiceState === 'loading' ? t('取消') : t('下载语音包')
      if ($('wizImportVoice')) $('wizImportVoice').hidden = Boolean(caps.voice || loading || !caps.canInstallVoice)
    }
    if ($('launchSpeechHotwordsBox')) $('launchSpeechHotwordsBox').hidden = speechPack !== 'qwen3'
    if ($('launchSpeechHotwords') && document.activeElement !== $('launchSpeechHotwords')) {
      $('launchSpeechHotwords').value = caps?.speechHotwords || ''
    }
    const phraseKey = `${Boolean(caps.voice)}:${speechPack}:${speechLang}`
    if ($('checkPhrase').disabled !== !caps.voice || (!micCheck && phraseKey !== lastPhraseKey)) {
      $('phraseResult').textContent = caps.voice ? phraseHint() : missingPack()
      $('checkPhrase').disabled = !caps.voice
      lastPhraseKey = phraseKey
    }
    const sizeLabel = speechPack === 'qwen3' ? '838 MB' : speechPack === 'multilingual' ? '198 MB' : '134 MB'
    $('launchSpeechNote').textContent = speechPack === 'qwen3'
      ? pick(
          'Qwen3-ASR 0.6B + Silero VAD delivers high-accuracy local recognition across 30 languages and 22 Chinese dialects and accents and supports custom hotwords. For offline import, put silero_vad.onnx next to the .tar.bz2 file.',
          'Qwen3-ASR 0.6B + Silero VAD 提供高精度本机语音识别，支持 30 种语言、22 种中文方言和口音、中英混说与自定义热词。离线导入时请将 silero_vad.onnx 与 .tar.bz2 归档放在同一目录。',
          'Qwen3-ASR 0.6B + Silero VAD ofrece reconocimiento local de alta precisión en 30 idiomas y 22 dialectos y acentos del chino con palabras clave personalizadas. Para importar sin conexión, coloca silero_vad.onnx junto al archivo .tar.bz2.',
        )
      : speechPack === 'multilingual'
        ? pick(
            'Whisper Base + Silero VAD recognizes Bengali, Hindi, Polish, Portuguese, Chinese and English locally. For offline import, put silero_vad.onnx next to the .tar.bz2 file. A connected remote model may receive transcripts and screenshots.',
            'Whisper Base + Silero VAD 在本机识别孟加拉语、印地语、波兰语、葡萄牙语、中文和英文。离线导入时请将 silero_vad.onnx 与 .tar.bz2 归档放在同一目录。连接远程模型后，转写文字和画面可能发给该模型。',
            'Whisper Base + Silero VAD reconoce bengalí, hindi, polaco, portugués, chino e inglés en el dispositivo. Para importar sin conexión, coloca silero_vad.onnx junto al archivo .tar.bz2. El modelo remoto conectado puede recibir transcripciones y capturas.',
          )
        : t(caps.voice && caps.voiceSource === 'bundled'
            ? '已内置中英语音包，断网即可离线使用。'
            : '从 GitHub 下载并校验，或导入本地 .tar.bz2 离线归档，安装后可离线使用。')
    if (!voiceState) return
    const loading = voiceState === 'loading' || voiceState === 'importing'
    const failed = voiceState === 'failed' || voiceState === 'importFailed'
    $('launchVoice').hidden = caps.voice || voiceState === 'importing' || !caps.canInstallVoice
    $('launchImportVoice').hidden = caps.voice || loading || !caps.canInstallVoice
    $('launchVoice').textContent = voiceState === 'loading' ? t('取消') : voiceState === 'failed' ? t('重新下载') : pick('Download', t('下载语音包'), 'Descargar') + ' · ' + sizeLabel
    $('launchVoice').title = t(voiceState === 'loading' ? '取消' : '从 GitHub 下载，仅用文字可跳过')
    $('launchImportVoice').title = t('选择本地已下载的 .tar.bz2 语音归档，校验 SHA-256 后离线安装')
    $('launchVoiceState').hidden = !$('launchVoice').hidden && !failed && !loading
    $('launchVoiceState').textContent = t(
      caps.voice
        ? '已就绪'
        : voiceState === 'importing'
          ? '正在校验并导入离线语音包…'
          : loading
            ? '正在下载并校验语音包…'
            : voiceState === 'importFailed'
              ? '导入失败'
              : failed
                ? '下载失败'
                : '请检查语音包路径',
    )
    $('launchVoiceState').dataset.ready = String(!!caps.voice)
  }

  function resetTest() {
    for (const id of ['launchTestResult', 'launchCodexTestResult', 'launchGenericCliTestResult']) {
      $(id).hidden = true
      $(id).textContent = ''
    }
  }

  function show(visible, page = 'welcome', trialOptions) {
    waylandPointerRequested = false
    document.body.classList.toggle('starting', visible)
    $('launchSettings').hidden = $('launch').hidden = !visible
    if ($('workflowsBtn')) $('workflowsBtn').hidden = !visible && Boolean(getCfg?.()?.desktop)
    intent = 'apikey'
    cliProvider = 'codex'
    proxyProtocol = 'chat'
    selectProviderDefaults('openai')
    switching = false
    codexLoginConfirmed = false
    clearSecrets()
    const defaultRemember = Boolean(caps?.connection?.canPersist)
    $('launchPersist').checked =
      $('launchCodexPersist').checked =
      $('launchGenericCliPersist').checked =
        defaultRemember
    $('launchGuide').checked =
      $('launchPrelocate').checked =
      $('launchAx').checked =
        false
    $('launchAskPolicy').value = preferredAskPolicy()
    $('launchError').hidden = true
    resetTest()
    if (visible) setBrain(preferredBrain())
    step(visible && page, trialOptions)
  }

  async function saveInlineConnection(payload, persist) {
    if (busy) return
    busy = true
    $('launchError').hidden = true
    update()
    try {
      if (payload.provider === 'ollama' || payload.provider === 'lmstudio') {
        const result = $('launchTestResult')
        result.dataset.error = 'no'
        result.textContent = t('正在用内置蓝方块图片验证视觉能力…')
        result.hidden = false
        const code = await call('testConnection', payload)
        if (code !== 'vision') {
          result.dataset.error = 'yes'
          result.textContent = probeMessage(code, payload.provider)
          return
        }
        result.hidden = true
      }
      const wasSwitching = switching
      const next = await call('saveConnection', { ...payload, persist })
      syncSavedConnectionMeta(next)
      clearSecrets()
      switching = false
      connected(next)
      if (!wasSwitching) {
        step('shortcuts')
      }
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

  async function begin(unlock) {
    if (busy) return
    busy = true
    const guide = !$('launchGuideRow').hidden && $('launchGuide').checked
    const prelocate = !guide && !$('launchPrelocateRow').hidden && $('launchPrelocate').checked
    const axTree = !$('launchAxRow').hidden && !$('launchAx').disabled && $('launchAx').checked
    const selectedPolicy =
      !guide && !$('launchAskPolicyRow').hidden ? $('launchAskPolicy').value : 'always'
    const command = !unlock && $('quickCommand').value.trim()
    $('launchError').hidden = true
    update()
    try {
      if (unlock) {
        const next = await call('unlockConnection')
        syncSavedConnectionMeta(next)
        clearSecrets()
        switching = false
        $('launchGuide').checked = false
        $('launchAx').checked = false
        $('launchAskPolicy').value = preferredAskPolicy()
        connected(next)
        return
      }
      const modelSlot = caps.defaultVisionSlot
      if (!modelSlot || selectedDisplayId === '') return
      const canLaunchTurbo = brain !== 'dual' || (modelSlot !== 'valen' && !!caps?.fastDecider)
      const askPolicy = !canLaunchTurbo && selectedPolicy === 'turbo' ? 'smart' : selectedPolicy
      const savePolicy = !guide && !$('launchAskPolicyRow').hidden && (askPolicy === 'always' || askPolicy === 'smart')
      await call('configure', {
        desktop: true,
        mode: 'vision',
        modelSlot,
        brain,
        displayId: selectedDisplayId,
        region: launchRegion,
        moveTakeover: preferredMoveTakeover(),
        speed: 'fast',
        guide,
        axTree,
        incremental: true,
        continuous: true,
        prelocate: !guide && !axTree && modelSlot === 'deepseek' && prelocate,
        quick: true,
        askPolicy,
        countdown: false,
      })
      if (savePolicy) saveAskPolicy(askPolicy)
      try {
        localStorage.setItem('macLastDesktop', 'vision')
        if (selectedDisplayId != null && selectedDisplayId !== '') {
          localStorage.setItem('lastDisplayId', String(selectedDisplayId))
        }
      } catch {}
      if (command) await call('submit', command)
    } catch (e) {
      if (compact) step('desktop')
      else if (caps.platform === 'darwin') permissions()
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

  $('launchGuide').onchange = () => {
    waylandPointerRequested = Boolean(caps.linuxSession?.canRequestStop && !$('launchGuide').checked)
    update()
  }
  function changeLaunchScope(id, region = null) {
    selectedDisplayId = id
    launchRegion = region
    revokeScopeConsent($('launchAx'), $('launchAskPolicy'), $('launchPrelocate'))
    update()
  }
  $('launchDisplay').onchange = () => changeLaunchScope($('launchDisplay').value)
  $('launchCrop').onclick = async () => {
    if (busy) return
    $('launchCrop').disabled = true
    try {
      const label = displayShortName(caps?.displays, selectedDisplayId)
      const selected = await call('selectRegion', {
        language: lang,
        displayId: selectedDisplayId,
        label,
      })
      if (selected) changeLaunchScope(selected.displayId ?? selectedDisplayId, selected)
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      $('launchCrop').disabled = false
    }
  }
  $('launchFullScreen').onclick = () => changeLaunchScope(selectedDisplayId)
  $('launchOptions').ontoggle = () => update()
  $('launchAx').onchange = () => update()
  $('launchAskPolicy').onchange = () => update()
  $('launchKey').oninput = () => {
    confirmedKeyProvider = null
    $('launchError').hidden = true
    resetTest()
    update()
  }
  $('launchCreateKey').onclick = async () => {
    try {
      await call('openApiKeys', provider)
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    }
  }
  $('launchTest').onclick = async () => {
    if (busy || keyNeedsConfirmation()) return
    busy = true
    $('launchError').hidden = true
    const result = $('launchTestResult')
    result.dataset.error = 'no'
    result.textContent = t('正在测试连接…')
    result.hidden = false
    update()
    try {
      const draft = apiDraft()
      const code = await call('testConnection', draft)
      const ok = code === 'vision' || code === 'text'
      result.dataset.error = ok ? 'no' : 'yes'
      result.textContent =
        code === 'vision'
          ? t('图片测试通过。点“应用连接”继续。')
          : ok
            ? t('主模型已回复。点“应用连接”继续。')
            : probeMessage(code, draft.provider, draft.protocol)
    } catch (e) {
      result.dataset.error = 'yes'
      result.textContent = connectionMessage(e.message)
    } finally {
      busy = false
      update()
    }
  }
  $('launchSaveApiKey').onclick = () => {
    if ($('launchSaveApiKey').disabled || keyNeedsConfirmation()) return
    saveInlineConnection(apiDraft(), !$('rememberRow').hidden && $('launchPersist').checked)
  }

  // Codex / CLI controls
  $('launchCodexPrepare').onclick = () => runCodexPrepare('direct')
  $('launchCodexMirrorRetry').onclick = () => runCodexPrepare('mirrors')
  $('launchCodexImport').onclick = () => runCodexPrepare('offline')
  $('launchCodexCancelPrepare').onclick = () => call('codexCancelPrepare').catch(() => {})
  $('launchCodexRefresh').onclick = () => refreshLaunchCodexStatus()
  $('launchCodexLogin').onclick = () => runCodexLogin()
  $('launchCodexReuseConfirm').onclick = () => {
    codexLoginNotice = null
    codexLoginConfirmed = true
    update()
    $('launchCodexStatus').dataset.error = 'no'
    $('launchCodexStatus').textContent = t('已确认沿用本机 ChatGPT 登录状态。可先测试兼容性，或确认切换到此连接。')
  }
  $('launchCodexRelogin').onclick = () => runCodexLogin()
  $('launchCodexTest').onclick = () => runCodexTest()
  $('launchCodexPersist').onchange = () => update()
  $('launchCodexApply').onclick = () => applyCodexConnection()

  $('launchGenericCliRefresh').onclick = () => refreshGenericCliStatus()
  $('launchGenericCliLogin').onclick = () => runGenericCliLogin()
  $('launchGenericCliTest').onclick = () => runGenericCliTest()
  $('launchGenericCliApply').onclick = () => applyGenericCliConnection()

  $('launchLocalScan').onclick = () => scanLocal()
  $('launchUnlock').onclick = () => begin(true)
  $('launchStart').onclick = () => begin(false)
  $('launchSwitchConnection').onclick = () => {
    switching = true
    clearSecrets()
    resetTest()
    update()
    if (intent === 'cli') {
      if (cliProvider === 'codex') refreshLaunchCodexStatus()
      else refreshGenericCliStatus()
    } else if (currentSpec().local) {
      scanLocal()
    }
  }
  $('launchCancelSwitch').onclick = () => {
    cancelPendingCodexOps()
    switching = false
    codexLoginConfirmed = false
    clearSecrets()
    resetTest()
    update()
  }
  $('launchReselectIntent').onclick = () => {
    cancelPendingCodexOps()
    intent = 'apikey'
    selectProviderDefaults('openai')
    clearSecrets()
    resetTest()
    update()
    $('launchKey').focus()
  }
  $('launchFallbackTrial').onclick = openTrial
  if ($('voiceTry')) {
    $('voiceTry').onclick = () => step('shortcuts')
  }
  if ($('wizFinishDesktop')) {
    $('wizFinishDesktop').onclick = async () => {
      if (busy) return
      const wantCapsule = Boolean($('wizAutoCapsule')?.checked)
      if (caps.defaultVisionSlot) {
        await begin(false)
        if (getCfg?.()?.desktop) {
          markOnboardingDone()
          if (wantCapsule) call('capsuleMode', 'capsule').catch(() => {})
        }
        return
      }
      busy = true
      $('launchError').hidden = true
      update()
      try {
        await call('configure', {
          ...defaults,
          desktop: true,
          mode: 'local',
          displayId: selectedDisplayId,
          quick: true,
          askPolicy: 'always',
          moveTakeover: preferredMoveTakeover(),
        })
        markOnboardingDone()
        try {
          localStorage.setItem('macLastDesktop', 'local')
        } catch {}
        if (wantCapsule) call('capsuleMode', 'capsule').catch(() => {})
      } catch (e) {
        $('launchError').textContent = connectionMessage(e.message)
        $('launchError').hidden = false
      } finally {
        busy = false
        update()
      }
    }
  }

  function openSettings(slot, targetProvider) {
    stopCheck()
    cancelPendingCodexOps()
    if (compact) step('desktop')
    clearSecrets()
    $('launchGuide').checked = $('launchPrelocate').checked = $('launchAx').checked = false
    if ($('launchAskPolicy').value === 'turbo') $('launchAskPolicy').value = preferredAskPolicy()
    resetTest()
    update()
    settings(slot, brain, targetProvider)
  }

  for (const [id, nextIntent] of Object.entries(intentButtons)) {
    $(id).onclick = () => {
      const needsKey =
        !caps?.defaultVisionSlot && caps?.connection?.source === 'default' && !caps?.connection?.unreadable
      if (!needsKey && !switching) switching = true
      if (intent !== nextIntent) {
        cancelPendingCodexOps()
        intent = nextIntent
        codexLoginConfirmed = false
        clearSecrets()
        $('launchError').hidden = true
        resetTest()
        update()
      } else {
        update()
      }
      if (nextIntent === 'cli') {
        if (cliProvider === 'codex') refreshLaunchCodexStatus()
        else refreshGenericCliStatus()
      } else {
        $('launchKey').focus()
      }
    }
  }

  for (const [id, nextCli] of Object.entries(cliProviderButtons)) {
    $(id).onclick = () => {
      intent = 'cli'
      if (cliProvider !== nextCli) {
        cancelPendingCodexOps()
        cliProvider = nextCli
        const spec = CLI_PROVIDER_SPECS[nextCli]
        if (spec) {
          cliSelectedPreset = spec.presets[0]
          cliCustomModelDraft = ''
        }
        genericCliInfo = null
        $('launchError').hidden = true
        resetTest()
        update()
      }
      if (nextCli === 'codex') refreshLaunchCodexStatus()
      else refreshGenericCliStatus()
    }
  }

  for (const [id, name] of Object.entries(apiProviderButtons)) {
    $(id).onclick = () => {
      const needsKey =
        !caps?.defaultVisionSlot && caps?.connection?.source === 'default' && !caps?.connection?.unreadable
      if (!needsKey && !switching) switching = true
      intent = 'apikey'
      if (provider !== name) {
        selectProviderDefaults(name)
        $('launchError').hidden = true
        resetTest()
        update()
      }
      if (currentSpec().local) scanLocal()
      else if (currentSpec().proxy) $('launchBaseUrl').focus()
      else $('launchKey').focus()
    }
  }

  $('launchSettings').onclick = () =>
    openSettings(
      $('launchConnected').hidden || $('launchReady').hidden ? null : caps.defaultVisionSlot,
      intent === 'cli' ? cliProvider : provider,
    )
  function openTrial() {
    closeSettings?.()
    const needsTeardown = Boolean(getCfg?.()?.desktop && !trial.isActive())
    const teardown = needsTeardown ? call('configure', { ...defaults }).catch(() => {}) : null
    show(true, 'trial', needsTeardown ? { forceSetup: true, waitFor: teardown } : undefined)
    return true
  }
  activeTrialOpener = openTrial
  globalThis.openKeylessTrial = openKeylessTrial

  return {
    show,
    startMac: mac.start,
    permissions,
    openKeylessTrial: openTrial,
    isTrialActive: () => trial.isActive(),
    stopTrial: trial.stop,
    onTrialState: (state) => trial.onState(state),
    onTrialConfigured: (nextCfg) => trial.onConfigured(nextCfg),
    endTrial: (opts) => trial.end(opts),
    stopCheck,
    phraseTranscript,
    codexProgress(progress) {
      if (!codexPreparing) return
      const el = $('launchCodexProgress')
      el.dataset.error = 'no'
      el.textContent = formatCodexProgress(progress)
      el.hidden = !el.textContent
    },
    refresh(next, voiceState) {
      if (caps !== next) {
        waylandPointerRequested = false
        $('launchGuide').checked = $('launchPrelocate').checked = $('launchAx').checked = false
        $('launchAskPolicy').value = preferredAskPolicy()
      }
      caps = next
      update(voiceState)
      if (trial.isActive()) trial.update()
    },
  }
}
