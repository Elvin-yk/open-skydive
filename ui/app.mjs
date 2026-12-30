import { computeComposerState } from './composer-status.mjs'
import { inspectApiKey, isLoopbackUrl, providerHost, requiresProviderConfirmation } from '../src/key-detect.mjs'
import { en, lang, pick, t, localize, connectionMessage, probeMessage } from './language.mjs'
import { defaults, isMultiSentenceSummary, Session } from '../src/session.mjs'
import {
  assertWorkflowScope,
  extractWorkflowDraft,
  findWorkflowByNameOrId,
  parseWorkflowTrigger,
  renderWorkflowSteps,
  resolveCanvasWorkflowStep,
  resolveWorkflowParams,
  validateWorkflow,
  validateWorkflowStore,
} from '../src/workflows.mjs'
import { showReport } from './activity.mjs'
import { icons, iconSvg } from './icons.mjs'
import {
  API_PROVIDER_SPECS,
  CLI_PROVIDER_SPECS,
  codexConnectionError,
  codexPrepareErrorMessage,
  confirmCodexLogin,
  createLaunch,
  describeActiveModel,
  formatCodexAssetMeta,
  formatCodexProgress,
  hasValidCustomBaseUrl as isValidCustomBaseUrl,
  preferredSafetyMode,
  PROXY_PROTOCOL_ENDPOINTS,
  rewriteProxyEndpointSuffix,
  safetyModeIconName,
  safetyModeShortLabel,
  saveSafetyMode,
  syncSavedConnectionMeta,
} from './launch.mjs'
import { isOnboardingDone, readSavedConnectionMeta } from './mac-start.mjs'
import { openMic, endMic } from './media.mjs'
import { createPttController } from './ptt.mjs'
import { mountYieldNotice } from '../src/yield-policy.mjs'
import { mountProgressBubble } from './progress-bubble.mjs'
import {
  VISIBLE_SHORTCUT_SLOTS,
  acceleratorFromKeyEvent,
  defaultShortcuts,
  formatAccelerator,
  validateShortcut,
  validateShortcutMap,
} from '../src/shortcuts.mjs'

const $ = (id) => document.getElementById(id)
const field = $('prompt')
const revisionPrefix = pick('Revise: ', '改口：', 'Modificar: ')
const native = window.sky

let caps = {}
let onSettingsCodexProgress = null
let cfg = { ...defaults }
let phase = 'idle'
let reviewId = null
let region = null
let selectedDisplayId = null
let settingsOpen = false
let modelEditorOpen = false
let safetyMode = preferredSafetyMode()
let shellMode = 'panel'
let popoverDirection = 'down'
let wfPopoverMode = ''
let wfSlashIndex = 0
let pendingWorkflowDraft = null
let pendingWorkflowParamReq = null
let workflows = []
let canSaveLastWorkflow = false
let acting = null
let micOn = false
let pttState = 'idle'
let globalPttState = 'idle'
let activeGlobalPttId = null
let recordingShortcutSlot = null
let shortcutErrorText = ''
let settingsReturnFocus = null
let voiceReady = false
let retryHint = ''
let partialTranscript = ''
let launch = null
let probeVersion = 0
let installVoice = null
let voiceState = 'idle'
let voiceProgress = ''
let voiceError = ''
let speechPack = 'zh-en'
let speechLanguage = en ? 'en' : 'zh'
let updateState = null
let lastRenderedState = { phase: 'idle' }
let yieldActive = false
let yieldNotice = null
let progressBubble = null
let detailsOpen = false
let barFlashText = ''
let barFlashPhase = ''
let barFlashTimer = null
let hideTimer = null
let countdownTimer = null
let blurNarrowTimer = null
let modePopoverOpen = false

const local = native
  ? null
  : new Session(
      {
        anchors: () => ({}),
        perform: async () => {},
        cancel: () => {},
        exit: () => {
          endListening()
          field.blur()
        },
      },
      render,
    )

const LOCAL_WORKFLOWS_KEY = 'skydive_workflows_v1'
function readLocalWorkflows() {
  try {
    const raw = localStorage.getItem(LOCAL_WORKFLOWS_KEY)
    if (raw === null) return []
    return validateWorkflowStore(JSON.parse(raw)).workflows
  } catch {
    return []
  }
}

function writeLocalWorkflows(list) {
  const store = validateWorkflowStore({ version: 1, workflows: list })
  localStorage.setItem(LOCAL_WORKFLOWS_KEY, JSON.stringify(store))
  return store.workflows
}

function resolveLocalCanvasStep(step) {
  return { ...resolveCanvasWorkflowStep(step, {}), meta: {} }
}

function triggerLocalWorkflow(idOrName, { params = {}, voice = false, source = 'ui' } = {}) {
  const list = readLocalWorkflows()
  const wf = findWorkflowByNameOrId(list, idOrName, { byId: source === 'ui' })
  if (!wf) throw Error(`未找到名为“${idOrName}”的工作流`)
  assertWorkflowScope(wf, false)
  const { values, missing } = resolveWorkflowParams(wf, params)
  if (missing.length > 0) {
    openWorkflowParamPrompt({ workflow: wf, missing, providedParams: { ...params }, voice, source })
    return { status: 'needs_params', workflow: wf, missing, voice }
  }
  const steps = renderWorkflowSteps(wf, values)
  closeWorkflowPopover()
  local.submitWorkflow(
    {
      id: wf.id,
      name: wf.name,
      goal: `运行工作流：${wf.name}`,
      steps,
      resolveStep: resolveLocalCanvasStep,
      verifyStep: () => ({ ok: true }),
    },
    { voice },
  )
  return { status: 'started', workflow: wf, voice }
}

async function call(op, data) {
  if (native) {
    const result = await native.call(op, data)
    if (result?.error) throw Error(result.error)
    return result
  }
  switch (op) {
    case 'submit': {
      const trigger = (!local.isFollowUp(data) || local.state.phase === 'paused') && parseWorkflowTrigger(data)
      if (trigger) {
        if (local.state.phase === 'paused') local.stop()
        return triggerLocalWorkflow(trigger.name, { params: trigger.inlineParams, voice: false, source: 'text' })
      }
      return local.submit(data, { replacePaused: true })
    }
    case 'workflowList':
      return readLocalWorkflows()
    case 'workflowLastDraft':
      return local.lastCompletedTask ? extractWorkflowDraft(local.lastCompletedTask) : null
    case 'workflowSave': {
      const existing = readLocalWorkflows()
      const idx = data?.id ? existing.findIndex((w) => w.id === data.id) : -1
      const saved = validateWorkflow({ ...data, updatedAt: new Date().toISOString() })
      const next = existing.slice()
      if (idx >= 0) next[idx] = saved
      else next.unshift(saved)
      workflows = writeLocalWorkflows(next)
      return saved
    }
    case 'workflowDelete': {
      const next = readLocalWorkflows().filter((w) => w.id !== data)
      workflows = writeLocalWorkflows(next)
      return { removed: true, workflows }
    }
    case 'workflowRun':
      return triggerLocalWorkflow(data?.id, {
        params: data?.params || {},
        voice: data?.voice === true,
        source: 'ui',
      })
    case 'workflowDisambiguate':
      local.resolveWorkflowDisambiguation(data?.candidateId)
      return { ok: true }
    case 'workflowCancelPending':
      pendingWorkflowParamReq = null
      return { ok: true }
    case 'pause':
      local.takeOver()
      break
    case 'resume':
      return local.resume()
    case 'reset':
      local.forget()
      canSaveLastWorkflow = false
      break
    case 'stop':
      local.stop()
      break
    case 'escape':
      local.escape()
      break
    case 'configure':
      local.forget()
      local.config = { ...data, desktop: false, mode: 'local' }
      configure(local.config)
      break
  }
}

const pttController = createPttController({
  call,
  openMic: (rate) =>
    openMic(rate, {
      onReady: (h) => void call('micState', { event: 'opened', ...h, trackCount: 1 }).catch(() => {}),
      onMuted: (h) => void call('micState', { event: 'muted', ...h }).catch(() => {}),
      onUnmuted: (h) => void call('micState', { event: 'unmuted', ...h }).catch(() => {}),
    }),
  endMic,
  onError: (err) => report(err),
  onStateChange(next) {
    pttState = next
    refresh()
  },
})

function syncDockLayout() {
  if (native && cfg.desktop && $('launch').hidden) {
    call('layout', $('dock').offsetHeight).catch(() => {})
  }
}

function setShellMode(mode, { fromHost = false } = {}) {
  clearTimeout(blurNarrowTimer)
  if (mode === 'tray') {
    if (native) call('capsuleMode', 'tray').catch(report)
    return
  }
  const next = mode === 'capsule' ? 'capsule' : 'panel'
  if (next === 'capsule') {
    if (modePopoverOpen) closeModePopover(false)
    if (settingsOpen) closeSettings(false)
    if (wfPopoverMode) closeWorkflowPopover()
    $('feedback').hidden = true
    if (document.activeElement === field) field.blur()
  }
  shellMode = next
  document.body.dataset.shellMode = next
  if ($('panel')) $('panel').dataset.spotlightMode = next
  progressBubble?.setCompact?.(next === 'capsule')
  if (next === 'panel') {
    render(lastRenderedState)
  } else {
    refresh()
  }
  if (!fromHost && native) {
    call('capsuleMode', next).catch(report)
  }
  syncDockLayout()
}

function maybeScheduleIdleNarrow() {
  clearTimeout(blurNarrowTimer)
}

function ensureExpandedSpotlight() {
  clearTimeout(blurNarrowTimer)
  if (shellMode === 'capsule') {
    setShellMode('panel')
  }
}

$('panel').addEventListener('pointerdown', () => {
  if (shellMode === 'capsule') ensureExpandedSpotlight()
})
field.addEventListener('focus', () => {
  if (shellMode === 'capsule') ensureExpandedSpotlight()
  refresh()
  syncSlashMenuForInput()
})
field.addEventListener('blur', () => {
  refresh()
})

// --- `/` Workflow Popover (Slash Picker + 1-Click Delete + 1-Click Save + Params) ---

const RESERVED_SLASH_PREFIXES = ['/undo', '/app ', '/watch ', '/budget ']

function isSlashWorkflowInput(text) {
  if (typeof text !== 'string' || !text.startsWith('/')) return false
  const lower = text.toLowerCase()
  return !RESERVED_SLASH_PREFIXES.some((prefix) => lower === prefix.trim() || lower.startsWith(prefix))
}

function matchingSlashWorkflows() {
  const raw = field.value
  const query = raw.startsWith('/') ? raw.slice(1).trim().toLowerCase() : ''
  if (!query) return workflows
  return workflows.filter((wf) => String(wf.name || '').toLowerCase().includes(query))
}

function closeWorkflowPopover() {
  if (wfPopoverMode === 'params' && pendingWorkflowParamReq) {
    pendingWorkflowParamReq = null
    call('workflowCancelPending').catch(() => {})
  }
  wfPopoverMode = ''
  pendingWorkflowDraft = null
  $('wfPopover').hidden = true
  $('wfSlashView').hidden = false
  $('wfParamView').hidden = true
  $('wfSaveView').hidden = true
  $('wfParamError').hidden = true
  $('wfSaveError').hidden = true
  syncDockLayout()
}

function setWorkflowPopoverMode(mode) {
  if (modePopoverOpen) closeModePopover(false)
  if (settingsOpen) closeSettings(false)
  if (mode && !['thinking', 'running', 'review', 'paused'].includes(phase)) $('feedback').hidden = true
  ensureExpandedSpotlight()
  wfPopoverMode = mode
  $('wfPopover').hidden = !mode
  $('wfSlashView').hidden = mode !== 'slash'
  $('wfParamView').hidden = mode !== 'params'
  $('wfSaveView').hidden = mode !== 'save'
  syncDockLayout()
}

async function runWorkflowById(id) {
  try {
    if (field.value.startsWith('/')) field.value = ''
    closeWorkflowPopover()
    refresh()
    const res = await call('workflowRun', { id, source: 'ui' })
    if (res?.status === 'needs_params') {
      openWorkflowParamPrompt({
        workflow: res.workflow,
        missing: res.missing,
        providedParams: {},
        voice: res.voice,
      })
    }
  } catch (e) {
    report(e)
  }
}

async function deleteWorkflowById(id) {
  try {
    const res = await call('workflowDelete', id)
    if (Array.isArray(res?.workflows)) workflows = res.workflows
    else workflows = workflows.filter((w) => w.id !== id)
    if (wfPopoverMode === 'slash') {
      if (!workflows.length && !field.value.startsWith('/')) closeWorkflowPopover()
      else renderSlashWorkflowList()
    }
  } catch (e) {
    report(e)
  }
}

function renderSlashWorkflowList() {
  const listEl = $('wfSlashList')
  const emptyEl = $('wfSlashEmpty')
  const items = matchingSlashWorkflows()
  if (wfSlashIndex >= items.length) wfSlashIndex = Math.max(0, items.length - 1)
  listEl.replaceChildren()
  emptyEl.hidden = items.length > 0
  if (!items.length) {
    emptyEl.textContent = workflows.length
      ? t('没有匹配的工作流')
      : t('暂无工作流 — 完成任务后可一键保存')
    syncDockLayout()
    return
  }
  items.forEach((wf, idx) => {
    const row = document.createElement('div')
    row.className = 'wfSlashRow'
    row.dataset.selected = idx === wfSlashIndex ? 'yes' : 'no'

    const runBtn = document.createElement('button')
    runBtn.type = 'button'
    runBtn.className = 'wfSlashRunBtn'
    runBtn.setAttribute('role', 'option')
    runBtn.setAttribute('aria-selected', String(idx === wfSlashIndex))
    const title = document.createElement('span')
    title.className = 'wfSlashName'
    title.textContent = wf.name
    const stepsCount = Array.isArray(wf.steps) ? wf.steps.length : 0
    const meta = document.createElement('small')
    meta.className = 'wfSlashMeta'
    meta.textContent = stepsCount
      ? stepsCount === 1
        ? pick('1 step', '1 步', '1 paso')
        : pick(`${stepsCount} steps`, `${stepsCount} 步`, `${stepsCount} pasos`)
      : ''
    runBtn.append(title, meta)
    runBtn.onclick = () => void runWorkflowById(wf.id)

    const delBtn = document.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'icon wfDeleteBtn'
    delBtn.dataset.wfDelete = wf.id
    delBtn.title = t('删除')
    delBtn.setAttribute('aria-label', `${t('删除')} ${wf.name}`)
    delBtn.textContent = '×'
    delBtn.onclick = (e) => {
      e.stopPropagation()
      void deleteWorkflowById(wf.id)
    }

    row.append(runBtn, delBtn)
    listEl.append(row)
  })
  syncDockLayout()
}

function syncSlashMenuForInput() {
  if (settingsOpen || !$('launch').hidden || ['params', 'save'].includes(wfPopoverMode)) return
  if (['running', 'thinking', 'review'].includes(phase)) {
    if (wfPopoverMode === 'slash') closeWorkflowPopover()
    return
  }
  const val = field.value
  const slashTyped = isSlashWorkflowInput(val)
  const emptyFocused = document.activeElement === field && val === '' && workflows.length > 0 && phase === 'idle'
  if (slashTyped || emptyFocused) {
    wfSlashIndex = 0
    setWorkflowPopoverMode('slash')
    renderSlashWorkflowList()
  } else if (wfPopoverMode === 'slash') {
    closeWorkflowPopover()
  }
}

function openWorkflowParamPrompt(req) {
  if (!req?.workflow || !Array.isArray(req.missing) || !req.missing.length) return
  pendingWorkflowParamReq = req
  $('wfParamTitle').textContent = `${req.workflow.name}`
  $('wfParamError').hidden = true
  const fields = $('wfParamFields')
  fields.replaceChildren()
  for (const param of req.missing) {
    const name = typeof param === 'string' ? param : param.name
    const label = document.createElement('label')
    label.className = 'wfField'
    label.textContent = name
    const input = document.createElement('input')
    input.type = 'text'
    input.maxLength = 500
    input.dataset.wfParam = name
    input.value = req.providedParams?.[name] || (typeof param === 'object' && param.defaultValue) || ''
    input.placeholder = `{{${name}}}`
    label.append(input)
    fields.append(label)
  }
  setWorkflowPopoverMode('params')
  fields.querySelector('input')?.focus()
}

async function openSaveLastWorkflowPopover() {
  try {
    const draftResult = await call('workflowLastDraft')
    const draft = draftResult?.workflow || draftResult
    if (!draft) throw Error('没有可保存的最近任务')
    pendingWorkflowDraft = draft
    $('wfSaveError').hidden = true
    $('wfName').value = draft.name || ''
    setWorkflowPopoverMode('save')
    $('wfName').focus()
    $('wfName').select()
  } catch (e) {
    report(e)
  }
}

$('wfSaveCancel').onclick = () => closeWorkflowPopover()
$('wfSaveConfirm').onclick = async () => {
  if (!pendingWorkflowDraft) return
  const name = $('wfName').value.trim()
  if (!name) {
    $('wfSaveError').textContent = t('请输入工作流名称')
    $('wfSaveError').hidden = false
    $('wfName').focus()
    return
  }
  try {
    await call('workflowSave', { ...pendingWorkflowDraft, name })
    const list = await call('workflowList')
    if (Array.isArray(list)) workflows = list
    canSaveLastWorkflow = false
    $('saveWorkflowBtn').hidden = true
    closeWorkflowPopover()
    render({ phase: 'done', text: `${t('已保存工作流')} · /${name}` })
  } catch (e) {
    $('wfSaveError').textContent = t(e?.message || String(e))
    $('wfSaveError').hidden = false
  }
}
$('wfName').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault()
    $('wfSaveConfirm').click()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeWorkflowPopover()
  }
})

$('wfParamCancel').onclick = () => closeWorkflowPopover()
$('wfParamSubmit').onclick = async () => {
  if (!pendingWorkflowParamReq) return
  const values = { ...(pendingWorkflowParamReq.providedParams || {}) }
  for (const input of $('wfParamFields').querySelectorAll('input[data-wf-param]')) {
    const val = input.value.trim()
    if (!val) {
      $('wfParamError').textContent = `${t('请填写参数')}：${input.dataset.wfParam}`
      $('wfParamError').hidden = false
      input.focus()
      return
    }
    values[input.dataset.wfParam] = val
  }
  const req = pendingWorkflowParamReq
  pendingWorkflowParamReq = null
  closeWorkflowPopover()
  try {
    await call('workflowRun', {
      id: req.workflow.id,
      params: values,
      voice: req.voice === true,
      fromPending: true,
    })
  } catch (e) {
    report(e)
  }
}

$('saveWorkflowBtn').onclick = () => void openSaveLastWorkflowPopover()

// --- Composer, Status & Review Rendering ---

function stripBudgetSuffix(text, reportObj) {
  const raw = typeof text === 'string' ? text : ''
  const budget = reportObj?.budget ? ' · ' + reportObj.budget : ''
  return budget && raw.endsWith(budget) ? raw.slice(0, -budget.length) : raw
}

function hasActivityDetails(reportObj) {
  return Boolean(
    reportObj &&
      (reportObj.actions ||
        reportObj.elapsedMs ||
        reportObj.requests?.length ||
        reportObj.steps?.length ||
        reportObj.history?.length ||
        reportObj.timeline?.length ||
        reportObj.budget),
  )
}

function clearBarFlash() {
  clearTimeout(barFlashTimer)
  barFlashTimer = null
  barFlashText = ''
  barFlashPhase = ''
}

function setBarFlash(text, flashPhase, durationMs = 3400) {
  clearBarFlash()
  if (!text) return
  barFlashText = text
  barFlashPhase = flashPhase
  barFlashTimer = setTimeout(() => {
    barFlashTimer = null
    barFlashText = ''
    barFlashPhase = ''
    refresh()
  }, durationMs)
}

function isMeaningfulYield(data) {
  if (!data || !data.status || data.status === 'idle') return false
  if (data.status === 'manual-required' && data.blockReason === 'auto-resume-disabled') return false
  return true
}

function refresh() {
  const active = ['running', 'thinking', 'paused', 'review'].includes(phase)
  const hasDraftTrimmed = Boolean(field.value.trim())
  const pausedDisambig = phase === 'paused' && !$('wfDisambig').hidden
  $('pause').hidden = !cfg.desktop || !['running', 'thinking'].includes(phase)
  if ($('barResume')) {
    $('barResume').hidden = !cfg.desktop || phase !== 'paused' || hasDraftTrimmed || pausedDisambig
    $('barResume').title = t('继续执行')
    $('barResume').setAttribute('aria-label', $('barResume').title)
  }
  $('stop').hidden = !active
  if ($('modePill')) {
    $('modePill').hidden = active
    if (active && modePopoverOpen) closeModePopover(false)
  }
  $('revise').disabled = field.value.length + revisionPrefix.length > field.maxLength
  $('submit').hidden = active && !hasDraftTrimmed
  $('submit').disabled = !hasDraftTrimmed || (!$('revise').hidden && field.value.trim() === revisionPrefix.trim())

  const pttActive = pttState !== 'idle'
  const globalPttActive = globalPttState !== 'idle'
  const listeningNow = micOn || pttActive || globalPttActive
  $('mic').dataset.ptt = globalPttActive ? globalPttState : pttState
  $('mic').setAttribute('aria-pressed', String(listeningNow))
  $('mic').setAttribute(
    'aria-busy',
    String(
      (micOn && !voiceReady) ||
        pttState === 'arming' ||
        pttState === 'committing' ||
        globalPttState === 'starting' ||
        globalPttState === 'committing',
    ),
  )
  $('mic').title = t(listeningNow ? '断开语音' : '开始说话')
  $('mic').setAttribute('aria-label', $('mic').title)
  $('mic').querySelector('i').hidden = listeningNow
  $('mic').querySelector('.wave').hidden = !listeningNow

  if (field.value) $('voiceStage').hidden = true
  const composer = computeComposerState({
    globalPttState,
    pttState,
    micOn,
    voiceReady,
    active,
    paused: phase === 'paused',
    compact: shellMode === 'capsule',
    retryHint,
    partialTranscript,
    draftValue: field.value,
  })
  field.placeholder = t(composer.placeholderKey)
  field.dataset.status = composer.status
  field.dataset.hasDraft = String(composer.hasDraft)
  const liveTranscriptEl = $('voiceTranscript')
  if (liveTranscriptEl) {
    const liveText = composer.liveTextRaw || (composer.liveTextKey ? t(composer.liveTextKey) : '')
    liveTranscriptEl.textContent = liveText
    liveTranscriptEl.dataset.kind = composer.liveKind
    liveTranscriptEl.hidden = !liveText || (composer.liveKind === 'status' && composer.hasDraft)
  }

  let liveBarText = ''
  if (cfg.desktop) {
    const cleanRaw = stripBudgetSuffix(lastRenderedState?.text || '', lastRenderedState?.report)
    if (phase === 'thinking' || phase === 'running') {
      liveBarText = cleanRaw ? t(cleanRaw) : t(phase === 'thinking' ? '观察与规划' : '执行')
    } else if (phase === 'review') {
      liveBarText = cleanRaw ? t(cleanRaw) : t('待确认动作')
    } else if (phase !== 'paused' && barFlashText) {
      liveBarText = barFlashText
    }
  }
  const showBarLive = Boolean(
    cfg.desktop &&
      shellMode !== 'capsule' &&
      phase !== 'paused' &&
      liveBarText &&
      !composer.hasDraft &&
      !composer.liveKind &&
      (!active || document.activeElement !== field),
  )
  if ($('barStatus')) {
    $('barStatus').textContent = showBarLive ? liveBarText : ''
    $('barStatus').hidden = !showBarLive
  }
  if ($('barPausedBadge')) {
    const showPausedBadge = Boolean(
      cfg.desktop &&
        shellMode !== 'capsule' &&
        phase === 'paused' &&
        !hasDraftTrimmed &&
        !listeningNow &&
        !composer.liveKind,
    )
    if ($('barPausedText')) $('barPausedText').textContent = t('已暂停')
    $('barPausedBadge').hidden = !showPausedBadge
  }
  if ($('compose')) {
    $('compose').dataset.barLive = showBarLive ? 'yes' : 'no'
  }
  const dotPhase = ['thinking', 'running', 'review'].includes(phase) ? phase : phase === 'paused' ? '' : barFlashPhase
  const showBarDot = Boolean(cfg.desktop && dotPhase)
  if ($('barDot')) {
    $('barDot').hidden = !showBarDot
    $('barDot').dataset.phase = dotPhase || ''
  }
  if ($('panel')) {
    $('panel').dataset.phase = phase
  }
}

function clearVoiceHints() {
  retryHint = ''
  partialTranscript = ''
  $('voiceStage').hidden = true
  $('voiceStage').textContent = ''
}

function acceptsVoiceHints() {
  return micOn || pttState !== 'idle' || globalPttState !== 'idle'
}

function endListening({ keepRetryHint = false } = {}) {
  micOn = false
  voiceReady = false
  partialTranscript = ''
  if (!keepRetryHint) retryHint = ''
  $('voiceStage').hidden = true
  endMic()
  refresh()
}

function render(state = { phase: 'idle' }) {
  const prevPhase = phase
  lastRenderedState = state
  clearTimeout(hideTimer)
  clearInterval(countdownTimer)
  countdownTimer = null
  phase = state.phase || 'idle'
  if (['thinking', 'running'].includes(phase)) {
    clearBarFlash()
    detailsOpen = false
  } else if (phase !== prevPhase && ['done', 'error', 'idle'].includes(phase)) {
    detailsOpen = false
  }
  if (phase !== 'paused' && yieldActive) {
    yieldActive = false
    yieldNotice?.update(null, { lang })
  }
  if (phase !== 'idle' && shellMode === 'capsule') {
    shellMode = 'panel'
    document.body.dataset.shellMode = 'panel'
    if ($('panel')) $('panel').dataset.spotlightMode = 'panel'
    if (native) call('capsuleMode', 'panel').catch(() => {})
  }
  if (['running', 'thinking', 'review'].includes(phase) && wfPopoverMode === 'slash') {
    closeWorkflowPopover()
  }

  const reportHasDetails = hasActivityDetails(state.report)
  showReport(state.report, { preserveOpen: cfg.desktop ? detailsOpen : ['thinking', 'running', 'review', 'paused'].includes(phase) })
  if (cfg.desktop && $('activity')) {
    $('activity').hidden = !detailsOpen || !reportHasDetails
    $('activity').open = Boolean(detailsOpen && reportHasDetails)
  }
  if ($('progressHost')) $('progressHost').hidden = true

  const review = phase === 'review'
  const feedback = $('feedback')
  if (review || phase === 'error') clearVoiceHints()
  if (phase === 'paused' && state.runningTaskTitle) {
    feedback.dataset.runningGoal = state.runningTaskTitle
    $('pausedLabel').title = state.runningTaskTitle
  } else {
    delete feedback.dataset.runningGoal
    $('pausedLabel').title = ''
    $('followUpBanner').hidden = true
  }

  const hasStall = Boolean(state.stall && (state.stall.blocker || state.stall.suggestion || state.stall.locatingSuggestion))
  if (hasStall) {
    const parts = [state.stall.blocker, state.stall.suggestion, state.stall.locatingSuggestion].filter(Boolean)
    $('stallNotice').textContent = parts.map((p) => t(p)).join(' · ')
    $('stallNotice').hidden = false
  } else {
    $('stallNotice').hidden = true
    $('stallNotice').textContent = ''
  }

  const disambigCandidates =
    phase === 'paused' && Array.isArray(state.workflowPause?.candidates) && state.workflowPause.candidates.length
      ? state.workflowPause.candidates
      : null
  $('wfDisambig').hidden = !disambigCandidates
  if (disambigCandidates) {
    $('wfDisambigHint').textContent = t(
      state.workflowPause.reason === 'confirm_scroll_target'
        ? '工作流记录的滚动位置与当前控件不符，请确认目标。'
        : '找到多个同名控件，请选择要操作的目标后再继续：',
    )
    const listEl = $('wfDisambigList')
    listEl.replaceChildren()
    for (const c of disambigCandidates) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'outline compactBtn'
      btn.dataset.candidateId = c.id
      btn.textContent = [c.name || c.id, c.role, c.context].filter(Boolean).join(' · ')
      btn.onclick = () => call('workflowDisambiguate', { candidateId: c.id }).catch(report)
      listEl.append(btn)
    }
  } else {
    $('wfDisambigList').replaceChildren()
  }

  const cleanStatus = state.text ? t(cfg.desktop ? stripBudgetSuffix(state.text, state.report) : state.text) : ''
  const isLongAnswer = Boolean(state.answer || (phase === 'done' && isMultiSentenceSummary(cleanStatus)))
  if (phase === 'done') {
    canSaveLastWorkflow = Boolean(state.canSaveWorkflow && !isLongAnswer)
  } else if (['running', 'thinking'].includes(phase)) {
    canSaveLastWorkflow = false
  }

  if (state.text) {
    $('status').textContent = state.answer ? state.answer : cleanStatus
    if (phase === 'running' && !state.answer && cleanStatus && cleanStatus.length <= 48) {
      $('status').title = t(state.text)
    } else {
      $('status').removeAttribute('title')
    }
  } else {
    $('status').textContent = ''
    $('status').removeAttribute('title')
  }
  $('review').hidden = !review
  $('messageRecipient').hidden = !review || !state.messageReview

  const canRevise = phase === 'paused' && state.canRevise === true
  if (!$('revise').hidden && !canRevise && field.value === revisionPrefix) field.value = ''
  $('revise').hidden = !canRevise
  $('pausedLabel').hidden = !canRevise && !state.followUp
  $('resumeLabel').textContent = t('继续执行')

  const hasAnswer = isLongAnswer
  const budgetBlocked = Boolean(state.progress?.budget?.blocked)
  let showFeedback
  if (shellMode === 'capsule') {
    showFeedback = false
  } else if (!cfg.desktop) {
    showFeedback = Boolean(state.text || state.progress || hasStall || yieldActive || review)
  } else if (review || phase === 'error') {
    showFeedback = true
  } else if (phase === 'thinking' || phase === 'running') {
    showFeedback = hasStall
  } else if (phase === 'paused') {
    showFeedback = Boolean(
      state.followUp ||
        disambigCandidates ||
        hasStall ||
        yieldActive ||
        state.checkpoint ||
        state.awaitingRevision ||
        budgetBlocked ||
        !$('followUpBanner').hidden,
    )
  } else if (phase === 'done') {
    showFeedback = Boolean(hasAnswer || canSaveLastWorkflow || state.disambiguate || detailsOpen)
    if (!showFeedback && cleanStatus) {
      setBarFlash(cleanStatus, 'done', 3400)
    } else {
      clearBarFlash()
    }
  } else {
    showFeedback = false
    if (phase === 'idle' && cleanStatus) {
      setBarFlash(cleanStatus, 'idle', 2200)
    } else {
      clearBarFlash()
    }
  }

  feedback.dataset.phase = phase
  feedback.hidden = !showFeedback
  if ($('statusHead')) {
    $('statusHead').dataset.long = isLongAnswer ? 'yes' : 'no'
    $('statusHead').hidden = review || (cfg.desktop && !cleanStatus && !hasAnswer && !canSaveLastWorkflow)
  }
  if ($('toggleDetailsBtn')) {
    const canToggleDetails = Boolean(
      cfg.desktop &&
        reportHasDetails &&
        !review &&
        !isLongAnswer &&
        (phase === 'done' || phase === 'error' || phase === 'paused'),
    )
    $('toggleDetailsBtn').hidden = !canToggleDetails
    $('toggleDetailsBtn').textContent = t(detailsOpen ? '收起详情' : '详情')
  }

  $('saveWorkflowBtn').hidden = !(phase === 'done' && canSaveLastWorkflow)
  $('resume').hidden = phase !== 'paused' || Boolean(disambigCandidates) || yieldActive
  $('dismiss').hidden = review || ['paused', 'running', 'thinking'].includes(phase)
  $('verifyInputOption').hidden = !review || !state.verifyInputAvailable
  if (!review || reviewId !== state.id) $('verifyInput').checked = false

  if (review) {
    const ms = state.countdownMs > 0 ? state.countdownMs : 0
    const groupedLabel = state.kind === 'click' ? '确认点击并允许输入' : '允许连续输入'
    const allowText = t(
      state.messageReview
        ? '确认发送'
        : state.taskReview
          ? groupedLabel
          : ms
            ? '立即执行'
            : '确认执行',
    )
    $('allowLabel').textContent = allowText
    $('allowKbd').textContent = caps.platform === 'darwin' ? '⌘↵' : 'Ctrl+↵'
    const kindMap = {
      click: t('点击确认'),
      double_click: t('双击确认'),
      right_click: t('右键确认'),
      type: t('输入确认'),
      key: t('快捷键确认'),
      drag: t('拖拽确认'),
      scroll: t('滚动确认'),
    }
    $('reviewKindBadge').textContent = state.messageReview
      ? t('发送前确认')
      : kindMap[state.kind] || t('待确认动作')
    if (state.messageReview) {
      const { recipient, text } = state.messageReview
      $('messageRecipient').textContent = t('收件人') + ' · ' + recipient
      $('why').textContent = text
    } else if (state.taskReview) {
      $('why').textContent = t('允许本条指令在当前应用连续输入文字和使用导航键。需复核的点击和提交将另行确认。')
    } else if (ms) {
      const deadline = performance.now() + ms
      const tick = () => {
        const left = Math.max(0.1, (deadline - performance.now()) / 1000).toFixed(1)
        $('why').textContent = en
          ? `Auto-approving in ${left} s — move pointer or press Esc to cancel.`
          : `${left} 秒后自动执行 — 移动鼠标或按 Esc 取消。`
      }
      tick()
      countdownTimer = setInterval(tick, 100)
    } else {
      $('why').textContent = t(state.review || '请检查执行目标和内容。')
    }
    if (reviewId !== state.id) {
      $('why').scrollTop = 0
      feedback.scrollTop = 0
    }
  }
  reviewId = state.id

  if (cfg.desktop && phase === 'done' && !feedback.hidden && !isLongAnswer && !state.disambiguate) {
    hideTimer = setTimeout(() => {
      if (!detailsOpen && wfPopoverMode !== 'save' && phase === 'done') {
        feedback.hidden = true
        syncDockLayout()
      }
    }, 8000)
  } else if (!state.report?.requests?.length && ['done', 'idle'].includes(phase) && !canSaveLastWorkflow && (state.text?.length || 0) < 28) {
    hideTimer = setTimeout(() => {
      if (!$('activity').open && phase === 'done') {
        feedback.hidden = true
        syncDockLayout()
      }
    }, 5000)
  }
  refresh()
  syncDockLayout()
}

function report(e) {
  render({ phase: 'error', text: e?.message || String(e) })
}

function resolveFallbackLaunchStep(preferredStep) {
  if (['welcome', 'desktop', 'shortcuts'].includes(preferredStep)) return preferredStep
  const ready =
    Boolean(caps.defaultVisionSlot) &&
    caps.connection?.source !== 'locked' &&
    !caps.connection?.unreadable
  return ready ? 'shortcuts' : 'desktop'
}

function configure(settings) {
  const wasDesktop = Boolean(cfg.desktop)
  cfg = { ...defaults, ...settings }
  region = cfg.region || null
  selectedDisplayId = cfg.displayId ?? null
  document.body.classList.toggle('desktop', Boolean(cfg.desktop))
  if (cfg.desktop) {
    if (!cfg.dryRun) {
      safetyMode = cfg.guide ? 'guide' : cfg.askPolicy === 'always' ? 'always' : 'turbo'
      saveSafetyMode(safetyMode)
    } else if (cfg.guide) {
      safetyMode = 'guide'
    }
    if (launch && !$('launch').hidden) {
      launch.show(false)
    }
  } else if (native && wasDesktop && launch && $('launch').hidden) {
    closeModePopover(false)
    closeSettings(false)
    closeWorkflowPopover()
    $('feedback').hidden = true
    launch.show(true, resolveFallbackLaunchStep(settings?.launchStep))
  }
  refreshSafetyModeUi()
  refresh()
  syncDockLayout()
}

// --- Antigravity-Style 3-Tier Local Permissions Pill & Popover + 4-Item Settings ---

function refreshSafetyModeUi() {
  const pill = $('modePill')
  if (!pill) return
  pill.dataset.safety = safetyMode
  const shortLabel = safetyModeShortLabel(safetyMode)
  if ($('modePillLabel')) $('modePillLabel').textContent = shortLabel
  if ($('modePillIcon')) {
    const iconName = safetyModeIconName(safetyMode)
    $('modePillIcon').dataset.icon = iconName
    $('modePillIcon').innerHTML = iconSvg(iconName)
  }
  pill.removeAttribute('title')
  pill.setAttribute('aria-label', `${t('操作权限')}: ${shortLabel}`)
  pill.setAttribute('aria-expanded', String(modePopoverOpen))
  if ($('modePopover')) {
    for (const opt of $('modePopover').querySelectorAll('.modeOption[data-mode-option]')) {
      opt.setAttribute('aria-checked', String(opt.dataset.modeOption === safetyMode))
    }
  }
  if ($('modeTurboDesc')) {
    $('modeTurboDesc').dataset.tip = t('发送消息、删除、支付、密码输入等')
  }
}

function openModePopover() {
  if (!$('modePopover') || !$('modePill') || $('modePill').hidden) return
  if (settingsOpen) closeSettings(false)
  if (wfPopoverMode) closeWorkflowPopover()
  if (!['thinking', 'running', 'review', 'paused'].includes(phase)) $('feedback').hidden = true
  ensureExpandedSpotlight()
  modePopoverOpen = true
  $('modePopover').hidden = false
  refreshSafetyModeUi()
  if (document.activeElement !== field) field.focus({ preventScroll: true })
  syncDockLayout()
}

function closeModePopover(restoreFeedback = true) {
  if (!modePopoverOpen) return
  modePopoverOpen = false
  if ($('modePopover')) $('modePopover').hidden = true
  refreshSafetyModeUi()
  if (restoreFeedback && !settingsOpen && !wfPopoverMode && lastRenderedState) {
    render(lastRenderedState)
  }
  syncDockLayout()
}

async function selectSafetyMode(nextMode) {
  if (nextMode !== 'always' && nextMode !== 'turbo' && nextMode !== 'guide') return
  safetyMode = nextMode
  saveSafetyMode(safetyMode)
  closeModePopover(true)
  refreshSafetyModeUi()
  if (native && cfg.desktop) {
    try {
      await call('configure', {
        ...cfg,
        desktop: true,
        mode: 'vision',
        modelSlot: caps.defaultVisionSlot || cfg.modelSlot,
        guide: safetyMode === 'guide',
        askPolicy: safetyMode === 'always' ? 'always' : 'turbo',
      })
    } catch (e) {
      report(e)
    }
  }
}

if ($('modePill')) {
  $('modePill').addEventListener('mousedown', (e) => e.preventDefault())
  $('modePill').onclick = () => {
    if (modePopoverOpen) closeModePopover(true)
    else openModePopover()
  }
}

if ($('modePopover')) {
  for (const opt of $('modePopover').querySelectorAll('.modeOption[data-mode-option]')) {
    opt.addEventListener('mousedown', (e) => e.preventDefault())
    opt.onclick = () => {
      void selectSafetyMode(opt.dataset.modeOption)
    }
  }
  $('modePopover').addEventListener('keydown', (e) => {
    const opts = [...$('modePopover').querySelectorAll('.modeOption[data-mode-option]')]
    const idx = opts.indexOf(document.activeElement)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      opts[(idx + 1 + opts.length) % opts.length]?.focus({ preventScroll: true })
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      opts[(idx - 1 + opts.length) % opts.length]?.focus({ preventScroll: true })
    }
  })
}

document.addEventListener('pointerdown', (e) => {
  if (
    modePopoverOpen &&
    !$('modePopover')?.contains(e.target) &&
    !$('modePill')?.contains(e.target)
  ) {
    closeModePopover(true)
  }
})

const providerSelect = $('provider')
const nvidiaProviderOption = providerSelect?.querySelector('option[value="nvidia"]') || null
const nvidiaNextOption =
  nvidiaProviderOption?.nextElementSibling || providerSelect?.querySelector('option[value="codex"]') || null

function isNvidiaConnectionActive(capsSnapshot = caps) {
  if (capsSnapshot?.provider === 'nvidia') return true
  if (/nvidia\.com/i.test(String(capsSnapshot?.endpoint || ''))) return true
  if (
    capsSnapshot?.connection?.source === 'locked' &&
    /^NVIDIA\b/i.test(String(readSavedConnectionMeta()?.label || ''))
  ) {
    return true
  }
  return false
}

function syncNvidiaProviderOption({ detectedProvider = '' } = {}) {
  if (!providerSelect || !nvidiaProviderOption) return
  const show =
    providerSelect.value === 'nvidia' ||
    detectedProvider === 'nvidia' ||
    isNvidiaConnectionActive(caps)
  nvidiaProviderOption.hidden = !show
  if (show) {
    if (nvidiaProviderOption.parentElement !== providerSelect) {
      if (nvidiaNextOption && nvidiaNextOption.parentElement === providerSelect) {
        providerSelect.insertBefore(nvidiaProviderOption, nvidiaNextOption)
      } else {
        providerSelect.append(nvidiaProviderOption)
      }
    }
  } else if (nvidiaProviderOption.parentElement === providerSelect) {
    nvidiaProviderOption.remove()
  }
}

function setModelEditorOpen(open) {
  modelEditorOpen = Boolean(open)
  if (modelEditorOpen) syncNvidiaProviderOption()
  $('modelEditor').hidden = !modelEditorOpen
  $('switchModelBtn').hidden = modelEditorOpen
  syncDockLayout()
}

function refreshModels() {
  syncNvidiaProviderOption()
  const locked = caps.connection?.source === 'locked'
  const ready = Boolean(caps.defaultVisionSlot) && !locked && !caps.connection?.unreadable
  const savedMeta = locked ? readSavedConnectionMeta() : null
  const label = locked
    ? `${savedMeta?.label || t('已保存的模型')} (${t('已锁定')})`
    : ready
      ? describeActiveModel(caps)
      : t('未连接')
  $('settingsModelName').textContent = label
  $('unlockConnection').hidden = !locked
  $('persistRow').hidden = !caps.connection?.canPersist
  if (!ready && !locked && settingsOpen) {
    setModelEditorOpen(true)
  } else if (!modelEditorOpen) {
    $('switchModelBtn').hidden = false
  }
  launch?.refresh(caps, voiceState)
}

function refreshVoice() {
  const pack = speechPack || caps.speechPack || 'zh-en'
  if ($('speechPack').value !== pack) $('speechPack').value = pack
  const loading = voiceState === 'loading'
  $('voiceStatusPill').textContent = t(
    caps.voice ? '已就绪' : loading ? '下载中…' : voiceState === 'failed' ? '下载失败' : '未安装',
  )
  $('voiceStatusPill').dataset.policy = caps.voice ? 'smart' : ''
  $('downloadVoice').hidden = Boolean(!native || (caps.voice && !loading) || !caps.canInstallVoice)
  $('downloadVoice').textContent = loading ? t('取消') : t('下载')
  const note = $('voiceNote')
  if (loading && voiceProgress && voiceProgress.total > 0) {
    const pct = Math.min(100, Math.round((voiceProgress.received / voiceProgress.total) * 100))
    note.textContent = `${t('正在下载语音包…')} ${pct}%`
    note.hidden = false
  } else if (voiceError) {
    note.textContent = t(voiceError)
    note.hidden = false
  } else {
    note.hidden = true
    note.textContent = ''
  }
  launch?.refresh(caps, voiceState)
  syncDockLayout()
}

function refreshTray() {
  const tray = caps.tray
  const row = $('openAtLoginRow')
  if (!native || !tray) {
    $('openAtLogin').disabled = true
    return
  }
  row.hidden = false
  $('openAtLogin').disabled = !tray.openAtLoginSupported
  $('openAtLogin').checked = Boolean(tray.openAtLoginSupported && tray.openAtLogin)
}

function currentShortcutsState() {
  const platform = caps.platform || 'darwin'
  const fallback = defaultShortcuts(platform)
  const raw = caps.shortcuts && typeof caps.shortcuts === 'object' ? caps.shortcuts : null
  const wayland = Boolean(caps.linuxSession?.wayland || caps.globalPtt?.reason === 'wayland-no-key-state')
  const globalPttSupported = caps.globalPtt ? caps.globalPtt.supported === true : !wayland
  return {
    platform,
    globalPttEnabled: globalPttSupported && raw?.globalPttEnabled !== false,
    values: { ...fallback, ...(raw?.values || {}) },
    defaults: { ...fallback, ...(raw?.defaults || {}) },
    registered: { ...(raw?.registered || {}) },
    conflicts: { ...(raw?.conflicts || {}) },
    globalPttSupported,
    saveError: raw?.saveError || '',
  }
}

function setRecordingSlot(slot) {
  const next = slot || null
  const wasActive = Boolean(recordingShortcutSlot)
  const nowActive = Boolean(next)
  recordingShortcutSlot = next
  if (native && wasActive !== nowActive) {
    void call('setShortcutRecording', nowActive).catch(() => {})
  }
}

function refreshShortcuts() {
  const st = currentShortcutsState()
  for (const btn of document.querySelectorAll('.shortcutBtn[data-shortcut-slot]')) {
    const slot = btn.dataset.shortcutSlot
    const recording = recordingShortcutSlot === slot
    btn.dataset.recording = recording ? 'yes' : 'no'
    btn.dataset.conflict = st.conflicts[slot] ? 'yes' : 'no'
    const accelerator = st.registered[slot] || st.values[slot]
    btn.dataset.accelerator = accelerator || ''
    btn.textContent = recording ? t('请按下组合键…') : formatAccelerator(accelerator, st.platform) || '—'
    btn.disabled = !native || (slot === 'globalPtt' && !st.globalPttSupported)
  }
  const customized =
    st.values.toggle !== st.defaults.toggle || st.values.globalPtt !== st.defaults.globalPtt
  $('resetShortcuts').hidden = !native || !customized

  const msg = shortcutErrorText || (st.saveError ? t(st.saveError) : '')
  for (const errId of ['shortcutError', 'wizShortcutError']) {
    const errEl = $(errId)
    if (!errEl) continue
    errEl.hidden = !msg
    errEl.textContent = msg
  }
}

function syncShortcutsPayload(payload) {
  if (!payload || typeof payload !== 'object') return
  const nextShortcuts = payload.status || payload.shortcuts
  if (nextShortcuts) caps.shortcuts = nextShortcuts
  if (payload.globalPtt) caps.globalPtt = payload.globalPtt
  if (typeof payload.hotkey === 'string') caps.hotkey = payload.hotkey
  if (payload.shortcutConflicts) caps.shortcutConflicts = payload.shortcutConflicts
  refreshShortcuts()
  launch?.refresh(caps, voiceState)
}

function refreshUpdate(next = updateState) {
  updateState = next
  const version = next?.currentVersion || caps.appVersion || ''
  $('appVersionText').textContent = version ? `Open Skydive v${version}` : 'Open Skydive'
  const note = $('updateNote')
  const badge = $('updateBadge')
  if (!native || !next) {
    $('checkUpdate').hidden = !native
    $('applyUpdate').hidden = true
    note.hidden = true
    badge.hidden = true
    return
  }
  $('checkUpdate').hidden = false
  const busy = next.phase === 'checking' || next.phase === 'downloading'
  $('checkUpdate').disabled = busy
  $('checkUpdate').textContent = t(next.phase === 'checking' ? '正在检查…' : '检查更新')
  const actionable = next.phase === 'ready' || next.phase === 'available'
  $('applyUpdate').hidden = !actionable
  $('applyUpdate').textContent = next.canDownload
    ? pick('Update & restart', '更新并重启', 'Actualizar y reiniciar')
    : t(next.phase === 'ready' ? '重启并更新' : '查看新版本')
  badge.hidden = !actionable || cfg.desktop
  badge.textContent =
    next.phase === 'ready'
      ? pick('Update v', '更新 v', 'Actualizar v') + next.latestVersion
      : pick('New v', '新版本 v', 'Nueva v') + next.latestVersion
  note.dataset.error = next.phase === 'error' ? 'yes' : 'no'
  if (next.phase === 'downloading') {
    const pct = Number.isFinite(next.progress) ? ` (${next.progress}%)` : ''
    note.textContent =
      pick(
        `Downloading v${next.latestVersion}…`,
        `正在下载并校验 v${next.latestVersion}…`,
        `Descargando v${next.latestVersion}…`,
      ) + pct
    note.hidden = false
  } else if (next.phase === 'ready') {
    note.textContent = pick(
      `v${next.latestVersion} ready to install.`,
      `v${next.latestVersion} 已就绪，点击「重启并更新」完成安装。`,
      `v${next.latestVersion} lista para instalar.`,
    )
    note.hidden = false
  } else if (next.phase === 'available') {
    note.textContent = pick(
      `v${next.latestVersion} available.`,
      `发现新版本 v${next.latestVersion}。`,
      `v${next.latestVersion} disponible.`,
    )
    note.hidden = false
  } else if (next.phase === 'up-to-date') {
    note.textContent = t('当前已是最新版本')
    note.hidden = false
  } else if (next.phase === 'error') {
    note.textContent = t(next.error || '检查更新失败，请稍后重试')
    note.hidden = false
  } else {
    note.hidden = true
  }
  syncDockLayout()
}

function showSettings() {
  if (modePopoverOpen) closeModePopover(false)
  if (wfPopoverMode) closeWorkflowPopover()
  if (!['thinking', 'running', 'review', 'paused'].includes(phase)) $('feedback').hidden = true
  ensureExpandedSpotlight()
  settingsReturnFocus = document.activeElement
  settingsOpen = true
  $('settings').hidden = false
  $('settingsLanguage').value = lang
  setModelEditorOpen(!caps.defaultVisionSlot && caps.connection?.source !== 'locked' && Boolean(native))
  refreshModels()
  refreshVoice()
  refreshShortcuts()
  refreshSafetyModeUi()
  refreshTray()
  refreshUpdate()
  $('closeSettings').focus({ preventScroll: true })
  syncDockLayout()
}

function closeSettings(restoreFocus = false) {
  if (!settingsOpen) return
  if (recordingShortcutSlot) setRecordingSlot(null)
  settingsOpen = false
  setModelEditorOpen(false)
  $('settings').hidden = true
  if (restoreFocus) {
    const target = settingsReturnFocus && document.contains(settingsReturnFocus) ? settingsReturnFocus : $('config')
    target?.focus?.({ preventScroll: true })
  }
  settingsReturnFocus = null
  syncDockLayout()
}

$('config').onclick = () => {
  if (settingsOpen) closeSettings(true)
  else showSettings()
}
$('closeSettings').onclick = () => closeSettings(true)
$('settingsLanguage').onchange = () => {
  const next = $('settingsLanguage').value
  if (next && next !== $('language').value) {
    $('language').value = next
    $('language').onchange()
  }
}

// --- Submission & Microphone ---

async function submit(raw) {
  if (modePopoverOpen) closeModePopover(false)
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!value) return
  if (isSlashWorkflowInput(value)) {
    const matches = matchingSlashWorkflows()
    const picked = matches[wfSlashIndex] || matches[0]
    if (picked) {
      await runWorkflowById(picked.id)
      return
    }
    const queryName = value.slice(1).trim()
    if (queryName) {
      report(
        pick(
          `No workflow matching “${queryName}”.`,
          `未找到名为「${queryName}」的工作流`,
          `No hay ningún flujo llamado «${queryName}».`,
        ),
      )
      return
    }
    return
  }
  closeWorkflowPopover()
  field.value = ''
  if (cfg.desktop && document.activeElement === field) field.blur()
  refresh()
  try {
    await call('submit', value)
  } catch (e) {
    report(e)
  }
}

async function listen() {
  if (settingsOpen || !$('launch').hidden || $('mic').disabled || globalPttState !== 'idle') return
  if (!native) return report('当前仅桌面应用支持本地语音输入。')
  ensureExpandedSpotlight()
  if (micOn) return call('mic', { action: 'mute' })
  if (!caps.voice) {
    showSettings()
    $('speechPack').focus({ preventScroll: true })
    return
  }
  $('mic').disabled = true
  try {
    voiceReady = false
    const rate = await call('mic', true)
    if (settingsOpen) return call('mic', false)
    if (
      rate &&
      (await openMic(rate, {
        readinessTimeoutMs: 4000,
        autoReconnect: { maxAttempts: 3, retryDelayMs: 300, fallbackToDefault: true },
        onReady: (h) => void call('micState', { event: 'opened', ...h, trackCount: 1 }).catch(() => {}),
        onMuted: (h) => void call('micState', { event: 'muted', ...h }).catch(() => {}),
        onUnmuted: (h) => void call('micState', { event: 'unmuted', ...h }).catch(() => {}),
        onReconnecting: (h) => void call('micState', { event: 'reconnecting', ...h }).catch(() => {}),
        onReconnected: (h) => void call('micState', { event: 'reconnected', ...h, trackCount: 1 }).catch(() => {}),
      }))
    ) {
      if (settingsOpen) {
        endMic()
        return call('mic', false)
      }
      micOn = true
      refresh()
    }
  } catch (e) {
    await call('mic', false).catch(() => {})
    const message = e.name === 'NotAllowedError' ? '请允许使用麦克风并重试' : e.message
    report(message)
  } finally {
    $('mic').disabled = false
    refresh()
  }
}

function event(op, data) {
  switch (op) {
    case 'state':
      render(data)
      break
    case 'configured':
      configure(data)
      break
    case 'error':
      report(data)
      if (!$('launch').hidden) {
        $('launchError').textContent = t(data)
        $('launchError').hidden = false
      }
      break
    case 'request':
      native.reply(data.id, null)
      break
    case 'cancel':
      clearVoiceHints()
      acting?.abort()
      break
    case 'endMic':
      activeGlobalPttId = null
      launch?.stopCheck()
      endListening({ keepRetryHint: pttState === 'committing' || globalPttState === 'committing' })
      break
    case 'globalPttStart': {
      const pttId = data?.pttId
      const sampleRate = data?.sampleRate
      if (!native || !pttId || !sampleRate) break
      if (settingsOpen || !$('launch').hidden) {
        void call('globalPttEvent', { action: 'cancel', pttId, reason: 'screen-unavailable' }).catch(() => {})
        break
      }
      ensureExpandedSpotlight()
      if (pttController.isActive()) void pttController.cancel('global-ptt')
      activeGlobalPttId = pttId
      voiceReady = false
      retryHint = ''
      openMic(sampleRate, {
        onEnded() {
          if (activeGlobalPttId === pttId) {
            void call('globalPttEvent', { action: 'mic-lost', pttId, reason: 'mic-lost' }).catch(() => {})
          }
        },
      })
        .then((opened) => {
          if (activeGlobalPttId !== pttId) return
          if (!opened) {
            void call('globalPttEvent', { action: 'mic-error', pttId, reason: 'mic-open-failed' }).catch(() => {})
            return
          }
          micOn = true
          refresh()
        })
        .catch((e) => {
          if (activeGlobalPttId !== pttId) return
          activeGlobalPttId = null
          endMic()
          const reason = e?.name === 'NotAllowedError' ? 'mic-permission-denied' : 'mic-error'
          void call('globalPttEvent', { action: 'mic-error', pttId, reason }).catch(() => {})
          report(e?.name === 'NotAllowedError' ? '请允许使用麦克风并重试' : e?.message || '麦克风打开失败')
        })
      break
    }
    case 'globalPttState': {
      globalPttState = data?.state || 'idle'
      if (globalPttState !== 'idle') ensureExpandedSpotlight()
      if (globalPttState === 'committing') {
        activeGlobalPttId = null
        endMic()
      } else if (globalPttState === 'idle') {
        activeGlobalPttId = null
        endListening({ keepRetryHint: data?.reason === 'committed' })
      }
      refresh()
      break
    }
    case 'globalPttBlocked': {
      const blockedMessages = {
        'voice-pack-missing': '未安装离线语音包，请先在设置中下载离线语音包（文字输入不受影响）',
        'wayland-no-key-state': 'Wayland 会话不支持全局松键检测，请点击悬浮栏麦克风说话',
        'screen-locked': '屏幕已锁定，已取消全局语音输入',
        'key-state-error': '系统键态读取异常，已安全停止全局收音',
        'capture-blocked': '应用已暂停，请先唤出窗口后再使用语音',
      }
      const message = blockedMessages[data?.reason]
      if (message) report(message)
      break
    }
    case 'shortcutsUpdated':
      syncShortcutsPayload(data)
      break
    case 'powerSuspend':
      launch?.stopCheck()
      if (pttController.isActive()) void pttController.cancel('power-suspend')
      globalPttState = 'idle'
      activeGlobalPttId = null
      endListening()
      break
    case 'trayStatus':
      caps.tray = data
      refreshTray()
      launch?.refresh(caps, voiceState)
      break
    case 'voiceProgress':
      if (voiceState === 'loading') {
        voiceProgress = data
        refreshVoice()
      }
      break
    case 'codexProgress':
      launch?.codexProgress(data)
      onSettingsCodexProgress?.(data)
      break
    case 'voiceReady':
      voiceReady = true
      refresh()
      break
    case 'transcript':
      if (data.final) clearVoiceHints()
      if (micOn || data.ptt) {
        if (data.final) {
          partialTranscript = ''
          retryHint = data.hint && data.text ? t(data.text) : ''
        } else {
          partialTranscript = data.text || ''
        }
        refresh()
      }
      break
    case 'voiceStage': {
      const stage = {
        preparing: '正在定位…',
        located: '已找到目标',
        planning: '正在规划…',
        following: '等待后半句',
        revising: '已更新指令',
        checking: '核对结果',
      }[data]
      $('voiceStage').hidden = !acceptsVoiceHints() || !!field.value || !stage
      $('voiceStage').textContent = t(stage) || ''
      break
    }
    case 'voiceReadiness':
      voiceReady = Boolean(data?.ready)
      refresh()
      break
    case 'updateStatus':
      refreshUpdate(data)
      break
    case 'displays':
      caps.displays = Array.isArray(data) ? data : []
      launch?.refresh(caps, voiceState)
      break
    case 'workspaceRegionChanged':
      region = data?.region || null
      selectedDisplayId = data?.displayId ?? selectedDisplayId
      caps.workspaceRegion = region
      break
    case 'workflowsChanged':
      workflows = Array.isArray(data) ? data : []
      if (wfPopoverMode === 'slash') renderSlashWorkflowList()
      break
    case 'workflowParamsNeeded':
      openWorkflowParamPrompt(data)
      break
    case 'yieldState':
      yieldActive = isMeaningfulYield(data)
      yieldNotice?.update(yieldActive ? data : null, { lang })
      if (shellMode !== 'capsule') render(lastRenderedState)
      syncDockLayout()
      break
    case 'followUpManual': {
      const banner = $('followUpBanner')
      banner.textContent =
        t('请确认刚才的语音改口或继续指令：可点击下方「修改任务」「继续执行」或「停止」。') +
        (data?.runningTaskTitle ? ` (${data.runningTaskTitle})` : '')
      banner.hidden = false
      $('feedback').hidden = false
      syncDockLayout()
      break
    }
    case 'capsuleState':
      if (data?.popoverDirection) {
        popoverDirection = data.popoverDirection
        document.body.dataset.popoverDirection = popoverDirection
      }
      if (data?.mode === 'capsule' || data?.mode === 'panel') {
        setShellMode(data.mode, { fromHost: true })
      }
      break
    case 'windowFocus':
      document.body.dataset.winFocused = data === false ? 'no' : 'yes'
      if (data === false && modePopoverOpen) closeModePopover(true)
      break
    case 'openLaunch': {
      closeModePopover(false)
      closeSettings(false)
      closeWorkflowPopover()
      clearBarFlash()
      $('feedback').hidden = true
      const targetStep = resolveFallbackLaunchStep(data?.step)
      launch?.show(true, targetStep)
      if (data?.error && $('launchError')) {
        $('launchError').textContent = t(data.error)
        $('launchError').hidden = false
      }
      break
    }
    case 'openSettings':
      if (!$('launch').hidden) {
        const ready =
          Boolean(caps.defaultVisionSlot) &&
          caps.connection?.source !== 'locked' &&
          !caps.connection?.unreadable
        launch?.step(ready ? 'shortcuts' : 'desktop')
      } else {
        showSettings()
      }
      break
  }
}

function resetProbe() {
  probeVersion++
  $('testResult').hidden = true
  $('testResult').textContent = ''
}

// --- Initialize UI ---

localize()
icons()

if ($('yieldNotice')) {
  yieldNotice = mountYieldNotice($('yieldNotice'), {
    lang,
    onCancel: (st) => (native ? call('yieldCancel', { yieldId: st?.yieldId }).catch(report) : null),
    onResume: () => call('resume').catch(report),
    onStop: () => call('stop').catch(report),
  })
}
if ($('progressHost')) {
  progressBubble = mountProgressBubble($('progressHost'), {
    locale: lang,
    onStop: () => $('stop').click(),
    onPause: () => call('pause').catch(report),
    onResume: () => call('resume').catch(report),
    onCopy: async (text) => {
      await navigator.clipboard?.writeText?.(text)
    },
    onDismiss: () => {
      $('feedback').hidden = true
    },
  })
}

globalThis.__setSpotlightMode = (mode) => setShellMode(mode)

if (native) {
  document.body.classList.add('native', 'starting')
  document.querySelector('.traffic').hidden = false
  native.listen(event)
  caps = await call('boot', lang)
  workflows = await call('workflowList').catch(() => [])
  if (caps.speechPack) speechPack = caps.speechPack
  if (caps.speechLanguage) speechLanguage = caps.speechLanguage
  const savedSpeechPack = localStorage.getItem('speechPack')
  const bootSpeechPack = caps.speechPack || 'zh-en'
  if (['zh-en', 'multilingual', 'qwen3'].includes(savedSpeechPack)) speechPack = savedSpeechPack
  if (speechPack !== bootSpeechPack) {
    const synced = await call('setSpeechPrefs', { speechPack, speechLanguage })
    if (typeof synced?.voice === 'boolean') caps.voice = synced.voice
    if (synced?.speechPack) speechPack = caps.speechPack = synced.speechPack
    if (Array.isArray(synced?.speechPacks)) caps.speechPacks = synced.speechPacks
  }
  updateState = caps.updater || null
  if (caps.capsule?.popoverDirection) {
    popoverDirection = caps.capsule.popoverDirection
    document.body.dataset.popoverDirection = popoverDirection
  }
  setShellMode('panel', { fromHost: true })
  refreshShortcuts()
  refreshSafetyModeUi()
  refreshUpdate(updateState)
  new ResizeObserver(() => {
    syncDockLayout()
  }).observe($('dock'))
} else {
  $('mic').hidden = true
  workflows = readLocalWorkflows()
  refreshShortcuts()
  refreshSafetyModeUi()
  refreshUpdate(null)
}

if (native) {
  launch = createLaunch({
    call,
    getCfg: () => cfg,
    connected(next) {
      caps = next
      refreshModels()
    },
  })
  globalThis.__openDockForTest = () => {
    launch?.show(false)
  }
  syncSavedConnectionMeta(caps)
  refreshModels()
  if (caps.macOnboarding && !caps.settings.desktop) {
    await launch.startMac(true)
  } else {
    const ready =
      Boolean(caps.defaultVisionSlot) &&
      caps.connection?.source !== 'locked' &&
      !caps.connection?.unreadable
    const waylandBlocked = Boolean(
      caps.linuxSession?.wayland &&
        ((!caps.linuxSession?.canRequestStop && !caps.linuxSession?.emergencyStop) ||
          caps.linuxSession?.portalDisabled),
    )
    let enteredDesktop = false
    if (!caps.settings.desktop && ready && isOnboardingDone() && !waylandBlocked) {
      enteredDesktop = await launch.autoStartDesktop()
    }
    if (!enteredDesktop) {
      const startPage = waylandBlocked
        ? 'welcome'
        : ready && isOnboardingDone()
          ? 'shortcuts'
          : caps.defaultVisionSlot || caps.connection?.source === 'locked' || caps.connection?.hasSaved
            ? 'desktop'
            : 'welcome'
      launch.show(!caps.settings.desktop, startPage)
    }
  }
  if (caps.settings.desktop) configure(caps.settings)
}

refreshModels()
refreshVoice()
refreshTray()

// --- Settings Model Editor Wiring ---

$('switchModelBtn').onclick = () => {
  setModelEditorOpen(true)
  $('provider').focus({ preventScroll: true })
}
$('cancelModelEdit').onclick = () => {
  setModelEditorOpen(false)
}

if (native) {
  const localProvider = (p) => p === 'ollama' || p === 'lmstudio'
  const genericCliProvider = (p) => Boolean(CLI_PROVIDER_SPECS[p])
  let verifiedLocalVersion = null
  let confirmedSettingsKeyProvider = null
  let connectionLocked = false
  let codexStatusVersion = 0
  let codexLoggingIn = false
  let codexPreparing = false
  let codexPrepareFailed = false
  let settingsCodexReady = false
  let settingsCodexConfirmed = false
  let settingsCodexModels = []
  let settingsRegionIndex = 0
  let settingsSelectedPreset = ''
  let settingsGenericCliReady = false
  let settingsGenericCliLoggingIn = false
  let settingsGenericCliVersion = 0

  const settingsProviderNames = {
    openai: 'OpenAI',
    deepseek: 'DeepSeek',
    gemini: 'Gemini',
    anthropic: 'Anthropic',
    kimi: 'Moonshot',
    glm: 'Z.ai',
    doubao: 'ByteDance',
    openrouter: 'OpenRouter',
    nvidia: 'NVIDIA NIM',
    proxy: t('第三方 API 代理'),
  }
  const hasValidCustomBaseUrl = () => isValidCustomBaseUrl($('baseUrl').value)

  function settingsKeyNeedsConfirm() {
    const p = $('provider').value
    if (p === 'codex') return !settingsCodexReady || !settingsCodexConfirmed || codexPreparing || codexLoggingIn
    if (genericCliProvider(p)) return !settingsGenericCliReady || settingsGenericCliLoggingIn
    if (localProvider(p)) {
      return !!$('apiKey').value.trim() && (!hasValidCustomBaseUrl() || confirmedSettingsKeyProvider !== p)
    }
    const det = inspectApiKey($('apiKey').value)
    if (p === 'proxy' && confirmedSettingsKeyProvider === 'proxy' && !hasValidCustomBaseUrl()) return true
    return requiresProviderConfirmation(det, p, confirmedSettingsKeyProvider)
  }

  function syncSettingsKeyLock() {
    const blocked = connectionLocked || settingsKeyNeedsConfirm()
    $('testConnection').disabled = blocked
    $('saveConnection').disabled = blocked || (localProvider($('provider').value) && verifiedLocalVersion !== probeVersion)
  }

  function renderSettingsKeyDetect() {
    const box = $('providerKeyDetect')
    const p = $('provider').value
    if (localProvider(p)) {
      box.replaceChildren()
      box.hidden = !$('apiKey').value.trim()
      const needsConfirm = settingsKeyNeedsConfirm()
      box.dataset.state = needsConfirm ? 'warn' : 'ok'
      if (!box.hidden && hasValidCustomBaseUrl()) {
        const endpoint = new URL($('baseUrl').value.trim()).origin
        if (needsConfirm) {
          const button = document.createElement('button')
          button.type = 'button'
          button.textContent = pick(
            `Send this key to ${endpoint}`,
            `确认将密钥发往 ${endpoint}`,
            `Enviar esta clave a ${endpoint}`,
          )
          button.onclick = () => {
            confirmedSettingsKeyProvider = p
            renderSettingsKeyDetect()
          }
          box.append(button)
        } else {
          box.textContent = pick(
            `Destination confirmed: ${endpoint}`,
            `已确认密钥接收地址：${endpoint}`,
            `Destino confirmado: ${endpoint}`,
          )
        }
      }
      syncSettingsKeyLock()
      return
    }
    const det = inspectApiKey($('apiKey').value)
    syncNvidiaProviderOption({ detectedProvider: det.provider || '' })
    if (p === 'proxy' && confirmedSettingsKeyProvider === 'proxy' && !hasValidCustomBaseUrl()) {
      confirmedSettingsKeyProvider = null
    }
    const needsConfirm = requiresProviderConfirmation(det, p, confirmedSettingsKeyProvider)
    box.replaceChildren()
    const switchWithKey = (nextProvider) => {
      const currentKey = $('apiKey').value
      syncNvidiaProviderOption({ detectedProvider: nextProvider })
      $('provider').value = nextProvider
      $('provider').onchange()
      $('apiKey').value = currentKey
      confirmedSettingsKeyProvider = nextProvider
      renderSettingsKeyDetect()
    }
    if (det.kind === 'ambiguous' && needsConfirm) {
      box.hidden = false
      box.dataset.state = 'warn'
      const text = document.createElement('p')
      text.textContent = en
        ? 'Confirm destination before testing or saving:'
        : '此 sk- 前缀可能属于多个服务商，请先确认目标服务商：'
      const actions = document.createElement('div')
      actions.className = 'keyDetectActions'
      const candidates = det.candidates.includes(p) ? det.candidates : [p, ...det.candidates]
      for (const candidate of candidates) {
        const btn = document.createElement('button')
        btn.type = 'button'
        if (candidate === 'proxy') {
          btn.textContent = t('第三方 API 代理')
          btn.onclick = () => {
            if (p === 'proxy') {
              if (!hasValidCustomBaseUrl()) return $('baseUrl').focus()
              confirmedSettingsKeyProvider = 'proxy'
              renderSettingsKeyDetect()
            } else {
              $('provider').value = 'proxy'
              $('provider').onchange()
              $('baseUrl').focus()
            }
          }
        } else {
          const host = providerHost(candidate).replace(/^https?:\/\//, '')
          btn.textContent = `${settingsProviderNames[candidate] || candidate} (${host})`
          btn.onclick = () => {
            if (p === candidate) {
              confirmedSettingsKeyProvider = candidate
              renderSettingsKeyDetect()
            } else {
              switchWithKey(candidate)
            }
          }
        }
        actions.append(btn)
      }
      box.append(text, actions)
    } else if (det.kind === 'suggested' && needsConfirm) {
      box.hidden = false
      box.dataset.state = 'warn'
      const suggestedLabel = settingsProviderNames[det.provider] || det.provider
      const suggestedHost = det.endpoint.replace(/^https?:\/\//, '')
      const curLabel = settingsProviderNames[p] || p
      const text = document.createElement('p')
      text.textContent = en
        ? `Recognized as ${suggestedLabel} (${suggestedHost}). Confirm destination:`
        : `本地识别为 ${suggestedLabel} 密钥（${suggestedHost}），请确认目标：`
      const actions = document.createElement('div')
      actions.className = 'keyDetectActions'
      const useSuggested = document.createElement('button')
      useSuggested.type = 'button'
      useSuggested.textContent = en ? `Switch to ${suggestedLabel}` : `切换至 ${suggestedLabel}`
      useSuggested.onclick = () => switchWithKey(det.provider)
      const keepCurrent = document.createElement('button')
      keepCurrent.type = 'button'
      keepCurrent.textContent = en ? `Keep ${curLabel}` : `仍使用 ${curLabel}`
      keepCurrent.onclick = () => {
        if (p === 'proxy' && !hasValidCustomBaseUrl()) return $('baseUrl').focus()
        confirmedSettingsKeyProvider = p
        renderSettingsKeyDetect()
      }
      actions.append(useSuggested, keepCurrent)
      box.append(text, actions)
    } else {
      box.hidden = true
    }
    syncSettingsKeyLock()
  }

  function updateProtocol() {
    const p = $('provider').value
    const custom = p === 'proxy'
    const proto = $('apiProtocol').value
    if (custom) {
      $('baseUrl').placeholder = PROXY_PROTOCOL_ENDPOINTS[proto] || PROXY_PROTOCOL_ENDPOINTS.chat
      if ($('baseUrl').value.trim()) {
        $('baseUrl').value = rewriteProxyEndpointSuffix($('baseUrl').value, proto)
      }
      const keyless = (proto === 'chat' || proto === 'anthropic') && isLoopbackUrl($('baseUrl').value)
      $('apiKey').required = !keyless
      $('apiKey').placeholder = keyless ? pick('Optional', '可选', 'Opcional') : t('输入新密钥')
    }
  }
  $('apiProtocol').onchange = updateProtocol
  $('createProviderKey').onclick = () => call('openApiKeys', $('provider').value).catch(report)

  onSettingsCodexProgress = (progress) => {
    if (!codexPreparing || $('provider').value !== 'codex') return
    const el = $('codexProgress')
    el.dataset.error = 'no'
    el.textContent = formatCodexProgress(progress)
    el.hidden = !el.textContent
  }

  async function refreshCodexStatus({ preserveConfirmed = false } = {}) {
    if ($('provider').value !== 'codex') return
    const version = ++codexStatusVersion
    const statusText = $('codexStatusText')
    settingsCodexReady = false
    if (!preserveConfirmed) settingsCodexConfirmed = false
    statusText.dataset.error = 'no'
    statusText.textContent = t('正在检查本机 Codex CLI…')
    $('codexLogin').hidden = true
    $('codexPrepBox').hidden = true
    $('codexReuseBox').hidden = true
    $('codexRefresh').disabled = true
    syncSettingsKeyLock()
    try {
      const info = await call('codexStatus')
      if (version !== codexStatusVersion || $('provider').value !== 'codex') return
      const asset = info?.asset || null
      $('codexAssetMeta').textContent = formatCodexAssetMeta(asset)
      $('codexPrepare').textContent = codexPrepareFailed ? t('重试下载') : t('准备官方登录组件')
      $('codexPrepare').disabled = codexPreparing || !asset
      $('codexImport').disabled = codexPreparing || !asset
      $('codexCancelPrepare').hidden = !codexPreparing
      if (!info?.installed || info.code === 'codexMissing') {
        statusText.textContent = probeMessage('codexMissing', 'codex')
        $('codexPrepBox').hidden = false
      } else if (info?.isolated && info.code === 'codexUnauthenticated') {
        statusText.textContent = `Codex CLI ${info.cliVersion} · ${probeMessage('codexUnauthenticated', 'codex')}`
        $('codexLogin').hidden = false
        $('codexLogin').textContent = t('登录 ChatGPT 账号')
      } else if (!info?.isolated || !info.loggedIn) {
        statusText.dataset.error = 'yes'
        statusText.textContent = codexConnectionError(info)
        $('codexPrepBox').hidden = info.check !== 'app-server' || info.binarySource === 'env'
      } else {
        settingsCodexReady = true
        const plan = info.planType ? ` (${info.planType})` : ''
        settingsCodexModels = info.models.filter((m) => m.supportsImage)
        $('codexModels').replaceChildren(...settingsCodexModels.map((m) => new Option(m.displayName || m.id, m.id)))
        if (!$('modelId').value && info.defaultModel) $('modelId').placeholder = info.defaultModel
        if (!settingsCodexConfirmed) {
          statusText.textContent = `Codex CLI ${info.cliVersion}${plan}`
          $('codexReuseText').textContent = t('检测到本机已有 ChatGPT 登录状态，是否沿用？')
          $('codexReuseBox').hidden = false
        } else {
          statusText.textContent = `✓ Codex CLI ${info.cliVersion}${plan}`
        }
      }
    } catch {
      if (version !== codexStatusVersion || $('provider').value !== 'codex') return
      statusText.dataset.error = 'yes'
      statusText.textContent = probeMessage('network', 'codex')
    } finally {
      if (version === codexStatusVersion) {
        $('codexRefresh').disabled = false
        syncSettingsKeyLock()
      }
    }
  }
  $('codexRefresh').onclick = () => void refreshCodexStatus()

  async function runSettingsCodexPrepare(source) {
    if (codexPreparing || codexLoggingIn) return
    const isImport = source === 'offline'
    codexPreparing = true
    codexPrepareFailed = false
    const progressEl = $('codexProgress')
    progressEl.dataset.error = 'no'
    progressEl.textContent = isImport ? t('正在验证 SHA-256 校验值…') : t('正在准备官方登录组件…')
    progressEl.hidden = false
    $('codexPrepare').disabled = true
    $('codexImport').disabled = true
    $('codexCancelPrepare').hidden = false
    $('codexRefresh').disabled = true
    syncSettingsKeyLock()
    try {
      const res = await (isImport ? call('codexImportArchive') : call('codexPrepare', source))
      if ($('provider').value !== 'codex') return
      if (res?.ok) {
        progressEl.textContent = t('官方登录组件已就绪。')
        codexPreparing = false
        await refreshCodexStatus()
      } else {
        codexPrepareFailed = res?.code !== 'cancelled'
        progressEl.dataset.error = res?.code === 'cancelled' ? 'no' : 'yes'
        progressEl.textContent = codexPrepareErrorMessage(res?.code)
      }
    } catch (e) {
      if ($('provider').value === 'codex') {
        codexPrepareFailed = true
        progressEl.dataset.error = 'yes'
        progressEl.textContent = connectionMessage(e.message)
      }
    } finally {
      codexPreparing = false
      $('codexPrepare').disabled = false
      $('codexImport').disabled = false
      $('codexCancelPrepare').hidden = true
      $('codexRefresh').disabled = false
      syncSettingsKeyLock()
    }
  }
  $('codexPrepare').onclick = () => void runSettingsCodexPrepare('direct')
  $('codexImport').onclick = () => void runSettingsCodexPrepare('offline')
  $('codexCancelPrepare').onclick = () => call('codexCancelPrepare').catch(() => {})
  $('codexReuseConfirm').onclick = () => {
    settingsCodexConfirmed = true
    $('codexReuseBox').hidden = true
    $('codexStatusText').textContent = t('已确认沿用本机 ChatGPT 登录状态。')
    syncSettingsKeyLock()
  }

  async function runSettingsCodexLogin() {
    if (codexLoggingIn) return call('codexCancelLogin').catch(() => {})
    if (codexPreparing || !confirmCodexLogin()) return
    const version = codexStatusVersion
    codexLoggingIn = true
    settingsCodexConfirmed = false
    const statusText = $('codexStatusText')
    statusText.dataset.error = 'no'
    statusText.textContent = t('正在等待浏览器完成 Codex 登录…')
    $('codexReuseBox').hidden = true
    $('codexLogin').hidden = false
    $('codexLogin').textContent = t('取消登录')
    $('codexRefresh').disabled = true
    syncSettingsKeyLock()
    try {
      const outcome = await call('codexLogin')
      if (version !== codexStatusVersion || $('provider').value !== 'codex') return
      if (outcome?.ok) {
        settingsCodexConfirmed = true
        await refreshCodexStatus({ preserveConfirmed: true })
      } else {
        statusText.dataset.error = outcome?.code === 'cancelled' ? 'no' : 'yes'
        statusText.textContent =
          outcome?.code === 'cancelled' ? t('已取消 Codex 登录。') : codexConnectionError(outcome)
        $('codexLogin').textContent = t('登录 ChatGPT 账号')
      }
    } catch (e) {
      if (version === codexStatusVersion && $('provider').value === 'codex') {
        statusText.dataset.error = 'yes'
        statusText.textContent = connectionMessage(e.message)
      }
    } finally {
      codexLoggingIn = false
      $('codexRefresh').disabled = false
      syncSettingsKeyLock()
    }
  }
  $('codexLogin').onclick = () => void runSettingsCodexLogin()
  $('codexRelogin').onclick = () => void runSettingsCodexLogin()

  $('discoverLocal').onclick = async () => {
    const p = $('provider').value
    const status = $('localDiscoverStatus')
    const select = $('localModelList')
    $('discoverLocal').disabled = true
    status.textContent = t('正在检测本机 Ollama 与 LM Studio…')
    select.hidden = true
    select.replaceChildren()
    try {
      const result = await call('discoverLocalModels')
      const preferred = result.services?.find((s) => s.provider === p)
      const models = preferred?.models?.length
        ? preferred.models.map((m) => ({ ...m, provider: preferred.provider, baseUrl: preferred.baseUrl }))
        : (result.services ?? []).flatMap((s) =>
            (s.models ?? []).map((m) => ({ ...m, provider: s.provider, baseUrl: s.baseUrl })),
          )
      if (!models.length) {
        status.textContent = t('未检测到运行中的本机服务')
        return
      }
      status.textContent = en ? `Found ${models.length} local model(s).` : `检测到 ${models.length} 个本机模型。`
      select.append(new Option(t('已发现的本机模型'), ''))
      for (const m of models) {
        const prefix = m.provider === 'ollama' ? 'Ollama' : 'LM Studio'
        const opt = new Option(`${prefix} · ${m.id}`, m.id)
        opt.dataset.provider = m.provider
        opt.dataset.baseUrl = m.baseUrl
        select.append(opt)
      }
      select.hidden = false
    } catch (e) {
      status.textContent = connectionMessage(e.message)
    } finally {
      $('discoverLocal').disabled = false
    }
  }

  async function refreshSettingsGenericCli() {
    const p = $('provider').value
    if (!genericCliProvider(p)) return
    const version = ++settingsGenericCliVersion
    settingsGenericCliReady = false
    const statusText = $('genericCliStatusText')
    const loginBtn = $('genericCliLogin')
    statusText.dataset.error = 'no'
    statusText.textContent = t('正在检查本机 CLI 状态…')
    loginBtn.hidden = true
    $('genericCliRefresh').disabled = true
    syncSettingsKeyLock()
    try {
      const info = await call('cliStatus', p)
      if (version !== settingsGenericCliVersion || $('provider').value !== p) return
      const spec = CLI_PROVIDER_SPECS[p]
      if (!info?.installed || info.code === 'cliMissing') {
        statusText.dataset.error = 'yes'
        statusText.textContent = probeMessage('cliMissing', p)
      } else if (!info.loggedIn) {
        const ver = info.cliVersion ? ` ${info.cliVersion}` : ''
        statusText.textContent =
          `${spec.label}${ver} · ` +
          probeMessage(p === 'opencode-cli' ? 'cliTerminalLogin' : 'cliUnauthenticated', p)
        loginBtn.hidden = p === 'opencode-cli'
        loginBtn.textContent = t('登录账号')
      } else {
        settingsGenericCliReady = true
        const ver = info.cliVersion ? ` ${info.cliVersion}` : ''
        const acct = info.accountLabel ? ` · ${info.accountLabel}` : ''
        statusText.textContent = `✓ ${spec.label}${ver}${acct}`
      }
    } catch {
      if (version !== settingsGenericCliVersion || $('provider').value !== p) return
      statusText.dataset.error = 'yes'
      statusText.textContent = probeMessage('network', p)
    } finally {
      if (version === settingsGenericCliVersion) {
        $('genericCliRefresh').disabled = false
        syncSettingsKeyLock()
      }
    }
  }
  $('genericCliRefresh').onclick = () => void refreshSettingsGenericCli()
  $('genericCliLogin').onclick = async () => {
    const p = $('provider').value
    if (!genericCliProvider(p)) return
    if (settingsGenericCliLoggingIn) return call('cliCancelLogin').catch(() => {})
    const version = settingsGenericCliVersion
    settingsGenericCliLoggingIn = true
    $('genericCliLogin').textContent = t('取消登录')
    $('genericCliRefresh').disabled = true
    syncSettingsKeyLock()
    try {
      const outcome = await call('cliLogin', p)
      if (version !== settingsGenericCliVersion || $('provider').value !== p) return
      if (outcome?.ok) await refreshSettingsGenericCli()
      else {
        $('genericCliStatusText').textContent =
          outcome?.code === 'cancelled' ? t('已取消操作。') : probeMessage(outcome?.code || 'cliUnauthenticated', p)
      }
    } catch (e) {
      if (version === settingsGenericCliVersion && $('provider').value === p) {
        $('genericCliStatusText').textContent = connectionMessage(e.message)
      }
    } finally {
      settingsGenericCliLoggingIn = false
      $('genericCliLogin').textContent = t('登录账号')
      $('genericCliRefresh').disabled = false
      syncSettingsKeyLock()
    }
  }

  function renderSettingsPresetPills(p) {
    const box = $('settingsPresetPills')
    const apiSpec = API_PROVIDER_SPECS[p]
    const cliSpec = CLI_PROVIDER_SPECS[p]
    const presets = apiSpec?.presets || cliSpec?.presets || null
    const allowCustom = apiSpec ? apiSpec.allowCustomModel : Boolean(cliSpec)
    if (!presets || p === 'codex') {
      box.hidden = true
      box.replaceChildren()
      return
    }
    box.hidden = false
    const items = allowCustom ? [...presets, '__custom__'] : presets
    if (!settingsSelectedPreset || (settingsSelectedPreset !== '__custom__' && !presets.includes(settingsSelectedPreset))) {
      settingsSelectedPreset = presets[0]
    }
    const isCustom = allowCustom && settingsSelectedPreset === '__custom__'
    $('modelId').readOnly = !isCustom
    if (!isCustom) $('modelId').value = settingsSelectedPreset
    box.replaceChildren(
      ...items.map((id) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.textContent = id === '__custom__' ? t('自定义') : id
        btn.setAttribute('aria-pressed', String(settingsSelectedPreset === id))
        btn.onclick = () => {
          settingsSelectedPreset = id
          if (id === '__custom__') {
            $('modelId').readOnly = false
            $('modelId').focus()
          } else {
            $('modelId').readOnly = true
            $('modelId').value = id
          }
          resetProbe()
          $('connectionError').hidden = true
          renderSettingsPresetPills(p)
        }
        return btn
      }),
    )
  }

  function renderSettingsRegions(p) {
    const bar = $('settingsRegionBar')
    const spec = API_PROVIDER_SPECS[p]
    if (!spec || spec.proxy || !spec.bases || spec.bases.length <= 1) {
      bar.hidden = true
      bar.replaceChildren()
      return
    }
    bar.hidden = false
    bar.replaceChildren(
      ...spec.bases.map((b, idx) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'protoPill'
        btn.textContent = b.label
        btn.setAttribute('aria-pressed', String(settingsRegionIndex === idx))
        btn.onclick = () => {
          settingsRegionIndex = idx
          $('baseUrl').value = b.displayUrl
          resetProbe()
          $('connectionError').hidden = true
          renderSettingsRegions(p)
        }
        return btn
      }),
    )
  }

  $('localModelList').onchange = () => {
    const opt = $('localModelList').selectedOptions?.[0]
    if (!opt || !opt.value) return
    const nextProvider = opt.dataset.provider
    const nextBaseUrl = opt.dataset.baseUrl
    const nextModel = opt.value
    if (nextProvider && nextProvider !== $('provider').value) {
      $('provider').value = nextProvider
      $('provider').onchange()
    }
    if (nextBaseUrl) $('baseUrl').value = nextBaseUrl
    settingsSelectedPreset = '__custom__'
    $('modelId').readOnly = false
    $('modelId').value = nextModel
    renderSettingsPresetPills($('provider').value)
    $('apiKey').value = ''
    confirmedSettingsKeyProvider = null
    resetProbe()
    renderSettingsKeyDetect()
    $('connectionError').hidden = true
  }

  $('provider').onchange = () => {
    codexStatusVersion++
    settingsGenericCliVersion++
    syncNvidiaProviderOption()
    const p = $('provider').value
    const codex = p === 'codex'
    const isGenericCli = genericCliProvider(p)
    const isAnyCli = codex || isGenericCli
    if (!codex && codexLoggingIn) call('codexCancelLogin').catch(() => {})
    if (!codex && codexPreparing) call('codexCancelPrepare').catch(() => {})
    if (!isGenericCli && settingsGenericCliLoggingIn) call('cliCancelLogin').catch(() => {})
    settingsCodexReady = false
    settingsCodexConfirmed = false
    settingsGenericCliReady = false
    settingsRegionIndex = 0
    settingsSelectedPreset = ''
    resetProbe()
    $('connectionError').hidden = true
    confirmedSettingsKeyProvider = null
    const localChat = localProvider(p)
    const custom = p === 'proxy'
    const apiSpec = API_PROVIDER_SPECS[p]
    const cliSpec = CLI_PROVIDER_SPECS[p]
    const showBase = !isAnyCli
    $('baseLabel').hidden = $('baseUrl').hidden = $('baseUrl').disabled = !showBase
    $('baseUrl').readOnly = Boolean(apiSpec && !apiSpec.editableBase)
    $('baseUrl').required = Boolean(custom || localChat)
    $('baseUrl').value = custom ? '' : apiSpec?.bases?.[0]?.displayUrl || ''
    renderSettingsRegions(p)
    $('localDiscoverBox').hidden = !localChat
    $('localDiscoverStatus').textContent = ''
    $('localModelList').hidden = true
    $('localModelList').replaceChildren()
    $('protocolLabel').hidden = $('apiProtocol').hidden = $('apiProtocol').disabled = !custom
    $('apiProtocol').value = 'chat'
    $('codexModels').replaceChildren()
    if (codex) $('modelId').setAttribute('list', 'codexModels')
    else $('modelId').removeAttribute('list')
    const defaultModel = codex
      ? caps?.connection?.codexModel || ''
      : apiSpec?.presets?.[0] || cliSpec?.presets?.[0] || ''
    settingsSelectedPreset = defaultModel
    $('modelId').value = defaultModel
    if (codex) $('modelId').readOnly = false
    renderSettingsPresetPills(p)
    $('customModelHint').hidden = !custom
    $('customModelHint').textContent = t('使用自有视觉模型：请输入服务地址和准确的模型 ID。')
    $('modelId').required = !codex
    $('modelId').placeholder = codex ? t('可选（留空使用默认视觉模型）') : ''
    $('apiKey').value = ''
    $('apiKeyLabel').hidden = $('apiKey').hidden = $('apiKey').disabled = isAnyCli
    $('codexPanel').hidden = !codex
    $('genericCliPanel').hidden = !isGenericCli
    $('apiKey').required = !localChat && !isAnyCli
    $('apiKey').placeholder = localChat
      ? t('本机推理无需 API 密钥（内网可选填）')
      : apiSpec?.keyPlaceholder || t('输入新密钥')
    const hasGetKey = ['openai', 'deepseek', 'gemini', 'anthropic', 'kimi', 'glm', 'doubao', 'openrouter', 'nvidia'].includes(p)
    $('providerKeyHelp').hidden = !hasGetKey
    renderSettingsKeyDetect()
    updateProtocol()
    if (codex && modelEditorOpen) void refreshCodexStatus()
    if (isGenericCli && modelEditorOpen) void refreshSettingsGenericCli()
    syncDockLayout()
  }
  $('provider').onchange()
  $('apiKey').oninput = () => {
    confirmedSettingsKeyProvider = null
  }
  $('providerForm').oninput = (ev) => {
    if (ev.target === $('persist')) return
    resetProbe()
    $('connectionError').hidden = true
    renderSettingsKeyDetect()
  }
  $('baseUrl').oninput = () => {
    updateProtocol()
    $('apiKey').value = ''
    confirmedSettingsKeyProvider = null
    renderSettingsKeyDetect()
  }

  function draft() {
    const p = $('provider').value
    const apiSpec = API_PROVIDER_SPECS[p]
    const baseUrl =
      p === 'proxy' || localProvider(p)
        ? $('baseUrl').value
        : apiSpec?.bases?.length > 1
          ? (apiSpec.bases[settingsRegionIndex] || apiSpec.bases[0]).baseUrl
          : ''
    return {
      provider: p,
      baseUrl,
      protocol: $('apiProtocol').value,
      token: $('apiKey').value,
      model: $('modelId').value,
      ...(p === 'codex' && { effort: 'low' }),
      ...(genericCliProvider(p) && { effort: 'low' }),
    }
  }

  function lockConnection(disabled) {
    connectionLocked = disabled
    for (const id of ['unlockConnection', 'saveConnection', 'testConnection', 'cancelModelEdit']) {
      if ($(id)) $(id).disabled = disabled
    }
    if (!disabled) syncSettingsKeyLock()
  }

  async function updateConnection(op) {
    if ((op === 'testConnection' || op === 'saveConnection') && settingsKeyNeedsConfirm()) return
    lockConnection(true)
    const version = ++probeVersion
    $('connectionError').hidden = true
    try {
      if (op === 'testConnection') {
        const result = $('testResult')
        result.dataset.error = 'no'
        result.hidden = false
        result.textContent = t('正在测试连接…')
        const input = draft()
        const code = await call(op, input)
        if (version !== probeVersion) return
        if (localProvider(input.provider) && code === 'vision') verifiedLocalVersion = version
        result.dataset.error = code === 'text' || code === 'vision' ? 'no' : 'yes'
        result.textContent = probeMessage(code, input.provider, input.protocol)
        return
      }
      caps =
        op !== 'saveConnection'
          ? await call(op)
          : await call('saveConnection', { ...draft(), persist: $('persist').checked })
      syncSavedConnectionMeta(caps)
      $('providerForm').reset()
      $('provider').onchange()
      setModelEditorOpen(false)
      refreshModels()
      if (caps.settings) configure(caps.settings)
    } catch (e) {
      if (version !== probeVersion) return
      resetProbe()
      $('connectionError').hidden = false
      $('connectionError').textContent = connectionMessage(e.message)
    } finally {
      if (op !== 'testConnection') $('apiKey').value = ''
      lockConnection(false)
      syncDockLayout()
    }
  }

  $('providerForm').onsubmit = (e) => {
    e.preventDefault()
    if (!$('saveConnection').disabled) void updateConnection('saveConnection')
  }
  $('testConnection').onclick = () => {
    if ($('providerForm').reportValidity()) void updateConnection('testConnection')
  }
  $('unlockConnection').onclick = () => void updateConnection('unlockConnection')
  $('checkUpdate').onclick = () => call('checkUpdate').then(refreshUpdate).catch(report)
  $('applyUpdate').onclick = () => call('applyUpdate').then(refreshUpdate).catch(report)
  $('updateBadge').onclick = () => {
    if (!$('launch').hidden) {
      if (!$('applyUpdate').hidden) call('applyUpdate').then(refreshUpdate).catch(report)
      else call('checkUpdate').then(refreshUpdate).catch(report)
      return
    }
    showSettings()
  }

  // --- Shortcuts Recording (2 slots: toggle + globalPtt) ---
  for (const btn of document.querySelectorAll('.shortcutBtn[data-shortcut-slot]')) {
    btn.onclick = () => {
      const slot = btn.dataset.shortcutSlot
      shortcutErrorText = ''
      setRecordingSlot(recordingShortcutSlot === slot ? null : slot)
      refreshShortcuts()
    }
  }
  $('resetShortcuts').onclick = () => {
    setRecordingSlot(null)
    shortcutErrorText = ''
    call('resetShortcuts')
      .then((res) => syncShortcutsPayload(res))
      .catch(report)
  }
  window.addEventListener(
    'keydown',
    (e) => {
      if (!recordingShortcutSlot || (!settingsOpen && $('launch').hidden)) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setRecordingSlot(null)
        refreshShortcuts()
        return
      }
      const slot = recordingShortcutSlot
      const st = currentShortcutsState()
      const { modifierOnly, accelerator } = acceleratorFromKeyEvent(e, st.platform)
      if (modifierOnly) return
      const single = validateShortcut(accelerator, { platform: st.platform, slot })
      if (!single.ok) {
        setRecordingSlot(null)
        shortcutErrorText = t(single.message)
        refreshShortcuts()
        return
      }
      const nextMap = { ...st.values, [slot]: single.normalized }
      const mapCheck = validateShortcutMap(nextMap, {
        platform: st.platform,
        activeSlots: VISIBLE_SHORTCUT_SLOTS,
        globalPttEnabled: true,
      })
      if (!mapCheck.ok) {
        setRecordingSlot(null)
        shortcutErrorText = t(mapCheck.errors[slot]?.message || '与其他快捷键冲突，请选择不同按键组合')
        refreshShortcuts()
        return
      }
      setRecordingSlot(null)
      shortcutErrorText = ''
      call('setShortcuts', {
        shortcuts: { [slot]: single.normalized },
        ...(slot === 'globalPtt' ? { globalPttEnabled: true } : {}),
      })
        .then((res) => {
          syncShortcutsPayload(res)
          if (res && res.ok === false) {
            const first = res.errors?.[slot] || Object.values(res.errors || {})[0]
            shortcutErrorText = t(first?.message || res.error || '与其他快捷键冲突，请选择不同按键组合')
            refreshShortcuts()
          }
        })
        .catch((err) => {
          shortcutErrorText = t(err?.message || String(err))
          refreshShortcuts()
        })
    },
    true,
  )
  document.addEventListener('pointerdown', (e) => {
    if (recordingShortcutSlot && !(e.target instanceof Element && e.target.closest('.shortcutBtn'))) {
      setRecordingSlot(null)
      refreshShortcuts()
    }
  })

  $('openAtLogin').onchange = () => {
    call('setTrayPreferences', { openAtLogin: $('openAtLogin').checked })
      .then((next) => {
        if (next) {
          caps.tray = next
          refreshTray()
          launch?.refresh(caps, voiceState)
        }
      })
      .catch(report)
  }

  window.addEventListener('focus', () => {
    document.body.dataset.winFocused = 'yes'
  })
  window.addEventListener('blur', () => {
    document.body.dataset.winFocused = 'no'
    if (recordingShortcutSlot) {
      setRecordingSlot(null)
      refreshShortcuts()
    }
    if (pttController.isActive()) void pttController.cancel('blur')
    maybeScheduleIdleNarrow()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && pttController.isActive()) void pttController.cancel('hidden')
  })
  window.addEventListener('pagehide', () => {
    if (pttController.isActive()) void pttController.cancel('pagehide')
  })
  window.addEventListener('keyup', (e) => {
    if (pttController.triggerKind() === 'key') void pttController.release('key', e.code)
  })

  async function syncSpeechPackSelection(nextPack) {
    speechPack = nextPack
    launch?.stopCheck()
    voiceError = ''
    voiceState = 'idle'
    try {
      localStorage.setItem('speechPack', speechPack)
    } catch {}
    try {
      const updated = await call('setSpeechPrefs', { speechPack, speechLanguage })
      if (typeof updated?.voice === 'boolean') caps.voice = updated.voice
      if (updated?.speechPack) speechPack = caps.speechPack = updated.speechPack
      if (Array.isArray(updated?.speechPacks)) caps.speechPacks = updated.speechPacks
      if ('voiceSource' in (updated ?? {})) caps.voiceSource = updated.voiceSource
      voiceState = caps.voice ? 'ready' : 'idle'
    } catch (e) {
      report(e)
    } finally {
      refreshVoice()
      refresh()
    }
  }

  $('speechPack').onchange = () => void syncSpeechPackSelection($('speechPack').value)
  if ($('wizSpeechPack')) {
    $('wizSpeechPack').onchange = () => void syncSpeechPackSelection($('wizSpeechPack').value)
  }

  installVoice = async (mode = 'direct') => {
    if (voiceState === 'loading') return
    voiceProgress = mode === 'watch' ? caps.voiceDownload : ''
    voiceError = ''
    voiceState = 'loading'
    refreshVoice()
    try {
      const info = await call('installVoice', { mode, pack: speechPack })
      if (info?.canceled) {
        voiceState = 'idle'
        return info
      }
      caps.voice = Boolean(info?.voice)
      if (info?.speechPacks) caps.speechPacks = info.speechPacks
      caps.voiceSource = info?.voiceSource ?? caps.voiceSource
      voiceState = caps.voice ? 'ready' : 'failed'
      if (!caps.voice) voiceError = '语音包下载失败，请检查网络后重试'
      return info
    } catch (error) {
      voiceError = error.message
      voiceState = 'failed'
      return { voice: false, error: t(voiceError) }
    } finally {
      refreshVoice()
      refresh()
    }
  }

  const toggleVoiceInstall = () =>
    voiceState === 'loading' ? call('cancelVoiceInstall', { pack: speechPack }).catch(report) : installVoice()
  $('downloadVoice').onclick = toggleVoiceInstall
  if ($('wizDownloadVoice')) $('wizDownloadVoice').onclick = toggleVoiceInstall
  if (caps.voiceDownload != null) void installVoice('watch')
}

// --- Spotlight Controls & Global Keyboard ---

$('mic').onclick = () => {
  if (globalPttState === 'starting' || globalPttState === 'holding') {
    void call('globalPttEvent', { action: 'cancel', pttId: activeGlobalPttId, reason: 'mic-button' }).catch(() => {})
    return
  }
  void listen()
}

for (const id of ['quit', 'minimize', 'maximize']) {
  $(id).onclick = () => call(id)
}

document.addEventListener('pointerdown', (e) => {
  if (settingsOpen && !e.target.closest('#settings,#config,#updateBadge')) {
    closeSettings(false)
  }
  if (wfPopoverMode && !e.target.closest('#wfPopover,#compose,#saveWorkflowBtn')) {
    closeWorkflowPopover()
  }
})

$('compose').onsubmit = (e) => {
  e.preventDefault()
  void submit(field.value)
}

field.oninput = () => {
  if (barFlashText) clearBarFlash()
  refresh()
  syncSlashMenuForInput()
}
field.addEventListener('compositionstart', () => {
  if (barFlashText) {
    clearBarFlash()
    refresh()
  }
})

const approveReview = () =>
  call('review', {
    id: reviewId,
    accept: true,
    verifyInput: !$('verifyInputOption').hidden && $('verifyInput').checked,
  })

$('allow').onclick = () => void approveReview().catch(report)
$('deny').onclick = () => void call('review', { id: reviewId, accept: false }).catch(report)
for (const btnId of ['barResume', 'pause', 'stop']) {
  $(btnId)?.addEventListener('mousedown', (e) => e.preventDefault())
}
if ($('barResume')) {
  $('barResume').onclick = () => void call('resume').catch(report)
}
$('pause').onclick = () => void call('pause').catch(report)
$('stop').onclick = () => void call('stop').catch(report)
if ($('toggleDetailsBtn')) {
  $('toggleDetailsBtn').onclick = () => {
    detailsOpen = !detailsOpen
    if ($('activity')) {
      const hasDetails = hasActivityDetails(lastRenderedState?.report)
      $('activity').hidden = !detailsOpen || !hasDetails
      $('activity').open = Boolean(detailsOpen && hasDetails)
    }
    $('toggleDetailsBtn').textContent = t(detailsOpen ? '收起详情' : '详情')
    syncDockLayout()
  }
}
$('dismiss').onclick = () => {
  detailsOpen = false
  $('feedback').hidden = true
  syncDockLayout()
}
$('revise').onclick = () => {
  if (!field.value.startsWith(revisionPrefix)) field.value = revisionPrefix + field.value
  field.focus()
  field.setSelectionRange(field.value.length, field.value.length)
  refresh()
}
$('resume').onclick = () => void call('resume').catch(report)

document.addEventListener('keydown', (e) => {
  if (recordingShortcutSlot) return
  if (e.key === 'Escape' && globalPttState !== 'idle') {
    e.preventDefault()
    void call('globalPttEvent', { action: 'cancel', pttId: activeGlobalPttId, reason: 'escape' }).catch(() => {})
    return
  }
  if (e.key === 'Escape' && pttController.isActive()) {
    e.preventDefault()
    void pttController.cancel('escape')
    return
  }
  if (!$('launch').hidden || e.defaultPrevented || e.repeat || e.isComposing) return

  if (wfPopoverMode === 'slash') {
    const items = matchingSlashWorkflows()
    if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault()
      wfSlashIndex = (wfSlashIndex + 1) % items.length
      renderSlashWorkflowList()
      return
    }
    if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault()
      wfSlashIndex = (wfSlashIndex - 1 + items.length) % items.length
      renderSlashWorkflowList()
      return
    }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && field.value.startsWith('/') && items.length) {
      e.preventDefault()
      void runWorkflowById(items[wfSlashIndex].id)
      return
    }
  }

  const inPrompt = document.activeElement === field || document.activeElement === document.body
  const primary = caps.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (
    e.key === 'Enter' &&
    primary &&
    !e.shiftKey &&
    !e.altKey &&
    !settingsOpen &&
    phase === 'review' &&
    reviewId != null &&
    !$('review').hidden
  ) {
    e.preventDefault()
    void approveReview().catch(report)
    return
  }
  if (native && primary && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd') {
    if (settingsOpen || (!inPrompt && document.activeElement !== $('mic')) || $('mic').disabled) return
    e.preventDefault()
    const wasMic = micOn
    void listen()
    if (wasMic) field.focus({ preventScroll: true })
    return
  }
  if (e.key === 'Escape') {
    if (modePopoverOpen) {
      e.preventDefault()
      closeModePopover(true)
      field.focus({ preventScroll: true })
      return
    }
    if (wfPopoverMode) {
      e.preventDefault()
      if (field.value.startsWith('/')) {
        field.value = ''
        refresh()
      }
      closeWorkflowPopover()
      field.focus({ preventScroll: true })
      return
    }
    if (settingsOpen) {
      e.preventDefault()
      closeSettings(true)
      return
    }
    if (document.activeElement === field && field.value.length) {
      e.preventDefault()
      field.value = ''
      refresh()
      return
    }
    e.preventDefault()
    void call('escape').catch(report)
    return
  }
  if (
    e.key === 'Enter' &&
    !e.shiftKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !settingsOpen &&
    !field.value.trim() &&
    inPrompt
  ) {
    if (phase === 'paused') {
      e.preventDefault()
      if ($('pausedLabel').hidden && $('wfDisambig').hidden) void call('resume').catch(report)
    } else if (phase === 'review' && reviewId != null && document.activeElement === field) {
      e.preventDefault()
      void approveReview().catch(report)
    }
  }
})

window.addEventListener(
  'beforeunload',
  () => {
    clearTimeout(blurNarrowTimer)
    yieldNotice?.dispose?.()
    progressBubble?.dispose?.()
  },
  { once: true },
)

refresh()
document.body.dataset.ready = 'yes'
if (native) {
  call('uiReady').catch(() => {})
}
