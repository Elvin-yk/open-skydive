import { defaultVisionSlot, selectModel } from './config.mjs'
import { resolveAskPolicy } from '../src/safety-floor.mjs'
import { infer } from './vision.mjs'
import { planValen } from './valen-decision.mjs'
import { planAnthropic } from './anthropic.mjs'
import { planGemini } from './gemini-vision.mjs'
import { planChatVision } from './chat-vision.mjs'
import { planDeepSeek } from './deepseek-vision.mjs'
import { planCodex } from './codex-planner.mjs'
import { CLI_PROVIDERS, isCliProvider, planCli } from './cli-planner.mjs'

const planners = new Map([
  ['primary', infer],
  ['deepseek', planDeepSeek],
  ['gemini', planGemini],
  ['anthropic', planAnthropic],
  ['chat', planChatVision],
  ['valen', planValen],
  ['codex', planCodex],
  ['claude-cli', planCli],
  ['agy-cli', planCli],
  ['opencode-cli', planCli],
])

export const AX_VISION_SLOTS = new Set(['primary', 'deepseek', 'gemini', 'anthropic', 'chat', 'codex', ...CLI_PROVIDERS])
export const SUPPORTED_AX_PLATFORMS = Object.freeze(new Set(['darwin', 'win32', 'linux']))

export function isIsolatedVisionSlot(slot) {
  return slot === 'codex' || isCliProvider(slot)
}

export function supportsAxTree({ platform = process.platform, env = process.env } = {}) {
  return SUPPORTED_AX_PLATFORMS.has(platform) && env?.SKYDIVE_AX_TREE !== '0'
}

export function nativePlanner(slot, provider, screenshotSize, send) {
  const run = planners.get(slot)
  if (!run || !provider || provider.textOnly) throw Error('所选模型不支持原生视觉')
  const isLocalCli = isIsolatedVisionSlot(slot)
  const usesCoordinates =
    slot === 'primary' || slot === 'chat' || slot === 'deepseek' || slot === 'gemini' || isLocalCli
  return (task, frame, signal) => {
    const size = usesCoordinates && task.config.desktop && !task.landmarks && screenshotSize?.(frame)
    const nextTask = size ? { ...task, screenshotSize: size } : task
    return send && !isLocalCli ? run(provider, nextTask, frame, signal, send) : run(provider, nextTask, frame, signal)
  }
}

export function executionSettings(options, config, runtime) {
  if (!['vision', 'local'].includes(options.mode)) throw Error('未知的后端')
  const vision = options.mode === 'vision'
  const modelSlot = vision ? (options.modelSlot ?? defaultVisionSlot(config)) : 'primary'
  if (!planners.has(modelSlot)) throw Error('所选模型未配置，请检查设置')
  const provider = vision && selectModel(config, modelSlot)
  if (vision && modelSlot === 'primary' && !provider.token) throw Error('所选模型未配置，请检查设置')
  const native = vision && !provider.textOnly
  const dryRun = Boolean(options.dryRun)
  const desktop = options.desktop === true
  const region = desktop ? (options.region ?? null) : null
  const displayId = desktop ? (options.displayId ?? region?.displayId ?? null) : null
  if (desktop && displayId != null && region?.displayId != null && String(displayId) !== String(region.displayId)) {
    throw Error('所选工作区不属于当前显示器，请重新框选')
  }
  const guide = Boolean(options.guide)
  const axPlatform = supportsAxTree(runtime)
  const localAx = axPlatform && desktop && !guide && !dryRun && options.localAx !== false
  const axTree = Boolean(
    axPlatform && desktop && native && !dryRun && AX_VISION_SLOTS.has(modelSlot) && options.axTree !== false,
  )
  const canSmart = desktop && vision && !guide && !dryRun
  const canTurbo = desktop && vision && !guide && !dryRun
  const askPolicy = resolveAskPolicy(options, { canSmart, canTurbo, defaultPolicy: 'turbo' })
  return {
    mode: options.mode,
    modelSlot,
    brain: 'single',
    fastDecision: false,
    desktop,
    displayId,
    region,
    guide,
    dryRun,
    quick: options.quick !== false,
    speed: native ? 'fast' : 'normal',
    localOcr: Boolean(desktop && vision && provider.textOnly),
    localAx,
    pointAndSpeak: Boolean(localAx && options.pointAndSpeak !== false),
    axTree,
    askPolicy,
    reviseGoal: Boolean(vision && !guide && !dryRun),
    autoOrdinary: Boolean(canSmart && (askPolicy === 'smart' || askPolicy === 'turbo')),
    verifyGoal: false,
    incremental: false,
    continuous: false,
    prelocate: false,
    turbo: Boolean(canTurbo && askPolicy === 'turbo'),
    turboAutoSend: false,
    fastClicks: false,
    taskReview: false,
    countdown: false,
  }
}
