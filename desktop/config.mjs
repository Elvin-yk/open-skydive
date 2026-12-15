import { parseEnv } from 'node:util'
import { readFileSync } from 'node:fs'

export const MAX_IMAGE_WINDOW = 250

export function isDeepSeekFlash(name) {
  return typeof name === 'string' && /^deepseek-v4\.1-flash(?:$|[-_@:])/i.test(name.trim())
}

function parseMode(raw) {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  if (['ocr', 'text'].includes(value)) return true
  if (['vision', 'image', 'multimodal'].includes(value)) return false
  throw Error('无效的输入模式，请使用 ocr 或 vision')
}

function parseThinking(raw) {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  if (['disabled', 'off', 'false', '0', 'none'].includes(value)) return 'disabled'
  if (['enabled', 'on', 'true', '1'].includes(value)) return 'enabled'
  throw Error('无效的思考模式配置，请使用 enabled 或 disabled')
}

function parseApi(raw) {
  const value = raw?.trim().toLowerCase()
  if (!value || value === 'auto') return undefined
  if (value === 'chat' || value === 'responses') return value
  throw Error('无效的接口模式，请使用 auto、chat 或 responses')
}

function parseMaxFrames(raw) {
  if (raw == null || String(raw).trim() === '') return 1
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1) return 1
  return Math.min(MAX_IMAGE_WINDOW, Math.floor(n))
}

export function chatThinkingOptions(config) {
  const effort = config.effort?.trim().toLowerCase()
  const disabled = config.thinking === 'disabled' || effort === 'none' || effort === 'off'
  if (disabled) {
    return { thinkingEnabled: false, extra: { thinking: { type: 'disabled' } } }
  }
  if (config.thinking === 'enabled' || effort) {
    return { thinkingEnabled: true, extra: { reasoning_effort: effort || 'low' } }
  }
  if (isDeepSeekFlash(config.model)) {
    return { thinkingEnabled: false, extra: { thinking: { type: 'disabled' } } }
  }
  return { thinkingEnabled: false, extra: {} }
}

export function extractChatContent(message) {
  let text = ''
  if (typeof message?.content === 'string') {
    text = message.content
  } else if (Array.isArray(message?.content)) {
    text = message.content
      .filter((part) => part?.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('')
  }
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  if (!cleaned && typeof message?.reasoning_content === 'string' && message.reasoning_content.trim()) {
    throw Error('模型仅返回了思考内容，未输出有效动作 JSON')
  }
  return cleaned
}

function endpoint(base, suffix) {
  const url = new URL(base)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error('模型地址必须为 HTTP(S) 基础地址')
  }
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/' + suffix
  return url
}

export function loadConfig(file, env = process.env) {
  let dot = {}
  try {
    dot = parseEnv(readFileSync(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const opts = { ...dot, ...env }
  // Keep the two providers' credentials isolated, even if both are configured.
  const proxy = Boolean(opts.BASE_URL)
  const base = opts.BASE_URL || opts.OPENAI_BASE_URL || 'https://api.openai.com'
  const responses = endpoint(base, 'responses')
  const chatCompletions = endpoint(base, 'chat/completions')
  const token = proxy ? opts.AUTH_TOKEN : opts.OPENAI_API_KEY
  const model = opts.SKYDIVE_MODEL || (proxy ? 'deepseek-v4.1-flash' : 'gpt-5-mini')
  const alternate = opts.SKYDIVE_ALTERNATE_MODEL?.trim()
  const apiOverride = parseApi(opts.SKYDIVE_API)
  const thinking = parseThinking(opts.SKYDIVE_THINKING)
  const maxFrames = parseMaxFrames(opts.SKYDIVE_MAX_FRAMES)
  const jsonFormat = !['0', 'false', 'off'].includes(opts.SKYDIVE_JSON_FORMAT?.trim().toLowerCase() ?? '')
  const dashscopeHost = /(?:^|\.)aliyuncs\.com$/i.test(responses.hostname)
  const profile = (name, modeRaw) => {
    const deepseek = isDeepSeekFlash(name)
    const modeOverride = parseMode(modeRaw)
    const textOnly = modeOverride ?? deepseek
    const visionApi = apiOverride ?? (dashscopeHost || (!textOnly && deepseek) ? 'chat' : 'responses')
    return {
      model: name,
      textOnly,
      visionApi,
      effort: opts.SKYDIVE_EFFORT?.trim() || (name === 'gpt-6-luna' ? 'low' : undefined),
      thinking,
      maxFrames,
      jsonFormat,
    }
  }
  const primary = profile(model, opts.SKYDIVE_DEEPSEEK_MODE)
  const altProfile = alternate ? profile(alternate, opts.SKYDIVE_ALTERNATE_MODE) : null
  const realtime = endpoint('https://api.openai.com', 'realtime')
  realtime.protocol = 'wss:'
  realtime.searchParams.set('model', opts.SKYDIVE_REALTIME_MODEL || 'gpt-realtime-2.1')
  const privateXvfb = Boolean(
    opts.SKYDIVE_PRIVATE_XVFB &&
      /^:\d+$/.test(opts.DISPLAY ?? '') &&
      opts.DISPLAY === opts.SKYDIVE_PRIVATE_XVFB,
  )
  return {
    responses,
    chatCompletions,
    ...primary,
    alternate:
      altProfile && (altProfile.model !== primary.model || altProfile.textOnly !== primary.textOnly)
        ? altProfile
        : null,
    ocrLang: opts.SKYDIVE_OCR_LANG || 'eng',
    autoApprove: opts.SKYDIVE_AUTONOMOUS === '1' && privateXvfb,
    token,
    realtime,
    realtimeKey: opts.OPENAI_API_KEY,
    voicePath: opts.SKYDIVE_ASR_DIR,
  }
}

// Both choices use the same endpoint and credential. Only a settings change
// can select another model. A failed text request must never trigger a screenshot.
export function selectModel(config, slot = 'primary') {
  if (slot === 'primary') return config
  if (slot === 'alternate' && config.alternate) return { ...config, ...config.alternate }
  throw Error('所选模型未配置，请检查设置')
}

// Explicit allowlist for renderer IPC. Do not forward a config or URL object.
export function modelMenu(config) {
  const describe = ({ model, textOnly }) => ({ model, textOnly })
  return {
    ...describe(config),
    alternate: config.alternate ? describe(config.alternate) : null,
    vision: !!config.token,
    endpoint: config.responses.origin,
  }
}
