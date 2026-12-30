import { parseEnv } from 'node:util'
import { readFileSync } from 'node:fs'
import { DEFAULT_VALEN_MODEL, DEFAULT_VALEN_URL } from './valen-decision.mjs'
import { ANTHROPIC_URL, DEFAULT_ANTHROPIC_MODEL } from './anthropic.mjs'
import { CLI_SPECS, isCliProvider } from './cli-planner.mjs'
import { DEFAULT_GEMINI_MODEL, GEMINI_ORIGIN, normalizeGeminiModel } from './gemini-vision.mjs'
import { isOllamaCloudModel } from './local-discovery.mjs'
import { isLoopbackUrl, isPrivateNetworkUrl } from './chat-vision.mjs'
import { isDeepSeekTextModel } from './text-model.mjs'
import { inspectApiKey } from '../src/key-detect.mjs'
import { DEFAULT_OPENAI_MODEL, OPENAI_MODELS } from '../src/openai-models.mjs'

function endpoint(base, suffix) {
  const url = new URL(String(base).trim())
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error('模型地址必须为 HTTP(S) 基础地址')
  }
  const trimmed = url.pathname.replace(/\/+$/, '')
  const versionMatch = new RegExp(`/(v\\d+)(?:/${suffix})?$`).exec(trimmed)
  url.pathname = versionMatch
    ? trimmed.slice(0, versionMatch.index) + '/' + versionMatch[1] + '/' + suffix
    : trimmed.endsWith('/' + suffix)
      ? trimmed
      : trimmed + '/v1/' + suffix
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
  const proxy = Boolean(opts.BASE_URL)
  const responses = endpoint(opts.BASE_URL || opts.OPENAI_BASE_URL || 'https://api.openai.com', 'responses')
  const token = (proxy ? opts.AUTH_TOKEN : opts.OPENAI_API_KEY)?.trim()
  const explicitProvider = opts.SKYDIVE_PROVIDER?.trim() || ''
  const rawOpenAiKey = opts.OPENAI_API_KEY?.trim() || ''
  const explicitOpenAiKey =
    !proxy &&
    responses.origin === 'https://api.openai.com' &&
    responses.pathname === '/v1/responses' &&
    (!explicitProvider || explicitProvider === 'openai') &&
    rawOpenAiKey &&
    inspectApiKey(rawOpenAiKey).kind !== 'suggested'
      ? rawOpenAiKey
      : ''
  const model = opts.SKYDIVE_MODEL?.trim() || (proxy ? 'deepseek-v4.1-flash' : DEFAULT_OPENAI_MODEL)
  const textOnly = isDeepSeekTextModel(model)
  const effort = opts.SKYDIVE_EFFORT ?? (OPENAI_MODELS.includes(model) ? 'low' : undefined)
  const valenEnabled = opts.VALEN_DISABLED !== '1'
  const valenUrl = valenEnabled
    ? endpoint(opts.VALEN_API_URL?.trim() || DEFAULT_VALEN_URL, 'decisions')
    : null
  const valenModel = opts.VALEN_MODEL?.trim() || DEFAULT_VALEN_MODEL
  const customAnthropic = Boolean(opts.ANTHROPIC_BASE_URL?.trim())
  const anthropicUrl = customAnthropic
    ? endpoint(opts.ANTHROPIC_BASE_URL.trim(), 'messages')
    : new URL(ANTHROPIC_URL)
  const anthropicKey = opts.ANTHROPIC_API_KEY?.trim() || ''
  const anthropicModel = opts.ANTHROPIC_MODEL?.trim() || DEFAULT_ANTHROPIC_MODEL
  let geminiKey = opts.GEMINI_API_KEY?.trim() || ''
  let geminiModel = DEFAULT_GEMINI_MODEL
  try {
    geminiModel = normalizeGeminiModel(opts.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL, geminiKey)
  } catch {
    geminiKey = ''
  }
  const customChat = Boolean(opts.CHAT_BASE_URL?.trim())
  const openrouterKey = opts.OPENROUTER_API_KEY?.trim() || ''
  const chatBase = customChat
    ? opts.CHAT_BASE_URL.trim()
    : openrouterKey
      ? 'https://openrouter.ai/api/v1'
      : ''
  const chatUrl = chatBase ? endpoint(chatBase, 'chat/completions') : null
  const chatKey = customChat ? opts.CHAT_API_KEY?.trim() || '' : openrouterKey
  const chatModel = customChat
    ? opts.CHAT_MODEL?.trim() || 'qwen2.5vl'
    : opts.OPENROUTER_MODEL?.trim() || 'anthropic/claude-sonnet-4.5'
  const codexEnabled = opts.SKYDIVE_CODEX_ENABLED === '1'
  const codexModel = opts.SKYDIVE_CODEX_MODEL?.trim() || ''
  const codexEffort = opts.SKYDIVE_CODEX_EFFORT?.trim() || 'low'
  const rawCliProvider = opts.SKYDIVE_CLI_PROVIDER?.trim() || ''
  const cliProvider = isCliProvider(rawCliProvider) ? rawCliProvider : ''
  const cliModel = opts.SKYDIVE_CLI_MODEL?.trim() || ''
  const cliEffort = opts.SKYDIVE_CLI_EFFORT?.trim() || 'low'
  const inferredProvider =
    explicitProvider ||
    (proxy
      ? 'proxy'
      : explicitOpenAiKey
        ? 'openai'
        : opts.DEEPSEEK_API_KEY?.trim()
          ? 'deepseek'
          : geminiKey
            ? 'gemini'
            : anthropicKey || customAnthropic
              ? 'anthropic'
              : chatBase
                ? 'chat'
                : codexEnabled
                  ? 'codex'
                  : cliProvider || '')
  return {
    provider: inferredProvider,
    explicitOpenAiKey,
    responses,
    model,
    textOnly,
    effort,
    ocrLang: opts.SKYDIVE_OCR_LANG || 'eng',
    token,
    deepseekKey: opts.DEEPSEEK_API_KEY?.trim(),
    geminiKey,
    geminiModel,
    customAnthropic,
    anthropicUrl,
    anthropicKey,
    anthropicModel,
    chatUrl,
    chatKey,
    chatModel,
    codexEnabled,
    codexModel,
    codexEffort,
    cliProvider,
    cliModel,
    cliEffort,
    valenUrl,
    valenModel,
    valenKey: opts.VALEN_API_KEY?.trim() || '',
    usesProxy: proxy,
    voicePath: opts.SKYDIVE_ASR_DIR?.trim() || undefined,
  }
}

export function hasExplicitOpenAiKey(config) {
  return Boolean(
    config &&
      !config.usesProxy &&
      config.responses?.origin === 'https://api.openai.com' &&
      config.responses?.pathname === '/v1/responses' &&
      typeof config.explicitOpenAiKey === 'string' &&
      config.explicitOpenAiKey.length > 0 &&
      inspectApiKey(config.explicitOpenAiKey).kind !== 'suggested' &&
      (!config.provider || config.provider === 'openai'),
  )
}

const chatReady = (config) =>
  Boolean(config.chatUrl && (config.chatKey || isLoopbackUrl(config.chatUrl) || isPrivateNetworkUrl(config.chatUrl)))

const anthropicReady = (config) =>
  Boolean(config.anthropicKey || (config.customAnthropic && config.anthropicUrl && isLoopbackUrl(config.anthropicUrl)))

export function defaultVisionSlot(config) {
  if (config.deepseekKey) return 'deepseek'
  if (config.token && !config.textOnly) return 'primary'
  if (config.geminiKey) return 'gemini'
  if (anthropicReady(config)) return 'anthropic'
  if (chatReady(config)) return 'chat'
  if (config.codexEnabled) return 'codex'
  if (config.cliProvider) return config.cliProvider
  return null
}

export function selectModel(config, slot = 'primary') {
  if (slot === 'primary') {
    const { model, textOnly, effort } = config
    return { model, textOnly, effort, responses: config.responses, token: config.token }
  }
  if (slot === 'valen' && config.valenUrl)
    return {
      model: config.valenModel || DEFAULT_VALEN_MODEL,
      textOnly: false,
      valenUrl: config.valenUrl,
      valenKey: config.valenKey || '',
    }
  if (slot === 'gemini' && config.geminiKey)
    return {
      model: config.geminiModel || DEFAULT_GEMINI_MODEL,
      textOnly: false,
      geminiKey: config.geminiKey,
    }
  if (slot === 'anthropic' && anthropicReady(config))
    return {
      model: config.anthropicModel || DEFAULT_ANTHROPIC_MODEL,
      textOnly: false,
      anthropicKey: config.anthropicKey || '',
      ...(config.customAnthropic && config.anthropicUrl ? { anthropicUrl: config.anthropicUrl } : {}),
    }
  if (slot === 'chat' && chatReady(config))
    return {
      model: config.chatModel,
      textOnly: false,
      chatUrl: config.chatUrl,
      chatKey: config.chatKey || '',
    }
  if (slot === 'deepseek' && config.deepseekKey)
    return {
      model: 'deepseek-flash',
      textOnly: false,
      deepseekKey: config.deepseekKey,
    }
  if (slot === 'codex' && config.codexEnabled)
    return {
      model: config.codexModel || 'codex',
      textOnly: false,
      codex: true,
      effort: config.codexEffort || 'low',
    }
  if (isCliProvider(slot) && config.cliProvider === slot)
    return {
      model: config.cliModel || CLI_SPECS[slot].defaultModel,
      requestedModel: config.cliModel || '',
      textOnly: false,
      cliProvider: slot,
      effort: config.cliEffort || 'low',
    }
  throw Error('所选模型未配置，请检查设置')
}

export function modelMenu(config) {
  const describe = ({ model, textOnly }) => ({ model, textOnly })
  const loopback = config.chatUrl && isLoopbackUrl(config.chatUrl)
  const ollamaCloud = loopback && isOllamaCloudModel(config.chatModel)
  return {
    ...describe(config),
    vision: !!config.token,
    ...(config.valenUrl && {
      valen: { ...describe(selectModel(config, 'valen')), endpoint: config.valenUrl.origin },
    }),
    ...(config.geminiKey && {
      gemini: { ...describe(selectModel(config, 'gemini')), endpoint: GEMINI_ORIGIN },
    }),
    ...(anthropicReady(config) && {
      anthropic: {
        ...describe(selectModel(config, 'anthropic')),
        endpoint: config.anthropicUrl?.origin || 'https://api.anthropic.com',
        ...(config.customAnthropic && isLoopbackUrl(config.anthropicUrl) && { local: true }),
      },
    }),
    ...(chatReady(config) && {
      chat: {
        ...describe(selectModel(config, 'chat')),
        endpoint: config.chatUrl.origin,
        local: loopback && !ollamaCloud,
        ...(ollamaCloud && { ollamaCloud: true }),
      },
    }),
    ...(config.deepseekKey && {
      deepseek: { ...describe(selectModel(config, 'deepseek')), endpoint: 'https://api.deepseek.com' },
    }),
    ...(config.codexEnabled && {
      codex: { ...describe(selectModel(config, 'codex')), endpoint: 'Codex CLI (local)' },
    }),
    ...(config.cliProvider && {
      [config.cliProvider]: {
        ...describe(selectModel(config, config.cliProvider)),
        endpoint: CLI_SPECS[config.cliProvider].endpointLabel,
      },
    }),
    endpoint: config.responses.origin,
  }
}
