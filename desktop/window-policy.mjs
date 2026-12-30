const CG_DOCK_WINDOW_LEVEL_KEY = 7
const CG_CURSOR_WINDOW_LEVEL_KEY = 19
export const CG_DOCK_WINDOW_LEVEL = 20
export const CG_CURSOR_WINDOW_LEVEL = 2147483630

export function macWindowLevels(cg) {
  try {
    const levelForKey = cg.func('int32_t CGWindowLevelForKey(int32_t)')
    return {
      dockLevel: levelForKey(CG_DOCK_WINDOW_LEVEL_KEY),
      cursorLevel: levelForKey(CG_CURSOR_WINDOW_LEVEL_KEY),
    }
  } catch {
    return { dockLevel: CG_DOCK_WINDOW_LEVEL, cursorLevel: CG_CURSOR_WINDOW_LEVEL }
  }
}

// AX and the desktop trial must agree on which overlays cannot cover a target.
export function classifyMacSystemWindow({
  layer,
  owner,
  bundleId,
  dockLevel = CG_DOCK_WINDOW_LEVEL,
  cursorLevel = CG_CURSOR_WINDOW_LEVEL,
}) {
  // Dock's owner name is localized. Only fall back to it when the bundle is unavailable.
  const dockBackdrop = layer === dockLevel && (bundleId ? bundleId === 'com.apple.dock' : owner === 'Dock')
  // Window Server has no app bundle. A missing bundle alone also matches unrelated windows.
  const cursorWindow = layer === cursorLevel && !bundleId && owner === 'Window Server'
  return { dockBackdrop, cursorWindow }
}

export function sameWindowUrl(actual, expected, platform = process.platform) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false
  if (actual === expected) return true
  if (platform !== 'win32') return false
  try {
    const a = new URL(actual)
    const b = new URL(expected)
    if (a.protocol !== 'file:' || b.protocol !== 'file:') return false
    if (a.host !== b.host || a.search !== b.search || a.hash !== b.hash) return false
    return a.pathname.toLowerCase() === b.pathname.toLowerCase()
  } catch {
    return false
  }
}

export function shortcutCandidates(platform = process.platform) {
  if (platform === 'win32') {
    // Avoid hijacking Windows CJK IME switching (Control+Space) and the window
    // system menu / launchers (Alt+Space).
    return {
      toggle: ['Control+Shift+Space', 'Control+Alt+Space'],
      voice: ['Alt+Shift+Space', 'Control+Alt+V'],
    }
  }
  return {
    toggle: ['Control+Space', 'Control+Shift+Space'],
    voice: ['Alt+Space', 'Alt+Shift+Space'],
  }
}

// Keep Escape available for the second press until the user leaves guide mode.
export function needsGuideEscape(control, config, walkthrough) {
  return Boolean(control && !control.capabilities.keyState &&
    (config.guide || (walkthrough?.active && !walkthrough.paused)))
}

export function createGuideEscape(globalShortcut, escape) {
  let registered = false
  return (active) => {
    if (!active && registered) {
      registered = false
      globalShortcut.unregister('Escape')
    } else if (active && !registered) {
      try {
        registered = globalShortcut.register('Escape', () => {
          if (registered) escape()
        })
      } catch {
        // Some desktops do not allow a global unmodified key.
        return false
      }
    }
    return registered
  }
}

export function registerShortcuts(globalShortcut, platform = process.platform, handlers = {}) {
  const candidates = shortcutCandidates(platform)
  const result = {
    toggle: '',
    voice: '',
    conflicts: { toggle: false, voice: false },
    attempted: { toggle: [...candidates.toggle], voice: [...candidates.voice] },
  }
  const tryRegister = (key, handler) => {
    if (typeof globalShortcut?.register !== 'function' || typeof handler !== 'function') return false
    try {
      return globalShortcut.register(key, handler) === true
    } catch {
      return false
    }
  }
  if (handlers.toggle) {
    for (const key of candidates.toggle) {
      if (tryRegister(key, handlers.toggle)) {
        result.toggle = key
        break
      }
    }
    result.conflicts.toggle = !result.toggle
  }
  if (handlers.voice) {
    for (const key of candidates.voice) {
      if (tryRegister(key, handlers.voice)) {
        result.voice = key
        break
      }
    }
    result.conflicts.voice = !result.voice
  }
  return result
}

export function shouldMinimizeOnClose(platform, shortcut, voiceShortcut, trayEnabled = false) {
  if (trayEnabled) return false
  return platform !== 'darwin' && !shortcut && !voiceShortcut
}

// An app started while locked may only see "idle" and miss the lock event.
export function assertScreenUnlocked(powerMonitor, nativeLocked) {
  let locked
  try {
    locked = powerMonitor?.getSystemIdleState(1) === 'locked' || nativeLocked?.()
  } catch {
    throw Error('无法确认屏幕状态，已暂停桌面控制')
  }
  if (locked) throw Error('屏幕已锁定，请解锁后再开启桌面控制')
}

// Suppress app-driven geometry changes across ALL platforms (including macOS
// AppKit bottom-left origin height resizes) and establish a user drag on macOS
// and X11 only on a changed position while the physical primary button is held.
const panelMoveGuards = new WeakMap()
const samePosition = (a, b) => a && b && a.x === b.x && a.y === b.y

export function watchCapsuleDrag(
  win,
  { x11 = false, darwin = false, isActive, primaryDown, onDragEnd, settleMs = 120, ackMs = 1000 },
) {
  const buttonGated = Boolean(x11 || darwin)
  let timer = null
  let dragging = false
  let blocked = false
  let applying = false
  let previous = win.getBounds()
  let disposed = false
  const active = () => !disposed && !win.isDestroyed() && win.isVisible() && !win.isMinimized?.() && isActive()
  const button = () => {
    try {
      return primaryDown?.() ?? null
    } catch {
      return null
    }
  }
  function clear() {
    clearTimeout(timer)
    timer = null
    dragging = false
  }
  function cancel() {
    clear()
    blocked = false
    if (!win.isDestroyed()) previous = win.getBounds()
  }
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      if (!active()) return cancel()
      // Programmatic configure acknowledgements are not candidate drags.
      // Never sample or poll mouse state on that path.
      if (blocked) {
        blocked = false
        return
      }
      if (buttonGated) {
        const down = button()
        if (down === true) return schedule()
        if (down !== false) {
          dragging = false
          return
        }
      }
      if (!dragging) return
      dragging = false
      onDragEnd(win.getBounds())
    }, settleMs)
  }
  function beforeMove(next) {
    if (win.isDestroyed()) return
    applying = true
    const current = win.getBounds()
    // A dimension-only resize has no async position acknowledgement to wait for,
    // while `applying` suppresses synchronous OS move events during setBounds.
    if (samePosition(current, next)) {
      previous = current
      return
    }
    clear()
    previous = current
    blocked = true
    timer = setTimeout(cancel, ackMs)
  }
  function afterMove() {
    applying = false
    if (!win.isDestroyed() && !blocked) {
      previous = win.getBounds()
    }
  }
  function onMove() {
    if (disposed || win.isDestroyed()) return cancel()
    if (applying && !blocked) {
      previous = win.getBounds()
      return
    }
    if (buttonGated) {
      const current = win.getBounds()
      const changed = !samePosition(previous, current)
      previous = current
      if (blocked) {
        if (changed) schedule()
        return
      }
      if (!active()) return cancel()
      if (!changed) return
      if (!dragging && button() !== true) return
    } else {
      if (blocked) {
        schedule()
        return
      }
      if (!active()) return cancel()
    }
    dragging = true
    schedule()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    cancel()
    panelMoveGuards.delete(win)
    win.off(event, onMove)
    for (const name of ['hide', 'minimize', 'close']) win.off(name, cancel)
    win.off('closed', dispose)
  }
  const event = buttonGated ? 'move' : 'moved'
  panelMoveGuards.set(win, { before: beforeMove, after: afterMove })
  win.on(event, onMove)
  for (const name of ['hide', 'minimize', 'close']) win.on(name, cancel)
  win.once('closed', dispose)
  return { cancel, dispose }
}

export function setPanelPosition(win, x, y) {
  const guard = panelMoveGuards.get(win)
  guard?.before({ x, y })
  try {
    win.setPosition(x, y)
  } finally {
    guard?.after()
  }
}

// On macOS, calling setResizable(false) on a frameless BrowserWindow causes
// AppKit to expand the window upward by 32 px on the first ScreenCaptureKit
// desktopCapturer.getSources() call, breaking panel-stability checks in AX
// capture and Local AX workflow replay. Lock the exact dimensions via min/max
// bounds on darwin instead, while preserving setResizable() on other platforms.
export function applyPanelBounds(win, bounds, { platform = process.platform, initial = false } = {}) {
  const { width, height } = bounds
  const guard = panelMoveGuards.get(win)
  guard?.before(bounds)
  try {
    if (platform === 'darwin') {
      win.setMinimumSize(1, 1)
      win.setMaximumSize?.(0, 0)
      win.setBounds(bounds)
      win.setMinimumSize(width, height)
      win.setMaximumSize?.(width, height)
      return
    }
    if (initial) {
      win.setMinimumSize(300, 60)
      win.setResizable(false)
    }
    win.setBounds(bounds)
  } finally {
    guard?.after()
  }
}

export function applyStudioBounds(win, bounds, minSize, platform = process.platform) {
  const guard = panelMoveGuards.get(win)
  guard?.before(bounds)
  try {
    if (platform === 'darwin') {
      // AppKit caches the previous locked panel size as its zoom target if (0, 0)
      // is passed after applyPanelBounds; explicit unbounded DIP max unlocks zoom.
      win.setMaximumSize?.(100000, 100000)
      win.setMinimumSize(minSize.width, minSize.height)
      win.setBounds(bounds)
      return
    }
    win.setResizable(true)
    win.setMinimumSize(minSize.width, minSize.height)
    win.setBounds(bounds)
  } finally {
    guard?.after()
  }
}
