/**
 * [INPUT]: 接收 Electron 界面请求、Control 焦点采样与审批期间的本地画面检查。
 * [OUTPUT]: 连接单行 Spotlight 悬浮栏、桌面执行、模型与语音安装、快捷键、托盘和自动更新。
 * [POS]: Electron 主进程协调层。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, dirname } from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import electron from 'electron'
import { maintainWindowsPanel, raiseWindowsPanel } from './windows.mjs'
import { createWindowsInputVerifier } from './windows-input-verifier.mjs'
import { delay, isAxClick, modelText } from '../src/actions.mjs'
import { AudioCoordinator, SpeechTurns } from './duplex.mjs'
import { createYieldController } from '../src/yield-policy.mjs'
import { createFollowUpRouter } from './follow-up-router.mjs'
import { createNativeApproval } from './native-approval.mjs'
import {
  FULL_PANEL_MIN_HEIGHT,
  FULL_PANEL_WIDTH,
  createCapsuleLayoutManager,
  createCapsuleShellController,
  resolveWakeDisplay,
} from './capsule-layout.mjs'
import { VoiceOnset, createStableFinalGate, createVoiceReadiness } from './voice-readiness.mjs'
import { createKnownAppIndex, executeKnownAppAction } from './known-apps.mjs'
import { createModelConnectionPool, createWakeWarmup, resolveSelectedModelEndpoint } from './instant-warmup.mjs'
import { getFileDropCapabilities, performFileDrop } from './file-drop.mjs'
import { getNativeMenuCapabilities, navigatePopupMenu, selectMenuItem } from './native-menu.mjs'
import {
  commitAndVerifyEdit,
  getNativeFileOpsCapabilities,
  openFileViaDialog,
  saveFileViaDialog,
  verifyAfterWindowClose,
} from './native-file-ops.mjs'
import { createSetup } from './setup.mjs'
import { probeConnection } from './probe.mjs'
import { createCodexBootstrapController } from './codex-bootstrap.mjs'
import {
  cancelCodexLogin,
  closeCodexRuntime,
  readCodexStatus,
  setCodexUserDataDir,
  startCodexLogin,
} from './codex-planner.mjs'
import { cancelCliLogin, closeCliRuntime, readCliStatus, startCliLogin } from './cli-planner.mjs'
import { discoverLocalModels } from './local-discovery.mjs'
import { SpeechPool } from './speech-pool.mjs'
import { parseBudget } from '../src/activity.mjs'
import { viewport } from '../src/viewport.mjs'
import { createVoiceTest } from '../src/voice-test.mjs'
import { canvasGoal } from '../src/canvas-state.mjs'
import { Session, defaults, openPractice } from '../src/session.mjs'
import { StalePlan } from '../src/planning-turn.mjs'
import {
  snapshotWithMeta,
  visualEvidence,
  compareEvidence,
  inspectTarget,
  isTargetStable,
  isTargetUnmasked,
  targetPadding,
} from './capture.mjs'
import {
  canUseAxCollector,
  captureDesktopSample,
  createAxCollector,
  createLocalAxAccess,
  observeDesktopFrame,
} from './ax.mjs'
import { createGrid } from './grid.mjs'
import { createControlNumberController, holdPointedControl } from './control-numbers.mjs'
import { hasVisibleProgress, isRelaxedCandidate, watchPlanning } from './planning-watch.mjs'
import { Control, applyControlCapabilitiesToSettings } from './control.mjs'
import { isWaylandPortalDisabled, isWaylandSession, openWaylandPortal, resolveStreamDisplay } from './wayland.mjs'
import {
  classifyPointerTakeover,
  createOverlayCaptureGuard,
  setOverlayCaptureVisibility,
  findDisplayById,
  getDisplaysList,
  listDisplays,
  resolveDisplay,
  sameDisplayMetrics,
} from './virtual-pointer.mjs'
import {
  canAutoFollowDisplay,
  findDisplayForWindowRect,
  waitForOpenedAppDisplay,
} from './display-follow.mjs'
import { defaultVisionSlot, loadConfig, modelMenu, selectModel } from './config.mjs'
import { createLabelObserver, createOcrReader, resolveLabel, watchRegion } from './ocr.mjs'
import { textPlan } from './text-model.mjs'
import { executionSettings, nativePlanner as createNativePlanner, supportsAxTree } from './native-route.mjs'
import {
  DEFAULT_SPEECH_PACK,
  MULTILINGUAL_SPEECH_PACK,
  QWEN3_SPEECH_PACK,
  getSpeechPack,
  listSpeechPacks,
  normalizeSpeechLanguage,
  normalizeSpeechPackId,
  parseSpeechPackId,
  resolveSpeechSelection,
  resolveVoicePack,
} from './speech.mjs'
import { createUpdater, detectAppRuntime } from './updater.mjs'
import { createUpdatePrompt, pickOfflineUpdate } from './update-prompt.mjs'
import { claimSingleInstance, revealWindow } from './single-instance.mjs'
import {
  applyPanelBounds,
  applyStudioBounds,
  assertScreenUnlocked,
  createGuideEscape,
  needsGuideEscape,
  sameWindowUrl,
  shouldMinimizeOnClose,
  watchCapsuleDrag,
} from './window-policy.mjs'
import { readX11PrimaryButton } from './x11.mjs'
import { trackScroll } from './undo.mjs'
import { appBundles, layoutCommand, windowLayout } from './window-layout.mjs'
import { macScreenLocked, readMacPrimaryButton } from './macos.mjs'
import { classifyFollowUpLocally } from '../src/follow-up.mjs'
import { MAC_SETTINGS_URLS, createMacPermissionRequest, setupPermissions } from './mac-permissions.mjs'
import { createTrayController } from './tray.mjs'
import { PttSession } from './ptt.mjs'
import { createMacInputVerifier } from './ax-macos.mjs'
import { extractWorkflowDraft, parseWorkflowTrigger } from '../src/workflows.mjs'
import { createWorkflowRunner, createWorkflowStore } from './workflows.mjs'
import { createGlobalPttController, createShortcutManager, detectGlobalPttCapability } from './global-ptt.mjs'

const { app, BrowserWindow, Menu, dialog, globalShortcut, ipcMain, screen, shell, systemPreferences } = electron
const screenshotSize = (frame) => electron.nativeImage.createFromDataURL(frame).getSize()
const modelPool = createModelConnectionPool()
const nativePlanner = (slot, provider) => createNativePlanner(slot, provider, screenshotSize, modelPool.send)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const { macBundle, isPackaged } = detectAppRuntime(root, app.isPackaged)
const base = loadConfig(join(root, '.env'))

let config = base
let followUpRouter = null
let capsuleLayout = null
let capsuleShell = null
let screenLocked = false
let installingChild = null
let setup = null
let codexBootstrap = null
let updater = null
let updatePrompt = null
let updateLanguage = 'en'
let workflowStore = null
let workflowRunner = null
let installing = null
let voiceProgress = ''
let pendingWorkspaceRegion = null
let pendingWorkspaceDisplayId = null

const knownAppIndex = createKnownAppIndex()

let startupShown = false
let startupShowTimer = null

function finishStartupShow() {
  if (startupShown) return
  startupShown = true
  clearTimeout(startupShowTimer)
  startupShowTimer = null
  trayController?.handleStartupShow()
}

function syncConfig(next) {
  config = { ...next }
  modelPool.reset()
  if (typeof syncFollowUpRouter === 'function') syncFollowUpRouter()
}

const index = join(root, 'ui/index.html')
const winURL = pathToFileURL(index).href
const prefs = (file) => ({
  preload: join(root, 'desktop', file),
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  webSecurity: true,
  backgroundThrottling: false,
  spellcheck: false,
})

let selecting = null
let win = null
let overlay = null
let control = null
let suspendedDesktopConfig = null
let wakingDesktopPromise = null
let pendingPortal = null
let axCollector = null
let trayController = null
let globalPttController = null
let shortcutManager = null
let recordingShortcuts = false
let geometry = null
let shortcut = ''
let shortcutConflicts = { toggle: false, globalPtt: false }

const primaryInstance = claimSingleInstance(app, () =>
  trayController ? trayController.handleSecondInstance() : revealWindow(win),
)
const speech = new SpeechPool()
let quitCleanup = 'idle'
const audio = new AudioCoordinator()
const ocr = createOcrReader()

let mic = false
let testingMic = false
let practiceReady = false
const speechWarmupEnabled = process.env.SKYDIVE_SPEECH_WARMUP !== '0'
let speechPack
let speechLanguage = 'zh'
let speechPrefsInitialized = false
let openedMicAt = -Infinity
let onset = null
let offlineOnsetId
let bargeInOnset = null
let callId = 0
let voiceRun = 0

const requests = new Map()
const canvasStarts = new WeakMap()
const observedFrames = new WeakMap()

const send = (op, value) => {
  if (win && !win.isDestroyed()) win.webContents.send('event', op, value)
}

function speechResolveOpts() {
  return {
    voicePath: config.voicePath,
    env: process.env,
    resourcesPath: process.resourcesPath,
    appRoot: root,
  }
}

function speechPacksSnapshot() {
  const list = listSpeechPacks(speechResolveOpts())
  const byId = Object.fromEntries(list.map((item) => [item.id, item]))
  const selection = resolveSpeechSelection({
    pack: speechPack,
    language: speechLanguage,
    packs: byId,
  })
  return { list, byId, selection }
}

function activeSpeechConfig(speed = session.config.speed) {
  const { byId, selection } = speechPacksSnapshot()
  const resolved = byId[selection.effectivePack]
  return {
    path: resolved?.dir,
    pack: selection.effectivePack,
    language: selection.language,
    speed,
    ready: selection.ready,
  }
}

const voiceTest = createVoiceTest({
  speech,
  audio,
  send,
  busy: () => testingMic || mic || ptt.isActive() || control || pendingPortal || session.controller,
  allowMic: () => process.platform !== 'darwin' || systemPreferences.askForMediaAccess('microphone'),
  getConfig: () => {
    const cfg = activeSpeechConfig(session.config.speed)
    return { path: cfg.path, speed: cfg.speed, pack: cfg.pack, language: cfg.language }
  },
})

function restrict(w) {
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
}

function request(op, value, signal) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const id = ++callId
    const onAbort = () => finish(null, signal.reason)
    const timer = setTimeout(() => finish(null, Error('界面响应超时')), 12000)
    function finish(result, error) {
      clearTimeout(timer)
      requests.delete(id)
      signal?.removeEventListener('abort', onAbort)
      if (error) reject(error)
      else if (result?.error) reject(Error(result.error))
      else resolve(result)
    }
    requests.set(id, finish)
    signal?.addEventListener('abort', onAbort, { once: true })
    send('request', { op, value, id })
  })
}

async function captureMaskedWithMeta(signal, compact = false, guard = overlayCaptureGuard) {
  control.assertDisplay()
  return await snapshotWithMeta(electron, control, win, session.config.region, signal, compact, {
    overlay: guard,
  })
}

async function image(signal, compact = false, { hideInk = false } = {}) {
  if (control) {
    const cap = await captureMaskedWithMeta(signal, compact)
    return cap.frame
  }
  let native
  try {
    const box = await request('bounds', hideInk ? { hideInk: true } : null, signal)
    native = await win.webContents.capturePage(box)
  } finally {
    if (hideInk) send('restoreInk')
  }
  if (native.isEmpty()) throw Error('练习画布还未准备好')
  const photo = native.getSize().width > 900 ? native.resize({ width: 900 }) : native
  return 'data:image/jpeg;base64,' + photo.toJPEG(76).toString('base64')
}

function timing(stage, start) {
  const ms = Math.round(performance.now() - start)
  if (process.env.SKYDIVE_TIMINGS === '1') console.info('timing', stage, ms)
  else if (typeof stage === 'string' && stage.startsWith('invalidated')) console.warn('[skydive]', stage, ms + 'ms')
}

function axDisplayMeta(display) {
  if (!display) return null
  const origin =
    display.bounds && typeof screen?.dipToScreenPoint === 'function'
      ? screen.dipToScreenPoint({ x: display.bounds.x, y: display.bounds.y })
      : null
  return {
    id: display.id,
    bounds: display.bounds ? { ...display.bounds } : null,
    scaleFactor: display.scaleFactor ?? 1,
    ...(origin && Number.isFinite(origin.x) && Number.isFinite(origin.y)
      ? { physicalOrigin: { x: Math.round(origin.x), y: Math.round(origin.y) } }
      : {}),
  }
}

function axDisplaysMeta() {
  if (typeof screen?.getAllDisplays !== 'function') return null
  return screen.getAllDisplays().map(axDisplayMeta).filter(Boolean)
}

function axSessionType() {
  if (process.platform !== 'linux') return null
  return isWaylandSession(process.env) ? 'wayland' : 'x11'
}

function resolveAxPid(id) {
  return control?.driver?.focusPid?.(id) ?? null
}

function closeAxCollector() {
  localAx.clear()
  if (axCollector) {
    void axCollector.close()
    axCollector = null
  }
}

const focusToken = () => control && control.focusToken()

function getAxCollector() {
  if (!control || !canUseAxCollector(session.config)) return null
  control.assertUnlocked()
  if (!axCollector) {
    axCollector = createAxCollector()
  }
  return axCollector
}

const localAx = createLocalAxAccess({
  getConfig: () => session.config,
  hasControl: () => Boolean(control),
  assertAuthorized: () => control?.assertDisplay(),
  getFocusToken: () => focusToken(),
  resolvePid: resolveAxPid,
  getArea: () => control?.area ?? null,
  getPanels: () => (win && !win.isDestroyed() ? [win.getBounds()] : []),
  getDisplay: () => axDisplayMeta(control?.display),
  getDisplays: axDisplaysMeta,
  getCollector: getAxCollector,
  sessionType: axSessionType,
})

const controlNumbers = createControlNumberController({
  localAx,
  getConfig: () => session.config,
  getFocusToken: () => focusToken(),
  getArea: () => control?.area ?? null,
  getPanels: () => (win && !win.isDestroyed() ? [win.getBounds()] : []),
  overlay: (a) => mark(a),
})

const digest = (value) => createHash('sha256').update(value).digest('hex')
const fingerprint = (value) => digest(JSON.stringify(value))

async function observeFrame(task, signal, compact) {
  const provider = task.config.mode === 'vision' ? selectModel(config, task.config.modelSlot) : null
  const frame = await observeDesktopFrame({
    task,
    signal,
    compact,
    hasControl: !!control,
    digest,
    describeFrame: (sample) => visualEvidence(electron.nativeImage, sample),
    allowListUpdate: false,
    allowDistantChange: false,
    earlyCheckWait: false,
    canRecordAx: () => Boolean(control && task.config.axTree && session.config.axTree && supportsAxTree()),
    async captureSample() {
      return await captureDesktopSample({
        task,
        provider,
        signal,
        compact,
        recentImage: (sig, cmp) => image(sig, cmp),
        captureWithMeta: (sig, cmp) => captureMaskedWithMeta(sig, cmp),
        focusToken,
        resolvePid: resolveAxPid,
        platform: process.platform,
        sessionType: axSessionType(),
        getPanelBounds: () => win.getBounds(),
        getArea: () => control.area,
        getDisplay: () => axDisplayMeta(control.display),
        getDisplays: axDisplaysMeta,
        assertDisplay: () => control.assertDisplay(),
        getAxCollector,
      })
    },
  })
  if (control && frame) {
    observedFrames.set(task.activity, frame)
  }
  return frame
}

async function textScene(signal, task) {
  if (!control) {
    const read = () => request('controls', null, signal)
    const controls = task ? await task.observeAfterInput(read, fingerprint) : await read()
    return { controls, id: fingerprint(controls) }
  }
  const frame = task ? await observeFrame(task, signal, false) : await image(signal)
  task?.watchFrame(frame, false)
  const labels = await ocr.scan(frame, signal, config.ocrLang)
  return { labels, id: digest(frame) }
}

const inputVerifier =
  process.platform === 'win32'
    ? createWindowsInputVerifier()
    : process.platform === 'darwin'
      ? createMacInputVerifier()
      : null

const inputRecoveryScope = () => ({
  shared: Boolean(control && session.config.desktop && focusToken()),
  area: control?.area,
  panels: win && !win.isDestroyed() && win.isVisible() ? [win.getBounds()] : [],
  display: axDisplayMeta(control?.display),
  displays: axDisplaysMeta(),
})

const grid = createGrid({
  numbers: controlNumbers,
  scope: () => ({ owner: control, focus: focusToken() }),
  capture: async (signal) => visualEvidence(electron.nativeImage, await image(signal)),
  unchanged: (before, after, point) =>
    !compareEvidence(before, after, point).relevant && isTargetStable(before, after, point),
  mark,
  click: (point, checks) => session.submitActions([{ name: 'click', ...point }], '网格点击', checks),
  failed: (message) => {
    if (!session.task) session.update('error', message)
  },
})

const nativeApproval = createNativeApproval({
  getControl: () => control,
  getConfig: () => session.config,
  captureBlocked: () => trayController?.captureBlocked(),
  getWindow: () => win,
  dialog,
})
const confirmNativeOperation = nativeApproval.confirm

function nativeOperationCapabilities() {
  const trusted =
    process.platform === 'darwin' ? Boolean(systemPreferences.isTrustedAccessibilityClient?.(false)) : false
  const ctx = { platform: process.platform, sessionType: axSessionType(), trusted }
  return {
    fileDrop: getFileDropCapabilities(ctx),
    nativeMenu: getNativeMenuCapabilities(ctx),
    nativeFileOps: getNativeFileOpsCapabilities(ctx),
  }
}

function canArrangeMacWindows() {
  return (
    process.platform === 'darwin' &&
    Boolean(control) &&
    session.config.localAx &&
    !session.config.guide &&
    !session.config.dryRun &&
    !trayController?.captureBlocked() &&
    !selecting &&
    !recordingShortcuts &&
    !session.task &&
    !mic &&
    !ptt.isActive()
  )
}

let layouts = null
let arranging = null

function isDisplayFollowBusy() {
  return Boolean(
    session.controller ||
      session.approval ||
      control?.activePointerInput ||
      arranging ||
      selecting,
  )
}

function switchActiveDisplay(
  nextDisplayId,
  { preservePanelBounds = false, reason = 'display-follow', taskConfig = null } = {},
) {
  if (
    nextDisplayId == null ||
    !canAutoFollowDisplay({
      hasControl: Boolean(control && !control.closed),
      region: session.config.region,
      pendingRegion: pendingWorkspaceRegion,
      backend: control?.capabilities?.backend,
    })
  ) {
    return false
  }
  const res = control.rebindDisplay(nextDisplayId)
  if (!res?.changed) return false
  session.config = { ...session.config, displayId: res.display.id }
  if (taskConfig && typeof taskConfig === 'object') {
    taskConfig.displayId = res.display.id
  }
  pendingWorkspaceDisplayId = res.display.id
  controlNumbers.invalidate('scope_changed')
  localAx.clear()
  grid.clear()
  ocr.clear()
  overlayCaptureGuard.reset()
  if (overlay && !overlay.isDestroyed()) {
    overlay.setBounds(control.area)
    mark({ name: 'clear' })
  }
  if (!preservePanelBounds) {
    capsuleShell?.moveToDisplay?.(res.display, { reason })
  }
  send('workspaceRegionChanged', { region: null, displayId: res.display.id })
  return true
}

function followCursorDisplayIfUnlocked(reason = 'wake-follow-cursor') {
  if (!control || isDisplayFollowBusy()) return false
  if (
    !canAutoFollowDisplay({
      hasControl: !control.closed,
      region: session.config.region,
      pendingRegion: pendingWorkspaceRegion,
      backend: control.capabilities?.backend,
    })
  ) {
    return false
  }
  const wakeDisplay = resolveWakeDisplay({ screen, followCursor: true })
  if (!wakeDisplay?.id || String(wakeDisplay.id) === String(control.display?.id)) return false
  return switchActiveDisplay(wakeDisplay.id, { reason })
}

const host = {
  hasVisibleProgress,
  knownApps: () => knownAppIndex.snapshot(),
  runKnownApp: (cmd, { guide, dryRun, approve, signal }) =>
    executeKnownAppAction(cmd, {
      catalog: () => knownAppIndex.snapshot(),
      guide,
      dryRun,
      signal,
      assertAuthorized: () => {
        if (trayController?.captureBlocked()) throw Error('桌面控制已暂停')
        if (control) {
          control.assertUnlocked()
          if (!control.isDisplayValid()) throw Error('显示器已变化，请重新打开电脑控制')
        }
      },
      approve,
      openPath: async (appPath, sig) => {
        const priorForeground = control?.driver?.foreground?.() ?? null
        const err = await shell.openPath(appPath)
        if (err) return err
        if (
          canAutoFollowDisplay({
            hasControl: Boolean(control && !control.closed),
            region: session.config.region,
            pendingRegion: pendingWorkspaceRegion,
            backend: control?.capabilities?.backend,
          })
        ) {
          const opened = await waitForOpenedAppDisplay({
            driver: control.driver,
            displays: getDisplaysList(screen),
            currentDisplay: control.display,
            appInfo: cmd.app,
            priorForeground,
            signal: sig,
          })
          if (opened.found && opened.pid != null && control) {
            control.target = opened.pid
          }
          if (opened.switched && opened.display?.id != null) {
            switchActiveDisplay(opened.display.id, { reason: 'app-open-follow' })
          }
        }
        return ''
      },
      switchApp: async (appInfo) => {
        if (!control) throw Error('请先开启桌面控制')
        const allowCrossDisplay = canAutoFollowDisplay({
          hasControl: !control.closed,
          region: session.config.region,
          pendingRegion: pendingWorkspaceRegion,
          backend: control.capabilities?.backend,
        })
        layouts ??= windowLayout(control.driver)
        return layouts.run(
          {
            op: 'switch',
            name: appInfo.name,
            aliases: appInfo.aliases,
            appId: appInfo.appId,
            allowCrossDisplay,
            onSwitchDisplay: (rect, item) => {
              const targetDisplay = findDisplayForWindowRect(getDisplaysList(screen), rect, control?.display)
              if (targetDisplay?.id != null && String(targetDisplay.id) !== String(control?.display?.id)) {
                switchActiveDisplay(targetDisplay.id, { reason: 'app-switch-follow' })
              }
              if (control && item?.pid != null) control.target = item.pid
            },
          },
          () => {
            if (allowCrossDisplay) {
              control.assertUnlocked()
              if (!control.isDisplayValid()) throw Error('显示器已变化，请重新打开电脑控制')
            } else {
              control.assertDisplay()
            }
            return { area: control.area, workArea: screen.getDisplayMatching(control.area).workArea }
          },
          async (labels) => (labels.length >= 1 ? 0 : -1),
        )
      },
    }),
  onActionDispatched: (info) => {
    yieldController?.noteActionDispatched?.(info)
  },
  onYieldInvalidate: (reason) => {
    if (
      reason &&
      ['escape', 'cancelled', 'user_rejected', 'timeout', 'superseded', 'revise', 'revise-wait'].includes(reason)
    ) {
      yieldController?.noteHardStop?.(reason)
    }
  },
  gridCommand(text) {
    if (!control || session.task || selecting || trayController?.captureBlocked()) return null
    return grid.command(text)
  },
  timing,
  focusToken,
  ...(inputVerifier
    ? {
        captureInputRecovery: async ({ action, focus, authorization, signal }) => {
          if (!control || !session.config.desktop || focusToken() !== focus)
            return { status: 'unknown', reason: 'window_changed' }
          mark({ name: 'clearPreview' })
          await control.dodgePanelFor(action, signal)
          control.assertDisplay(null, true)
          await control.restore(signal)
          signal.throwIfAborted()
          if (focusToken() !== focus) return { status: 'unknown', reason: 'window_changed' }
          control.assertDisplay(null, true)
          return inputVerifier.capture({
            authorization: { ...authorization, approvalId: String(authorization.approvalId) },
            window: { focusToken: focusToken() },
            scope: inputRecoveryScope(),
            expectedText: action.text,
            signal,
          })
        },
        checkInputRecovery: async ({ token, authorization, focus }, signal) => {
          if (!control || !session.config.desktop || !token || authorization?.granted !== true)
            return { status: 'unknown', reason: 'scope_revoked' }
          if (!focus || focusToken() !== focus) return { status: 'unknown', reason: 'window_changed' }
          control.assertDisplay(null, true)
          await control.restore(signal)
          signal.throwIfAborted()
          if (focusToken() !== focus) return { status: 'unknown', reason: 'window_changed' }
          control.assertDisplay(null, true)
          return inputVerifier.check({
            token,
            authorization: { ...authorization, approvalId: String(authorization?.approvalId) },
            window: { focusToken: focusToken() },
            scope: inputRecoveryScope(),
            signal,
          })
        },
        releaseInputRecovery: (token) => inputVerifier.release(token),
      }
    : {}),
  focusName: (focus) => control?.driver.focusName?.(focus),
  async openAddress({ url, edge }, signal) {
    if (session.config.dryRun) throw Error('预演模式下禁止打开外部链接或应用')
    signal.throwIfAborted()
    try {
      if (!edge || process.platform === 'win32') {
        await shell.openExternal(edge ? 'microsoft-edge:' + url : url)
      } else if (process.platform === 'darwin') {
        await promisify(execFile)('/usr/bin/open', ['-b', 'com.microsoft.edgemac', url], { signal, timeout: 10000 })
      } else {
        const browser = spawn('/usr/bin/microsoft-edge', [url], { detached: true, stdio: 'ignore' })
        await once(browser, 'spawn')
        browser.unref()
      }
    } catch {
      signal.throwIfAborted()
      throw Error(edge ? '无法打开 Microsoft Edge，请检查是否已安装' : '无法打开默认浏览器')
    }
  },
  watchPlanning({ frame, compact, initialFocus, ...options }) {
    const baseline = options.baseline ?? visualEvidence(electron.nativeImage, frame)
    return watchPlanning({
      ...options,
      intervalMs: 500,
      initialFocus: initialFocus === undefined ? focusToken() : initialFocus,
      focus: focusToken,
      baseline,
      evidence: (sample) => (sample === frame ? baseline : visualEvidence(electron.nativeImage, sample)),
      read: (signal) => image(signal, compact),
      poll: async (signal) => {
        if (!control || !session.approval) return image(signal, compact)
        const guard = overlayCaptureGuard.forApprovalPoll(overlay)
        return (await captureMaskedWithMeta(signal, compact, guard)).frame
      },
    })
  },
  discardPlan(task) {
    observedFrames.delete(task.activity)
    mark({ name: 'clearPreview' })
  },
  forget: () => ocr.clear(),
  anchors: () => (control ? null : geometry),
  async locate(command, signal) {
    const labels = await ocr.scan(await image(signal), signal, config.ocrLang)
    return resolveLabel(command, labels)
  },
  observeLabel: createLabelObserver(observedFrames, (frame, signal) => ocr.scan(frame, signal, config.ocrLang)),
  previewAnnotation(a) {
    if (!control) return
    mark(a)
    if (a?.x != null && a.name !== 'pointer') {
      mark({ name: 'pointer', state: 'aim', x: a.x, y: a.y, preview: true })
    }
  },
  clearPreview() {
    mark({ name: 'clearPreview' })
  },
  hitTest(request, signal) {
    if (!control || !canUseAxCollector(session.config) || !axCollector) {
      return Promise.resolve({ ok: false, reason: 'ax_unavailable' })
    }
    const st = axSessionType()
    const displays = axDisplaysMeta()
    return axCollector.hitTest(
      {
        ...request,
        display: axDisplayMeta(control.display),
        ...(Array.isArray(displays) ? { displays } : {}),
        ...(st ? { sessionType: st } : {}),
        excludePid: process.pid,
      },
      signal,
    )
  },
  controlNumbers(op, signal) {
    grid.clear()
    if (op === 'hide') return Promise.resolve(controlNumbers.hide('command'))
    if (op === 'toggle') return controlNumbers.toggle(signal)
    return controlNumbers.show(signal)
  },
  resolveControlNumber(cmd, signal) {
    return controlNumbers.resolveNumber(cmd.number, cmd.gesture, signal)
  },
  resolveControlName(cmd, signal) {
    return controlNumbers.resolveByName(cmd.label, cmd.gesture, signal)
  },
  invalidateControlNumbers(reason) {
    controlNumbers.invalidate(reason)
  },
  onControlNumberActionComplete() {
    controlNumbers.onActionComplete()
  },
  async recheck(before, a, signal, compact, options = {}) {
    mark({ name: 'clearPreview' })
    await control?.dodgePanelFor(a, signal, targetPadding(control.area, before))
    session.update('thinking', '正在核对目标…', { checkingTarget: true })
    const strict = Boolean(options?.strict || a.messageReview || a.review || isAxClick(a))
    const allowDynamicTarget = Boolean(
      !strict && options?.tolerateDynamicTarget && isRelaxedCandidate(a, false),
    )
    for (const ms of [36, 115, 160]) {
      await new Promise((resolve) => setTimeout(resolve, ms))
      signal.throwIfAborted()
      const frame = await image(signal, compact)
      signal.throwIfAborted()
      const current = visualEvidence(electron.nativeImage, frame)
      if (!current || current.sourceWidth !== before.sourceWidth || current.sourceHeight !== before.sourceHeight) {
        continue
      }
      if (allowDynamicTarget) {
        if (isTargetUnmasked(before, a) && isTargetUnmasked(current, a)) return
        continue
      }
      if (strict ? inspectTarget(before, current, a) : isTargetStable(before, current, a)) return
    }
    throw new StalePlan('target')
  },
  async plan(task, signal) {
    const started = performance.now()
    const provider = selectModel(config, task.config.modelSlot)
    if (task.config.mode === 'vision' && provider.textOnly) {
      const scene = await textScene(signal, task)
      const { controls, labels } = scene
      signal.throwIfAborted()
      let completion
      if (controls && !task.config.guide && typeof task.goal === 'string') {
        if (!canvasStarts.has(task.activity)) canvasStarts.set(task.activity, controls)
        completion = canvasGoal(task.goal, canvasStarts.get(task.activity))
      }
      timing(control ? 'screenAndOcr' : 'controls', started)
      const start = performance.now()
      const actions = await textPlan(provider, { ...task, controls, completion }, labels, signal)
      timing('inference', start)
      return actions
    }
    const frame = await observeFrame(task, signal, task.config.speed === 'fast' && !task.config.localOcr)
    timing('capture', started)
    signal.throwIfAborted()
    task.watchFrame(frame, task.config.speed === 'fast' && !task.config.localOcr)
    const inference = performance.now()
    const native = nativePlanner(task.config.modelSlot, provider)
    const axContext = control && task.config.axTree ? task.axContext : null
    const view = {
      ...task,
      controls: control ? undefined : geometry,
      axContext: axContext ?? undefined,
    }
    const actions = await task.streamActions(
      (onStreamAction, generation) => native({ ...view, onStreamAction }, frame, generation),
      signal,
    )
    timing('inference', inference)
    return actions
  },
  reportsMouseDown: true,
  async perform(a, cfg, signal, assertFocus, beforePress, verifyAx, reportInputProgress) {
    const started = performance.now()
    if (cfg.desktop) {
      if (!control) throw Error('桌面控制已退出')
      mark({ name: 'clearPreview' })
      if (
        control.capabilities.backend === 'wayland-portal' &&
        a.name === 'scroll' &&
        a.x == null &&
        session.task?.local &&
        !session.task.external
      ) {
        a = { ...a, x: 500, y: 500 }
      }
      if (!verifyAx?.verifyDrag) await control.dodgePanelFor(a, signal)
      const settle = cfg.mode === 'vision' && !cfg.guide
      const hasMoreInBatch = Boolean(session.task?.pending?.length)
      const mayLaunchApp =
        !hasMoreInBatch &&
        !a.messageReview &&
        (a.name === 'click' || a.name === 'doubleClick' || (a.name === 'key' && a.key === 'enter'))
      const focusBefore = settle && mayLaunchApp ? focusToken() : null
      const owner = control
      const task = session.task
      if (process.platform === 'darwin' && a.name === 'type' && task?.recovering && task.interruptedInput) {
        const interrupted = task.interruptedInput
        verifyAx = {
          ...verifyAx,
          insertVerified: (text) => inputVerifier.insertSuffix(interrupted, text, inputRecoveryScope(), signal),
        }
      }
      const perform = (observe) =>
        owner.perform(
          a,
          cfg,
          signal,
          (position, desktopFocus) => {
            assertFocus?.(position, desktopFocus)
            observe?.(position)
          },
          beforePress,
          verifyAx,
          reportInputProgress,
        )
      if (
        a.name === 'scroll' &&
        task?.local &&
        !task.external &&
        !task.history.length &&
        cfg.localOcr &&
        !cfg.dryRun &&
        owner.driver.physicalWheels &&
        owner.driver.trialWindowAt &&
        !trayController?.captureBlocked()
      ) {
        const capture = async (s) => {
          if (owner !== control || trayController?.captureBlocked()) return null
          return visualEvidence(electron.nativeImage, await image(s))
        }
        const epoch = inputEpoch
        const inverse = await trackScroll(owner, a, signal, capture, perform)
        if (inverse && epoch === inputEpoch && task === session.task) task.inverse = inverse
      } else {
        await perform()
      }
      if (settle) {
        const settleMs = hasMoreInBatch
          ? a.name === 'click'
            ? 60
            : a.name === 'key' && a.key === 'primary+a'
              ? 35
              : 0
          : a.name === 'type' ||
              (a.name === 'key' && (a.key === 'primary+k' || a.key === 'primary+f' || a.key === 'enter'))
            ? 260
            : a.name === 'scroll'
              ? 240
              : a.name === 'click' || a.name === 'doubleClick' || a.name === 'move' || a.name === 'rightClick'
                ? 220
                : 0
        if (settleMs) await delay(settleMs, signal)
        if (!hasMoreInBatch && focusBefore != null) {
          if (focusToken() !== focusBefore) {
            await delay(280, signal)
          } else if (
            (a.name === 'key' && a.key === 'enter' && !a.messageReview) ||
            a.name === 'doubleClick' ||
            (a.name === 'click' && a.y != null && (a.y <= 35 || a.y >= 920))
          ) {
            for (let i = 0; i < 4; i++) {
              await delay(120, signal)
              if (focusToken() !== focusBefore) {
                await delay(240, signal)
                break
              }
            }
          }
        }
      }
      timing(a.name === 'scroll' ? `scroll(dy=${a.dy ?? 0},dx=${a.dx ?? 0})` : a.name, started)
      return
    }
    await request('perform', { action: a, speed: cfg.speed }, signal)
    timing(a.name, started)
  },
  preview(a) {
    control?.rememberTarget(a)
    if (a.name === 'drag') {
      mark({ name: 'arrow', x: a.x, y: a.y, x2: a.x2, y2: a.y2, color: 'amber', preview: true })
    }
    if (a.x != null) {
      mark({
        name: 'mark',
        x: a.x,
        y: a.y,
        shape: 'circle',
        width: 42,
        height: 60,
        color: 'amber',
        label: '待确认',
        preview: true,
      })
      mark({ name: 'pointer', state: 'aim', x: a.x, y: a.y, preview: true })
    }
  },
  cancel(reason) {
    lastUndo = null
    followUpRouter?.cancel?.(reason || 'cancelled', { pauseIfActive: false })
    grid.clear()
    arranging?.abort()
    if (reason === 'timeout' && session.task?.awaitingRevision && (mic || ptt.isActive())) stopMic('revision-timeout')
    workflowRunner?.cancelPendingParams()
    control?.release()
    mark({ name: 'clearPreview' })
    send('cancel')
  },
  exit: exitControl,
}

function resetBargeInOnset() {
  if (bargeInOnset) bargeInOnset = new VoiceOnset()
}

function warmSpeech(speed = session.config.speed) {
  if (quitCleanup !== 'idle') return false
  const active = activeSpeechConfig(speed)
  if (
    !speechWarmupEnabled ||
    mic ||
    testingMic ||
    voiceTest.active ||
    !win ||
    win.isDestroyed() ||
    !win.isVisible() ||
    win.isMinimized() ||
    !active.ready
  )
    return false
  const started = performance.now()
  return speech.warm({
    path: active.path,
    speed: active.speed,
    pack: active.pack,
    language: active.language,
    onWarm: () => timing('speechWarm', started),
    onError: () => {},
  })
}

function escapeSession() {
  yieldController?.noteHardStop?.('escape')
  followUpRouter?.cancel?.('escape', { pauseIfActive: false })
  if (selecting) return
  stopMic('escape')
  session.escape()
}

const guideEscape = createGuideEscape(globalShortcut, escapeSession)
let panelRefresh = null

function checkPanelOrder(repair) {
  if (!control || selecting || trayController?.isHidden()) return
  try {
    repair(win)
  } catch (error) {
    console.warn('Panel z-order refresh failed', error.message)
  }
}

function refreshPanelOrder() {
  if (process.platform !== 'win32' || !control || panelRefresh) return
  panelRefresh = setTimeout(() => {
    panelRefresh = null
    checkPanelOrder(raiseWindowsPanel)
  }, 35)
}

let lastUndo = null
let inputEpoch = 0
let yieldController = null

const session = new Session(host, (state) => {
  const task = session.task
  if (state.phase === 'done' && task?.inverse && task.history.length === 1 && task.history[0].name === 'scroll') {
    lastUndo = { ...task.inverse, state, owner: control, epoch: inputEpoch }
    state = { ...state, text: state.text + ' · /undo ' + lastUndo.label }
  }
  if (state.phase !== 'paused' && yieldController?.getState().status !== 'idle') {
    if (['done', 'error', 'idle'].includes(state.phase)) yieldController.noteHardStop('task-finished')
    else yieldController.cancel('manual-resume')
  }
  if (['review', 'paused', 'done', 'error'].includes(state.phase)) refreshPanelOrder()
  const needsEscape = needsGuideEscape(control, session.config)
  guideEscape(needsEscape)
  send('state', state)
})

function publicYieldState({ taskId, controller, observation, ...state }) {
  return state
}

yieldController = createYieldController({
  getSnapshot: () => ({
    taskId: session.task?.activity ?? null,
    taskVersion: session.task?.revisions?.length ?? 0,
    phase: session.state.phase,
    controller: session.controller,
    budgetBlocked: Boolean(session.task?.activity?.budget?.blocked),
    revoked: !control,
    screenLocked: Boolean(screenLocked || (process.platform === 'darwin' && macScreenLocked())),
    awaitingApproval: Boolean(
      session.approval || session.state.phase === 'review' || session.task?.pausedDuring === 'review',
    ),
    awaitingRevision: Boolean(session.task?.awaitingRevision),
    inputOutcomeUnknown: Boolean(
      session.task?.inputInFlight || session.task?.interruptedInput || session.task?.unresolvedInput,
    ),
    sensitiveAction: Boolean(session.task?.axContext?.sensitiveFocused || session.task?.sensitiveDraft),
    voiceHold: Boolean(session.voiceHold),
    voiceBargeIn: Boolean(session.task?.voiceBargeIn),
    nonResumableTask: Boolean(
      session.task?.pointing ||
        session.task?.observing ||
        session.task?.external ||
        session.config.guide ||
        session.task?.workflow?.disambiguation,
    ),
  }),
  onEvent: (ev) => send('yieldState', publicYieldState(ev)),
  requestReobserve: async ({ yieldId, taskId, taskVersion, signal }) => {
    if (!control) throw Error('桌面控制已退出')
    control.assertDisplay()
    const task = session.task
    const target = task?.planningFocus
    const canReplan = () =>
      session.task === task &&
      target != null &&
      focusToken() === target &&
      !task.local &&
      !task.workflow &&
      !task.inputInFlight &&
      !task.interruptedInput &&
      !task.unresolvedInput &&
      !task.history?.length
    if (!canReplan()) return { effectStatus: 'unknown' }
    const frame = await image(signal, true)
    signal.throwIfAborted()
    return {
      yieldId,
      taskId,
      taskVersion,
      fresh: true,
      observedAt: Date.now(),
      frameHash: digest(frame),
      effectStatus: canReplan() ? 'ready' : 'unknown',
    }
  },
  onResume: () => {
    supersedeSpeech()
    void session.resume({ automatic: true })
  },
  onSkipCompleted: () => {
    if (session.task?.pending?.length) session.task.pending.shift()
    supersedeSpeech()
    void session.resume({ automatic: true })
  },
})

function syncFollowUpRouter() {
  followUpRouter?.cancel?.('reconfigure', { pauseIfActive: false })
  followUpRouter = createFollowUpRouter({
    session,
    decisionProvider: null,
    timeoutMs: 3000,
    minConfidence: 0.55,
    onManualRequired(info) {
      send('followUpManual', {
        runningTaskTitle: info.runningTaskTitle,
        canRevise: info.canRevise,
        reason: info.reason,
      })
    },
  })
}
syncConfig(base)
syncFollowUpRouter()

const voiceReadiness = createVoiceReadiness({
  deviceStartTimeoutMs: 4000,
  streamStallTimeoutMs: 3500,
  onStateChange: (snapshot) => send('voiceReadiness', snapshot),
  onReady: () => {
    timing('speechReady', openedMicAt)
    send('voiceReady')
  },
  onStalled: (snapshot) => send('voiceReadiness', snapshot),
})

const stableFinal = createStableFinalGate({
  continuous: false,
  shortPauseMs: 420,
  repairPauseMs: 1200,
  onPauseActive: () => {
    if (session.controller) session.takeOver('正在听你的新指令', { voiceBargeIn: true })
  },
  onStableFinal: (event) => {
    if (!event?.text) return
    if (event.route === 'stop') return session.stop()
    if (event.route === 'pause') return session.takeOver('语音暂停')
    void routeFinalUtterance(event.text, { voice: true, route: event.route })
  },
  onCancel: () => {
    if (session.task) session.stop('语音已取消')
    send('transcript', { text: '', final: true })
  },
  onIncomplete: () => {
    send('transcript', { text: '请再说一遍，或输入完整指令', final: true, hint: true })
  },
})

const wakeWarmup = createWakeWarmup({
  canWarm: () =>
    Boolean(
      win &&
        !win.isDestroyed() &&
        win.isVisible() &&
        !win.isMinimized() &&
        !trayController?.captureBlocked() &&
        !mic &&
        !testingMic &&
        !voiceTest.active,
    ),
  warmSpeech: () => (control || practiceReady) && warmSpeech(),
  warmAx: () => Boolean(control && (session.config.localAx || session.config.axTree) && (getAxCollector()?.warmup(), true)),
  warmKnownApps: () => knownAppIndex.snapshot(),
  getSelectedEndpoint: () => resolveSelectedModelEndpoint(config, session.config),
  pool: modelPool,
  onTiming: timing,
})

function shouldRunWorkflow(text) {
  return workflowRunner && !session.isFollowUp(text) && parseWorkflowTrigger(text)
}

function routeIdleCommand(commandText, { voice = false, route = undefined } = {}) {
  if (shouldRunWorkflow(commandText)) {
    try {
      workflowRunner.handleCommand(commandText, { voice })
    } catch (e) {
      send('error', e.message)
    }
    return { handled: true, source: 'workflow' }
  }
  return session.submit(commandText, { voice, route })
}

async function routeFinalUtterance(
  commandText,
  { voice = false, route = undefined, replacePaused = false } = {},
) {
  yieldController.cancel('new-instruction')
  if (replacePaused && !voice && session.task && session.state.phase === 'paused' && !session.task.awaitingRevision) {
    if (workflowRunner && parseWorkflowTrigger(commandText)) {
      followUpRouter?.cancel?.('new-instruction', { pauseIfActive: false })
      session.stop()
      try {
        workflowRunner.handleCommand(commandText, { voice: false })
      } catch (e) {
        send('error', e.message)
      }
      return { handled: true, source: 'workflow' }
    }
    const localDecision = classifyFollowUpLocally(commandText, {
      runningTaskTitle: session.task.goal ?? '',
      canRevise: Boolean(session.state.canRevise),
    })
    if (!localDecision) {
      followUpRouter?.cancel?.('new-instruction', { pauseIfActive: false })
      return session.submit(commandText, { voice: false, route, replacePaused: true })
    }
  }
  if (session.task && followUpRouter) {
    const routed = await followUpRouter.handleUtterance(commandText, { voice, final: true })
    if (routed?.handled) return routed.work
  }
  return routeIdleCommand(commandText, { voice, route })
}

const overlayCaptureGuard = createOverlayCaptureGuard({
  isAlive: () => Boolean(overlay && !overlay.isDestroyed()),
  onExposureEnd: flushOverlayMarks,
  clearPointer: () => mark({ name: 'pointer', state: 'clear', preview: true }),
  hideWindow() {
    return setOverlayCaptureVisibility(overlay, true, control?.capabilities?.backend)
  },
  restoreWindow() {
    setOverlayCaptureVisibility(overlay, false, control?.capabilities?.backend)
    refreshPanelOrder()
  },
})

let overlayReady = false
let pendingOverlayMarks = []

function flushOverlayMarks() {
  if (!overlayReady || !pendingOverlayMarks.length || overlayCaptureGuard.unguarded()) return
  const queued = pendingOverlayMarks
  pendingOverlayMarks = []
  for (const item of queued) mark(item)
}

function panelOnOverlay() {
  if (!control || !win || win.isDestroyed() || !win.isVisible()) return null
  const { area } = control
  const panel = win.getBounds()
  const scale = (value, size) => (value / size) * 1000
  return {
    x: scale(panel.x - area.x, area.width),
    y: scale(panel.y - area.y, area.height),
    width: scale(panel.width, area.width),
    height: scale(panel.height, area.height),
  }
}

function mark(a) {
  if (!a || typeof a !== 'object') return
  if (!overlay || overlay.isDestroyed()) return
  if (a.name === 'clear') pendingOverlayMarks = []
  else if (a.name === 'clearPreview')
    pendingOverlayMarks = pendingOverlayMarks.filter((item) => !item.preview && item.name !== 'pointer')
  else if (a.name === 'pointer') pendingOverlayMarks = pendingOverlayMarks.filter((item) => item.name !== 'pointer')
  else if (a.name === 'clearControlNumbers' || a.name === 'controlNumbers')
    pendingOverlayMarks = pendingOverlayMarks.filter((item) => item.name !== 'controlNumbers')

  const clearing =
    ['clear', 'clearPreview', 'clearControlNumbers'].includes(a.name) ||
    (a.name === 'pointer' && a.state === 'clear')
  if (!overlayReady || (!clearing && overlayCaptureGuard.unguarded())) {
    if (clearing) return
    pendingOverlayMarks.push(a)
    return
  }
  if (a.name === 'mark' && a.shape === 'label' && (a.beside || a[modelText]))
    a = { ...a, literal: true, beside: true, avoid: panelOnOverlay() }
  overlayCaptureGuard.noteMark(a)
  overlay.webContents.send('mark', a)
}

function answerDiscardedQuestion(reason, text) {
  if (reason === 'cancelled') return session.answerDiscardedQuestion(text)
}

const turns = new SpeechTurns({
  holdInput: (owner) => session.holdVoiceInput(owner),
  onBargeIn: () => resetBargeInOnset(),
  followUpOwner: (text, fragment) => (fragment || session.isFollowUp(text)) && session.task,
  expireSpeech() {
    speech.flush?.()
    turns.submit('', 'unknown')
  },
  onDiscard: answerDiscardedQuestion,
  incomplete: () => {
    send('transcript', { text: '请再说一遍，或输入完整指令', final: true, hint: true })
  },
  timing,
  takeover: (reason) => session.takeOver('正在听你的新指令', { voiceBargeIn: reason === 'bargeIn' }),
  transcript: (text, final) => send('transcript', { text, final }),
  submit: (text, route) => {
    if (route === 'pause') return session.takeOver('语音暂停')
    if (route === 'stop') return session.stop()
    if (route === 'unknown') {
      send('voiceStage', '')
      send('transcript', { text: '请再说一遍，或输入完整指令', final: true, hint: true })
      return
    }
    return routeFinalUtterance(text, { voice: true, route })
  },
  stop: () => session.stop(),
})

const ptt = new PttSession({
  session,
  onPartial: (text) => send('transcript', { text, final: false, ptt: true }),
  onCommit: (text, pointing, gesture) => {
    send('voiceStage', '')
    send('transcript', { text: '', final: true, ptt: true })
    if (pointing) {
      void session
        .submitPointedControl(gesture === 'drag' ? pointing.resolveDrag : pointing.resolve, gesture)
        .catch((error) => send('error', error.message))
        .finally(pointing.dispose)
      return
    }
    if (layoutCommand(text)) {
      void arrangeWindow(text).catch((error) => send('error', error.message))
      return
    }
    void routeFinalUtterance(text, { voice: true })
  },
  onDiscard: (reason, text) => {
    send('voiceStage', '')
    const answer = answerDiscardedQuestion(reason, text)
    if (answer) {
      send('transcript', { text: '', final: true, ptt: true })
      return answer
    }
    const hint =
      reason === 'incomplete'
        ? '语音指令不完整，未执行，请按住重新说完整指令'
        : reason === 'cancelled'
          ? '已取消语音输入'
          : ''
    send('transcript', { text: hint, final: true, hint: Boolean(hint), ptt: true })
  },
  onCancel: () => {
    send('voiceStage', '')
    send('transcript', { text: '', final: true, ptt: true })
  },
})

function stopMic(reason = 'mic-stop', { mute = false } = {}) {
  voiceTest.stop()
  testingMic = false
  resetBargeInOnset()
  audio.releaseInput('local-mic')
  const pttId = ptt.currentId()
  ptt.cancel(reason)
  void globalPttController?.cancel(reason, pttId)
  if (!mute && session.voiceHold && session.controller) {
    session.takeOver()
  }
  voiceReadiness.stop(reason)
  stableFinal.reset(reason)
  turns.reset()
  mic = false
  openedMicAt = -Infinity
  onset = null
  bargeInOnset = null
  ++voiceRun
  speech.stop()
  send('endMic')
  trayController?.refreshMenu()
}

function supersedeSpeech() {
  resetBargeInOnset()
  if (mic || ptt.isActive()) return stopMic('superseded')
  turns.reset()
}

function dispose({ keepSpeech = false } = {}) {
  layouts?.close()
  layouts = null
  yieldController?.noteHardStop?.('dispose')
  pendingPortal?.abort()
  pendingPortal = null
  void globalPttController?.cancel('dispose')
  audio.stopAll('dispose')
  stopMic('dispose')
  if (!keepSpeech) speech.close()
  followUpRouter?.cancel?.('dispose', { pauseIfActive: false })
  session.forget({ silent: true })
  closeCodexRuntime()
  closeCliRuntime()
  controlNumbers.invalidate('scope_changed')
  closeAxCollector()
  control?.close()
  control = null
  guideEscape(false)
  if (overlay && !overlay.isDestroyed()) overlay.destroy()
  overlay = null
  overlayReady = false
  pendingOverlayMarks = []
  overlayCaptureGuard.reset()
}

function suspendCapture(reason = 'tray-hide') {
  if (reason === 'quit') {
    suspendedDesktopConfig = null
  } else if (control && session.config.desktop) {
    suspendedDesktopConfig = {
      ...session.config,
      desktop: true,
      mode: 'vision',
    }
  }
  wakeWarmup.suspend()
  yieldController?.noteHardStop?.(reason)
  if (selecting && !selecting.isDestroyed?.()) selecting.destroy()
  dispose()
  session.config = { ...defaults }
  if (reason !== 'quit') {
    send('state', { phase: 'idle', text: '', step: 0 })
  }
  if (!suspendedDesktopConfig && reason !== 'quit') {
    send('configured', session.config)
  }
  if (reason === 'power-suspend') send('powerSuspend')
}

async function wakeFromBackground({ expand = true, fromTrayReveal = false } = {}) {
  if (wakingDesktopPromise) return wakingDesktopPromise
  if (!suspendedDesktopConfig) {
    if (control && !fromTrayReveal) {
      followCursorDisplayIfUnlocked('wake-follow-cursor')
      capsuleShell?.wake?.({ expand })
    } else {
      if (!fromTrayReveal && trayController?.isHidden?.()) trayController.reveal()
      else revealWindow(win)
    }
    return { restored: Boolean(control) }
  }

  const target = suspendedDesktopConfig
  suspendedDesktopConfig = null
  const job = (async () => {
    await Promise.resolve()
    if (!fromTrayReveal && trayController?.isHidden?.()) {
      trayController.reveal()
    }
    if (trayController?.captureBlocked?.()) {
      suspendedDesktopConfig = target
      return { restored: false, deferred: true }
    }
    try {
      if (process.platform === 'darwin') {
        const mustCheckTcc = !target.dryRun || globalThis.__mockPermGranted === false
        if (mustCheckTcc) {
          const perms = await setupPermissions({ systemPreferences, macBundle })
          if (perms.accessibility !== 'granted' || perms.screen !== 'granted') {
            throw Object.assign(Error('系统权限已变更，请重新授权辅助功能与屏幕录制'), {
              launchStep: 'welcome',
            })
          }
        }
      }
      if (setup?.status?.().source === 'locked' || !defaultVisionSlot(config)) {
        throw Object.assign(Error('请先连接并解锁模型'), { launchStep: 'desktop' })
      }
      const wakeDisplay = !target.region ? resolveWakeDisplay({ screen, followCursor: true }) : null
      const restoreSettings = {
        ...target,
        desktop: true,
        mode: 'vision',
        modelSlot: defaultVisionSlot(config) || target.modelSlot,
        ...(wakeDisplay?.id != null ? { displayId: wakeDisplay.id } : {}),
      }
      try {
        await configure(restoreSettings, true)
      } catch (innerErr) {
        if (restoreSettings.region) {
          pendingWorkspaceRegion = null
          pendingWorkspaceDisplayId = null
          const fallbackWakeDisplay = resolveWakeDisplay({ screen, followCursor: true })
          await configure(
            {
              ...restoreSettings,
              region: null,
              displayId: fallbackWakeDisplay?.id ?? null,
            },
            true,
          )
        } else {
          throw innerErr
        }
      }
      if (capsuleShell) {
        capsuleShell.wake({ expand })
      } else {
        revealWindow(win)
      }
      return { restored: true }
    } catch (err) {
      dispose()
      if (win && !win.isDestroyed()) makeStudio()
      session.config = { ...defaults }
      const fallbackStep =
        err?.launchStep ||
        (setup?.status?.().source === 'locked' || !defaultVisionSlot(config) ? 'desktop' : 'welcome')
      send('configured', { ...session.config, launchStep: fallbackStep })
      send('openLaunch', { step: fallbackStep, error: err?.message || '' })
      revealWindow(win)
      return { restored: false, fallbackStep }
    }
  })()

  wakingDesktopPromise = job
  try {
    return await job
  } finally {
    if (wakingDesktopPromise === job) wakingDesktopPromise = null
  }
}

function exitDesktopForDisplay(message) {
  if (!control && !pendingPortal) return
  closeSession()
  send('error', message)
}

function waylandTargetUnchanged(target, removed) {
  if (!target || String(removed?.id) === String(target.id)) return false
  const current = findDisplayById(screen, target.id)
  if (!sameDisplayMetrics(target, current) || target.rotation !== current.rotation) return false
  if (!target.stream) return true
  return Boolean(resolveStreamDisplay(target.stream, current, screen.getAllDisplays(), { expectedDisplayId: target.id }))
}

function exitControl() {
  if (control && process.platform === 'darwin' && trayController?.hideToTray('exit-desktop')) return
  closeSession()
}

function closeSession() {
  suspendedDesktopConfig = null
  if (control) {
    configure({ ...defaults }).catch((e) => send('error', e.message))
  } else if (trayController?.status().trayEnabled) {
    trayController.hideToTray('close-session')
  } else {
    dispose()
    if (win && !win.isDestroyed()) makeStudio()
    session.config = { ...defaults }
    send('configured', session.config)
    if (shouldMinimizeOnClose(process.platform, shortcut, '', false)) win.minimize()
    else win.hide()
  }
}

function fault(reason) {
  stopMic()
  session.stop(reason)
  send('error', reason)
}

function checkDesktopStart() {
  assertScreenUnlocked(electron.powerMonitor, process.platform === 'darwin' ? macScreenLocked : undefined)
}

async function chooseRegion(options) {
  grid.clear()
  if (selecting) return null
  checkDesktopStart()
  stopMic()
  session.cancelAnswer()
  session.takeOver()
  controlNumbers.invalidate('area_changed')
  const request = typeof options === 'string' ? { language: options } : (options ?? {})
  const display = resolveDisplay(screen, request.displayId ?? null)
  const picker = (selecting = new BrowserWindow({
    ...display.bounds,
    frame: false,
    transparent: true,
    hasShadow: false,
    show: false,
    resizable: false,
    skipTaskbar: true,
    enableLargerThanScreen: true,
    webPreferences: prefs('picker.cjs'),
  }))
  restrict(picker)
  picker.targetDisplay = display
  picker.setBounds(display.bounds)
  picker.setAlwaysOnTop(true, 'screen-saver')
  const rawLang = String(request.language || 'en').toLowerCase()
  const lang = rawLang.startsWith('zh')
    ? 'zh'
    : rawLang.startsWith('es')
      ? 'es'
      : rawLang.startsWith('pt')
        ? 'pt'
        : 'en'
  const result = Promise.withResolvers()
  function onSelect(event, region) {
    if (event.sender !== picker.webContents || event.senderFrame !== picker.webContents.mainFrame) return
    const current = findDisplayById(screen, display.id)
    if (region && region.fullScreen === true && sameDisplayMetrics(current, display)) {
      result.resolve({ fullScreen: true, displayId: current.id })
      picker.destroy()
      return
    }
    if (region && sameDisplayMetrics(current, display)) {
      try {
        viewport(current.bounds, region)
        result.resolve({
          ...region,
          displayId: current.id,
          scale: current.scaleFactor,
          screenWidth: current.bounds.width,
          screenHeight: current.bounds.height,
          screenX: current.bounds.x,
          screenY: current.bounds.y,
        })
      } catch {
        result.resolve(null)
      }
    }
    picker.destroy()
  }
  ipcMain.on('selection', onSelect)
  picker.once('closed', () => {
    ipcMain.off('selection', onSelect)
    selecting = null
    result.resolve(null)
    if (win && !win.isDestroyed() && !trayController?.isHidden()) win.show()
  })
  picker.webContents.on('render-process-gone', () => picker.destroy())
  try {
    const query = { lang, ...(request.label ? { display: String(request.label).slice(0, 80) } : {}) }
    try {
      await picker.loadFile(join(root, 'ui/select.html'), { query })
    } catch (error) {
      if (picker.isDestroyed()) return null
      throw error
    }
    if (!picker.isDestroyed()) {
      checkDesktopStart()
      if (win && !win.isDestroyed()) win.hide()
      picker.setBounds(display.bounds)
      picker.show()
      picker.focus()
    }
    return await result.promise
  } finally {
    if (!picker.isDestroyed()) picker.destroy()
  }
}

function positionPanel(height, display = control?.display ?? screen.getPrimaryDisplay()) {
  const { workArea } = display
  const width = Math.min(FULL_PANEL_WIDTH, workArea.width)
  win.setAlwaysOnTop(true, 'floating')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  if (capsuleShell) {
    capsuleShell.expandToPanel({ contentHeight: Math.max(FULL_PANEL_MIN_HEIGHT, height), reason: 'enter-desktop' })
    return
  }
  applyPanelBounds(
    win,
    {
      x:
        workArea.x +
        (process.platform === 'darwin'
          ? Math.round((workArea.width - width) / 2)
          : Math.max(0, workArea.width - width - 16)),
      y: workArea.y + 16,
      width,
      height: Math.min(Math.max(FULL_PANEL_MIN_HEIGHT, height), workArea.height),
    },
    { initial: true },
  )
}

function makePanel() {
  positionPanel(FULL_PANEL_MIN_HEIGHT, control.display)
  overlay = new BrowserWindow({
    ...control.area,
    frame: false,
    transparent: true,
    focusable: false,
    hasShadow: false,
    skipTaskbar: true,
    show: false,
    enableLargerThanScreen: true,
    webPreferences: prefs('overlay.cjs'),
  })
  restrict(overlay)
  overlay.setBounds(control.area)
  if (process.platform === 'darwin' || process.platform === 'win32') {
    overlay.setContentProtection?.(true)
  }
  overlay.setIgnoreMouseEvents(true, { forward: true })
  overlay.setAlwaysOnTop(true, 'pop-up-menu')
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  const currentOverlay = overlay
  overlayReady = false
  pendingOverlayMarks = []
  currentOverlay
    .loadFile(join(root, 'ui/overlay.html'))
    .then(() => {
      if (overlay === currentOverlay && !currentOverlay.isDestroyed()) {
        currentOverlay.setBounds(control.area)
        currentOverlay.showInactive()
        refreshPanelOrder()
        overlayReady = true
        flushOverlayMarks()
      }
    })
    .catch(() => {})
}

function undoLast() {
  const last = lastUndo
  lastUndo = null
  const valid = () => last?.owner === control && last?.epoch === inputEpoch && !trayController?.captureBlocked()
  if (
    !last ||
    last.state !== session.state ||
    !valid() ||
    session.task ||
    arranging ||
    selecting ||
    session.config.guide ||
    session.config.dryRun
  )
    throw Error('没有可核验的最近操作')
  if (last.layout) return arrangeWindow(null, last.layout, valid)
  return last.run(session, valid)
}

async function arrangeWindow(text, inverse, valid) {
  const command = inverse ?? layoutCommand(text)
  if (!command) throw Error('/app open | switch | left | right | maximize | restore + App name')
  const owner = control
  if (arranging || !canArrangeMacWindows() || session.config.region)
    throw Error('请先在 macOS 开启整屏桌面控制和本地控件读取，停止其他任务')
  session.interrupt('window-layout')
  const pending = (arranging = new AbortController())
  const scope = () => {
    pending.signal.throwIfAborted()
    if ((valid && !valid()) || owner !== control || !canArrangeMacWindows() || session.config.region)
      throw Error('桌面授权已变化')
    owner.assertDisplay()
    return { area: owner.area, workArea: screen.getDisplayMatching(owner.area).workArea }
  }
  const choose = async (labels) => {
    if (!labels.length || labels.length > 8) throw Error('未找到应用或匹配窗口太多')
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      message: command.op + ' · ' + command.name,
      buttons: ['Cancel', ...labels],
      defaultId: 0,
      cancelId: 0,
      signal: pending.signal,
    })
    scope()
    return response - 1
  }
  try {
    scope()
    controlNumbers.invalidate('cleared')
    if (command.op === 'open') {
      const paths = appBundles(command.name)
      const index = await choose(paths)
      if (index < 0) return
      const error = await shell.openPath(paths[index])
      if (error) throw Error('无法打开应用')
    } else {
      layouts ??= windowLayout(owner.driver)
      let layout
      if (!(await layouts.run(command, scope, choose, (entry) => (layout = entry)))) return
      if (layout && !pending.signal.aborted) {
        session.update('done', command.op + ' · ' + command.name + ' #' + layout.undo.id + ' · /undo')
        lastUndo = { layout, state: session.state, owner, epoch: inputEpoch }
        return
      }
    }
    if (!pending.signal.aborted) session.update('done', command.op + ' · ' + command.name)
  } finally {
    arranging = null
  }
}

function makeStudio() {
  const area = screen.getPrimaryDisplay().workArea
  const width = Math.min(760, area.width)
  const height = Math.min(620, area.height)
  win.setAlwaysOnTop(false)
  win.setVisibleOnAllWorkspaces(false)
  applyStudioBounds(
    win,
    {
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height,
    },
    { width: Math.min(760, width), height: Math.min(620, height) },
  )
}

async function configure(options = {}, notify = true) {
  suspendedDesktopConfig = null
  const nextOptions = { ...options }
  if (nextOptions.desktop === true) {
    nextOptions.mode = 'vision'
    if (setup?.status?.().source === 'locked' || !defaultVisionSlot(config)) {
      throw Error('请先连接并解锁模型')
    }
    if (nextOptions.region === undefined && pendingWorkspaceRegion) {
      nextOptions.region = pendingWorkspaceRegion
      if (nextOptions.displayId == null && pendingWorkspaceDisplayId != null) {
        nextOptions.displayId = pendingWorkspaceDisplayId
      }
    }
  }
  const settings = executionSettings(nextOptions, config)
  const { region } = settings
  const defaultDesktopDisplayId =
    settings.desktop && settings.displayId == null && !region
      ? (resolveWakeDisplay({ screen, followCursor: true })?.id ?? null)
      : null
  const targetDisplay = settings.desktop
    ? resolveDisplay(screen, settings.displayId ?? region?.displayId ?? defaultDesktopDisplayId)
    : null
  if (targetDisplay) settings.displayId = targetDisplay.id
  if (region) {
    if (
      String(targetDisplay.id) !== String(region.displayId) ||
      targetDisplay.scaleFactor !== region.scale ||
      targetDisplay.bounds.width !== region.screenWidth ||
      targetDisplay.bounds.height !== region.screenHeight ||
      (region.screenX != null && targetDisplay.bounds.x !== region.screenX) ||
      (region.screenY != null && targetDisplay.bounds.y !== region.screenY)
    )
      throw Error('请重新框选屏幕区域')
    viewport(targetDisplay.bounds, region)
  }
  if (settings.desktop) {
    pendingWorkspaceRegion = region
    pendingWorkspaceDisplayId = settings.displayId
    if (trayController?.captureBlocked?.()) {
      dispose()
      suspendedDesktopConfig = { ...settings, desktop: true }
      session.config = { ...defaults }
      if (notify) send('configured', session.config)
      return { deferred: true }
    }
  }
  const wasDesktop = !!control
  dispose({ keepSpeech: true })
  let effectiveSettings = settings
  let portal
  let pending
  try {
    if (settings.desktop) {
      checkDesktopStart()
      if (process.platform === 'linux' && isWaylandSession() && !settings.dryRun) {
        pending = new AbortController()
        pending.targetDisplay = targetDisplay
        pendingPortal = pending
        portal = await openWaylandPortal(electron, targetDisplay, {
          signal: pending.signal,
          expectedDisplayId: targetDisplay.id,
          guide: settings.guide,
          promptStop: (trigger, signal) =>
            dialog.showMessageBox(win, {
              signal,
              buttons: ['Cancel'],
              cancelId: 0,
              message: `Press and release ${trigger} to enable pointer control`,
              detail:
                'You have one minute. After this check, pressing the shortcut again ends desktop control. Choose the same monitor in the sharing dialog.',
            }),
        })
        pending.signal.throwIfAborted()
        pendingPortal = null
        if (
          !sameDisplayMetrics(targetDisplay, portal.display) ||
          targetDisplay.rotation !== portal.display.rotation ||
          !waylandTargetUnchanged(portal.display)
        )
          throw Error('显示器已变化，请重新选择屏幕')
      }
      control = new Control(
        electron,
        win,
        {
          dryRun: settings.dryRun,
          localAx: settings.localAx && axSessionType() !== 'wayland',
          axTree: settings.axTree,
          displayId: targetDisplay.id,
          region,
          guide: settings.guide,
          timing,
          overlay: mark,
          locate: host.locate,
          focus: (id, noForeground) => {
            localAx.observeFocus(id)
            session.observeFocus(id, noForeground)
            controlNumbers.observeFocus(id)
          },
          scroll: () => {
            if (lastUndo) lastUndo = null
            yieldController.cancel('scroll')
            controlNumbers.notifyScroll()
          },
          dodgePanel: (act, padding) => {
            if (!capsuleShell || !control) return false
            return Boolean(
              capsuleShell.dodgeForTarget({
                action: act,
                area: control.area,
                sample: control.sample,
                padding,
              })?.moved,
            )
          },
          escape: escapeSession,
          user: (userEvent) => {
            const { onPanel, changedFocus, keyboardOnly } = userEvent
            if (changedFocus && !arranging) inputEpoch++
            const decision = classifyPointerTakeover({
              phase: session.state.phase,
              countdownMs: session.state.countdownMs,
              navigation: Boolean(session.task?.navigation || session.task?.observing),
              guide: Boolean(session.config.guide),
              moveTakeover: Boolean(session.config.moveTakeover),
              channel: 'foreground',
              ...userEvent,
            })
            if (session.state.phase === 'paused' && (changedFocus || (!onPanel && !userEvent.jitter)))
              yieldController.cancel('user-input')
            if (decision.action === 'ignore') return
            if (decision.action === 'stop') {
              yieldController.noteHardStop(decision.reason)
              return escapeSession()
            }
            if (keyboardOnly && ptt.isActive() && ptt.currentId() === globalPttController?.activeId())
              return ptt.keyboardTakeover()
            if (!onPanel && (changedFocus || turns.acoustic || (turns.current && !turns.current.committed)))
              supersedeSpeech()
            const taskId = session.task?.activity
            const taskVersion = session.task?.revisions?.length ?? 0
            const originController = session.controller
            const pauseReason =
              decision.reason === 'focus-change' ? '目标窗口已切换，请确认后继续' : '已暂停 · 检测到手动操作'
            const took = session.takeOver(pauseReason)
            if (took && taskId) {
              yieldController.beginYield({
                taskId,
                taskVersion,
                controller: originController,
                reason: decision.reason,
                autoResume: false,
                autoResumeEligible: decision.autoResumeEligible,
              })
            }
          },
          fault: (reason) => {
            closeSession()
            send('error', reason)
          },
          displayLost: (message) => exitDesktopForDisplay(message),
        },
        portal ? () => portal : undefined,
      )
      effectiveSettings = applyControlCapabilitiesToSettings(settings, control.capabilities)
      makePanel()
    } else if (wasDesktop) {
      makeStudio()
    }
    session.config = effectiveSettings
    controlNumbers.notifyLocalAxChanged(effectiveSettings.localAx === true)
    if (effectiveSettings.localAx || effectiveSettings.axTree) getAxCollector()?.warmup()
    else closeAxCollector()
  } catch (e) {
    portal?.close()
    if (pending?.signal.aborted && pendingPortal !== pending) throw Error('已取消 Wayland Portal 授权')
    dispose()
    makeStudio()
    session.config = { ...defaults }
    send('configured', session.config)
    throw e
  }
  if (notify) send('configured', effectiveSettings)
  const capabilityNotice = control?.capabilities?.warnings?.length ? control.capabilities.warnings.join('；') : ''
  session.update('idle', capabilityNotice)
  void wakeWarmup.wake()
}

async function startMic(options = false) {
  const inStudio = typeof options === 'object' && options !== null ? options.inStudio === true : options === true
  const isPtt = typeof options === 'object' && options !== null && options.ptt === true
  const isGlobalPtt = isPtt && options.global === true
  const pttId = isPtt ? options.pttId : null
  if (inStudio && (session.config.mode !== 'local' || control || session.config.guide || session.controller))
    throw Error('请先回到本地练习画布')
  if (isGlobalPtt && audio.inputOwner && audio.inputOwner.id !== 'local-mic') {
    throw Error('麦克风正被占用，请稍后重试')
  }
  resetBargeInOnset()
  if (mic || ptt.isActive()) stopMic('mic-restart')
  const run = ++voiceRun
  voiceReadiness.begin(run)
  if (isPtt) {
    const pointing =
      isGlobalPtt && !options.literal && control
        ? (holdPointedControl(session, controlNumbers, () => control, false) ?? {})
        : null
    ptt.begin(pttId, null, options.literal, pointing)
  }
  if (process.platform === 'darwin' && !(await systemPreferences.askForMediaAccess('microphone'))) {
    if (run !== voiceRun) return
    if (isPtt) ptt.cancel('mic-permission-denied')
    throw Error('麦克风权限未开启')
  }
  if (run !== voiceRun) return
  const active = activeSpeechConfig(session.config.speed)
  if (!active.ready) {
    if (isPtt && ptt.currentId() === pttId) ptt.cancel('voice-pack-missing')
    throw Error(
      active.pack === QWEN3_SPEECH_PACK
        ? '请先下载高精度离线语音包 (Qwen3-ASR)'
        : active.pack === MULTILINGUAL_SPEECH_PACK
          ? '请先下载多语言离线语音包'
          : '请先安装离线语音包',
    )
  }
  audio.claimInput({
    id: 'local-mic',
    stop: (reason) => stopMic(reason),
  })
  const streamingPack = Boolean(getSpeechPack(active.pack).streaming)
  bargeInOnset = new VoiceOnset()
  offlineOnsetId = streamingPack ? undefined : 0
  if (!isPtt && !inStudio && !streamingPack) {
    onset = new VoiceOnset(timing)
  }
  speech.start({
    path: active.path,
    speed: active.speed,
    pack: active.pack,
    language: active.language,
    lookahead: false,
    onError() {
      if (run !== voiceRun) return
      const message = '语音模型启动失败，请检查模型文件'
      if (!ptt.isActive() && !session.voiceHold && session.state.phase !== 'paused') return fault(message)
      stopMic('decoder-error')
      if (session.state.phase === 'paused') send('transcript', { text: message, hint: true, final: true })
      else send('error', message)
    },
    onReady() {
      if (run !== voiceRun || !mic) return
      voiceReadiness.markDecoderReady(run)
    },
    onUnrecognized(onsetId) {
      if (run !== voiceRun) return
      if (isPtt) ptt.unrecognized()
      else if (!inStudio) turns.local('', true, { offline: true, onsetId })
    },
    onText(text, final, onsetId) {
      if (run !== voiceRun || (!mic && !ptt.isActive())) return
      if (isPtt) {
        ptt.onTranscript(text, final, onsetId)
        return
      }
      if (inStudio) {
        send('studioTranscript', { text, final })
        return
      }
      onset?.transcript(final)
      turns.local(text, final, { offline: !streamingPack, onsetId, mode: session.config.mode })
    },
  })
  if (run !== voiceRun) return
  mic = true
  openedMicAt = performance.now()
  trayController?.refreshMenu()
  return 16000
}

async function commitPttMic(pttId) {
  if (ptt.currentId() !== pttId || ptt.state() !== 'holding') return { committed: false }
  const run = voiceRun
  testingMic = false
  mic = false
  openedMicAt = -Infinity
  onset = null
  bargeInOnset = null
  send('endMic')
  trayController?.refreshMenu()
  try {
    return await ptt.commit(pttId, { drain: () => speech.drain() })
  } finally {
    if (run === voiceRun) {
      audio.releaseInput('local-mic')
      ++voiceRun
      speech.stop()
    }
  }
}

function permissionHandlers() {
  const profile = win.webContents.session
  const audioOnly = (wc, permission, _origin, details) =>
    wc === win.webContents &&
    permission === 'media' &&
    (mic || testingMic || voiceTest.active) &&
    details?.mediaType !== 'video'
  profile.setPermissionCheckHandler(audioOnly)
  profile.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(!!(audioOnly(wc, permission) && details.mediaTypes?.every((t) => t === 'audio')))
  })
}

async function installSpeechPack(pack, { resume = true } = {}) {
  const args = [join(root, 'tools', 'voice-install.mjs'), '--pack', pack]
  if (resume !== false) args.push('--resume')
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', SKYDIVE_VOICE_INSTALL_IPC: '1' }
  const download = promisify(execFile)(process.execPath, args, {
    env,
    windowsHide: true,
    timeout: 900000,
    maxBuffer: 4 * 1024 * 1024,
  })
  installingChild = download.child
  createInterface({ input: download.child.stdout }).on('line', (line) => {
    const match = /^progress (\d+) (\d+)$/.exec(line)
    if (match) {
      voiceProgress = { received: Number(match[1]), total: Number(match[2]) }
      send('voiceProgress', voiceProgress)
    }
  })
  try {
    await download
  } catch (error) {
    if (error.code === 3) {
      return { voice: false, canceled: true }
    }
    throw Error('语音包下载失败，请检查网络连接与磁盘空间')
  } finally {
    if (installingChild === download.child) installingChild = null
  }
  const voice = resolveVoicePack(pack, speechResolveOpts())
  if (!voice) throw Error('请检查语音包路径')
  warmSpeech()
  return speechStatus()
}

function speechStatus() {
  const { list: speechPacks, byId, selection } = speechPacksSnapshot()
  const resolvedVoice = byId[selection.effectivePack]
  return {
    voice: selection.ready,
    speechState: speech.state,
    voiceSource: resolvedVoice?.source || null,
    speechPack: selection.effectivePack,
    speechRequestedPack: speechPack,
    speechLanguage: selection.language,
    speechPacks,
  }
}

function capabilities() {
  const axSupported = supportsAxTree()
  return {
    appVersion: app.getVersion(),
    connection: { ...setup.status(), hasSaved: setup.hasSaved() },
    macOnboarding: process.platform === 'darwin',
    updater: updater ? updater.status() : null,
    canInstallVoice: !config.voicePath,
    voiceDownload: installing ? voiceProgress : null,
    mode: session.config.mode,
    settings: session.config,
    workspaceRegion: pendingWorkspaceRegion,
    ...modelMenu(config),
    defaultVisionSlot: defaultVisionSlot(config),
    ...speechStatus(),
    speechWarmup: speechWarmupEnabled,
    hotkey: shortcut,
    shortcutConflicts,
    tray: trayController ? trayController.status() : null,
    globalPtt: globalPttController
      ? globalPttController.capability()
      : detectGlobalPttCapability({ platform: process.platform, env: process.env }),
    shortcuts: shortcutManager ? shortcutManager.status() : null,
    controlNumbers: axSupported,
    platform: process.platform,
    linuxSession:
      process.platform === 'linux'
        ? {
            wayland: isWaylandSession(process.env),
            emergencyStop: control?.capabilities?.backend === 'wayland-portal' && control.capabilities.emergencyStop,
            canRequestStop: isWaylandSession() && !isWaylandPortalDisabled(),
            portalDisabled: isWaylandPortalDisabled(process.env),
          }
        : null,
    controlCapabilities: control?.capabilities ?? null,
    displays: listDisplays(screen),
    capsule: capsuleShell ? capsuleShell.getState() : null,
    voiceReadiness: voiceReadiness.snapshot(),
    nativeOps: nativeOperationCapabilities(),
    axTree: {
      supported: axSupported,
      disabledByEnv: process.env.SKYDIVE_AX_TREE === '0',
      platform: process.platform,
      trusted: axSupported
        ? process.platform === 'darwin'
          ? Boolean(systemPreferences.isTrustedAccessibilityClient?.(false))
          : null
        : false,
      wayland: process.platform === 'linux' ? isWaylandSession(process.env) : false,
    },
  }
}

function setShortcutRecording(active) {
  const want = active === true
  if (recordingShortcuts === want) return recordingShortcuts
  recordingShortcuts = want
  if (want) void globalPttController?.cancel('recording-shortcuts')
  shortcutManager?.setSuspended(want)
  return recordingShortcuts
}

function canRestartForUpdate() {
  return (
    quitCleanup === 'idle' &&
    !control &&
    !selecting &&
    !pendingPortal &&
    !session.controller &&
    !session.task &&
    !mic &&
    !testingMic &&
    !audio.inputOwner &&
    !ptt.isActive() &&
    !recordingShortcuts &&
    !installing
  )
}

async function applyUpdate() {
  if (!canRestartForUpdate()) return { action: 'deferred' }
  const outcome = await updater.apply()
  if (outcome?.action === 'openExternal' && outcome.url) await shell.openExternal(outcome.url)
  return outcome
}

function windowControls() {
  const requestMacPermission = createMacPermissionRequest({
    systemPreferences,
    dialog,
    win,
    bundle: macBundle,
    available: () =>
      process.platform === 'darwin' &&
      !win.isDestroyed() &&
      win.isVisible() &&
      !trayController?.captureBlocked() &&
      !control &&
      !selecting &&
      !session.controller,
  })

  async function askPermission(data, op) {
    return await requestMacPermission(data?.kind, op === 'macReauthorize', data?.lang)
  }

  return {
    boot(data) {
      updateLanguage = data
      trayController?.setLanguage(data)
      if (!speechPrefsInitialized) speechLanguage = data === 'zh' ? 'zh' : 'en'
      return capabilities()
    },
    uiReady() {
      finishStartupShow()
      return true
    },
    expand() {
      if (!control) makeStudio()
    },
    macSurface(data) {
      if (process.platform !== 'darwin' || control || selecting) return
      makeStudio(data)
    },
    macHide() {
      if (process.platform === 'darwin') trayController?.hideToTray('mac-hide')
    },
    macReauthorize: askPermission,
    macRequestPermission: askPermission,
  }
}

function speechControls() {
  return {
    testMic(data) {
      testingMic = data === true && !mic && !audio.inputOwner && !control
      return testingMic
    },
    async voiceTest(data) {
      if (!Number.isSafeInteger(data?.id)) return false
      if (data.stop) return voiceTest.stop(data.id)
      if (!activeSpeechConfig().ready) return 'missing'
      return await voiceTest.start(data.id)
    },
    setSpeechPrefs(data) {
      let speechChanged = false
      if (data && typeof data === 'object') {
        if (typeof data.speechPack === 'string') {
          const nextPack = normalizeSpeechPackId(data.speechPack, speechPack ?? DEFAULT_SPEECH_PACK)
          if (nextPack !== speechPack) {
            speechPack = nextPack
            speechChanged = true
          }
          speechPrefsInitialized = true
        }
        if (typeof data.speechLanguage === 'string') {
          const nextLang = normalizeSpeechLanguage(data.speechLanguage, speechLanguage)
          if (nextLang !== speechLanguage) {
            speechLanguage = nextLang
            speechChanged = true
          }
          speechPrefsInitialized = true
        }
        if (speechChanged) {
          if (voiceTest.active) voiceTest.stop(undefined, { cancelled: true })
          if (mic || ptt.isActive()) stopMic('speech-switch')
          if (!activeSpeechConfig().ready) speech.close()
          else if (speechWarmupEnabled && (control || practiceReady)) warmSpeech()
        }
      }
      return {
        speechWarmup: speechWarmupEnabled,
        ...speechStatus(),
      }
    },
  }
}

function supportControls() {
  return {
    async permissions() {
      return await setupPermissions({ systemPreferences, macBundle })
    },
    async checkUpdate(data) {
      return await updater.check({
        sourceId: typeof data?.sourceId === 'string' ? data.sourceId : undefined,
        resume: data?.resume !== false,
      })
    },
    cancelUpdate(data) {
      return updater.cancel({ discardPartial: Boolean(data?.discardPartial) })
    },
    acknowledgeUpgrade() {
      return updater.acknowledgeUpgrade()
    },
    listUpdateSources() {
      return updater.listSources()
    },
    setUpdateSource(data) {
      return updater.setSource(data?.sourceId)
    },
    async importOfflineUpdate() {
      return await pickOfflineUpdate({
        updater,
        language: updateLanguage,
        show: (options) => dialog.showOpenDialog(win, options),
      })
    },
    cancelVoiceInstall() {
      if (!installingChild || voiceProgress === null) return { cancelled: false }
      installingChild.stdin.end()
      return { cancelled: true }
    },
    async openPractice() {
      const result = await openPractice(session, configure)
      if (result.ok && process.platform === 'darwin') makeStudio()
      return result
    },
    setHotkey(data) {
      setShortcutRecording(false)
      return shortcutManager.setHotkey(data?.hotkey)
    },
    setAutoUpdate(data) {
      return updater.setAutoCheck(Boolean(data))
    },
    async applyUpdate() {
      const outcome = await applyUpdate()
      if (outcome?.action === 'deferred') throw Error('请先结束当前任务或录音，再重试更新')
      return updater.status()
    },
    revealMacApp() {
      if (macBundle) shell.showItemInFolder(macBundle)
    },
    async openSettings(data) {
      if (process.platform === 'win32' && data === 'microphone')
        await shell.openExternal('ms-settings:privacy-microphone')
      if (process.platform === 'darwin' && Object.hasOwn(MAC_SETTINGS_URLS, data))
        await shell.openExternal(MAC_SETTINGS_URLS[data])
      if (
        process.platform === 'darwin' &&
        typeof data === 'string' &&
        Object.values(MAC_SETTINGS_URLS).includes(data)
      ) {
        await shell.openExternal(data)
      }
    },
    async openApiKeys(data) {
      if (data === 'openai') await shell.openExternal('https://platform.openai.com/api-keys')
      if (data === 'deepseek') await shell.openExternal('https://platform.deepseek.com/api_keys')
      if (data === 'gemini') await shell.openExternal('https://aistudio.google.com/apikey')
      if (data === 'anthropic') await shell.openExternal('https://console.anthropic.com/settings/keys')
      if (data === 'kimi') await shell.openExternal('https://platform.moonshot.cn/console/api-keys')
      if (data === 'glm') await shell.openExternal('https://open.bigmodel.cn/usercenter/apikeys')
      if (data === 'doubao')
        await shell.openExternal('https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey')
      if (data === 'openrouter') await shell.openExternal('https://openrouter.ai/keys')
      if (data === 'nvidia')
        await shell.openExternal('https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b')
    },
  }
}

function modelsControls() {
  let probing = false
  let verifiedLocal = null
  const localProbeId = ({ provider, baseUrl, model, token }) =>
    digest(JSON.stringify([provider, baseUrl, model, token]))
  let discovering = null

  async function testProvider(data) {
    if (control || selecting) throw Error('请先退出桌面控制')
    if (probing) return 'busy'
    probing = true
    try {
      verifiedLocal = null
      const code = await probeConnection(data)
      if (code === 'vision' && (data.provider === 'ollama' || data.provider === 'lmstudio')) {
        verifiedLocal = localProbeId(data)
      }
      return code
    } finally {
      probing = false
    }
  }

  async function changeConnection(data, op) {
    const wasDesktop = Boolean(control && session.config.desktop)
    const prevDesktopSettings = wasDesktop ? { ...session.config } : null
    if (selecting) throw Error('请先完成屏幕框选')
    if (wasDesktop) {
      dispose({ keepSpeech: true })
      session.config = { ...defaults }
    }
    if (
      op === 'saveConnection' &&
      (data.provider === 'ollama' || data.provider === 'lmstudio') &&
      verifiedLocal !== localProbeId(data)
    )
      throw Error('Test this local model with an image before saving.')
    verifiedLocal = null
    closeCodexRuntime()
    closeCliRuntime()
    if (op === 'saveConnection') setup.save(data)
    else if (op === 'unlockConnection') setup.unlock()
    else setup.clear()
    syncConfig(setup.config)
    if (wasDesktop && op !== 'clearConnection' && defaultVisionSlot(config)) {
      await configure(
        {
          ...prevDesktopSettings,
          desktop: true,
          mode: 'vision',
          modelSlot: defaultVisionSlot(config),
        },
        true,
      )
    } else {
      if (wasDesktop) makeStudio()
      await configure({ ...defaults }, wasDesktop)
    }
    return capabilities()
  }

  async function loadVoice(data) {
    if (installing) return await installing
    const mode = typeof data === 'string' ? data : data?.mode
    if (mode === 'watch') return speechStatus()
    const pack = parseSpeechPackId(data?.pack ?? speechPack ?? DEFAULT_SPEECH_PACK)
    if (!pack) throw Error('不支持的语音包')
    if (resolveVoicePack(pack, speechResolveOpts())) return speechStatus()
    if (selecting || config.voicePath) throw Error('请检查语音包路径')
    voiceProgress = ''
    installing = installSpeechPack(pack, {
      resume: data?.resume !== false,
    }).finally(() => {
      installing = null
      voiceProgress = ''
    })
    return await installing
  }

  return {
    async discoverLocalModels() {
      if (selecting) throw Error('请先完成屏幕框选')
      if (!discovering) {
        discovering = discoverLocalModels().finally(() => {
          discovering = null
        })
      }
      return await discovering
    },
    reloadLanguage() {
      if (control || selecting) return
      dispose()
      session.config = { ...defaults }
      win.webContents.reload()
    },
    async codexPrepare(data) {
      if (selecting) throw Error('请先完成屏幕框选')
      if (!codexBootstrap) return { ok: false, code: 'unsupportedPlatform' }
      const res = await codexBootstrap.prepare({
        useMirrors: data === 'mirrors',
        onProgress: (progress) => send('codexProgress', progress),
      })
      return res.ok
        ? { ok: true, version: res.version, source: res.source, tag: res.tag }
        : { ok: false, code: res.code || 'downloadFailed', offerMirrors: res.offerMirrors === true }
    },
    async codexImportArchive() {
      if (selecting) throw Error('请先完成屏幕框选')
      if (!codexBootstrap) return { ok: false, code: 'unsupportedPlatform' }
      const asset = codexBootstrap.assetInfo()
      const extensions = asset?.archiveType === 'zip' ? ['zip'] : ['gz', 'tgz']
      const picked = await dialog.showOpenDialog(win, {
        properties: ['openFile'],
        filters: [{ name: 'Codex Archive', extensions }],
      })
      if (picked.canceled || !picked.filePaths?.[0]) return { ok: false, code: 'cancelled' }
      const res = await codexBootstrap.importArchive(picked.filePaths[0], {
        onProgress: (progress) => send('codexProgress', progress),
      })
      return res.ok
        ? { ok: true, version: res.version, source: res.source, tag: res.tag }
        : { ok: false, code: res.code || 'checksumMismatch' }
    },
    codexCancelPrepare() {
      return codexBootstrap ? codexBootstrap.cancel() : false
    },
    async codexStatus() {
      return await readCodexStatus()
    },
    async codexLogin() {
      if (selecting) throw Error('请先完成屏幕框选')
      return await startCodexLogin({
        onAuthUrl: (url) => shell.openExternal(url),
      })
    },
    codexCancelLogin() {
      return cancelCodexLogin()
    },
    async cliStatus(data) {
      const cliProvider = typeof data === 'string' ? data : data?.provider
      return await readCliStatus(cliProvider)
    },
    async cliLogin(data) {
      if (selecting) throw Error('请先完成屏幕框选')
      const cliProvider = typeof data === 'string' ? data : data?.provider
      return await startCliLogin(cliProvider, {
        onAuthUrl: (url) => shell.openExternal(url),
      })
    },
    cliCancelLogin() {
      return cancelCliLogin()
    },
    testConnection: testProvider,
    clearConnection: changeConnection,
    saveConnection: changeConnection,
    unlockConnection: changeConnection,
    installVoice: loadVoice,
  }
}

function displayControls() {
  return {
    displays() {
      return listDisplays(screen)
    },
    async selectRegion(data) {
      const picked = await chooseRegion(data)
      if (!picked) return null
      if (picked.fullScreen) {
        pendingWorkspaceRegion = null
        pendingWorkspaceDisplayId = picked.displayId ?? null
        return { fullScreen: true, displayId: picked.displayId ?? null }
      }
      pendingWorkspaceRegion = picked
      pendingWorkspaceDisplayId = picked.displayId ?? null
      return picked
    },
    layout(data) {
      if (control && Number.isFinite(data)) {
        if (capsuleShell) {
          capsuleShell.resizeForContent({ contentHeight: Math.ceil(data) })
          return
        }
        const area = (control?.display ?? screen.getPrimaryDisplay()).workArea
        const bounds = win.getBounds()
        const height = Math.min(area.height, Math.max(FULL_PANEL_MIN_HEIGHT, Math.ceil(data)))
        if (height !== bounds.height) {
          applyPanelBounds(win, {
            ...bounds,
            height,
            y: Math.min(bounds.y, area.y + area.height - height),
          })
          refreshPanelOrder()
        }
      }
    },
    anchors(data) {
      geometry = data
      practiceReady = true
      warmSpeech(session.config.speed)
    },
    async configure(data) {
      await configure(data)
    },
    async localAxSnapshot(data) {
      return await localAx.snapshot(data && typeof data === 'object' ? data : {})
    },
    async localAxHitTest(data) {
      return await localAx.hitTest(data && typeof data === 'object' ? data : {})
    },
    localAxState() {
      return localAx.getCached()
    },
    localAxClear() {
      localAx.clear()
      return true
    },
  }
}

function tasksControls() {
  return {
    async submit(data) {
      if (typeof data === 'string' && (/^\s*\/app\b/i.test(data) || layoutCommand(data))) {
        return await arrangeWindow(data)
      }
      if (typeof data === 'string' && /^\s*\/undo\b/i.test(data)) {
        if (data.trim().toLowerCase() !== '/undo') throw Error('请输入 /undo')
        return await undoLast()
      }
      if (typeof data === 'string' && /^\s*\/(?:watch|提醒)/i.test(data)) {
        const { region, ocrLang } = session.config
        const owner = control
        if (!owner || !region || selecting) throw Error('请先框选状态栏工作区')
        supersedeSpeech()
        return session.observeRegion(async (signal) => {
          function check() {
            signal.throwIfAborted()
            if (owner !== control || region !== session.config.region || trayController?.captureBlocked())
              throw Error('共享范围已更改')
          }
          const result = await watchRegion(data, signal, {
            capture: (s) => {
              check()
              return image(s)
            },
            scan: (frame, s) => ocr.scan(frame, s, ocrLang),
          })
          check()
          const body = { success: '选区出现成功文字', failure: '选区出现失败文字', timeout: '选区提醒已超时' }[result]
          if (electron.Notification.isSupported()) new electron.Notification({ title: 'Open Skydive', body }).show()
          return body
        })
      }
      if (typeof data === 'string' && /^\s*\/budget\b/i.test(data)) {
        if (session.config.mode !== 'vision' || mic || ptt.isActive())
          throw Error('请在视觉模式下用文字设置任务预算')
        const options = parseBudget(data)
        supersedeSpeech()
        return session.budgetCommand(options)
      }
      if (typeof data === 'string') {
        supersedeSpeech()
        await routeFinalUtterance(data, { voice: false, replacePaused: true })
      }
    },
  }
}

function workflowsControls() {
  return {
    workflowList() {
      return workflowStore ? workflowStore.list() : []
    },
    workflowLastDraft() {
      return session.lastCompletedTask ? extractWorkflowDraft(session.lastCompletedTask) : null
    },
    workflowSave(data) {
      if (!workflowStore) throw Error('工作流存储未初始化')
      const saved = workflowStore.save(data)
      send('workflowsChanged', workflowStore.list())
      return saved
    },
    workflowDelete(data) {
      if (!workflowStore) throw Error('工作流存储未初始化')
      const removed = workflowStore.remove(data)
      send('workflowsChanged', removed.workflows)
      return removed
    },
    workflowRun(data) {
      if (!workflowRunner) throw Error('工作流运行器未初始化')
      supersedeSpeech()
      const res = data?.fromPending
        ? workflowRunner.submitPendingParams({
            id: data.id,
            params: data.params,
            voice: data.voice === true,
          })
        : workflowRunner.trigger(data?.id, {
            providedParams: data?.params || {},
            voice: data?.voice === true,
            source: data?.source || 'ui',
          })
      return {
        status: res.status,
        workflow: res.workflow,
        ...(res.missing ? { missing: res.missing } : {}),
        voice: res.voice === true,
      }
    },
    workflowDisambiguate(data) {
      if (!data?.candidateId) throw Error('请选择要操作的目标控件')
      session.resolveWorkflowDisambiguation(data.candidateId)
      return { ok: true }
    },
    workflowCancelPending() {
      workflowRunner?.cancelPendingParams()
      return { ok: true }
    },
  }
}

function sharingControls() {
  return {
    controlNumbers(data) {
      grid.clear()
      return session.changeControlNumbers(data?.action)
    },
    yieldCancel(data) {
      yieldController.cancel('user-cancelled', { yieldId: data?.yieldId })
      return { ok: true, state: publicYieldState(yieldController.getState()) }
    },
    yieldState() {
      return publicYieldState(yieldController.getState())
    },
  }
}

function widgetsControls() {
  return {
    capsuleMode(data) {
      if (!capsuleShell) return null
      if (data === 'capsule') return capsuleShell.narrowToCapsule().state
      if (data === 'panel') return capsuleShell.expandToPanel().state
      if (data === 'tray') return capsuleShell.hideToTray('renderer-capsule-tray')
      return capsuleShell.toggleCapsuleMode().state
    },
    capsuleLayout(data) {
      if (!capsuleShell) return null
      return capsuleShell.resizeForContent({
        contentHeight: Number(data?.height) || 0,
        popoverHeight: Number(data?.popoverHeight) || 0,
        width: Number(data?.width) || null,
      })
    },
    capsulePrefs(data) {
      if (!capsuleLayout) return null
      return capsuleLayout.setPreferences(data)
    },
    capsuleStatus() {
      return capsuleShell ? capsuleShell.getState() : null
    },
    micState(data) {
      const ev = data?.event
      const run = Number.isInteger(data?.run) ? data.run : voiceRun
      if (ev === 'opened') {
        voiceReadiness.markMicOpened(run, {
          deviceId: data?.deviceId,
          label: data?.label,
          muted: Boolean(data?.muted),
          trackCount: Number.isInteger(data?.trackCount) ? data.trackCount : 1,
        })
      } else if (ev === 'muted') {
        voiceReadiness.markTrackMuted(run, true)
      } else if (ev === 'unmuted') {
        voiceReadiness.markTrackMuted(run, false)
      } else if (ev === 'reconnecting') {
        voiceReadiness.markReconnecting(run, data?.reason || 'device-lost')
        stableFinal.reset('device-lost')
      } else if (ev === 'reconnected') {
        voiceReadiness.markReconnected(run, {
          deviceId: data?.deviceId,
          label: data?.label,
          muted: Boolean(data?.muted),
          trackCount: Number.isInteger(data?.trackCount) ? data.trackCount : 1,
        })
      } else if (ev === 'disconnected' || ev === 'error') {
        voiceReadiness.markDeviceDisconnected(run, data?.reason || data?.errorMessage || ev)
        stableFinal.reset('device-lost')
      }
      return voiceReadiness.snapshot()
    },
  }
}

function documentsControls() {
  return {
    nativeOpsCapabilities() {
      return nativeOperationCapabilities()
    },
    async nativeOps(data) {
      const owner = await confirmNativeOperation(data)
      const deps = {
        platform: process.platform,
        control: owner,
        assertUnlocked: () => owner.assertUnlocked(),
        signal: owner.abortController.signal,
        allowedRoots: data?.files,
      }
      const nativeAction = data?.action
      if (nativeAction === 'fileDrop') {
        return await performFileDrop(
          {
            ...data,
            area: control.area,
            panels: win && !win.isDestroyed() ? [win.getBounds()] : [],
            protectedRects: session.task?.axContext?.protectedRects ?? [],
          },
          deps,
        )
      }
      if (nativeAction === 'selectMenu') return await selectMenuItem(data, deps)
      if (nativeAction === 'navigatePopup') return await navigatePopupMenu(data, deps)
      if (nativeAction === 'openFileDialog') return await openFileViaDialog(data, deps)
      if (nativeAction === 'saveFileDialog') {
        return await saveFileViaDialog(
          { ...data, overwrite: data?.overwrite === 'confirmed' ? 'confirmed' : false },
          deps,
        )
      }
      if (nativeAction === 'commitEdit') return await commitAndVerifyEdit(data, deps)
      if (nativeAction === 'verifyClose') return await verifyAfterWindowClose(data, deps)
      throw Error('不支持的原生文件操作')
    },
  }
}

function actionsControls() {
  return {
    erase() {
      grid.clear()
      controlNumbers.invalidate('cleared')
      mark({ name: 'clear' })
    },
    stop() {
      yieldController?.noteHardStop?.('user-stopped')
      followUpRouter?.cancel?.('user-stopped', { pauseIfActive: false })
      pendingPortal?.abort()
      controlNumbers.invalidate('stopped')
      stopMic('stop')
      session.stop()
      mark({ name: 'clear' })
    },
    escape() {
      pendingPortal?.abort()
      if (!control || !control.capabilities?.keyState) escapeSession()
    },
    exit() {
      exitControl()
    },
    async mic(data) {
      if (data && typeof data === 'object') {
        if (data.action === 'mute') {
          stopMic('ipc-stop', { mute: true })
          return
        }
        if (data.action === 'commit') return await commitPttMic(data.pttId)
        if (data.action === 'cancel') {
          if (!ptt.isActive() || ptt.currentId() !== data.pttId) return { cancelled: false }
          stopMic(data.reason || 'ptt-cancel')
          return { cancelled: true }
        }
        if (data.ptt === true) {
          return await startMic({ ptt: true, pttId: data.pttId })
        }
      }
      if (data === true || data === 'studio') return await startMic(data === 'studio')
      stopMic('ipc-stop')
    },
  }
}

function systemControls() {
  return {
    setTrayPreferences(data) {
      return trayController ? trayController.setPreferences(data) : null
    },
    hideToTray() {
      return trayController ? trayController.hideToTray('renderer-hide') : false
    },
    trayStatus() {
      return trayController ? trayController.status() : null
    },
    getShortcuts() {
      return {
        shortcuts: shortcutManager ? shortcutManager.status() : null,
        globalPtt: globalPttController
          ? globalPttController.capability()
          : detectGlobalPttCapability({ platform: process.platform, env: process.env }),
        hotkey: shortcut,
        shortcutConflicts,
        controlNumbers: supportsAxTree(),
      }
    },
    setShortcuts(data) {
      if (!shortcutManager) return { ok: false, error: '快捷键管理未就绪' }
      setShortcutRecording(false)
      const result = shortcutManager.update(data, { rollbackOnConflict: true })
      return {
        ...result,
        globalPtt: globalPttController ? globalPttController.capability() : null,
        hotkey: shortcut,
        shortcutConflicts,
      }
    },
    resetShortcuts() {
      if (!shortcutManager) return { ok: false, error: '快捷键管理未就绪' }
      setShortcutRecording(false)
      const result = shortcutManager.reset()
      return {
        ...result,
        globalPtt: globalPttController ? globalPttController.capability() : null,
        hotkey: shortcut,
        shortcutConflicts,
      }
    },
    setShortcutRecording(data) {
      return setShortcutRecording(data === true)
    },
    async globalPttEvent(data) {
      if (!globalPttController || !data || typeof data !== 'object') return false
      if (data.action === 'mic-lost' || data.action === 'mic-error' || data.action === 'cancel') {
        return await globalPttController.cancel(data.reason || data.action, data.pttId ?? undefined)
      }
      return false
    },
  }
}

function lifecycleControls() {
  return {
    review(data) {
      if (
        data.accept === true &&
        data.id === session.approval?.id &&
        process.platform === 'win32' &&
        control?.focusState().panel
      )
        control.observe()
      session.review(data.id, data.accept === true, { verifyInput: data.verifyInput === true })
    },
    pause() {
      yieldController?.cancel?.('manual-pause')
      supersedeSpeech()
      session.takeOver()
    },
    resume() {
      yieldController?.cancel?.('manual-resume')
      supersedeSpeech()
      session.resume()
    },
    fault(data) {
      fault(String(data).slice(0, 180))
    },
    reset() {
      stopMic('reset')
      session.forget()
    },
    quit() {
      if (trayController?.status().trayEnabled) win.close()
      else if (trayController) trayController.quit()
      else app.quit()
    },
    quitApp() {
      if (trayController) trayController.quit()
      else app.quit()
    },
    minimize() {
      if (!control) win.minimize()
    },
    maximize() {
      if (!control) win.isMaximized() ? win.unmaximize() : win.maximize()
    },
  }
}

function createControlHandlers() {
  return Object.assign(
    Object.create(null),
    windowControls(),
    speechControls(),
    supportControls(),
    modelsControls(),
    displayControls(),
    tasksControls(),
    workflowsControls(),
    sharingControls(),
    widgetsControls(),
    documentsControls(),
    actionsControls(),
    systemControls(),
    lifecycleControls(),
  )
}

function register() {
  const handlers = createControlHandlers()
  const valid = (e) =>
    !win.isDestroyed() &&
    e.sender === win.webContents &&
    e.senderFrame === win.webContents.mainFrame &&
    sameWindowUrl(e.senderFrame.url, winURL)
  ipcMain.on('reply', (e, id, value) => {
    if (valid(e)) requests.get(id)?.(value)
  })
  ipcMain.on('pcm', (e, chunk, testId) => {
    if (!valid(e) || !(chunk instanceof Float32Array) || chunk.length > 2400) return
    if (testId !== undefined) return voiceTest.push(testId, chunk)
    if (!mic || audio.inputOwner?.id !== 'local-mic') return
    const pcmFrame = voiceReadiness.observePcm(chunk, voiceRun)
    if (pcmFrame?.speechActive && session.task) {
      followUpRouter?.freeze?.('speech')
    }
    let onsetId
    const bargeOnset = bargeInOnset?.push(chunk)
    if (bargeOnset) yieldController.cancel('voice-input')
    if (bargeOnset && !onset && !ptt.isActive() && (turns.followUp || turns.discardSegment)) turns.onset()
    if (onset?.push(chunk)) {
      const { task, controller } = session
      const runId = task?.runId
      const active = (afterTakeover = false) =>
        session.task === task &&
        task?.runId === runId &&
        (afterTakeover ? session.state.phase === 'paused' && !session.controller : session.controller === controller)
      if (offlineOnsetId !== undefined) {
        onsetId = ++offlineOnsetId
        if (turns.onset(active, { streaming: false, onsetId })) onset.held()
      } else if (controller) {
        if (turns.onset(active)) onset.held()
      } else if (turns.followUp || turns.discardSegment) {
        turns.onset()
      }
    }
    if (bargeOnset && ptt.isActive()) onsetId = ptt.onset()
    speech.push(chunk, onsetId)
  })
  ipcMain.handle('control', async (e, op, data) => {
    if (!valid(e)) return
    try {
      if (
        trayController?.captureBlocked() &&
        ([
          'configure',
          'openPractice',
          'submit',
          'controlNumbers',
          'selectRegion',
          'resume',
          'workflowRun',
          'workflowDisambiguate',
          'nativeOps',
        ].includes(op) ||
          (op === 'voiceTest' && !data?.stop) ||
          (op === 'testMic' && data) ||
          (op === 'mic' && data && data.action !== 'cancel' && data.action !== 'mute'))
      )
        throw Error('应用已暂停，请先唤出窗口')
      if (typeof op === 'string') return await handlers[op]?.(data, op)
    } catch (e) {
      return { error: e.message }
    }
  })
}

if (!primaryInstance) app.quit()
else
  app.whenReady().then(async () => {
    const userDataDir = app.getPath('userData')
    setCodexUserDataDir(userDataDir)
    codexBootstrap = createCodexBootstrapController({ userDataDir })
    setup = createSetup({ safeStorage: electron.safeStorage, directory: userDataDir, base })
    workflowStore = createWorkflowStore({ directory: userDataDir })
    workflowRunner = createWorkflowRunner({
      session,
      store: workflowStore,
      getConfig: () => session.config,
      hasControl: () => Boolean(control),
      assertDisplay: () => control?.assertDisplay(),
      getArea: () => control?.area ?? null,
      getFocusToken: focusToken,
      getFocusName: (token) => control?.driver?.focusName?.(token),
      getLocalAx: () => localAx,
      getCanvasControls: (signal) => request('controls', null, signal),
      locateOcr: (cmd, signal) => host.locate(cmd, signal),
      hasAuthorizedVisionModel: () => {
        if (session.config.mode !== 'vision') return false
        try {
          const provider = selectModel(config, session.config.modelSlot)
          return Boolean(provider && !provider.textOnly)
        } catch {
          return false
        }
      },
      async relocateWithVision({ step, task, signal }) {
        const cfg = task.config
        const provider = selectModel(config, cfg.modelSlot)
        const frame = await image(signal, cfg.speed === 'fast' && !cfg.localOcr)
        signal.throwIfAborted()
        const planner = nativePlanner(cfg.modelSlot, provider)
        const actions = await planner(task, frame, signal)
        signal.throwIfAborted()
        const match = Array.isArray(actions) && actions.length === 1 && actions[0].name === step.name ? actions[0] : null
        if (!match) {
          return {
            status: 'pause',
            reason: 'target_not_found',
            message: `视觉定位未能确认目标“${step.target || step.name}”，已暂停重放。`,
          }
        }
        return { status: 'ready', action: match, controlLabel: step.target || '' }
      },
      async captureEvidence(signal) {
        if (!control) return null
        const frame = await image(signal, session.config.speed === 'fast' && !session.config.localOcr)
        return visualEvidence(electron.nativeImage, frame)
      },
      compareEvidence,
      onEvent: (op, value) => send(op, value),
    })

    updater = createUpdater({
      currentVersion: app.getVersion(),
      directory: userDataDir,
      isPackaged,
      canRestart: canRestartForUpdate,
      isPromptOpen: () => updatePrompt?.presenting,
      relaunch: (execPath) => app.relaunch({ execPath }),
      onStatus: (status) => {
        send('updateStatus', status)
        if (status.automaticOffer) updatePrompt?.schedule()
        if (updatePrompt && !win.isDestroyed()) {
          win.setProgressBar(status.phase === 'downloading' ? (status.progress ?? 101) / 100 : -1)
        }
      },
      quit: () => app.quit(),
    })
    if (isPackaged) {
      updatePrompt = createUpdatePrompt({
        status: updater.status,
        language: () => updateLanguage,
        available: () =>
          !win.isDestroyed() &&
          win.isVisible() &&
          win.isFocused() &&
          !trayController?.captureBlocked() &&
          canRestartForUpdate(),
        show: (options) => dialog.showMessageBox(win, options),
        apply: applyUpdate,
        dismiss: updater.dismissOffer,
      })
    }

    syncConfig(setup.config)
    Menu.setApplicationMenu(
      process.platform === 'darwin'
        ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
        : null,
    )
    win = new BrowserWindow({
      icon: join(root, 'assets/icon.png'),
      width: 760,
      height: 620,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      hasShadow: false,
      webPreferences: prefs('preload.cjs'),
    })
    restrict(win)
    if (process.platform === 'win32') {
      let watch
      const stopWatching = () => {
        clearInterval(watch)
        watch = null
      }
      win.on('blur', () => {
        if (watch || !control) return
        watch = setInterval(() => {
          if (!control) return stopWatching()
          checkPanelOrder(maintainWindowsPanel)
        }, 400)
        watch.unref()
      })
      for (const event of ['focus', 'hide', 'minimize', 'closed']) win.on(event, stopWatching)
    }

    makeStudio(process.platform === 'darwin' ? 'intro' : undefined)
    permissionHandlers()
    register()

    trayController = createTrayController({
      electron,
      app,
      directory: userDataDir,
      iconPath: join(root, 'assets/icon.png'),
      platform: process.platform,
      argv: process.argv,
      en: !String(app.getLocale?.() || '').toLowerCase().startsWith('zh'),
      hooks: {
        getWindow: () => win,
        isSelecting: () => !!selecting,
        hasGlobalShortcut: () => Boolean(shortcut),
        onStopAll: (reason) => suspendCapture(reason),
        onRevealWindow: () => {
          if (wakingDesktopPromise) return
          if (suspendedDesktopConfig) {
            void wakeFromBackground({ expand: true, fromTrayReveal: true })
            return
          }
          revealWindow(win)
        },
        onSelectWorkspace: () => {
          void (async () => {
            try {
              const baseDesktopConfig =
                control || session.config.desktop ? session.config : suspendedDesktopConfig
              const picked = await chooseRegion({
                language: updateLanguage,
                displayId:
                  control?.display?.id ??
                  baseDesktopConfig?.displayId ??
                  pendingWorkspaceDisplayId ??
                  null,
              })
              if (!picked) return
              const nextRegion = picked.fullScreen ? null : picked
              const nextDisplayId = picked.displayId ?? baseDesktopConfig?.displayId ?? null
              pendingWorkspaceRegion = nextRegion
              pendingWorkspaceDisplayId = nextDisplayId
              if (baseDesktopConfig) {
                suspendedDesktopConfig = null
                if (trayController?.isHidden?.()) trayController.reveal()
                await configure({
                  ...baseDesktopConfig,
                  desktop: true,
                  mode: 'vision',
                  displayId: nextDisplayId,
                  region: nextRegion,
                })
                capsuleShell?.wake?.({ expand: true })
              } else {
                send('workspaceRegionChanged', { region: nextRegion, displayId: nextDisplayId })
              }
            } catch (err) {
              send('error', err?.message || String(err))
            }
          })()
        },
        onOpenSettings: () => {
          void (async () => {
            if (wakingDesktopPromise) {
              await wakingDesktopPromise
            } else if (suspendedDesktopConfig) {
              await wakeFromBackground({ expand: true })
            } else if (control) {
              capsuleShell?.wake?.({ expand: true })
            } else {
              revealWindow(win)
            }
            send('openSettings', { fromTray: true })
          })()
        },
        onStatusChange: (status) => send('trayStatus', status),
        onQuit: () => app.quit(),
      },
    })

    capsuleLayout = createCapsuleLayoutManager({
      screen,
      directory: userDataDir,
      platform: process.platform,
    })
    const isDockPanelActive = () => Boolean(control)
    let capsuleDragWatch
    capsuleShell = createCapsuleShellController({
      layoutManager: capsuleLayout,
      trayController,
      getWindow: () => win,
      getControlDisplay: () => control?.display ?? null,
      isSelecting: () => !!selecting,
      isPanelSurfaceActive: isDockPanelActive,
      platform: process.platform,
      onModeChange: (state) => {
        if (state.mode === 'tray') capsuleDragWatch?.cancel()
        send('capsuleState', state)
        trayController?.refreshMenu()
      },
      onLayoutApplied: () => refreshPanelOrder(),
    })
    const isX11Session = process.platform === 'linux' && !isWaylandSession()
    const isMacSession = process.platform === 'darwin'
    capsuleDragWatch = watchCapsuleDrag(win, {
      x11: isX11Session,
      darwin: isMacSession,
      isActive: () => isDockPanelActive() && !selecting && capsuleShell?.getState().mode !== 'tray',
      primaryDown: isMacSession ? readMacPrimaryButton : readX11PrimaryButton,
      onDragEnd: (bounds) => {
        const remembered = capsuleShell.handleUserDragEnd(bounds)
        if (
          remembered?.display?.id != null &&
          control &&
          String(remembered.display.id) !== String(control.display?.id) &&
          !isDisplayFollowBusy()
        ) {
          switchActiveDisplay(remembered.display.id, { preservePanelBounds: true, reason: 'drag-follow' })
        }
        return remembered
      },
    })

    const toggleShortcutHandler = () => {
      if (!win || win.isDestroyed() || selecting || recordingShortcuts) return
      if (win.isVisible() && !win.isMinimized() && !trayController.isHidden()) {
        if (process.platform === 'darwin' || trayController.status().trayEnabled) {
          capsuleShell.hideToTray('shortcut-toggle')
        } else {
          closeSession()
          if (win.isVisible()) win.hide()
        }
      } else if (suspendedDesktopConfig) {
        void wakeFromBackground({ expand: true })
      } else {
        followCursorDisplayIfUnlocked('shortcut-wake-follow')
        capsuleShell.wake({ expand: true })
      }
    }

    globalPttController = createGlobalPttController({
      platform: process.platform,
      env: process.env,
      isScreenLocked: () =>
        electron.powerMonitor.getSystemIdleState(1) === 'locked' ||
        (process.platform === 'darwin' && macScreenLocked()),
      isCaptureBlocked: () => Boolean(trayController?.captureBlocked() || selecting || recordingShortcuts),
      hasVoicePack: () => activeSpeechConfig().ready,
      onStart: async (pttId) => {
        if (!win || win.isDestroyed() || selecting || recordingShortcuts || (!control && !practiceReady)) {
          return false
        }
        const sampleRate = await startMic({ ptt: true, pttId, global: true })
        if (!sampleRate) return false
        send('globalPttStart', { pttId, sampleRate })
        return true
      },
      onCommit: async (pttId) => await commitPttMic(pttId),
      onCancel: async (reason, pttId) => {
        if (ptt.currentId() === pttId) stopMic(reason)
      },
      onBlocked: (reason, detail) => {
        send('globalPttBlocked', { reason, detail })
      },
      onStateChange: (next) => {
        send('globalPttState', next)
        trayController?.refreshMenu()
      },
    })

    const syncShortcutState = (st) => {
      shortcut = st.registered.toggle || ''
      shortcutConflicts = {
        toggle: st.conflicts.toggle,
        globalPtt: st.conflicts.globalPtt,
      }
      globalPttController.setAccelerator(st.values.globalPtt)
      globalPttController.setEnabled(st.globalPttEnabled)
      send('shortcutsUpdated', {
        shortcuts: st,
        globalPtt: globalPttController.capability(),
        hotkey: shortcut,
        shortcutConflicts,
      })
    }

    shortcutManager = createShortcutManager({
      globalShortcut,
      platform: process.platform,
      env: process.env,
      directory: userDataDir,
      handlers: {
        toggle: toggleShortcutHandler,
        globalPtt: () => {
          if (recordingShortcuts) return
          void globalPttController.trigger()
        },
      },
      onChange: (st) => syncShortcutState(st),
    })
    syncShortcutState(shortcutManager.status())

    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && (input.meta || input.control) && input.key.toLowerCase() === 'q') {
        trayController.quit()
      }
    })
    win.webContents.on('render-process-gone', () => {
      trayController.markQuitting()
      app.quit()
    })
    win.on('close', (event) => {
      if (trayController.handleWindowClose(event)) return
      selecting?.destroy()
      dispose()
    })
    win.on('blur', () => {
      refreshPanelOrder()
      if (recordingShortcuts) setShortcutRecording(false)
      send('windowFocus', false)
    })
    win.on('focus', () => {
      send('windowFocus', true)
    })
    win.on('hide', () => {
      if (recordingShortcuts) setShortcutRecording(false)
      wakeWarmup.suspend()
      voiceTest.stop(undefined, { cancelled: true })
      if (!mic) speech.close()
    })
    win.on('minimize', () => {
      wakeWarmup.suspend()
      voiceTest.stop(undefined, { cancelled: true })
      if (!mic) speech.close()
    })
    win.on('show', () => {
      refreshPanelOrder()
      void wakeWarmup.wake()
    })
    win.on('restore', () => {
      refreshPanelOrder()
      void wakeWarmup.wake()
    })
    app.on('activate', () => {
      if (suspendedDesktopConfig) {
        void wakeFromBackground({ expand: true })
        return
      }
      followCursorDisplayIfUnlocked('activate-wake-follow')
      if (capsuleShell) capsuleShell.wake({ expand: true })
      else trayController.reveal()
    })

    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) {
      screen.on(event, (_event, _display, metrics) => {
        send('displays', listDisplays(screen))
        if (metrics?.length === 1 && metrics[0] === 'workArea') {
          if (!control) capsuleShell?.handleDisplayChange?.()
          return
        }
        const wayland = process.platform === 'linux' && isWaylandSession()
        const removed = event === 'display-removed' ? _display : null
        if (selecting && !(wayland && waylandTargetUnchanged(selecting.targetDisplay, removed))) selecting.destroy()
        const target = pendingPortal?.targetDisplay ?? control?.display
        if (wayland && waylandTargetUnchanged(target, removed)) return
        exitDesktopForDisplay('显示器已变化，已退出桌面控制，请重新选择屏幕')
        capsuleShell?.handleDisplayChange?.()
      })
    }

    electron.powerMonitor.on('suspend', () => {
      trayController.handlePowerSuspend()
      screenLocked = true
      wakeWarmup.suspend()
      yieldController?.noteHardStop?.('power-suspend')
      void globalPttController?.handleSystemEvent('power-suspend')
    })
    electron.powerMonitor.on('lock-screen', () => {
      screenLocked = true
      wakeWarmup.suspend()
      yieldController?.noteHardStop?.('screen-locked')
      trayController.handlePowerSuspend('lock')
      void globalPttController?.handleSystemEvent('screen-locked')
    })
    electron.powerMonitor.on('resume', () => {
      screenLocked = false
      trayController.handlePowerResume()
      if (suspendedDesktopConfig && !trayController.captureBlocked()) {
        void wakeFromBackground({ expand: false })
      } else {
        void wakeWarmup.wake()
      }
    })
    electron.powerMonitor.on('unlock-screen', () => {
      screenLocked = false
      trayController.handlePowerResume('lock')
      if (suspendedDesktopConfig && !trayController.captureBlocked()) {
        void wakeFromBackground({ expand: false })
      }
    })

    if (trayController.shouldStartHidden?.()) {
      finishStartupShow()
    }
    await win.loadFile(index)
    if (!startupShown) {
      startupShowTimer = setTimeout(() => finishStartupShow(), 1500)
      startupShowTimer.unref?.()
    }
    updater.startSchedule()
  })

app.on('before-quit', () => {
  if (quitCleanup !== 'idle') return
  quitCleanup = 'closing'
  wakeWarmup.suspend()
  trayController?.markQuitting()
})
app.on('window-all-closed', () => app.quit())
app.on('will-quit', (event) => {
  if (quitCleanup === 'waiting') return event.preventDefault()
  if (quitCleanup === 'done') return
  const pending = speech.shutdown()
  if (pending) {
    event.preventDefault()
    quitCleanup = 'waiting'
    pending.then(() => {
      quitCleanup = 'done'
      app.quit()
    })
  } else {
    quitCleanup = 'done'
  }
  inputVerifier?.dispose()
  codexBootstrap?.cancel()
  closeCodexRuntime()
  closeCliRuntime()
  trayController?.destroy()
  void globalPttController?.dispose()
  shortcutManager?.unregisterAll()
  dispose()
})
