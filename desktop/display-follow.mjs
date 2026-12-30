// Pure multi-display auto-follow helpers (Option A: active only when no local region is locked).
import { normalizeAppName } from '../src/fast.mjs'
import { rectsOverlap, validRect } from '../src/viewport.mjs'

export function canAutoFollowDisplay({
  hasControl,
  region = null,
  pendingRegion = null,
  backend = 'native',
  busy = false,
} = {}) {
  return Boolean(hasControl && !region && !pendingRegion && backend !== 'wayland-portal' && !busy)
}

export function rectOverlapArea(a, b) {
  if (!validRect(a) || !validRect(b)) return 0
  const left = Math.max(a.x, b.x)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const top = Math.max(a.y, b.y)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right <= left || bottom <= top) return 0
  return (right - left) * (bottom - top)
}

export function findDisplayForWindowRect(displays, rect, currentDisplay = null) {
  if (!Array.isArray(displays) || !displays.length || !validRect(rect)) return null
  const currentId = currentDisplay?.id != null ? String(currentDisplay.id) : null
  let best = null
  let bestArea = 0
  for (const display of displays) {
    const bounds = display?.bounds
    if (!validRect(bounds)) continue
    const area = rectOverlapArea(rect, bounds)
    if (
      area > bestArea ||
      (area > 0 && area === bestArea && currentId != null && String(display.id) === currentId)
    ) {
      bestArea = area
      best = display
    }
  }
  if (best && bestArea > 0) return best

  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  for (const display of displays) {
    const b = display?.bounds
    if (!validRect(b)) continue
    if (cx >= b.x && cx < b.x + b.width && cy >= b.y && cy < b.y + b.height) return display
  }
  return null
}

// Returns another display ONLY when `rect` has zero interior overlap with `currentDisplay`
// and is completely contained within that other display (allowing small OS frame overhang).
export function findDisplayContainingWindow(
  displays,
  currentDisplay,
  rect,
  { borderTolerance = 8, innerInset = 4 } = {},
) {
  if (!Array.isArray(displays) || displays.length < 2 || !validRect(rect) || !validRect(currentDisplay?.bounds)) {
    return null
  }
  const insetX = Math.min(innerInset, Math.floor(rect.width / 6))
  const insetY = Math.min(innerInset, Math.floor(rect.height / 6))
  const inner = {
    x: rect.x + insetX,
    y: rect.y + insetY,
    width: Math.max(1, rect.width - insetX * 2),
    height: Math.max(1, rect.height - insetY * 2),
  }
  if (rectsOverlap(inner, currentDisplay.bounds)) return null

  const currentId = currentDisplay.id != null ? String(currentDisplay.id) : null
  for (const display of displays) {
    const b = display?.bounds
    if (!validRect(b)) continue
    if (currentId != null && String(display.id) === currentId) continue
    const contained =
      rect.x >= b.x - borderTolerance &&
      rect.y >= b.y - borderTolerance &&
      rect.x + rect.width <= b.x + b.width + borderTolerance &&
      rect.y + rect.height <= b.y + b.height + borderTolerance
    if (!contained) continue
    const leaksToThird = displays.some(
      (other) =>
        other !== display &&
        validRect(other?.bounds) &&
        rectsOverlap(inner, other.bounds),
    )
    if (!leaksToThird) return display
  }
  return null
}

export function matchesTargetApp(appInfo, focusNameStr) {
  if (!appInfo || typeof focusNameStr !== 'string') return false
  const normFocus = normalizeAppName(focusNameStr)
  if (!normFocus) return false
  const candidates = [appInfo.name, ...(Array.isArray(appInfo.aliases) ? appInfo.aliases : [])]
    .map((v) => normalizeAppName(v))
    .filter(Boolean)
  return candidates.includes(normFocus)
}

function abortableSleep(ms, signal) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function waitForOpenedAppDisplay({
  driver,
  displays,
  currentDisplay = null,
  appInfo = null,
  priorForeground = null,
  timeoutMs = 1800,
  pollMs = 60,
  signal = null,
  now = () => performance.now(),
  sleep = abortableSleep,
} = {}) {
  const empty = { found: false, pid: null, bounds: null, display: null, switched: false }
  if (!driver || typeof driver.foreground !== 'function' || typeof driver.windowBounds !== 'function') {
    return empty
  }
  const started = now()
  for (;;) {
    signal?.throwIfAborted()
    const fg = driver.foreground()
    if (fg != null) {
      const focusLabel = typeof driver.focusName === 'function' ? driver.focusName(fg) || '' : ''
      const matchedBundle = Boolean(
        appInfo?.appId &&
          !String(appInfo.appId).startsWith('bundle:') &&
          typeof driver.bundleId === 'function' &&
          driver.bundleId(fg) === appInfo.appId,
      )
      const matchedName = matchedBundle || (appInfo ? matchesTargetApp(appInfo, focusLabel) : false)
      if (fg !== priorForeground || matchedName) {
        const rect = driver.windowBounds(fg, { crossDisplay: true })
        if (validRect(rect)) {
          const display = findDisplayForWindowRect(displays, rect, currentDisplay)
          const switched = Boolean(
            display &&
              display.id != null &&
              (currentDisplay?.id == null || String(display.id) !== String(currentDisplay.id)),
          )
          return { found: true, pid: fg, bounds: { ...rect }, display, switched }
        }
      }
    }
    const elapsed = now() - started
    if (elapsed >= timeoutMs) return empty
    await sleep(Math.min(pollMs, Math.max(1, timeoutMs - elapsed)), signal)
  }
}
