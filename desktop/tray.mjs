// System menu bar tray (4 rows: Show/Hide, Select Workspace…, Settings…, Quit),
// launch-at-login, and zero-background-capture lifecycle.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const HIDDEN_LAUNCH_ARG = '--hidden'

export const DEFAULT_TRAY_PREFERENCES = Object.freeze({
  trayEnabled: true,
  openAtLogin: false,
})

const PREFS_FILE = 'tray-preferences.json'

export function supportsOpenAtLogin(platform = process.platform, app = null) {
  if (platform !== 'darwin' && platform !== 'win32') return false
  return typeof app?.setLoginItemSettings === 'function' && typeof app?.getLoginItemSettings === 'function'
}

export function isSilentLoginLaunch({ platform = process.platform, app = null, argv = process.argv } = {}) {
  if (Array.isArray(argv) && argv.includes(HIDDEN_LAUNCH_ARG)) return true
  if (platform === 'darwin' && typeof app?.getLoginItemSettings === 'function') {
    try {
      const info = app.getLoginItemSettings()
      if (info?.wasOpenedAtLogin) return true
    } catch {}
  }
  return false
}

function normalizePreferences(raw, openAtLoginSupported) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const trayEnabled = input.trayEnabled !== false
  const openAtLogin = trayEnabled && openAtLoginSupported && input.openAtLogin === true
  return { trayEnabled, openAtLogin }
}

export function loadTrayPreferences(directory, { platform = process.platform, app = null } = {}) {
  const openAtLoginSupported = supportsOpenAtLogin(platform, app)
  if (!directory) return { ...DEFAULT_TRAY_PREFERENCES }
  try {
    const raw = JSON.parse(readFileSync(join(directory, PREFS_FILE), 'utf8'))
    return normalizePreferences(raw, openAtLoginSupported)
  } catch {
    return { ...DEFAULT_TRAY_PREFERENCES }
  }
}

export function saveTrayPreferences(directory, prefs) {
  if (!directory) return false
  const target = join(directory, PREFS_FILE)
  const temp = join(directory, '.tray-prefs-' + randomUUID() + '.tmp')
  const payload = JSON.stringify(
    {
      version: 2,
      trayEnabled: prefs.trayEnabled !== false,
      openAtLogin: prefs.openAtLogin === true,
    },
    null,
    2,
  )
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    writeFileSync(temp, payload + '\n', { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, target)
    return true
  } catch {
    try {
      unlinkSync(temp)
    } catch {}
    return false
  }
}

export function syncLoginItem(app, platform = process.platform, openAtLogin = false) {
  if (!supportsOpenAtLogin(platform, app)) {
    return { supported: false, applied: false }
  }
  try {
    const enabled = openAtLogin === true
    const options = platform === 'win32' ? { args: [HIDDEN_LAUNCH_ARG] } : {}
    app.setLoginItemSettings({ openAtLogin: enabled, ...options })
    if (app.getLoginItemSettings(options).openAtLogin !== enabled)
      return { supported: true, applied: false, error: '开机启动设置未生效，请检查系统登录项' }
    return { supported: true, applied: true }
  } catch (error) {
    return { supported: true, applied: false, error: error?.message || String(error) }
  }
}

function normalizeLanguage(language) {
  if (language === true) return 'en'
  if (language === false || language == null) return 'zh'
  const raw = String(language).toLowerCase()
  if (raw.startsWith('es')) return 'es'
  if (raw.startsWith('pt')) return 'pt'
  if (raw.startsWith('en')) return 'en'
  return 'zh'
}

export function menuLabels(language) {
  const lang = normalizeLanguage(language)
  if (lang === 'es') {
    return {
      toggleVisible: 'Mostrar / Ocultar Valen Skydive',
      selectWorkspace: 'Seleccionar área…',
      openSettings: 'Ajustes…',
      quit: 'Salir',
      tooltip: 'Valen Skydive',
    }
  }
  if (lang === 'pt') {
    return {
      toggleVisible: 'Mostrar / Ocultar Valen Skydive',
      selectWorkspace: 'Selecionar área…',
      openSettings: 'Configurações…',
      quit: 'Sair',
      tooltip: 'Valen Skydive',
    }
  }
  if (lang === 'en') {
    return {
      toggleVisible: 'Show / Hide Valen Skydive',
      selectWorkspace: 'Select Workspace…',
      openSettings: 'Settings…',
      quit: 'Quit',
      tooltip: 'Valen Skydive',
    }
  }
  return {
    toggleVisible: '唤出 / 收起 Valen Skydive',
    selectWorkspace: '框选工作区…',
    openSettings: '设置…',
    quit: '退出',
    tooltip: 'Valen Skydive',
  }
}

export function buildTrayMenuTemplate({ language, en = false, actions = {} } = {}) {
  const L = menuLabels(language ?? en)
  return [
    {
      id: 'toggleVisible',
      label: L.toggleVisible,
      click: () => actions.toggleVisible?.(),
    },
    {
      id: 'selectWorkspace',
      label: L.selectWorkspace,
      click: () => actions.selectWorkspace?.(),
    },
    {
      id: 'openSettings',
      label: L.openSettings,
      click: () => actions.openSettings?.(),
    },
    {
      id: 'quit',
      label: L.quit,
      click: () => actions.quit?.(),
    },
  ]
}

function createTrayIcon(electron, iconPath, platform) {
  const nativeImage = electron?.nativeImage
  if (!nativeImage || typeof nativeImage.createFromPath !== 'function') return iconPath
  try {
    let img = nativeImage.createFromPath(iconPath)
    if (img && typeof img.isEmpty === 'function' && !img.isEmpty()) {
      const size = platform === 'darwin' ? 18 : 24
      if (typeof img.resize === 'function') img = img.resize({ width: size, height: size })
      return img
    }
  } catch {}
  return iconPath
}

export function createTrayController({
  electron,
  app,
  directory,
  iconPath,
  platform = process.platform,
  argv = process.argv,
  en = false,
  language,
  hooks = {},
}) {
  const openAtLoginSupported = supportsOpenAtLogin(platform, app)
  let prefs = loadTrayPreferences(directory, { platform, app })
  let tray = null
  let hidden = false
  let startedHidden = false
  let quitting = false
  const suspended = new Set()
  let currentLanguage = normalizeLanguage(language ?? en)
  let lastLoginSyncError = ''

  const status = () => ({
    trayEnabled: prefs.trayEnabled,
    openAtLogin: prefs.openAtLogin,
    openAtLoginSupported,
    hidden,
    startedHidden,
    trayActive: Boolean(tray && !tray.isDestroyed?.()),
    ...(lastLoginSyncError ? { loginSyncError: lastLoginSyncError } : {}),
  })

  function notifyStatus() {
    hooks.onStatusChange?.(status())
  }

  function isWindowVisible() {
    const win = hooks.getWindow?.()
    return Boolean(!hidden && win && !win.isDestroyed?.() && win.isVisible?.())
  }

  function ensureTray() {
    if (quitting || !prefs.trayEnabled) {
      destroyTrayIcon()
      return false
    }
    if (tray && !tray.isDestroyed?.()) {
      refreshMenu()
      return true
    }
    const TrayCtor = electron?.Tray
    if (typeof TrayCtor !== 'function') return false
    try {
      const icon = createTrayIcon(electron, iconPath, platform)
      tray = new TrayCtor(icon)
      tray.setToolTip?.(menuLabels(currentLanguage).tooltip)
      tray.on?.('click', () => toggleVisibility())
      tray.on?.('double-click', () => reveal())
      refreshMenu()
      return true
    } catch {
      destroyTrayIcon()
      return false
    }
  }

  function destroyTrayIcon() {
    if (!tray) return
    const current = tray
    tray = null
    try {
      if (!current.isDestroyed?.()) current.destroy?.()
    } catch {}
  }

  function refreshMenu() {
    if (!tray || tray.isDestroyed?.()) return
    const Menu = electron?.Menu
    if (!Menu || typeof Menu.buildFromTemplate !== 'function') return
    const template = buildTrayMenuTemplate({
      language: currentLanguage,
      actions: {
        toggleVisible: () => toggleVisibility(),
        selectWorkspace: () => {
          if (quitting || suspended.size) return
          hooks.onSelectWorkspace?.()
        },
        openSettings: () => {
          if (quitting || suspended.size) return
          reveal()
          hooks.onOpenSettings?.()
        },
        quit: () => quit(),
      },
    })
    tray.setContextMenu?.(Menu.buildFromTemplate(template))
  }

  // Zero-background-capture iron rule: before hiding, stop mic, screen capture, and active tasks.
  function hideToTray(reason = 'tray-hide') {
    if (hooks.isSelecting?.()) return false
    if (prefs.trayEnabled && !ensureTray()) return false
    hidden = true
    hooks.onStopAll?.(reason)
    const win = hooks.getWindow?.()
    if (win && !win.isDestroyed?.()) {
      if (prefs.trayEnabled || platform === 'darwin' || hooks.hasGlobalShortcut?.()) {
        win.hide?.()
      } else {
        win.minimize?.()
      }
    }
    refreshMenu()
    notifyStatus()
    return true
  }

  function reveal() {
    if (quitting || suspended.size) return false
    hidden = false
    hooks.onRevealWindow?.()
    refreshMenu()
    notifyStatus()
    return true
  }

  function toggleVisibility() {
    if (hooks.isSelecting?.()) return false
    if (isWindowVisible()) return hideToTray('tray-toggle')
    return reveal()
  }

  function setPreferences(patch = {}) {
    if (!patch || typeof patch !== 'object') return status()
    const next = { ...prefs }
    if (typeof patch.trayEnabled === 'boolean') next.trayEnabled = patch.trayEnabled
    if (typeof patch.openAtLogin === 'boolean') {
      next.openAtLogin = openAtLoginSupported ? patch.openAtLogin : false
      if (next.openAtLogin) next.trayEnabled = true
    }
    if (!next.trayEnabled) next.openAtLogin = false

    const previous = prefs
    prefs = next
    lastLoginSyncError = ''
    if (prefs.trayEnabled && !ensureTray()) {
      prefs = { ...previous, trayEnabled: false, openAtLogin: false }
      lastLoginSyncError = '无法创建系统托盘，关闭窗口将退出应用'
      notifyStatus()
      return status()
    }
    if (next.openAtLogin !== previous.openAtLogin && openAtLoginSupported) {
      const sync = syncLoginItem(app, platform, prefs.openAtLogin)
      if (!sync.applied) {
        prefs = previous
        lastLoginSyncError = sync.error
      }
    }
    if (directory && !saveTrayPreferences(directory, prefs)) {
      lastLoginSyncError = '开机自启偏好未能保存，重启后可能沿用原设置'
    }
    if (prefs.trayEnabled) {
      ensureTray()
    } else {
      destroyTrayIcon()
      if (hidden) reveal()
    }
    notifyStatus()
    return status()
  }

  function handleStartupShow() {
    const silent = isSilentLoginLaunch({ platform, app, argv })
    if (prefs.trayEnabled && !ensureTray()) {
      prefs = { ...prefs, trayEnabled: false, openAtLogin: false }
      lastLoginSyncError = '无法创建系统托盘，关闭窗口将退出应用'
    }
    if (silent && prefs.trayEnabled && prefs.openAtLogin) {
      startedHidden = true
      hidden = true
      hooks.onStopAll?.('silent-login-start')
      const win = hooks.getWindow?.()
      if (win && !win.isDestroyed?.() && win.isVisible?.()) win.hide?.()
      refreshMenu()
      notifyStatus()
      return { shown: false, startedHidden: true }
    }
    startedHidden = false
    hidden = false
    const win = hooks.getWindow?.()
    win?.show?.()
    refreshMenu()
    notifyStatus()
    return { shown: true, startedHidden: false }
  }

  function handleWindowClose(event) {
    if (quitting || !prefs.trayEnabled) {
      return false
    }
    if (!hideToTray('window-close')) return false
    event?.preventDefault?.()
    return true
  }

  function handleSecondInstance() {
    return reveal()
  }

  function handlePowerSuspend(reason = 'sleep') {
    suspended.add(reason)
    hooks.onStopAll?.('power-suspend')
    refreshMenu()
    notifyStatus()
  }

  function handlePowerResume(reason = 'sleep') {
    suspended.delete(reason)
    if (suspended.size) return
    refreshMenu()
    notifyStatus()
  }

  function quit() {
    if (quitting) return
    quitting = true
    hooks.onStopAll?.('quit')
    destroyTrayIcon()
    hooks.onQuit?.()
  }

  function destroy() {
    quitting = true
    destroyTrayIcon()
  }

  function setLanguage(nextLang) {
    currentLanguage = normalizeLanguage(nextLang)
    if (tray && !tray.isDestroyed?.()) {
      tray.setToolTip?.(menuLabels(currentLanguage).tooltip)
      refreshMenu()
    }
  }

  return {
    status,
    setPreferences,
    setLanguage,
    refreshMenu,
    ensureTray,
    hideToTray,
    reveal,
    toggleVisibility,
    handleStartupShow,
    handleWindowClose,
    handleSecondInstance,
    handlePowerSuspend,
    handlePowerResume,
    quit,
    destroy,
    isQuitting: () => quitting,
    markQuitting: () => {
      quitting = true
    },
    isHidden: () => hidden,
    shouldStartHidden: () => Boolean(isSilentLoginLaunch({ platform, app, argv }) && prefs.trayEnabled && prefs.openAtLogin),
    captureBlocked: () => hidden || quitting || suspended.size > 0,
  }
}
