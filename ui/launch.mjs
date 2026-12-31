import { en, lang, pick, t, connectionMessage, probeMessage } from './language.mjs'
import {
  clearSavedConnectionMeta,
  createMacStart,
  isPermissionGranted,
  markOnboardingDone,
  markPermCheckedOnce,
  readSavedConnectionMeta,
  writeSavedConnectionMeta,
} from './mac-start.mjs'
import { codexEffortFor, DEFAULT_OPENAI_MODEL, OPENAI_MODELS } from '../src/openai-models.mjs'
import { inspectApiKey, isLoopbackUrl, providerHost, requiresProviderConfirmation } from '../src/key-detect.mjs'
import { migrateAskPolicy } from '../src/safety-floor.mjs'
import { openMic, endMic } from './media.mjs'

const SAFETY_MODE_KEY = 'skydive.safetyMode'
export const SAFETY_MODES = Object.freeze(['always', 'turbo', 'guide'])

export function preferredSafetyMode(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem?.(SAFETY_MODE_KEY)
    if (saved === 'turbo' || saved === 'always' || saved === 'guide') return saved
    if (saved === 'smart') return 'turbo'
    const ask = storage?.getItem?.('askPolicy')
    if (ask === 'always') return 'always'
    if (storage?.getItem?.('autoOrdinary') === 'off') return 'always'
  } catch {}
  return 'turbo'
}

export function saveSafetyMode(mode, storage = globalThis.localStorage) {
  if (mode !== 'turbo' && mode !== 'always' && mode !== 'guide') return
  try {
    storage?.setItem?.(SAFETY_MODE_KEY, mode)
    if (mode === 'turbo' || mode === 'always') storage?.setItem?.('askPolicy', mode)
  } catch {}
}

export function nextSafetyMode(mode) {
  const idx = SAFETY_MODES.indexOf(mode)
  return SAFETY_MODES[(idx + 1) % SAFETY_MODES.length]
}

export function safetyModeIconName(mode) {
  if (mode === 'always') return 'lock'
  if (mode === 'guide') return 'circle'
  return 'shieldAlert'
}

export function safetyModeShortLabel(mode) {
  if (mode === 'always') return pick('Confirm', '每步确认', 'Confirmar')
  if (mode === 'guide') return pick('Guide', '仅做指引', 'Guía')
  return pick('Auto', '自动执行', 'Auto')
}

export function safetyModeHint(mode) {
  if (mode === 'always') return t('每步都请你确认，再执行操作')
  if (mode === 'guide') return t('AI 在屏幕上指给你看，你来动手操作')
  return t('AI 自动执行，仅敏感操作 ⓘ 前请你确认')
}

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
  const ep = String((slot === 'primary' ? capsSnapshot.endpoint : model.endpoint) || '')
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
  if (/\/(v\d+)\/?$/i, text && /\/(v\d+)\/?$/i.test(text)) {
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
  return window.confirm(
    t(
      '登录会更新本机 Codex 的共享账号，可能影响终端和其他应用。如果原有 Codex 配置无法使用，则只登录本应用。继续登录吗？',
    ),
  )
}

export function codexConnectionError(info) {
  const cli = ['Codex CLI', info?.cliVersion].filter(Boolean).join(' ')
  if (info?.check === 'app-server') {
    const advice =
      info.binarySource === 'env'
        ? pick(
            'Update or unset SKYDIVE_CODEX_PATH.',
            '请更新或取消设置 SKYDIVE_CODEX_PATH。',
            'Actualiza o elimina SKYDIVE_CODEX_PATH.',
          )
        : pick(
            'Update Codex CLI or prepare the official component.',
            '请更新 Codex CLI 或准备官方登录组件。',
            'Actualiza Codex CLI o prepara el componente oficial.',
          )
    return (
      cli +
      pick(
        ' could not start its local app-server. ',
        ' 无法启动本机 app-server。 ',
        ' no pudo iniciar el app-server local. ',
      ) +
      advice
    )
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

export function createLaunch({ call, connected, getCfg }) {
  let caps = null
  let currentStep = 'welcome'
  let intent = 'apikey'
  let provider = 'openai'
  let cliProvider = 'codex'
  let regionIndex = 0
  let proxyProtocol = 'chat'
  let customBaseDraft = ''
  let lastCustomOrigin = ''
  let selectedPreset = DEFAULT_OPENAI_MODEL
  let customModelDraft = ''
  let cliSelectedPreset = 'claude-sonnet-5-6'
  let cliCustomModelDraft = ''
  let switching = false
  let micCheck = null
  let busy = false
  let confirmedKeyProvider = null
  let localScan = null
  let localScanning = false
  let localScanVersion = 0
  let codexInfo = null
  let codexAsset = null
  let codexStatusVersion = 0
  let codexChecking = false
  let codexPreparing = false
  let codexPrepareFailed = false
  let codexLoggingIn = false
  let codexLoginConfirmed = false
  let codexLoginNotice = null
  let genericCliInfo = null
  let genericCliStatusVersion = 0
  let genericCliChecking = false
  let genericCliLoggingIn = false
  let genericCliNotice = null
  let currentVoiceState = 'idle'

  const mac = createMacStart({ call, show, getCaps: () => caps, autoStartDesktop })

  function clearSecrets() {
    if ($('launchKey')) $('launchKey').value = ''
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
    if (!micCheck) {
      if (message && $('wizVoiceNote')) {
        $('wizVoiceNote').textContent = message
        $('wizVoiceNote').hidden = false
      }
      return
    }
    const { timer, capturing } = micCheck
    micCheck = null
    clearTimeout(timer)
    if (capturing) endMic()
    call('testMic', false).catch(() => {})
    if ($('wizMicLevel')) {
      $('wizMicLevel').value = 0
      $('wizMicLevel').hidden = true
    }
    if ($('wizTestMic')) $('wizTestMic').textContent = t('测试麦克风')
    if ($('wizVoiceNote')) {
      $('wizVoiceNote').textContent = message
      $('wizVoiceNote').hidden = !message
    }
  }

  async function toggleWizardMicTest() {
    if (micCheck) {
      stopCheck()
      return
    }
    const check = (micCheck = { heard: false, timer: null, capturing: false })
    if ($('wizTestMic')) $('wizTestMic').textContent = t('停止检测')
    if ($('wizVoiceNote')) {
      $('wizVoiceNote').textContent = t('请说几句话，正在检测麦克风音量…')
      $('wizVoiceNote').hidden = false
    }
    try {
      const allowed = await call('testMic', true)
      if (check !== micCheck) return
      if (!allowed) {
        stopCheck(t('请先停止当前的语音或桌面控制'))
        return
      }
      check.capturing = true
      if ($('wizMicLevel')) $('wizMicLevel').hidden = false
      const opened = await openMic(16000, {
        onSamples(samples) {
          if (check !== micCheck) return
          let peak = 0
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample))
          if (peak > 0.015) check.heard = true
          if ($('wizMicLevel')) {
            $('wizMicLevel').value = Math.max($('wizMicLevel').value * 0.92, Math.sqrt(peak))
          }
        },
        onEnded() {
          if (check === micCheck) stopCheck(t('麦克风已断开，请重新检测。'))
        },
      })
      if (check !== micCheck) return
      if (!opened) {
        stopCheck()
        return
      }
      check.timer = setTimeout(() => {
        stopCheck(
          check.heard
            ? t('已检测到声音，麦克风可用。')
            : t('未检测到声音，请检查静音开关或输入设备。'),
        )
      }, 5000)
    } catch (error) {
      if (check === micCheck) {
        const denied = error?.name === 'NotAllowedError'
        stopCheck(
          t(
            denied
              ? '请在系统隐私设置中允许麦克风访问，然后重试。'
              : '无法使用麦克风，请检查设备连接后重试。',
          ),
        )
      }
    }
  }

  if ($('wizTestMic')) $('wizTestMic').onclick = () => void toggleWizardMicTest()
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopCheck()
  })
  window.addEventListener('pagehide', () => {
    stopCheck()
    cancelPendingCodexOps()
  })
  window.addEventListener('blur', () => {
    if (micCheck) stopCheck()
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
          'Could not request access. Open System Settings → Privacy & Security to enable Valen Skydive.',
          '暂时无法调起授权弹窗，请在「系统设置 → 隐私与安全性」中开启 Valen Skydive。',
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
    if (!caps?.platform || $('launch').hidden) return
    if (caps.platform !== 'darwin') {
      const wayland = Boolean(caps.linuxSession?.wayland)
      const waylandBlocked = wayland && !caps.linuxSession?.canRequestStop && !caps.linuxSession?.emergencyStop
      renderWizardPermRow('accessibility', !waylandBlocked, {
        btnId: 'wizAccBtn',
        repairId: 'wizAccRepair',
        badgeId: 'wizAccReqBadge',
        canReauthorize: false,
      })
      renderWizardPermRow('screen', !(wayland && caps.linuxSession?.portalDisabled), {
        btnId: 'wizScreenBtn',
        repairId: 'wizScreenRepair',
        badgeId: 'wizScreenReqBadge',
        canReauthorize: false,
      })
      renderWizardPermRow('microphone', true, {
        btnId: 'wizMicBtn',
        repairId: 'wizMicRepair',
        badgeId: 'wizMicOptBadge',
        canReauthorize: false,
        optional: true,
      })
      if (!waylandBlocked) markPermCheckedOnce()
      if ($('wizRecheckPerm')) $('wizRecheckPerm').hidden = true
      if ($('wizStep1Next')) $('wizStep1Next').disabled = waylandBlocked || Boolean(caps.linuxSession?.wayland && caps.linuxSession?.portalDisabled)
      return
    }
    const current = caps
    const access = await call('permissions')
    if (request !== permissionRequest || current !== caps || !access) return
    const accGranted = isPermissionGranted(access.accessibility)
    const screenGranted = isPermissionGranted(access.screen)
    const micGranted = isPermissionGranted(access.microphone)
    if (caps.axTree?.supported) {
      caps.axTree.trusted = accGranted
    }
    if (access.microphone === 'denied') triedPerm.add('microphone')
    const reqGranted = accGranted && screenGranted
    if (reqGranted) markPermCheckedOnce()
    if ($('wizRecheckPerm')) $('wizRecheckPerm').hidden = reqGranted
    if ($('wizStep1Next')) $('wizStep1Next').disabled = !reqGranted
    renderWizardPermRow('accessibility', accGranted, {
      btnId: 'wizAccBtn',
      repairId: 'wizAccRepair',
      badgeId: 'wizAccReqBadge',
      canReauthorize: Boolean(access.canReauthorize),
    })
    renderWizardPermRow('screen', screenGranted, {
      btnId: 'wizScreenBtn',
      repairId: 'wizScreenRepair',
      badgeId: 'wizScreenReqBadge',
      canReauthorize: Boolean(access.canReauthorize),
    })
    renderWizardPermRow('microphone', micGranted, {
      btnId: 'wizMicBtn',
      repairId: 'wizMicRepair',
      badgeId: 'wizMicOptBadge',
      canReauthorize: Boolean(access.canReauthorize),
      optional: true,
    })
    if ($('wizPermNotice')) {
      const needsRestartHint =
        (!accGranted && triedPerm.has('accessibility')) || (!screenGranted && triedPerm.has('screen'))
      $('wizPermNotice').hidden = !needsRestartHint
      $('wizPermNotice').textContent = needsRestartHint
        ? pick(
            'Turn on Valen Skydive in System Settings. Restart the app if prompted.',
            '请在系统设置中开启 Valen Skydive 开关；若系统提示重启，请选择「退出并重新打开」。',
            'Activa Valen Skydive en Ajustes del Sistema. Reinicia la app si se solicita.',
          )
        : ''
    }
    const error = $('launchError')
    if (accGranted && error && error.textContent === t('请在“隐私与安全性 → 辅助功能”中授权当前应用，然后重试')) {
      error.hidden = true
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
  if ($('wizStep1Next')) {
    $('wizStep1Next').onclick = () => {
      if ($('wizStep1Next').disabled) return
      markPermIfReady()
      step('desktop')
    }
  }
  if ($('wizStep2Next')) {
    $('wizStep2Next').onclick = () => {
      if ($('wizStep2Next').disabled) return
      step('shortcuts')
    }
  }

  function syncWizardHeader(name) {
    const wizBar = $('wizardSteps')
    if (!wizBar) return
    const stepNum = name === 'welcome' ? '1' : name === 'desktop' ? '2' : name === 'shortcuts' ? '3' : '1'
    for (const btn of wizBar.querySelectorAll('[data-wizard-step]')) {
      const s = btn.dataset.wizardStep
      if (s === stepNum) btn.setAttribute('aria-current', 'step')
      else btn.removeAttribute('aria-current')
      btn.dataset.done = Number(s) < Number(stepNum) ? 'yes' : 'no'
    }
  }

  function step(name) {
    stopCheck()
    cancelPendingCodexOps()
    if (!name) return
    if (name !== 'welcome' && name !== 'desktop' && name !== 'shortcuts') name = 'welcome'
    currentStep = name
    switching = false
    codexLoginConfirmed = false
    syncWizardHeader(name)
    $('welcome').hidden = name !== 'welcome'
    $('launchDesktop').hidden = name !== 'desktop'
    $('wizardStep3').hidden = name !== 'shortcuts'
    if ($('wizVoiceNote')) $('wizVoiceNote').hidden = true
    mac.render()
    clearSecrets()
    $('launchError').hidden = true
    resetTest()
    $('launch').scrollTop = 0
    const pane = document.querySelector('.launchPane')
    if (pane) pane.scrollTop = 0
    update(currentVoiceState)
    permissions()
  }

  const markPermIfReady = () => {
    if (
      caps?.platform !== 'darwin' ||
      ($('wizAccBtn')?.dataset.ready === 'yes' && $('wizScreenBtn')?.dataset.ready === 'yes')
    ) {
      markPermCheckedOnce()
    }
  }
  if ($('wizStepTab1')) $('wizStepTab1').onclick = () => step('welcome')
  if ($('wizStepTab2')) {
    $('wizStepTab2').onclick = () => {
      markPermIfReady()
      step('desktop')
    }
  }
  if ($('wizStepTab3')) {
    $('wizStepTab3').onclick = () => {
      markPermIfReady()
      step('shortcuts')
    }
  }

  function currentSpec() {
    return API_PROVIDER_SPECS[provider] || API_PROVIDER_SPECS.openai
  }

  function selectProviderDefaults(nextProvider, preserveKey = false) {
    provider = nextProvider
    if (nextProvider === 'nvidia' && $('launchNvidia')) $('launchNvidia').hidden = false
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
        box.textContent = pick(
          'Enter a valid local endpoint first.',
          '请先填写有效的本机或内网地址。',
          'Ingresa primero una dirección local válida.',
        )
        return true
      }
      const origin = new URL(activeBaseUrl()).origin
      if (needsConfirm) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.disabled = busy
        btn.textContent = pick(
          `Send this key to ${origin}`,
          `确认将密钥发往 ${origin}`,
          `Enviar esta clave a ${origin}`,
        )
        btn.onclick = () => {
          confirmedKeyProvider = provider
          resetTest()
          update()
        }
        box.append(btn)
        return true
      }
      box.textContent = pick(
        `Destination confirmed: ${origin}`,
        `已确认密钥接收地址：${origin}`,
        `Destino confirmado: ${origin}`,
      )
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
      text.textContent =
        spec.proxy && !hasValidCustomBaseUrl(customBaseDraft)
          ? pick(
              'Enter a valid API Base URL first before confirming this key.',
              '请先填写有效的 API Base 地址，再确认发送此密钥。',
              'Ingresa primero una URL válida antes de confirmar esta clave.',
            )
          : en
            ? 'This sk- prefix is shared by multiple providers. Choose a destination before testing or saving:'
            : '此 sk- 前缀可能属于多个服务商。请先确认目标服务商（确认前不会发送密钥）：'
      const actions = document.createElement('div')
      actions.className = 'keyDetectActions'
      const candidates = det.candidates.includes(provider) ? det.candidates : [provider, ...det.candidates]
      for (const candidate of candidates) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.disabled = busy
        if (candidate === 'proxy') {
          const proxyOrigin =
            spec.proxy && hasValidCustomBaseUrl(customBaseDraft) ? new URL(customBaseDraft.trim()).origin : ''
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
          const host =
            candidate === provider ? activeDisplayHost() : providerHost(candidate).replace(/^https?:\/\//, '')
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
          ? 'Enter API Base'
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
    $('launchCodexApply').textContent = switching ? t('保存并应用') : t('保存并下一步')

    const info = codexInfo
    const asset = info?.asset || codexAsset
    $('launchCodexAssetMeta').textContent = formatCodexAssetMeta(asset)
    $('launchCodexPrepare').textContent = codexPrepareFailed ? t('重试下载') : t('准备官方登录组件')
    $('launchCodexCancelPrepare').hidden = !codexPreparing
    $('launchCodexPrepare').disabled = busy || codexPreparing || codexChecking || !asset
    $('launchCodexImport').disabled = busy || codexPreparing || codexChecking || !asset
    $('launchCodexCancelPrepare').disabled = !codexPreparing

    const setCodexApplyDisabled = (disabled) => {
      applyBox.hidden = false
      $('launchCodexTest').disabled = disabled
      $('launchCodexApply').disabled = disabled
      $('launchCodexPersist').disabled = busy
    }

    if (codexPreparing) {
      status.dataset.error = 'no'
      status.textContent = t('正在准备官方登录组件…')
      prepBox.hidden = false
      reuseBox.hidden = true
      testBox.hidden = true
      setCodexApplyDisabled(true)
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
      setCodexApplyDisabled(true)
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
      setCodexApplyDisabled(true)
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
      setCodexApplyDisabled(true)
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
      setCodexApplyDisabled(true)
      loginBtn.hidden = true
      return
    }

    const plan = info.planType ? ` (${info.planType})` : ''
    status.dataset.error = codexLoginNotice?.error ? 'yes' : 'no'
    if (codexLoginNotice) {
      status.textContent = codexLoginNotice.message
    } else if (!info.loggedIn) {
      status.textContent =
        (en
          ? `Official component ${info.cliVersion} ready. `
          : `官方登录组件 ${info.cliVersion} 已就绪。`) + probeMessage('codexUnauthenticated', 'codex')
    } else {
      status.textContent = en
        ? `Official component ${info.cliVersion} ready${plan}.`
        : `官方登录组件 ${info.cliVersion} 已就绪${plan}。`
    }

    if (!info.loggedIn) {
      reuseBox.hidden = true
      testBox.hidden = true
      setCodexApplyDisabled(true)
      loginBtn.hidden = false
      loginBtn.disabled = busy
      loginBtn.textContent = t('登录 ChatGPT 账号')
      return
    }

    if (!codexLoginConfirmed) {
      $('launchCodexReuseText').textContent = t('检测到本机已有 ChatGPT 登录状态，是否沿用？') + (plan ? ` ${plan}` : '')
      reuseBox.hidden = false
      $('launchCodexReuseConfirm').disabled = busy
      $('launchCodexRelogin').disabled = busy
      testBox.hidden = true
      setCodexApplyDisabled(true)
      loginBtn.hidden = true
      return
    }

    status.dataset.error = 'no'
    status.textContent = t('ChatGPT 账号已登录。请按需测试连接，确认后保存并继续。')
    reuseBox.hidden = true
    loginBtn.hidden = true
    testBox.hidden = false
    setCodexApplyDisabled(busy)
  }

  async function refreshLaunchCodexStatus({ preserveConfirmed = false } = {}) {
    const version = ++codexStatusVersion
    codexLoginNotice = null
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
    const model = caps?.connection?.codexModel || ''
    const entry = codexInfo?.models?.find((m) => (model ? m.id === model : m.isDefault))
    return { provider: 'codex', model, effort: codexEffortFor(entry, caps?.connection?.codexEffort) }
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
      result.textContent = ok ? t('连接测试通过。') : probeMessage(code, 'codex')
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
      const next = await call('saveConnection', { ...codexDraft(), persist })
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
      status.textContent = pick(
        'Waiting for CLI sign-in…',
        '正在等待完成 CLI 登录…',
        'Esperando inicio de sesión de la CLI…',
      )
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

    const readyToUse =
      Boolean(genericCliInfo?.installed && genericCliInfo?.loggedIn) && !genericCliChecking && !genericCliLoggingIn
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
      result.textContent = ok ? t('连接测试通过。') : probeMessage(code, cliProvider)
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
      const next = await call('saveConnection', { ...genericCliDraft(), persist })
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

  function update(voiceState = currentVoiceState) {
    currentVoiceState = voiceState || 'idle'
    if (!caps) return
    const slot = caps.defaultVisionSlot
    const { source, unreadable, canPersist } = caps.connection || {}
    const locked = source === 'locked'
    const needsKey = !slot && (source === 'default' || unreadable)
    const ready = Boolean(slot) && !locked && !unreadable
    const editing = needsKey || switching
    const cliMode = editing && intent === 'cli'
    const keyMode = editing && intent !== 'cli'
    const spec = currentSpec()

    if ($('launchUnreadableNotice')) $('launchUnreadableNotice').hidden = !unreadable || !editing
    if ($('launchDesktopTitle')) $('launchDesktopTitle').textContent = t('连接模型')
    if ($('step2HeaderRow')) $('step2HeaderRow').dataset.centered = !editing ? 'yes' : 'no'
    if ($('launchDesktopLead')) $('launchDesktopLead').hidden = editing
    $('launchAuthSwitch').hidden = !editing
    $('launchCliSection').hidden = !cliMode
    $('launchCredentials').hidden = !keyMode
    if (!spec.local) $('launchLocalStatus').hidden = true

    renderApiBase(keyMode)
    renderModels(keyMode)

    $('launchDesktop').classList.toggle('connecting', editing)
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
    if ($('launchNvidia')) {
      const nvidiaActive =
        caps?.provider === 'nvidia' ||
        /nvidia\.com/i.test(String(caps?.endpoint || '')) ||
        (locked && /^NVIDIA\b/i.test(String(readSavedConnectionMeta()?.label || '')))
      $('launchNvidia').hidden = !(
        provider === 'nvidia' ||
        nvidiaActive ||
        inspectApiKey($('launchKey')?.value || '').provider === 'nvidia'
      )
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

    const needsKeyConfirm = renderKeyDetect(keyMode)
    renderCodexPanel(cliMode && cliProvider === 'codex')
    renderGenericCliPanel(cliMode && cliProvider !== 'codex')

    $('rememberRow').hidden = !canPersist
    $('launchCancelSwitch').hidden = !switching

    const showConnectedCard = !(needsKey || editing)
    $('launchConnected').hidden = !showConnectedCard
    if ($('step2ConnectedFooter')) $('step2ConnectedFooter').hidden = !showConnectedCard
    if ($('wizStep2Next')) $('wizStep2Next').disabled = busy || !ready
    $('launchConnected').dataset.locked = locked ? 'yes' : 'no'
    $('launchReady').hidden = !ready
    if ($('launchConnDot')) $('launchConnDot').hidden = !ready
    if ($('launchLockIcon')) $('launchLockIcon').hidden = !locked
    if ($('launchLockedBadge')) $('launchLockedBadge').hidden = !locked
    if ($('launchLockedHint')) $('launchLockedHint').hidden = !locked
    $('launchSwitchConnection').hidden = needsKey || switching
    $('launchUnlock').hidden = !locked

    const model = slot === 'primary' ? caps : caps?.[slot]
    const savedMeta = locked ? readSavedConnectionMeta() : null
    $('launchModel').textContent = locked
      ? savedMeta?.label || t('已保存的模型连接')
      : ready
        ? describeActiveModel(caps) || model?.model || ''
        : t('请选择视觉模型')

    const hasKey = !!$('launchKey').value.trim()
    const hasModel = !!selectedModel()
    const validBase = !spec.editableBase || hasValidCustomBaseUrl(activeBaseUrl())
    const keyReady = Boolean(spec.local || proxyLoopbackKeyless || hasKey)
    const apiFormReady = hasModel && validBase && keyReady && !needsKeyConfirm

    if ($('wizFinishDesktop')) {
      $('wizFinishDesktop').disabled = busy || !ready
    }
    if ($('wizNeedModelBtn')) {
      $('wizNeedModelBtn').hidden = ready
      $('wizNeedModelBtn').disabled = busy
      $('wizNeedModelBtn').textContent = locked ? t('先去解锁模型 →') : t('先去连接模型 →')
    }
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
      'launchCancelSwitch',
      'language',
      'languageBtn',
    ]) {
      if ($(id)) $(id).disabled = busy
    }
    $('launchLocalScan').disabled = busy || localScanning

    const activePack = caps.speechPack || 'zh-en'
    if ($('wizSpeechPack') && $('wizSpeechPack').value !== activePack) {
      $('wizSpeechPack').value = activePack
    }
    if ($('wizVoiceBadge')) {
      $('wizVoiceBadge').textContent = t(
        caps.voice ? '已就绪' : currentVoiceState === 'loading' ? '下载中…' : '未安装（可选）',
      )
      $('wizVoiceBadge').dataset.policy = caps.voice ? 'smart' : ''
    }
    if ($('wizDownloadVoice')) {
      $('wizDownloadVoice').hidden = Boolean(caps.voice || !caps.canInstallVoice)
      $('wizDownloadVoice').textContent = currentVoiceState === 'loading' ? t('取消') : t('下载语音包')
    }
  }

  function resetTest() {
    for (const id of ['launchTestResult', 'launchCodexTestResult', 'launchGenericCliTestResult']) {
      if ($(id)) {
        $(id).hidden = true
        $(id).textContent = ''
      }
    }
  }

  function show(visible, page = 'welcome') {
    document.body.classList.toggle('starting', visible)
    $('launch').hidden = !visible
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
    $('launchError').hidden = true
    resetTest()
    if (visible) step(page)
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
        result.textContent = t('正在用内置示例图片验证视觉能力…')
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
      if (!wasSwitching) step('shortcuts')
    } catch (e) {
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

  async function unlockOrStartDesktop(unlock) {
    if (busy) return
    busy = true
    $('launchError').hidden = true
    update()
    try {
      if (unlock) {
        const next = await call('unlockConnection')
        syncSavedConnectionMeta(next)
        clearSecrets()
        switching = false
        connected(next)
        return
      }
      const modelSlot = caps?.defaultVisionSlot
      if (!modelSlot) return
      const safety = preferredSafetyMode()
      const guide = safety === 'guide'
      const askPolicy = safety === 'always' ? 'always' : 'turbo'
      await call('configure', {
        desktop: true,
        mode: 'vision',
        modelSlot,
        guide,
        askPolicy,
        quick: true,
      })
      if (getCfg?.()?.desktop) {
        markOnboardingDone()
      }
    } catch (e) {
      if (caps?.platform === 'darwin') permissions()
      $('launchError').textContent = connectionMessage(e.message)
      $('launchError').hidden = false
    } finally {
      busy = false
      update()
    }
  }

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
          ? t('图片测试通过。')
          : ok
            ? t('模型已响应。')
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
    void saveInlineConnection(apiDraft(), !$('rememberRow').hidden && $('launchPersist').checked)
  }

  $('launchCodexPrepare').onclick = () => void runCodexPrepare('direct')
  $('launchCodexImport').onclick = () => void runCodexPrepare('offline')
  $('launchCodexCancelPrepare').onclick = () => call('codexCancelPrepare').catch(() => {})
  $('launchCodexRefresh').onclick = () => void refreshLaunchCodexStatus()
  $('launchCodexLogin').onclick = () => void runCodexLogin()
  $('launchCodexReuseConfirm').onclick = () => {
    codexLoginNotice = null
    codexLoginConfirmed = true
    update()
    $('launchCodexStatus').dataset.error = 'no'
    $('launchCodexStatus').textContent = t('已确认沿用本机 ChatGPT 登录状态。')
  }
  $('launchCodexRelogin').onclick = () => void runCodexLogin()
  $('launchCodexTest').onclick = () => void runCodexTest()
  $('launchCodexPersist').onchange = () => update()
  $('launchCodexApply').onclick = () => void applyCodexConnection()

  $('launchGenericCliRefresh').onclick = () => void refreshGenericCliStatus()
  $('launchGenericCliLogin').onclick = () => void runGenericCliLogin()
  $('launchGenericCliTest').onclick = () => void runGenericCliTest()
  $('launchGenericCliApply').onclick = () => void applyGenericCliConnection()

  $('launchLocalScan').onclick = () => void scanLocal()
  $('launchUnlock').onclick = () => void unlockOrStartDesktop(true)
  $('launchSwitchConnection').onclick = () => {
    switching = true
    clearSecrets()
    resetTest()
    update()
    if (intent === 'cli') {
      if (cliProvider === 'codex') void refreshLaunchCodexStatus()
      else void refreshGenericCliStatus()
    } else if (currentSpec().local) {
      void scanLocal()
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

  if ($('wizNeedModelBtn')) {
    $('wizNeedModelBtn').onclick = () => {
      step('desktop')
      if (caps?.connection?.source === 'locked') $('launchUnlock')?.focus()
      else $('launchKey')?.focus()
    }
  }
  if ($('wizFinishDesktop')) {
    $('wizFinishDesktop').onclick = async () => {
      if (busy) return
      const modelReady =
        Boolean(caps?.defaultVisionSlot) &&
        caps?.connection?.source !== 'locked' &&
        !caps?.connection?.unreadable
      if (!modelReady) {
        step('desktop')
        return
      }
      await unlockOrStartDesktop(false)
    }
  }

  for (const [id, nextIntent] of Object.entries(intentButtons)) {
    $(id).onclick = () => {
      const needsKey = !caps?.defaultVisionSlot && (caps?.connection?.source === 'default' || caps?.connection?.unreadable)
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
        if (cliProvider === 'codex') void refreshLaunchCodexStatus()
        else void refreshGenericCliStatus()
      } else {
        $('launchKey')?.focus()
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
      if (nextCli === 'codex') void refreshLaunchCodexStatus()
      else void refreshGenericCliStatus()
    }
  }

  for (const [id, name] of Object.entries(apiProviderButtons)) {
    $(id).onclick = () => {
      const needsKey = !caps?.defaultVisionSlot && (caps?.connection?.source === 'default' || caps?.connection?.unreadable)
      if (!needsKey && !switching) switching = true
      intent = 'apikey'
      if (provider !== name) {
        selectProviderDefaults(name)
        $('launchError').hidden = true
        resetTest()
        update()
      }
      if (currentSpec().local) void scanLocal()
      else if (currentSpec().proxy) $('launchBaseUrl')?.focus()
      else $('launchKey')?.focus()
    }
  }

  async function autoStartDesktop() {
    const modelSlot = caps?.defaultVisionSlot
    if (!modelSlot || caps?.connection?.source === 'locked' || caps?.connection?.unreadable) return false
    const safety = preferredSafetyMode()
    const guide = safety === 'guide'
    const askPolicy = safety === 'always' ? 'always' : 'turbo'
    try {
      const res = await call('configure', {
        desktop: true,
        mode: 'vision',
        modelSlot,
        guide,
        askPolicy,
        quick: true,
      })
      if (getCfg?.()?.desktop || res?.deferred) {
        show(false)
        return true
      }
    } catch {}
    return false
  }

  return {
    show,
    step,
    currentStep: () => currentStep,
    startMac: mac.start,
    autoStartDesktop,
    permissions,
    stopCheck,
    codexProgress(progress) {
      if (!codexPreparing) return
      const el = $('launchCodexProgress')
      el.dataset.error = 'no'
      el.textContent = formatCodexProgress(progress)
      el.hidden = !el.textContent
    },
    refresh(next, voiceState) {
      caps = next
      update(voiceState)
    },
  }
}
