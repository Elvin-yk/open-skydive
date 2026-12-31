// Multi-screen Spotlight bar layout (compact idle vs expanded active),
// edge snap memory, target avoidance, and tray shell transitions.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  clearPanelPosition,
  intersectsPanel,
  panelPointsFor,
  rectsOverlap,
  validRect,
} from '../src/viewport.mjs'
import { findDisplayById, getDisplaysList, sameRect } from './virtual-pointer.mjs'
import { applyPanelBounds } from './window-policy.mjs'

export const CAPSULE_MODES = Object.freeze(['panel', 'capsule', 'tray'])
export const CAPSULE_EDGES = Object.freeze(['left', 'right', 'top', 'bottom'])

export const SPOTLIGHT_COMPACT_WIDTH = 336
export const SPOTLIGHT_COMPACT_HEIGHT = 52
export const FULL_PANEL_WIDTH = 448
export const FULL_PANEL_MIN_HEIGHT = 56
const DEFAULT_MARGIN = 16
const DEFAULT_SNAP_THRESHOLD = 28
const PREFS_FILE = 'capsule-preferences.json'
const CAPSULE_PREFS_VERSION = 3

export const DEFAULT_CAPSULE_PREFERENCES = Object.freeze({
  mode: 'panel',
  edgeMemory: Object.freeze({}),
})

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min
  if (max < min) return min
  return Math.min(max, Math.max(min, value))
}

export function displayWorkArea(display) {
  if (!display || typeof display !== 'object') return null
  const area = validRect(display.workArea) ? display.workArea : validRect(display.bounds) ? display.bounds : null
  if (!area) return null
  return {
    x: Math.round(area.x),
    y: Math.round(area.y),
    width: Math.max(1, Math.round(area.width)),
    height: Math.max(1, Math.round(area.height)),
  }
}

export function displayKey(display) {
  if (!display) return 'primary'
  if (display.id != null) return String(display.id)
  const area = displayWorkArea(display)
  return area ? `${area.x},${area.y},${area.width}x${area.height}` : 'primary'
}

export function displayScaleFactor(display) {
  const sf = Number(display?.scaleFactor)
  return Number.isFinite(sf) && sf > 0 ? sf : 1
}

export function normalizeDipBounds(bounds, workArea, { margin = 0, minWidth = 1, minHeight = 1 } = {}) {
  const area = validRect(workArea) ? workArea : { x: 0, y: 0, width: 1280, height: 800 }
  const width = clamp(Math.round(bounds?.width ?? minWidth), Math.min(minWidth, area.width), area.width)
  const height = clamp(Math.round(bounds?.height ?? minHeight), Math.min(minHeight, area.height), area.height)
  const effMarginX = area.width - width >= 2 * margin ? margin : 0
  const effMarginY = area.height - height >= 2 * margin ? margin : 0
  const minX = area.x + effMarginX
  const maxX = area.x + area.width - width - effMarginX
  const minY = area.y + effMarginY
  const maxY = area.y + area.height - height - effMarginY
  const rawX = Number.isFinite(bounds?.x) ? Math.round(bounds.x) : minX
  const rawY = Number.isFinite(bounds?.y) ? Math.round(bounds.y) : minY
  return {
    x: clamp(rawX, minX, maxX),
    y: clamp(rawY, minY, maxY),
    width,
    height,
  }
}

function pointRectDistanceSq(point, rect) {
  const dx = point.x < rect.x ? rect.x - point.x : point.x > rect.x + rect.width ? point.x - (rect.x + rect.width) : 0
  const dy = point.y < rect.y ? rect.y - point.y : point.y > rect.y + rect.height ? point.y - (rect.y + rect.height) : 0
  return dx * dx + dy * dy
}

function rectContainsPoint(rect, point) {
  return (
    validRect(rect) &&
    Number.isFinite(point?.x) &&
    Number.isFinite(point?.y) &&
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

function nearestDisplayToPoint(displays, point) {
  let best = null
  let bestDist = Infinity
  for (const display of displays) {
    const rect = validRect(display?.bounds) ? display.bounds : displayWorkArea(display)
    if (!rect) continue
    if (rectContainsPoint(rect, point)) return display
    const dist = pointRectDistanceSq(point, rect)
    if (dist < bestDist) {
      bestDist = dist
      best = display
    }
  }
  return best
}

export function resolveWakeDisplay({
  screen,
  cursorPoint = null,
  preferDisplayId = null,
  fallbackDisplayId = null,
  followCursor = true,
} = {}) {
  const displays = getDisplaysList(screen)
  if (!displays.length) return null

  if (preferDisplayId != null) {
    const preferred = findDisplayById(screen, preferDisplayId)
    if (preferred) return preferred
  }

  if (followCursor) {
    let point = cursorPoint
    if (!point && typeof screen?.getCursorScreenPoint === 'function') {
      try {
        point = screen.getCursorScreenPoint()
      } catch {
        point = null
      }
    }
    if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) {
      const exact = displays.find((d) => rectContainsPoint(validRect(d?.bounds) ? d.bounds : displayWorkArea(d), point))
      if (exact) return exact
      if (typeof screen?.getDisplayNearestPoint === 'function') {
        try {
          const near = screen.getDisplayNearestPoint({ x: Math.round(point.x), y: Math.round(point.y) })
          if (near) return findDisplayById(screen, near.id) ?? near
        } catch {}
      }
      const nearest = nearestDisplayToPoint(displays, point)
      if (nearest) return nearest
    }
  }

  if (fallbackDisplayId != null) {
    const fallback = findDisplayById(screen, fallbackDisplayId)
    if (fallback) return fallback
  }

  return screen?.getPrimaryDisplay?.() ?? displays[0]
}

export function snapToEdge(bounds, workArea, { margin = DEFAULT_MARGIN, snapThreshold = DEFAULT_SNAP_THRESHOLD } = {}) {
  const area = validRect(workArea) ? workArea : { x: 0, y: 0, width: 1280, height: 800 }
  const clamped = normalizeDipBounds(bounds, area, { margin: 0 })
  const effMarginX = area.width - clamped.width >= 2 * margin ? margin : 0
  const effMarginY = area.height - clamped.height >= 2 * margin ? margin : 0

  const minX = area.x + effMarginX
  const maxX = area.x + area.width - clamped.width - effMarginX
  const minY = area.y + effMarginY
  const maxY = area.y + area.height - clamped.height - effMarginY

  const candidates = [
    { edge: 'left', dist: Math.abs(clamped.x - minX) },
    { edge: 'right', dist: Math.abs(maxX - clamped.x) },
    { edge: 'top', dist: Math.abs(clamped.y - minY) },
    { edge: 'bottom', dist: Math.abs(maxY - clamped.y) },
  ].sort((a, b) => a.dist - b.dist)

  const closest = candidates[0]
  const snapped = closest.dist <= snapThreshold
  let x = clamp(clamped.x, minX, maxX)
  let y = clamp(clamped.y, minY, maxY)

  if (snapped) {
    if (closest.edge === 'left') x = minX
    else if (closest.edge === 'right') x = maxX
    else if (closest.edge === 'top') y = minY
    else if (closest.edge === 'bottom') y = maxY
  }

  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const ratio =
    closest.edge === 'left' || closest.edge === 'right'
      ? clamp((y - minY) / spanY, 0, 1)
      : clamp((x - minX) / spanX, 0, 1)

  const horizontalAlign =
    closest.edge === 'left'
      ? 'left'
      : closest.edge === 'right'
        ? 'right'
        : x + clamped.width / 2 < area.x + area.width / 3
          ? 'left'
          : x + clamped.width / 2 > area.x + (area.width * 2) / 3
            ? 'right'
            : 'center'

  return {
    edge: closest.edge,
    ratio: Math.round(ratio * 1000) / 1000,
    horizontalAlign,
    snapped,
    bounds: { x: Math.round(x), y: Math.round(y), width: clamped.width, height: clamped.height },
  }
}

export function resolvePopoverDirection(
  anchorBounds,
  workArea,
  { popoverHeight = 220, edge = null, margin = DEFAULT_MARGIN } = {},
) {
  const area = validRect(workArea) ? workArea : { x: 0, y: 0, width: 1280, height: 800 }
  if (edge === 'bottom') return 'up'
  if (edge === 'top') return 'down'
  const rect = validRect(anchorBounds) ? anchorBounds : { x: area.x, y: area.y, width: SPOTLIGHT_COMPACT_WIDTH, height: SPOTLIGHT_COMPACT_HEIGHT }
  const spaceAbove = Math.max(0, rect.y - area.y - margin)
  const spaceBelow = Math.max(0, area.y + area.height - (rect.y + rect.height) - margin)
  if (spaceBelow >= popoverHeight) return 'down'
  if (spaceAbove > spaceBelow) return 'up'
  return 'down'
}

export function defaultEdgeAnchor(platform = process.platform) {
  if (platform === 'darwin') {
    return { edge: 'top', ratio: 0.5, horizontalAlign: 'center' }
  }
  return { edge: 'top', ratio: 1, horizontalAlign: 'right' }
}

export function computeAnchoredBounds({
  workArea,
  anchor = null,
  width,
  height,
  margin = DEFAULT_MARGIN,
  popoverDirection = null,
  popoverHeight = 0,
  pillHeight = 0,
  platform = process.platform,
} = {}) {
  const area = validRect(workArea) ? workArea : { x: 0, y: 0, width: 1280, height: 800 }
  const safeWidth = clamp(Math.round(width), 1, area.width)
  const safeHeight = clamp(Math.round(height), 1, area.height)
  const effMarginX = area.width - safeWidth >= 2 * margin ? margin : 0
  const effMarginY = area.height - safeHeight >= 2 * margin ? margin : 0

  const minX = area.x + effMarginX
  const maxX = area.x + area.width - safeWidth - effMarginX
  const minY = area.y + effMarginY
  const maxY = area.y + area.height - safeHeight - effMarginY

  const resolvedAnchor = anchor && CAPSULE_EDGES.includes(anchor.edge) ? anchor : defaultEdgeAnchor(platform)
  const ratio = clamp(Number.isFinite(resolvedAnchor.ratio) ? resolvedAnchor.ratio : 0.5, 0, 1)

  const basePillH = clamp(Math.round(pillHeight || safeHeight), 1, area.height)
  const pillMinY = area.y + (area.height - basePillH >= 2 * margin ? margin : 0)
  const pillMaxY = area.y + area.height - basePillH - (area.height - basePillH >= 2 * margin ? margin : 0)

  const hasFreePosition =
    Number.isFinite(resolvedAnchor.freeCenterXRatio) && Number.isFinite(resolvedAnchor.freePillYRatio)

  let x
  let pillY
  if (hasFreePosition) {
    const centerX = area.x + clamp(resolvedAnchor.freeCenterXRatio, 0, 1) * area.width
    x = clamp(Math.round(centerX - safeWidth / 2), minX, maxX)
    pillY = clamp(Math.round(area.y + clamp(resolvedAnchor.freePillYRatio, 0, 1) * area.height), pillMinY, pillMaxY)
  } else if (resolvedAnchor.edge === 'left') {
    x = minX
    pillY = Math.round(pillMinY + (pillMaxY - pillMinY) * ratio)
  } else if (resolvedAnchor.edge === 'right') {
    x = maxX
    pillY = Math.round(pillMinY + (pillMaxY - pillMinY) * ratio)
  } else if (resolvedAnchor.edge === 'bottom') {
    x = Math.round(minX + (maxX - minX) * ratio)
    pillY = pillMaxY
  } else {
    x = Math.round(minX + (maxX - minX) * ratio)
    pillY = pillMinY
  }

  const direction =
    popoverDirection === 'up' || popoverDirection === 'down'
      ? popoverDirection
      : resolvePopoverDirection(
          { x, y: pillY, width: safeWidth, height: basePillH },
          area,
          {
            popoverHeight: Math.max(popoverHeight, safeHeight - basePillH),
            edge: hasFreePosition ? null : resolvedAnchor.edge,
            margin,
          },
        )

  const y = direction === 'up' ? clamp(pillY + basePillH - safeHeight, minY, maxY) : clamp(pillY, minY, maxY)

  return {
    bounds: {
      x: clamp(Math.round(x), minX, maxX),
      y: clamp(Math.round(y), minY, maxY),
      width: safeWidth,
      height: safeHeight,
    },
    edge: resolvedAnchor.edge,
    ratio,
    popoverDirection: direction,
  }
}

function padRect(rect, padding) {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + padding * 2,
    height: rect.height + padding * 2,
  }
}

function buildAvoidanceCandidates(panelBounds, workArea, margin, preferredEdge) {
  const width = Math.min(panelBounds.width, workArea.width)
  const height = Math.min(panelBounds.height, workArea.height)
  const effMarginX = workArea.width - width >= 2 * margin ? margin : 0
  const effMarginY = workArea.height - height >= 2 * margin ? margin : 0
  const left = workArea.x + effMarginX
  const right = workArea.x + workArea.width - width - effMarginX
  const top = workArea.y + effMarginY
  const bottom = workArea.y + workArea.height - height - effMarginY
  const midX = Math.round((left + right) / 2)
  const midY = Math.round((top + bottom) / 2)

  const all = [
    { edge: 'right', x: right, y: top },
    { edge: 'right', x: right, y: bottom },
    { edge: 'left', x: left, y: top },
    { edge: 'left', x: left, y: bottom },
    { edge: 'top', x: midX, y: top },
    { edge: 'bottom', x: midX, y: bottom },
    { edge: 'right', x: right, y: midY },
    { edge: 'left', x: left, y: midY },
  ].map((c) => ({ ...c, width, height }))

  return all.sort((a, b) => {
    const aPref = preferredEdge && a.edge === preferredEdge ? 0 : 1
    const bPref = preferredEdge && b.edge === preferredEdge ? 0 : 1
    if (aPref !== bPref) return aPref - bPref
    return Math.hypot(a.x - panelBounds.x, a.y - panelBounds.y) - Math.hypot(b.x - panelBounds.x, b.y - panelBounds.y)
  })
}

export function avoidTargetRect(
  panelBounds,
  target,
  workArea,
  { padding = 12, margin = DEFAULT_MARGIN, preferredEdge = null } = {},
) {
  const area = validRect(workArea) ? workArea : null
  if (!area || !validRect(panelBounds) || !target) {
    return {
      moved: false,
      bounds: validRect(panelBounds) ? { ...panelBounds } : null,
      popoverDirection: resolvePopoverDirection(panelBounds, area, { edge: preferredEdge, margin }),
    }
  }

  const current = normalizeDipBounds(panelBounds, area, { margin: 0 })
  let points = []
  let targetRect = null

  if (validRect(target.rect)) {
    targetRect = target.rect
  } else if (validRect(target)) {
    targetRect = target
  } else if (Array.isArray(target.points)) {
    points = target.points.filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))
  } else if (target.action && validRect(target.area)) {
    points = panelPointsFor(target.action, target.area, target.sample)
  }

  const hits = (candidate) => {
    if (targetRect && rectsOverlap(padRect(candidate, padding), targetRect)) return true
    if (points.length) {
      const [start, end = start] = points
      if (intersectsPanel(start, end, candidate, candidate, padding)) return true
    }
    return false
  }

  if (!hits(current)) {
    return {
      moved: false,
      bounds: current,
      popoverDirection: resolvePopoverDirection(current, area, { edge: preferredEdge, margin }),
    }
  }

  const candidates = buildAvoidanceCandidates(current, area, margin, preferredEdge)
  let chosen = candidates.find((c) => !hits(c)) ?? null

  if (!chosen && points.length) {
    const fallback = clearPanelPosition(current, points, area, padding, margin)
    if (fallback) chosen = { ...fallback, width: current.width, height: current.height }
  }

  if (!chosen && targetRect) {
    const tcx = targetRect.x + targetRect.width / 2
    const tcy = targetRect.y + targetRect.height / 2
    let best = null
    let bestScore = Infinity
    for (const c of candidates) {
      const ox = Math.max(0, Math.min(c.x + c.width, targetRect.x + targetRect.width) - Math.max(c.x, targetRect.x))
      const oy = Math.max(0, Math.min(c.y + c.height, targetRect.y + targetRect.height) - Math.max(c.y, targetRect.y))
      const score = ox * oy * 1000 - Math.hypot(c.x + c.width / 2 - tcx, c.y + c.height / 2 - tcy)
      if (score < bestScore) {
        bestScore = score
        best = c
      }
    }
    chosen = best
  }

  if (!chosen || sameRect(chosen, current)) {
    return {
      moved: false,
      bounds: current,
      popoverDirection: resolvePopoverDirection(current, area, { edge: preferredEdge, margin }),
    }
  }

  const nextBounds = normalizeDipBounds(chosen, area, { margin: 0 })
  const snapped = snapToEdge(nextBounds, area, { margin, snapThreshold: margin + 8 })
  return {
    moved: true,
    bounds: nextBounds,
    edge: snapped.edge,
    popoverDirection: resolvePopoverDirection(nextBounds, area, { edge: snapped.edge, margin }),
  }
}

function normalizeEdgeEntry(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!CAPSULE_EDGES.includes(raw.edge)) return null
  const ratio = Number(raw.ratio)
  const entry = {
    edge: raw.edge,
    ratio: clamp(Number.isFinite(ratio) ? Math.round(ratio * 1000) / 1000 : 0.5, 0, 1),
    horizontalAlign: ['left', 'center', 'right'].includes(raw.horizontalAlign) ? raw.horizontalAlign : 'center',
  }
  const fx = Number(raw.freeCenterXRatio)
  const fy = Number(raw.freePillYRatio)
  if (Number.isFinite(fx) && Number.isFinite(fy)) {
    entry.freeCenterXRatio = clamp(Math.round(fx * 10000) / 10000, 0, 1)
    entry.freePillYRatio = clamp(Math.round(fy * 10000) / 10000, 0, 1)
  }
  return entry
}

export function normalizeCapsulePreferences(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const edgeMemory = {}
  if (input.edgeMemory && typeof input.edgeMemory === 'object' && !Array.isArray(input.edgeMemory)) {
    for (const [key, entry] of Object.entries(input.edgeMemory)) {
      if (typeof key !== 'string' || !key || key.length > 80) continue
      const normalized = normalizeEdgeEntry(entry)
      if (normalized) edgeMemory[key] = normalized
    }
  }
  return {
    mode: input.mode === 'capsule' ? 'capsule' : 'panel',
    edgeMemory,
  }
}

export function loadCapsulePreferences(directory) {
  if (!directory) return normalizeCapsulePreferences(null)
  try {
    const raw = JSON.parse(readFileSync(join(directory, PREFS_FILE), 'utf8'))
    if (Number(raw?.version) !== CAPSULE_PREFS_VERSION) {
      return normalizeCapsulePreferences({ mode: raw?.mode, edgeMemory: {} })
    }
    return normalizeCapsulePreferences(raw)
  } catch {
    return normalizeCapsulePreferences(null)
  }
}

export function saveCapsulePreferences(directory, prefs) {
  if (!directory) return false
  const normalized = normalizeCapsulePreferences(prefs)
  const target = join(directory, PREFS_FILE)
  const temp = join(directory, '.capsule-prefs-' + randomUUID() + '.tmp')
  const payload = JSON.stringify({ version: CAPSULE_PREFS_VERSION, ...normalized }, null, 2)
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

export function capsuleDimensions({
  mode = 'panel',
  contentHeight = 0,
  width = null,
  workArea = null,
} = {}) {
  const maxW = validRect(workArea) ? workArea.width : 1280
  const maxH = validRect(workArea) ? workArea.height : 800

  if (mode === 'capsule') {
    const w = Math.min(Number.isFinite(width) && width > 0 ? Math.ceil(width) : SPOTLIGHT_COMPACT_WIDTH, maxW)
    const rawH = Number.isFinite(contentHeight) && contentHeight > 0 ? Math.ceil(contentHeight) : SPOTLIGHT_COMPACT_HEIGHT
    const h = clamp(rawH, Math.min(SPOTLIGHT_COMPACT_HEIGHT, maxH), maxH)
    return { width: w, height: h, pillHeight: Math.min(SPOTLIGHT_COMPACT_HEIGHT, maxH) }
  }

  const w = Math.min(Number.isFinite(width) && width > 0 ? Math.ceil(width) : FULL_PANEL_WIDTH, maxW)
  const rawH = Number.isFinite(contentHeight) && contentHeight > 0 ? Math.ceil(contentHeight) : FULL_PANEL_MIN_HEIGHT
  const h = clamp(rawH, Math.min(FULL_PANEL_MIN_HEIGHT, maxH), maxH)
  return { width: w, height: h, pillHeight: Math.min(FULL_PANEL_MIN_HEIGHT, maxH) }
}

export function createCapsuleLayoutManager({
  screen,
  directory = null,
  platform = process.platform,
  initialPrefs = null,
  margin = DEFAULT_MARGIN,
  snapThreshold = DEFAULT_SNAP_THRESHOLD,
} = {}) {
  let prefs = initialPrefs ? normalizeCapsulePreferences(initialPrefs) : loadCapsulePreferences(directory)
  let lastDisplayId = null
  let lastBounds = null
  let lastCenter = null
  let lastAnchor = null
  let dodged = false

  function persist() {
    if (directory) saveCapsulePreferences(directory, prefs)
  }

  function getAnchorForDisplay(display) {
    const key = displayKey(display)
    return prefs.edgeMemory[key] ?? lastAnchor ?? defaultEdgeAnchor(platform)
  }

  function rememberPosition(bounds, display) {
    const resolvedDisplay =
      display ??
      resolveWakeDisplay({
        screen,
        cursorPoint: validRect(bounds)
          ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }
          : null,
        fallbackDisplayId: lastDisplayId,
      })
    const area = displayWorkArea(resolvedDisplay)
    if (!area || !validRect(bounds)) return null
    const snapped = snapToEdge(bounds, area, { margin, snapThreshold })
    const key = displayKey(resolvedDisplay)
    const entry = {
      edge: snapped.edge,
      ratio: snapped.ratio,
      horizontalAlign: snapped.horizontalAlign,
      ...(!snapped.snapped
        ? {
            freeCenterXRatio:
              Math.round(
                clamp((snapped.bounds.x + snapped.bounds.width / 2 - area.x) / Math.max(1, area.width), 0, 1) * 10000,
              ) / 10000,
            freePillYRatio:
              Math.round(clamp((snapped.bounds.y - area.y) / Math.max(1, area.height), 0, 1) * 10000) / 10000,
          }
        : {}),
    }
    const popoverDirection = resolvePopoverDirection(snapped.bounds, area, {
      edge: snapped.snapped ? snapped.edge : null,
      margin,
    })
    prefs = {
      ...prefs,
      edgeMemory: {
        ...prefs.edgeMemory,
        [key]: entry,
      },
    }
    lastDisplayId = resolvedDisplay?.id ?? key
    lastAnchor = entry
    lastBounds = snapped.bounds
    lastCenter = {
      x: snapped.bounds.x + snapped.bounds.width / 2,
      y: snapped.bounds.y + snapped.bounds.height / 2,
    }
    dodged = false
    persist()
    return {
      ...snapped,
      display: resolvedDisplay,
      popoverDirection,
    }
  }

  function computeBounds({
    display = null,
    mode = prefs.mode,
    contentHeight = 0,
    popoverHeight = 0,
    width = null,
    currentBounds = null,
    followWakeCursor = false,
    cursorPoint = null,
    preferDisplayId = null,
  } = {}) {
    const resolvedDisplay =
      display ??
      resolveWakeDisplay({
        screen,
        cursorPoint,
        preferDisplayId,
        fallbackDisplayId: lastDisplayId,
        followCursor: followWakeCursor,
      })
    if (!resolvedDisplay) return null
    const area = displayWorkArea(resolvedDisplay)
    if (!area) return null

    const dims = capsuleDimensions({ mode, contentHeight, width, workArea: area })
    const anchor = getAnchorForDisplay(resolvedDisplay)
    let result
    if (!followWakeCursor && validRect(currentBounds) && rectsOverlap(currentBounds, area) && dodged) {
      const dir = resolvePopoverDirection(currentBounds, area, {
        popoverHeight: Math.max(popoverHeight, dims.height - dims.pillHeight),
        margin,
      })
      const nextY = dir === 'up' ? currentBounds.y + currentBounds.height - dims.height : currentBounds.y
      const nextX =
        currentBounds.x + currentBounds.width / 2 > area.x + area.width / 2
          ? currentBounds.x + currentBounds.width - dims.width
          : currentBounds.x
      const bounds = normalizeDipBounds({ x: nextX, y: nextY, width: dims.width, height: dims.height }, area, {
        margin: 0,
      })
      result = { bounds, edge: anchor.edge, ratio: anchor.ratio, popoverDirection: dir }
    } else {
      result = computeAnchoredBounds({
        workArea: area,
        anchor,
        width: dims.width,
        height: dims.height,
        margin,
        popoverHeight,
        pillHeight: dims.pillHeight,
        platform,
      })
    }

    lastDisplayId = resolvedDisplay.id ?? displayKey(resolvedDisplay)
    lastBounds = result.bounds
    lastCenter = {
      x: result.bounds.x + result.bounds.width / 2,
      y: result.bounds.y + result.bounds.height / 2,
    }
    return {
      display: resolvedDisplay,
      displayId: resolvedDisplay.id ?? null,
      workArea: area,
      scaleFactor: displayScaleFactor(resolvedDisplay),
      mode,
      ...result,
    }
  }

  function dodge({ currentBounds = lastBounds, display = null, action = null, area = null, sample = null, targetRect = null, padding = 12 } = {}) {
    const resolvedDisplay =
      display ??
      (lastDisplayId != null ? findDisplayById(screen, lastDisplayId) : null) ??
      screen?.getPrimaryDisplay?.()
    const workArea = displayWorkArea(resolvedDisplay)
    if (!workArea || !validRect(currentBounds)) return { moved: false, bounds: currentBounds }
    const anchor = getAnchorForDisplay(resolvedDisplay)
    const target = targetRect ? { rect: targetRect } : action ? { action, area: area ?? workArea, sample } : null
    const res = avoidTargetRect(currentBounds, target, workArea, {
      padding,
      margin,
      preferredEdge: anchor.edge,
    })
    if (res.moved && res.bounds) {
      dodged = true
      lastBounds = res.bounds
      lastCenter = {
        x: res.bounds.x + res.bounds.width / 2,
        y: res.bounds.y + res.bounds.height / 2,
      }
    }
    return {
      ...res,
      display: resolvedDisplay,
      rememberedEdge: anchor.edge,
    }
  }

  function reconcileDisplays({
    currentDisplayId = lastDisplayId,
    currentBounds = lastBounds,
    mode = prefs.mode,
    contentHeight = 0,
    popoverHeight = 0,
  } = {}) {
    const displays = getDisplaysList(screen)
    if (!displays.length) return { recovered: false, displayRemoved: true, display: null, bounds: null }

    const existing = currentDisplayId != null ? findDisplayById(screen, currentDisplayId) : null
    const displayRemoved = currentDisplayId != null && !existing
    let targetDisplay = existing

    if (!targetDisplay) {
      const refPoint = validRect(currentBounds)
        ? { x: currentBounds.x + currentBounds.width / 2, y: currentBounds.y + currentBounds.height / 2 }
        : lastCenter
      targetDisplay = refPoint ? nearestDisplayToPoint(displays, refPoint) : null
      if (!targetDisplay) targetDisplay = screen?.getPrimaryDisplay?.() ?? displays[0]
      dodged = false
    }

    const layout = computeBounds({
      display: targetDisplay,
      mode,
      contentHeight,
      popoverHeight,
      currentBounds: displayRemoved ? null : currentBounds,
    })
    return {
      recovered: Boolean(layout),
      displayRemoved,
      previousDisplayId: currentDisplayId,
      ...(layout ?? { display: targetDisplay, bounds: null, popoverDirection: 'down' }),
    }
  }

  function setPreferences(patch = {}) {
    if (!patch || typeof patch !== 'object') return getPreferences()
    const next = normalizeCapsulePreferences({
      ...prefs,
      ...patch,
      edgeMemory: patch.edgeMemory ? { ...prefs.edgeMemory, ...patch.edgeMemory } : prefs.edgeMemory,
    })
    prefs = next
    persist()
    return getPreferences()
  }

  function getPreferences() {
    return {
      ...prefs,
      edgeMemory: { ...prefs.edgeMemory },
    }
  }

  function applyToWindow(win, layout, { initial = false } = {}) {
    if (!win || win.isDestroyed?.() || !layout?.bounds) return false
    applyPanelBounds(win, layout.bounds, { platform, initial })
    return true
  }

  return {
    getPreferences,
    setPreferences,
    rememberPosition,
    computeBounds,
    dodge,
    reconcileDisplays,
    applyToWindow,
    clearDodge: () => {
      dodged = false
    },
    isDodged: () => dodged,
  }
}

export function createCapsuleShellController({
  layoutManager,
  trayController = null,
  getWindow = () => null,
  getControlDisplay = () => null,
  isSelecting = () => false,
  isPanelSurfaceActive = () => true,
  onHideToTray = null,
  onModeChange = null,
  onLayoutApplied = null,
  platform = process.platform,
} = {}) {
  let mode = 'panel'
  let lastVisibleMode = 'panel'
  let lastLayout = null

  function emitState(reason) {
    const state = getState()
    onModeChange?.({ ...state, reason })
    return state
  }

  function applyLayout(layout, { initial = false } = {}) {
    if (!layout) return null
    lastLayout = layout
    if (!isPanelSurfaceActive?.()) return layout
    const win = getWindow?.()
    if (win && !win.isDestroyed?.()) {
      layoutManager.applyToWindow(win, layout, { platform, initial })
    }
    onLayoutApplied?.(layout)
    return layout
  }

  function narrowToCapsule({
    contentHeight = SPOTLIGHT_COMPACT_HEIGHT,
    followWakeCursor = false,
    cursorPoint = null,
    reason = 'idle-narrow',
  } = {}) {
    if (isSelecting?.()) return { ok: false, reason: 'selecting', state: getState() }
    mode = 'capsule'
    lastVisibleMode = 'capsule'
    layoutManager.setPreferences({ mode: 'capsule' })
    if (!isPanelSurfaceActive?.()) {
      return { ok: true, layout: null, state: emitState(reason) }
    }
    const controlDisplay = getControlDisplay?.() ?? null
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const layout = layoutManager.computeBounds({
      display: followWakeCursor ? null : controlDisplay,
      mode: 'capsule',
      contentHeight,
      currentBounds,
      followWakeCursor,
      cursorPoint,
      preferDisplayId: followWakeCursor ? null : controlDisplay?.id ?? null,
    })
    applyLayout(layout)
    if (win && !win.isDestroyed?.() && !win.isVisible?.()) {
      win.show?.()
    }
    return { ok: true, layout, state: emitState(reason) }
  }

  function expandToPanel({
    contentHeight = FULL_PANEL_MIN_HEIGHT,
    followWakeCursor = false,
    cursorPoint = null,
    reason = 'user-expand',
  } = {}) {
    if (isSelecting?.()) return { ok: false, reason: 'selecting', state: getState() }
    mode = 'panel'
    lastVisibleMode = 'panel'
    layoutManager.setPreferences({ mode: 'panel' })
    if (!isPanelSurfaceActive?.()) {
      return { ok: true, layout: null, state: emitState(reason) }
    }
    const controlDisplay = getControlDisplay?.() ?? null
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const layout = layoutManager.computeBounds({
      display: followWakeCursor ? null : controlDisplay,
      mode: 'panel',
      contentHeight,
      currentBounds,
      followWakeCursor,
      cursorPoint,
      preferDisplayId: followWakeCursor ? null : controlDisplay?.id ?? null,
    })
    applyLayout(layout, { initial: reason === 'enter-desktop' })
    if (win && !win.isDestroyed?.() && !win.isVisible?.()) {
      win.show?.()
    }
    return { ok: true, layout, state: emitState(reason) }
  }

  function toggleCapsuleMode(options = {}) {
    return mode === 'capsule' ? expandToPanel(options) : narrowToCapsule(options)
  }

  function hideToTray(reason = 'capsule-hide-to-tray') {
    if (isSelecting?.()) return false
    const hideFn =
      typeof trayController?.hideToTray === 'function'
        ? (r) => trayController.hideToTray(r)
        : typeof onHideToTray === 'function'
          ? onHideToTray
          : null
    if (!hideFn) {
      throw Error('隐藏到托盘需要接入 trayController.hideToTray 以停止采集与麦克风')
    }
    const hid = hideFn(reason)
    if (!hid) return false
    mode = 'tray'
    emitState(reason)
    return true
  }

  function wake({ cursorPoint = null, contentHeight = 0, expand = true } = {}) {
    if (isSelecting?.()) return { ok: false, reason: 'selecting', state: getState() }
    const targetMode = expand ? 'panel' : mode === 'capsule' ? 'capsule' : 'panel'
    if (!isPanelSurfaceActive?.()) {
      if (typeof trayController?.reveal === 'function') {
        const revealed = trayController.reveal()
        if (!revealed) return { ok: false, reason: 'reveal-blocked', layout: null, state: getState() }
      } else {
        const win = getWindow?.()
        if (win && !win.isDestroyed?.()) {
          if (win.isMinimized?.()) win.restore?.()
          win.show?.()
          win.focus?.()
        }
      }
      mode = targetMode
      return { ok: true, layout: null, state: emitState('wake') }
    }
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const effectiveHeight =
      contentHeight > 0
        ? contentHeight
        : targetMode === 'panel' && validRect(currentBounds) && currentBounds.width <= FULL_PANEL_WIDTH + 40
          ? currentBounds.height
          : 0
    const controlDisplay = getControlDisplay?.() ?? null
    const layout = layoutManager.computeBounds({
      mode: targetMode,
      contentHeight: effectiveHeight,
      followWakeCursor: !controlDisplay,
      cursorPoint,
      preferDisplayId: controlDisplay?.id ?? null,
    })
    applyLayout(layout)
    if (typeof trayController?.reveal === 'function') {
      const revealed = trayController.reveal()
      if (!revealed) return { ok: false, reason: 'reveal-blocked', layout, state: getState() }
    } else if (win && !win.isDestroyed?.()) {
      if (win.isMinimized?.()) win.restore?.()
      win.show?.()
    }
    win?.focus?.()
    mode = targetMode
    lastVisibleMode = targetMode
    layoutManager.setPreferences({ mode: targetMode })
    return { ok: true, layout, state: emitState('wake') }
  }

  function resizeForContent({ contentHeight = 0, popoverHeight = 0, width = null } = {}) {
    if (mode === 'tray' || !isPanelSurfaceActive?.()) return null
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const controlDisplay = getControlDisplay?.() ?? null
    const layout = layoutManager.computeBounds({
      display: controlDisplay ?? lastLayout?.display ?? null,
      mode,
      contentHeight,
      popoverHeight,
      width,
      currentBounds,
    })
    return applyLayout(layout)
  }

  function handleUserDragEnd(bounds, display = null) {
    const remembered = layoutManager.rememberPosition(bounds, display)
    if (remembered) {
      lastLayout = {
        ...lastLayout,
        display: remembered.display,
        displayId: remembered.display?.id ?? null,
        bounds: remembered.bounds,
        edge: remembered.edge,
        ratio: remembered.ratio,
        popoverDirection: remembered.popoverDirection,
      }
      const win = getWindow?.()
      if (win && !win.isDestroyed?.()) {
        layoutManager.applyToWindow(win, lastLayout, { platform })
      }
      onLayoutApplied?.(lastLayout)
      emitState('drag-snap')
    }
    return remembered
  }

  function handleDisplayChange({ contentHeight = 0, popoverHeight = 0 } = {}) {
    if (mode === 'tray' || !isPanelSurfaceActive?.()) return { recovered: false, skipped: true }
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const effectiveHeight =
      contentHeight > 0
        ? contentHeight
        : mode === 'panel' && validRect(currentBounds) && currentBounds.width <= FULL_PANEL_WIDTH + 40
          ? currentBounds.height
          : 0
    const res = layoutManager.reconcileDisplays({
      currentDisplayId: lastLayout?.displayId ?? null,
      currentBounds,
      mode,
      contentHeight: effectiveHeight,
      popoverHeight,
    })
    if (res.recovered && res.bounds) {
      applyLayout(res)
      emitState(res.displayRemoved ? 'display-removed' : 'display-metrics-changed')
    }
    return res
  }

  function moveToDisplay(targetDisplay, { contentHeight = 0, reason = 'display-follow' } = {}) {
    if (!targetDisplay || mode === 'tray' || !isPanelSurfaceActive?.()) return null
    layoutManager.clearDodge?.()
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const effectiveHeight =
      contentHeight > 0
        ? contentHeight
        : mode === 'panel' && validRect(currentBounds) && currentBounds.width <= FULL_PANEL_WIDTH + 40
          ? currentBounds.height
          : 0
    const layout = layoutManager.computeBounds({
      display: targetDisplay,
      mode,
      contentHeight: effectiveHeight,
      currentBounds: null,
    })
    applyLayout(layout)
    emitState(reason)
    return layout
  }

  function dodgeForTarget(opts = {}) {
    if (mode === 'tray' || !isPanelSurfaceActive?.()) return { moved: false }
    const win = getWindow?.()
    const currentBounds = win && !win.isDestroyed?.() ? win.getBounds?.() : lastLayout?.bounds
    const res = layoutManager.dodge({
      ...opts,
      currentBounds,
      display: opts.display ?? getControlDisplay?.() ?? lastLayout?.display ?? null,
    })
    if (res.moved && res.bounds) {
      lastLayout = {
        ...lastLayout,
        display: res.display,
        displayId: res.display?.id ?? lastLayout?.displayId ?? null,
        bounds: res.bounds,
        popoverDirection: res.popoverDirection,
      }
      applyLayout(lastLayout)
    }
    return res
  }

  function getState() {
    return {
      mode,
      lastVisibleMode,
      hiddenToTray: mode === 'tray',
      displayId: lastLayout?.displayId ?? null,
      edge: lastLayout?.edge ?? null,
      popoverDirection: lastLayout?.popoverDirection ?? 'down',
      bounds: lastLayout?.bounds ? { ...lastLayout.bounds } : null,
      preferences: layoutManager.getPreferences(),
    }
  }

  return {
    narrowToCapsule,
    expandToPanel,
    toggleCapsuleMode,
    hideToTray,
    wake,
    resizeForContent,
    handleUserDragEnd,
    handleDisplayChange,
    moveToDisplay,
    dodgeForTarget,
    getState,
  }
}
