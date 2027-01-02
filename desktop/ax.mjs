import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Worker } from 'node:worker_threads'
import { delay, isAxClick } from '../src/actions.mjs'
import { compareEvidence } from './capture.mjs'
import { AX_VISION_SLOTS, SUPPORTED_AX_PLATFORMS, supportsAxTree } from './native-route.mjs'

const DEFAULT_BUDGET_MS = 150
const WINDOWS_SNAPSHOT_BUDGET_MS = 500
const COLD_START_GRACE_MS = 350
const CLOSE_GRACE_MS = 300
const LOCAL_COMMANDS_FALLBACK = '当前可使用本地命令：滚动、按键、输入文字、等待或标注。'

function sameRect(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}

function sameRectList(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (!sameRect(a[i], b[i])) return false
  }
  return true
}

function pointInRawRect(pt, rect) {
  return (
    !!pt &&
    !!rect &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    pt.x >= rect.x &&
    pt.x <= rect.x + rect.width &&
    pt.y >= rect.y &&
    pt.y <= rect.y + rect.height
  )
}

export function isLocalAxEnabled(config, runtime) {
  return Boolean(config?.desktop && config.localAx === true && supportsAxTree(runtime))
}

export function canUseAxCollector(config, runtime) {
  return Boolean(config?.desktop && (config.localAx === true || config.axTree === true) && supportsAxTree(runtime))
}

export function isEligibleAxPlan(task, provider) {
  const cfg = task?.config
  return Boolean(
    cfg?.desktop &&
      cfg.axTree === true &&
      cfg.mode === 'vision' &&
      !cfg.localOcr &&
      !task.reviewing &&
      !task.landmarks &&
      AX_VISION_SLOTS.has(cfg.modelSlot) &&
      !provider?.textOnly,
  )
}

export function resolveAxFocusTarget(
  focus,
  { platform = process.platform, resolvePid = null, excludePid = process.pid, sessionType = null } = {},
) {
  if (platform === 'win32') {
    if (typeof focus === 'string') {
      const [hwndPart, pidPart] = focus.split(':')
      const pid = Number(pidPart)
      if (!hwndPart || !/^\d+$/.test(hwndPart) || !Number.isInteger(pid) || pid <= 0 || pid === excludePid) return null
      return { pid, hwnd: hwndPart }
    }
    if (focus && typeof focus === 'object') {
      const pid = Number(focus.pid)
      if (!Number.isInteger(pid) || pid <= 0 || pid === excludePid) return null
      return { pid, ...(focus.hwnd != null ? { hwnd: String(focus.hwnd) } : {}) }
    }
    if (Number.isInteger(focus) && focus > 0 && focus !== excludePid) return { pid: focus }
    return null
  }
  if (platform === 'linux') {
    if (focus == null && sessionType === 'wayland') {
      return { pid: null, allowActiveDiscovery: true, sessionType: 'wayland' }
    }
    if (focus && typeof focus === 'object') {
      const pid = Number(focus.pid)
      if (focus.allowActiveDiscovery && (!Number.isInteger(pid) || pid <= 0)) {
        return { pid: null, allowActiveDiscovery: true, ...(sessionType ? { sessionType } : {}) }
      }
      if (!Number.isInteger(pid) || pid <= 0 || pid === excludePid) return null
      return {
        pid,
        ...(Number.isInteger(focus.xid) && focus.xid > 0 ? { xid: focus.xid } : {}),
        ...(sessionType ? { sessionType } : {}),
      }
    }
    if (Number.isInteger(focus) && focus > 0) {
      if (typeof resolvePid === 'function') {
        const pid = resolvePid(focus)
        if (!Number.isInteger(pid) || pid <= 0 || pid === excludePid) return null
        return { pid, xid: focus, ...(sessionType ? { sessionType } : {}) }
      }
      if (focus === excludePid) return null
      return { pid: focus, ...(sessionType ? { sessionType } : {}) }
    }
    return null
  }
  if (!Number.isInteger(focus) || focus <= 0 || focus === excludePid) return null
  return { pid: focus }
}

export function numberAxCandidates(observation) {
  if (!observation || !Array.isArray(observation.candidates)) return []
  const bindings = observation.bindings && typeof observation.bindings === 'object' ? observation.bindings : {}
  const list = []
  for (let i = 0; i < observation.candidates.length; i++) {
    const c = observation.candidates[i]
    if (!c || typeof c.id !== 'string') continue
    const rawRect = bindings[c.id]?.rawRect ?? null
    list.push(
      Object.freeze({
        number: list.length + 1,
        id: c.id,
        role: c.role,
        name: c.name ?? '',
        context: c.context ?? '',
        x: c.x,
        y: c.y,
        width: c.width,
        height: c.height,
        rawRect: rawRect ? { ...rawRect } : null,
        disabled: c.disabled === true,
        focused: c.focused === true,
      }),
    )
  }
  return list
}

export function localAxFallbackHint(reason, { platform = process.platform, wayland = false } = {}) {
  switch (reason) {
    case 'local_ax_disabled':
      return '未开启“允许在本地读取控件”。' + LOCAL_COMMANDS_FALLBACK
    case 'permission_denied':
    case 'access_denied':
      return (
        (platform === 'darwin'
          ? '未授予辅助功能权限，已停止本地控件读取。'
          : platform === 'win32'
            ? '目标窗口受权限保护（UIPI）或无权读取 UIA，已停止本地控件读取。'
            : '当前无权读取系统无障碍接口，已停止本地控件读取。') + LOCAL_COMMANDS_FALLBACK
      )
    case 'atspi_unavailable':
    case 'uia_unavailable':
    case 'unsupported_platform':
    case 'ax_unavailable':
      return '系统无障碍总线暂不可用，已停止本地控件读取。' + LOCAL_COMMANDS_FALLBACK
    case 'wayland_occlusion_unverified':
      return 'Wayland 会话无法可靠确认跨顶层窗口遮挡，仅保留只读观察与敏感区域保护，不作为自动点击目标。' + LOCAL_COMMANDS_FALLBACK
    case 'sensitive_boundary_unknown':
    case 'sensitive_target':
      return '检测到密码或敏感控件且边界需保护，已阻止定位输入。' + LOCAL_COMMANDS_FALLBACK
    default:
      return (
        (wayland
          ? '未能复核目标控件，当前 Wayland 会话仅支持只读观察。'
          : '未能复核目标控件，已停止本次操作。') + LOCAL_COMMANDS_FALLBACK
      )
  }
}

// Local-only read access for control numbering (07b) and workflow targeting (09).
// Strictly isolated from model prompts, history, and remote planners.
export function createLocalAxAccess({
  getConfig,
  hasControl,
  assertAuthorized = () => {},
  getFocusToken,
  resolvePid = null,
  getArea,
  getPanels,
  getMaskRects = () => [],
  getDisplay,
  getDisplays = () => null,
  getCollector,
  onClose = null,
  runtime = undefined,
  platform = runtime?.platform ?? process.platform,
  sessionType = null,
  excludePid = process.pid,
} = {}) {
  let cached = null
  let activeScope = null

  const isAuthorized = () => Boolean(hasControl?.() && isLocalAxEnabled(getConfig?.(), runtime))
  const currentSessionType = () => (typeof sessionType === 'function' ? sessionType() : sessionType)

  function clear() {
    activeScope = null
    cached = null
  }

  function close() {
    clear()
    onClose?.()
  }

  function scopeIsCurrent(scope) {
    try {
      assertAuthorized()
      return (
        isAuthorized() &&
        scope.focus === getFocusToken?.() &&
        scope.sessionType === currentSessionType() &&
        sameRect(scope.area, getArea?.()) &&
        sameRectList(scope.panels, getPanels?.() ?? []) &&
        sameRectList(scope.maskRects, getMaskRects?.() ?? []) &&
        isDeepStrictEqual(scope.display, getDisplay?.() ?? null)
      )
    } catch {
      return false
    }
  }

  function currentEntry() {
    if (cached && !scopeIsCurrent(cached.scope)) clear()
    return cached
  }

  function getCached() {
    if (!currentEntry()) return null
    return {
      observation: cached.observation,
      numbered: cached.numbered,
      capturedAt: cached.capturedAt,
      readOnly: cached.observation.readOnly === true,
      occlusionVerified: cached.observation.occlusionVerified !== false,
    }
  }

  async function snapshot(options = {}, signal) {
    const st = currentSessionType()
    const wayland = st === 'wayland'
    if (!isAuthorized()) {
      clear()
      return {
        ok: false,
        reason: 'local_ax_disabled',
        hint: localAxFallbackHint('local_ax_disabled', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted', hint: localAxFallbackHint('aborted', { platform, wayland }), stats: { elapsedMs: 0 } }
    }
    try {
      assertAuthorized()
    } catch (err) {
      clear()
      return {
        ok: false,
        reason: 'unauthorized_scope',
        error: err?.message || 'unauthorized',
        hint: localAxFallbackHint('unauthorized_scope', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }

    const startFocus = getFocusToken?.()
    const target = resolveAxFocusTarget(startFocus, { platform, resolvePid, excludePid, sessionType: st })
    if (!target) {
      clear()
      return {
        ok: false,
        reason: 'invalid_target',
        hint: localAxFallbackHint('invalid_target', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }
    const rawArea = getArea?.()
    const startArea = rawArea ? { ...rawArea } : null
    const startPanels = (getPanels?.() ?? []).map((p) => ({ ...p }))
    const maskRects = (getMaskRects?.() ?? []).map((r) => ({ ...r }))
    const collector = getCollector?.()
    if (!collector) {
      clear()
      return {
        ok: false,
        reason: 'ax_unavailable',
        hint: localAxFallbackHint('ax_unavailable', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }

    clear()
    const scope = {
      focus: startFocus,
      sessionType: st,
      area: startArea,
      panels: startPanels,
      maskRects,
      display: structuredClone(getDisplay?.() ?? null),
    }
    activeScope = scope
    const displays = getDisplays?.() ?? null
    const res = await collector.snapshot(
      {
        // Local numbering needs all visited candidates for sorting and name disambiguation.
        // Keep the reader's traversal and time limits, and the default caps for model requests.
        ...(options.controlNumbers ? { maxPromptChars: Infinity, maxNodes: Infinity } : {}),
        ...target,
        area: startArea,
        panels: startPanels,
        maskRects,
        display: scope.display,
        ...(Array.isArray(displays) ? { displays } : {}),
        ...(st ? { sessionType: st } : {}),
        excludePid,
        ...(options.budgetMs != null ? { budgetMs: options.budgetMs } : {}),
      },
      signal,
    )
    if (signal?.aborted || scope !== activeScope || !scopeIsCurrent(scope)) {
      const reason = signal?.aborted ? 'aborted' : !isAuthorized() ? 'local_ax_disabled' : 'scope_changed'
      return { ok: false, reason, hint: localAxFallbackHint(reason, { platform, wayland }), stats: res?.stats }
    }
    if (!res?.ok || !res.observation) {
      clear()
      const reason = res?.reason || 'ax_unavailable'
      return {
        ok: false,
        reason,
        hint: localAxFallbackHint(reason, { platform, wayland }),
        stats: res?.stats ?? { elapsedMs: 0 },
      }
    }
    const numbered = numberAxCandidates(res.observation)
    if (!target.allowActiveDiscovery) {
      cached = {
        observation: res.observation,
        numbered,
        capturedAt: res.observation.capturedAt ?? performance.now(),
        scope,
      }
    }
    return {
      ok: true,
      observation: res.observation,
      numbered,
      readOnly: res.observation.readOnly === true,
      occlusionVerified: res.observation.occlusionVerified !== false,
      stats: res.stats,
    }
  }

  async function hitTest(options = {}, signal) {
    const st = currentSessionType()
    const wayland = st === 'wayland'
    if (!isAuthorized()) {
      clear()
      return {
        ok: false,
        reason: 'local_ax_disabled',
        hint: localAxFallbackHint('local_ax_disabled', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted', hint: localAxFallbackHint('aborted', { platform, wayland }), stats: { elapsedMs: 0 } }
    }
    const entry = currentEntry()
    if (wayland || entry?.observation.readOnly === true) {
      return {
        ok: false,
        reason: 'wayland_occlusion_unverified',
        readOnly: true,
        hint: localAxFallbackHint('wayland_occlusion_unverified', { platform, wayland }),
      }
    }
    const id = options.binding?.id ?? (Number.isInteger(options.number)
      ? entry?.numbered[options.number - 1]?.id
      : options.id)
    const bindings = entry?.observation.bindings
    const binding = bindings && Object.hasOwn(bindings, id) ? bindings[id] : null
    if (!binding || (options.binding && !isDeepStrictEqual(binding, options.binding))) {
      return {
        ok: false,
        reason: 'invalid_binding',
        hint: localAxFallbackHint('invalid_binding', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }
    if (entry.observation.sensitiveBoundaryUnknown === true) {
      return {
        ok: false,
        reason: 'sensitive_boundary_unknown',
        hint: localAxFallbackHint('sensitive_boundary_unknown', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }

    const point =
      options.point ??
      (binding.rawRect
        ? {
            x: Math.round(binding.rawRect.x + binding.rawRect.width / 2),
            y: Math.round(binding.rawRect.y + binding.rawRect.height / 2),
          }
        : null)
    if (
      point &&
      Array.isArray(entry.observation.protectedRects) &&
      entry.observation.protectedRects.some((p) => pointInRawRect(point, p?.rawRect))
    ) {
      return {
        ok: false,
        reason: 'sensitive_target',
        hint: localAxFallbackHint('sensitive_target', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }

    const collector = getCollector?.()
    if (!collector) {
      return {
        ok: false,
        reason: 'ax_unavailable',
        hint: localAxFallbackHint('ax_unavailable', { platform, wayland }),
        stats: { elapsedMs: 0 },
      }
    }
    const { area, panels, maskRects, display } = entry.scope
    const displays = getDisplays?.() ?? null
    const res = await collector.hitTest(
      {
        binding,
        point,
        area,
        panels,
        maskRects,
        display,
        ...(Array.isArray(displays) ? { displays } : {}),
        ...(st ? { sessionType: st } : {}),
        excludePid,
        ...(options.budgetMs != null ? { budgetMs: options.budgetMs } : {}),
      },
      signal,
    )
    if (signal?.aborted || entry !== currentEntry()) {
      const reason = signal?.aborted ? 'aborted' : !isAuthorized() ? 'local_ax_disabled' : 'scope_changed'
      return { ok: false, reason, hint: localAxFallbackHint(reason, { platform, wayland }), stats: res?.stats }
    }
    if (!res?.ok || !res.matched) {
      const reason = res?.reason || 'target_mismatch'
      return {
        ok: false,
        matched: false,
        reason,
        ...(res?.readOnly ? { readOnly: true } : {}),
        hint: localAxFallbackHint(reason, { platform, wayland }),
        stats: res?.stats ?? { elapsedMs: 0 },
      }
    }
    return res
  }

  return {
    isAuthorized,
    observeFocus(id) {
      if (activeScope && activeScope.focus !== id) clear()
    },
    snapshot,
    hitTest,
    getCached,
    clear,
    close,
  }
}

// Speech previews use AX without a screenshot. Keep the original control
// instance so a lock or a new desktop session invalidates a pending read.
export async function captureAxPreview(control, collector, focusOrPid, signal, options = {}) {
  control.assertDisplay()
  const platform = options.platform ?? control.os ?? process.platform
  const target = resolveAxFocusTarget(focusOrPid, {
    platform,
    resolvePid: options.resolvePid ?? ((id) => control.driver?.focusPid?.(id)),
    excludePid: options.excludePid ?? process.pid,
    sessionType: options.sessionType ?? null,
  })
  if (!target) return null
  const budgetMs = options.budgetMs != null ? options.budgetMs : platform === 'win32' ? undefined : 65
  const result = await collector.snapshot(
    {
      ...target,
      area: control.area,
      panels: [control.panel.getBounds()],
      display: options.display ?? control.display,
      ...(Array.isArray(options.displays) ? { displays: options.displays } : {}),
      ...(options.sessionType ? { sessionType: options.sessionType } : {}),
      ...(budgetMs != null ? { budgetMs } : {}),
    },
    signal,
  )
  signal.throwIfAborted()
  control.assertDisplay()
  return result?.observation
}

// Acquire a fresh screenshot and matching AX snapshot in the same observation.
// Any change to focus, display, viewport or panel bounds drops the AX tree.
export async function captureDesktopSample({
  task,
  provider,
  signal,
  compact,
  recentImage,
  captureWithMeta,
  focusToken,
  resolvePid = null,
  platform = process.platform,
  sessionType = null,
  getPanelBounds,
  getArea,
  getDisplay,
  getDisplays = null,
  assertDisplay,
  getAxCollector,
  excludePid = process.pid,
  budgetMs,
}) {
  if (!isEligibleAxPlan(task, provider)) {
    return recentImage(signal, compact)
  }
  const startFocus = focusToken()
  const startArea = { ...getArea() }
  const startPanel = { ...getPanelBounds() }
  const cap = await captureWithMeta(signal, compact)
  signal.throwIfAborted()
  assertDisplay()
  const invalidScope = () =>
    cap.panelMoved ||
    focusToken() !== startFocus ||
    !sameRect(getArea(), startArea) ||
    !sameRect(getPanelBounds(), startPanel)
  const target = resolveAxFocusTarget(startFocus, { platform, resolvePid, excludePid, sessionType })
  if (invalidScope() || !target) {
    return { frame: cap.frame, observation: null }
  }
  const collector = getAxCollector()
  if (!collector) return { frame: cap.frame, observation: null }
  const displays = getDisplays?.() ?? null
  const axRes = await collector.snapshot(
    {
      ...target,
      area: cap.area,
      panels: cap.rawPanels,
      maskRects: cap.maskRects,
      display: getDisplay(),
      ...(Array.isArray(displays) ? { displays } : {}),
      ...(sessionType ? { sessionType } : {}),
      excludePid,
      ...(budgetMs != null ? { budgetMs } : {}),
    },
    signal,
  )
  signal.throwIfAborted()
  assertDisplay()
  if (invalidScope() || !axRes?.ok || !axRes.observation) {
    return { frame: cap.frame, observation: null }
  }
  const observation = axRes.observation
  // Active discovery cannot bind a Wayland window to the earlier screenshot.
  // Keep only local safeguards if identity or stacking could not be verified.
  if (target.allowActiveDiscovery || observation.occlusionVerified === false) {
    return {
      frame: cap.frame,
      observation: { ...observation, readOnly: true, candidates: [], bindings: {} },
    }
  }
  return { frame: cap.frame, observation }
}

const READBACK_ACTION_NAMES = new Set(['click', 'doubleClick', 'rightClick', 'type'])
const SENSITIVE_ROLE_RE = /secure|password/i

function isSensitiveCandidate(c, observation) {
  if (!c || typeof c !== 'object') return false
  if (SENSITIVE_ROLE_RE.test(String(c.role || '')) || SENSITIVE_ROLE_RE.test(String(c.subrole || ''))) return true
  const protectedRects = observation?.protectedRects
  const rawRect = observation?.bindings?.[c.id]?.rawRect
  if (Array.isArray(protectedRects) && protectedRects.length && rawRect) {
    for (const p of protectedRects) {
      const r = p?.rawRect
      if (!r) continue
      const intersects =
        rawRect.x < r.x + r.width &&
        rawRect.x + rawRect.width > r.x &&
        rawRect.y < r.y + r.height &&
        rawRect.y + rawRect.height > r.y
      if (intersects) return true
    }
  }
  return false
}

function candidateContainsPoint(c, x, y) {
  if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y)) return false
  const hw = Math.max(8, (Number.isFinite(c.width) ? c.width : 0) / 2)
  const hh = Math.max(8, (Number.isFinite(c.height) ? c.height : 0) / 2)
  return x >= c.x - hw && x <= c.x + hw && y >= c.y - hh && y <= c.y + hh
}

function formatReadbackControl(c) {
  const role = typeof c?.role === 'string' && c.role ? c.role : 'control'
  const name = typeof c?.name === 'string' && c.name.trim() ? ` "${c.name.trim().slice(0, 60)}"` : ''
  const id = typeof c?.id === 'string' && c.id ? ` (${c.id})` : ''
  return `${role}${name}${id}`
}

function findActedCandidate(observation, action) {
  if (!observation || !Array.isArray(observation.candidates) || !action) return null
  if (isAxClick(action) && typeof action.target === 'string') {
    const byId = observation.candidates.find((c) => c?.id === action.target)
    if (byId) return byId
  }
  if (action.name === 'type') {
    return (
      observation.candidates.find(
        (c) => c?.focused === true && (c.role === 'textbox' || c.role === 'combobox'),
      ) ?? null
    )
  }
  if (Number.isFinite(action.x) && Number.isFinite(action.y)) {
    let best = null
    let bestArea = Infinity
    for (const c of observation.candidates) {
      if (!candidateContainsPoint(c, action.x, action.y)) continue
      const area = Math.max(1, (c.width || 16) * (c.height || 16))
      if (area < bestArea) {
        best = c
        bestArea = area
      }
    }
    return best
  }
  return null
}

function findMatchingCandidate(nextObservation, prior) {
  if (!nextObservation || !Array.isArray(nextObservation.candidates) || !prior) return null
  if (typeof prior.id === 'string' && prior.id) {
    const byId = nextObservation.candidates.find((c) => c?.id === prior.id)
    if (byId) return byId
  }
  const byIdentity = nextObservation.candidates.find(
    (c) =>
      c?.role === prior.role &&
      (c.name ?? '') === (prior.name ?? '') &&
      (c.context ?? '') === (prior.context ?? '') &&
      Math.abs((c.x ?? 0) - (prior.x ?? 0)) <= 40 &&
      Math.abs((c.y ?? 0) - (prior.y ?? 0)) <= 40,
  )
  if (byIdentity) return byIdentity
  return (
    nextObservation.candidates.find(
      (c) =>
        c?.role === prior.role &&
        Math.abs((c.x ?? 0) - (prior.x ?? 0)) <= 20 &&
        Math.abs((c.y ?? 0) - (prior.y ?? 0)) <= 20,
    ) ?? null
  )
}

function sanitizeReadbackValue(value) {
  if (typeof value !== 'string') return undefined
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80)
}

export function readbackAxAction(priorObservation, nextObservation, action) {
  if (!action || !READBACK_ACTION_NAMES.has(action.name)) return null
  if (!nextObservation || !Array.isArray(nextObservation.candidates)) return null
  if (nextObservation.sensitiveFocused === true || nextObservation.sensitiveBoundaryUnknown === true) return null
  if (priorObservation && priorObservation.windowId && nextObservation.windowId && priorObservation.windowId !== nextObservation.windowId) {
    return null
  }
  const prior = findActedCandidate(priorObservation, action)
  if (!prior) return null
  if (isSensitiveCandidate(prior, priorObservation)) return null
  const next = findMatchingCandidate(nextObservation, prior)
  if (next && isSensitiveCandidate(next, nextObservation)) return null
  const control = formatReadbackControl(next ?? prior)
  if (!next) {
    return Object.freeze({
      action: action.name,
      status: 'disappeared',
      control,
      changes: Object.freeze(['control no longer present']),
    })
  }
  const changes = []
  for (const field of ['checked', 'selected', 'expanded', 'disabled', 'focused']) {
    if (prior[field] !== next[field] && (prior[field] !== undefined || next[field] !== undefined)) {
      changes.push(`${field}: ${String(prior[field])} -> ${String(next[field])}`)
    }
  }
  if ((prior.name ?? '') !== (next.name ?? '')) {
    changes.push(`name: ${JSON.stringify(prior.name ?? '')} -> ${JSON.stringify(next.name ?? '')}`)
  }
  const priorVal = sanitizeReadbackValue(prior.value)
  const nextVal = sanitizeReadbackValue(next.value)
  if (priorVal !== nextVal && (priorVal !== undefined || nextVal !== undefined)) {
    changes.push(`value: ${JSON.stringify(priorVal ?? '')} -> ${JSON.stringify(nextVal ?? '')}`)
  }
  return Object.freeze({
    action: action.name,
    status: changes.length ? 'changed' : 'unchanged',
    control,
    changes: Object.freeze(changes),
  })
}

function compactDeltaControl(c) {
  return {
    id: c.id,
    role: c.role,
    ...(c.name ? { name: c.name } : {}),
    ...(c.context ? { context: c.context } : {}),
    ...(Number.isFinite(c.x) ? { x: Math.round(c.x) } : {}),
    ...(Number.isFinite(c.y) ? { y: Math.round(c.y) } : {}),
    ...(typeof c.checked === 'boolean' || c.checked === 'mixed' ? { checked: c.checked } : {}),
    ...(typeof c.selected === 'boolean' ? { selected: c.selected } : {}),
    ...(typeof c.expanded === 'boolean' ? { expanded: c.expanded } : {}),
    ...(typeof c.focused === 'boolean' ? { focused: c.focused } : {}),
    ...(c.offscreen === true ? { offscreen: true } : {}),
    ...(c.scrollHint ? { scrollHint: c.scrollHint } : {}),
  }
}

function visibleSafeCandidates(obs) {
  if (!obs || !Array.isArray(obs.candidates)) return []
  return obs.candidates.filter((c) => c && typeof c.id === 'string' && c.id && c.disabled !== true && !isSensitiveCandidate(c, obs))
}

function candidateSig(c) {
  return `${c.role || ''}\0${c.name || ''}\0${c.context || ''}`
}

export function diffAxObservations(
  priorObservation,
  nextObservation,
  { maxDeltaItems = 40, minControlsForAx = 1 } = {},
) {
  if (!nextObservation || !Array.isArray(nextObservation.candidates)) return null
  if (nextObservation.sensitiveFocused === true || nextObservation.sensitiveBoundaryUnknown === true) return null
  const nextList = visibleSafeCandidates(nextObservation)
  if (nextList.length < minControlsForAx) {
    return Object.freeze({ mode: 'sparse', count: nextList.length })
  }
  if (!priorObservation || !Array.isArray(priorObservation.candidates)) return null
  if (priorObservation.windowId !== nextObservation.windowId) return null
  if (
    Boolean(priorObservation.sensitiveFocused) !== Boolean(nextObservation.sensitiveFocused) ||
    Boolean(priorObservation.sensitiveBoundaryUnknown) !== Boolean(nextObservation.sensitiveBoundaryUnknown)
  ) {
    return null
  }
  const priorList = visibleSafeCandidates(priorObservation)
  if (priorList.length < minControlsForAx) return null

  const priorById = new Map(priorList.map((c) => [c.id, c]))
  const matchedPriorIds = new Set()
  const added = []
  const changed = []

  for (const next of nextList) {
    let prior = priorById.get(next.id)
    if (prior && candidateSig(prior) !== candidateSig(next)) {
      prior = priorList.find((p) => !matchedPriorIds.has(p.id) && candidateSig(p) === candidateSig(next)) ?? prior
    }
    if (!prior) {
      prior = priorList.find((p) => !matchedPriorIds.has(p.id) && candidateSig(p) === candidateSig(next))
    }
    if (!prior) {
      added.push(compactDeltaControl(next))
      continue
    }
    matchedPriorIds.add(prior.id)
    const diffs = []
    for (const field of ['checked', 'selected', 'expanded', 'focused', 'disabled', 'offscreen', 'scrollHint']) {
      if (prior[field] !== next[field] && (prior[field] !== undefined || next[field] !== undefined)) {
        diffs.push(`${field}: ${String(prior[field])} -> ${String(next[field])}`)
      }
    }
    if ((prior.name ?? '') !== (next.name ?? '')) {
      diffs.push(`name: ${JSON.stringify(prior.name ?? '')} -> ${JSON.stringify(next.name ?? '')}`)
    }
    if (prior.id !== next.id) {
      diffs.push(`id: ${prior.id} -> ${next.id}`)
    }
    if (diffs.length) {
      changed.push({
        id: next.id,
        role: next.role,
        ...(next.name ? { name: next.name } : {}),
        changes: diffs,
      })
    }
  }

  const removed = []
  for (const prior of priorList) {
    if (!matchedPriorIds.has(prior.id)) {
      removed.push(prior.name ? `${prior.id}:${prior.name}` : prior.id)
    }
  }

  const totalDiff = added.length + removed.length + changed.length
  if (totalDiff === 0) {
    return Object.freeze({ unchanged: true, totalCount: nextList.length })
  }
  if (totalDiff > maxDeltaItems) return null
  return Object.freeze({
    ...(added.length ? { added } : {}),
    ...(removed.length ? { removed } : {}),
    ...(changed.length ? { changed } : {}),
    totalCount: nextList.length,
  })
}

const CLOCK_TIME_RE = /\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*[ap]m)?\b/gi
const DURATION_PCT_EN_RE =
  /\b\d+(?:\.\d+)?\s*(?:(?:ms|s|sec|secs|second|seconds|min|mins|minute|minutes|hr|hrs|hour|hours)\b|%)/gi
const DURATION_ZH_RE = /\d+(?:\.\d+)?\s*(?:毫秒|秒钟|秒|分钟|分|小时)/g

function normalizeJitterText(text) {
  if (typeof text !== 'string') return ''
  return text
    .replace(CLOCK_TIME_RE, '<TIME>')
    .replace(DURATION_PCT_EN_RE, '<NUM>')
    .replace(DURATION_ZH_RE, '<NUM>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function isJitterOnlyTextChange(before, after) {
  const a = typeof before === 'string' ? before.trim() : ''
  const b = typeof after === 'string' ? after.trim() : ''
  if (a === b) return true
  if (!a || !b) return false
  const na = normalizeJitterText(a)
  const nb = normalizeJitterText(b)
  return na === nb && (na.includes('<time>') || na.includes('<num>'))
}

function parseNameChange(entry) {
  const m = /^name: (".*") -> (".*")$/.exec(entry)
  if (!m) return null
  try {
    return [JSON.parse(m[1]), JSON.parse(m[2])]
  } catch {
    return null
  }
}

export function detectAxWaitWakeup(baselineObservation, nextObservation) {
  if (!baselineObservation || !nextObservation) return { woke: false }
  if (baselineObservation.windowId !== nextObservation.windowId) {
    return { woke: true, reason: 'window_changed' }
  }
  if (
    Boolean(baselineObservation.sensitiveFocused) !== Boolean(nextObservation.sensitiveFocused) ||
    Boolean(baselineObservation.sensitiveBoundaryUnknown) !== Boolean(nextObservation.sensitiveBoundaryUnknown)
  ) {
    return { woke: true, reason: 'sensitive_changed' }
  }
  const delta = diffAxObservations(baselineObservation, nextObservation)
  if (delta === null) return { woke: true, reason: 'major_change' }
  if (delta.mode === 'sparse' || delta.unchanged) return { woke: false }

  const filteredChanged = []
  for (const item of delta.changed ?? []) {
    const meaningful = item.changes.filter((entry) => {
      if (entry.startsWith('id: ')) return false
      if (entry.startsWith('name: ')) {
        const pair = parseNameChange(entry)
        return pair ? !isJitterOnlyTextChange(pair[0], pair[1]) : true
      }
      return true
    })
    if (meaningful.length) filteredChanged.push({ ...item, changes: meaningful })
  }

  const priorById = new Map(visibleSafeCandidates(baselineObservation).map((c) => [c.id, c]))
  const removedItems = (delta.removed ?? []).map((entry) => {
    const id = entry.split(':')[0]
    return { entry, node: priorById.get(id) ?? null }
  })
  const matchedRemovedIdx = new Set()
  const filteredAdded = []
  for (const added of delta.added ?? []) {
    const addedNorm = normalizeJitterText(added.name ?? '')
    const hasJitterToken = addedNorm.includes('<time>') || addedNorm.includes('<num>')
    let jitterPairIdx = -1
    if (hasJitterToken) {
      jitterPairIdx = removedItems.findIndex(
        (r, idx) =>
          !matchedRemovedIdx.has(idx) &&
          r.node &&
          r.node.role === added.role &&
          (r.node.context ?? '') === (added.context ?? '') &&
          isJitterOnlyTextChange(r.node.name ?? '', added.name ?? ''),
      )
    }
    if (jitterPairIdx >= 0) {
      matchedRemovedIdx.add(jitterPairIdx)
    } else {
      filteredAdded.push(added)
    }
  }
  const filteredRemoved = removedItems.filter((_, idx) => !matchedRemovedIdx.has(idx)).map((r) => r.entry)

  if (!filteredAdded.length && !filteredRemoved.length && !filteredChanged.length) {
    return { woke: false }
  }
  return {
    woke: true,
    reason: 'ax_delta',
    delta: Object.freeze({
      ...(filteredAdded.length ? { added: filteredAdded } : {}),
      ...(filteredRemoved.length ? { removed: filteredRemoved } : {}),
      ...(filteredChanged.length ? { changed: filteredChanged } : {}),
      totalCount: delta.totalCount,
    }),
  }
}

export async function waitForAxWakeup({
  ms,
  baseline,
  snapshot,
  signal,
  pollMs = 150,
  delayFn = delay,
  now = () => performance.now(),
} = {}) {
  const startedAt = now()
  const waitSignal = signal ?? new AbortController().signal
  if (!Number.isFinite(ms) || ms <= 0) {
    return { woke: false, reason: 'timer', elapsedMs: 0 }
  }
  if (!baseline || typeof snapshot !== 'function' || ms <= pollMs) {
    await delayFn(ms, waitSignal)
    return { woke: false, reason: 'timer', elapsedMs: roundMs(now() - startedAt) }
  }
  while (true) {
    const remaining = ms - (now() - startedAt)
    if (remaining <= 0) break
    await delayFn(Math.min(pollMs, remaining), waitSignal)
    if (waitSignal.aborted) break
    let next = null
    try {
      next = await snapshot(waitSignal)
    } catch (err) {
      if (waitSignal.aborted) throw err
    }
    if (!next) continue
    const check = detectAxWaitWakeup(baseline, next)
    if (check.woke) {
      return {
        woke: true,
        reason: check.reason,
        ...(check.delta ? { delta: check.delta } : {}),
        observation: next,
        elapsedMs: roundMs(now() - startedAt),
      }
    }
  }
  return { woke: false, reason: 'timeout', elapsedMs: roundMs(now() - startedAt) }
}

// Shared post-click evidence + frame-bound AX registration used by desktop/main.mjs
// and tested directly for clock-only, delayed local repaint, and cross-page navigation.
export async function observeDesktopFrame({
  task,
  signal,
  compact,
  hasControl,
  captureSample,
  digest,
  describeFrame,
  allowListUpdate = false,
  allowDistantChange = false,
  earlyCheckWait = false,
  fallbackCheck = null,
  canRecordAx = () => true,
  compare = compareEvidence,
  now = () => performance.now(),
}) {
  const previous = task.history.at(-1)
  const axPrevious = isAxClick(previous)
  const priorAxObservation = task.lastAxObservation ?? null
  const checking = Boolean(
    task.priorEvidence &&
      previous?.name === 'click' &&
      !task.config.localOcr &&
      (task.flow || task.config.brain === 'dual' || axPrevious),
  )
  let evidence
  let change
  let readback = null
  const unwrap = (sample) => (typeof sample === 'string' ? sample : sample.frame)
  const sample = await task.observeAfterInput(
    async () => {
      evidence = undefined
      change = undefined
      readback = null
      task.targetUpdated = false
      return captureSample()
    },
    (s) => digest(unwrap(s)),
    (s) => {
      const obs = typeof s === 'string' ? null : s?.observation ?? null
      readback = obs ? readbackAxAction(priorAxObservation, obs, previous) : null
      if (!checking) return true
      const frame = unwrap(s)
      evidence = describeFrame(frame)
      change = compare(task.priorEvidence, evidence, previous, { allowListUpdate })
      task.targetUpdated = change.target || readback?.status === 'changed'
      if (earlyCheckWait && now() - task.inputAt < 100) return false
      return change.relevant || readback?.status === 'changed'
    },
  )
  const frame = unwrap(sample)
  const observation = typeof sample === 'string' ? null : sample.observation ?? null
  if (!readback && observation) readback = readbackAxAction(priorAxObservation, observation, previous)
  const axConfirmed = readback?.status === 'changed'
  task.distantChange = Boolean(change?.changed && !change.relevant && !axConfirmed && allowDistantChange)
  if (checking && !change?.relevant && !axConfirmed && !task.distantChange) {
    if (!fallbackCheck || !fallbackCheck(evidence, previous)) {
      throw Error('未能确认目标变化，请检查屏幕')
    }
  }
  if (hasControl && !task.config.guide) {
    const next = evidence || describeFrame(frame)
    if (!next) throw Error('屏幕帧已过期，请重新下令')
    task.recordEvidence(next)
    task.observedEvidence = next
  }
  if (typeof task.recordAxReadback === 'function') {
    task.recordAxReadback(readback)
  } else {
    task.axReadback = readback
  }
  const axDelta = observation ? diffAxObservations(priorAxObservation, observation) : null
  if (typeof task.recordAxDelta === 'function') {
    task.recordAxDelta(axDelta)
  } else {
    task.axDelta = axDelta
  }
  if (observation && canRecordAx() && !signal.aborted) {
    task.recordObservation(observation)
  }
  return frame
}

function roundMs(n) {
  return Math.round(n * 100) / 100
}

// libatspi keeps global state and attaches its D-Bus connections to the default
// GLib context, which Chromium iterates on the main thread. A worker thread would
// race with it, so the Linux reader runs in its own process.
export class AxProcess {
  constructor(url) {
    const child = fork(fileURLToPath(url), ['--ax-process'], {
      execArgv: [],
      // Requests may carry Infinity, which JSON turns into null.
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    })
    this.child = child
    this.on = child.on.bind(child)
    this.once = child.once.bind(child)
    this.postMessage = (msg) => void child.send(msg)
  }

  terminate() {
    return new Promise((resolve) => {
      this.child.once('exit', resolve)
      if (!this.child.kill('SIGKILL')) resolve()
    })
  }
}

// Isolated single-inflight AX collector. Never blocks the main thread, skips
// while busy or stalled, drops late results after timeout, and recovers once
// the worker finishes without spawning extra workers.
export function createAxCollector({
  platform = process.platform,
  WorkerType = platform === 'linux' ? AxProcess : Worker,
  workerUrl = new URL('./ax-worker.mjs', import.meta.url),
  workerData = { platform },
  defaultBudgetMs,
  coldStartGraceMs = COLD_START_GRACE_MS,
  now = () => performance.now(),
} = {}) {
  let worker = null
  let closed = false
  let closePromise = null
  let nextId = 0
  let inFlight = null
  let stalled = false
  let warmed = false

  function detachInFlight(entry) {
    if (!entry) return
    clearTimeout(entry.timer)
    if (entry.signal && entry.onAbort) {
      entry.signal.removeEventListener('abort', entry.onAbort)
    }
  }

  function settle(entry, result) {
    if (!entry || entry.settled) return
    entry.settled = true
    detachInFlight(entry)
    entry.resolve(result)
  }

  function handleWorkerFailure(failedWorker, reason) {
    if (worker !== failedWorker) return
    worker = null
    stalled = false
    warmed = false
    const active = inFlight
    inFlight = null
    if (active && !active.settled) {
      settle(active, { ok: false, reason, stats: { elapsedMs: roundMs(now() - active.startedAt) } })
    }
  }

  function ensureWorker() {
    if (worker) return worker
    const w = new WorkerType(workerUrl, { workerData })
    worker = w
    w.on('message', (msg) => {
      if (worker !== w || !msg || typeof msg !== 'object') return
      if (msg.type === 'ready') {
        if (msg.ok) warmed = true
        return
      }
      const active = inFlight
      if (!active || active.id !== msg.id) return
      inFlight = null
      stalled = false
      warmed = true
      if (msg.result?.reason === 'atspi_unavailable') {
        // libatspi cannot recover in place. Start a new process now, so the next
        // read does not spend its budget on that.
        worker = null
        warmed = false
        void w.terminate?.()
        try {
          ensureWorker()
        } catch {}
      }
      if (active.settled) {
        // Late response after timeout/abort: discard without overwriting current state.
        return
      }
      const result = msg.result && typeof msg.result === 'object' ? msg.result : { ok: false, reason: 'invalid_result' }
      const totalMs = roundMs(now() - active.startedAt)
      result.stats = { ...(result.stats ?? {}), totalMs }
      settle(active, result)
    })
    w.on('error', () => handleWorkerFailure(w, 'worker_error'))
    w.on('exit', () => handleWorkerFailure(w, 'worker_exit'))
    return w
  }

  function dispatch(type, request = {}, signal) {
    if (closed) return Promise.resolve({ ok: false, reason: 'closed', stats: { elapsedMs: 0 } })
    if (!SUPPORTED_AX_PLATFORMS.has(platform)) {
      return Promise.resolve({ ok: false, reason: 'unsupported_platform', stats: { elapsedMs: 0 } })
    }
    if (signal?.aborted) {
      return Promise.resolve({ ok: false, reason: 'aborted', stats: { elapsedMs: 0 } })
    }
    if (inFlight) {
      return Promise.resolve({
        ok: false,
        reason: stalled ? 'collector_stalled' : 'busy',
        stats: { elapsedMs: 0 },
      })
    }

    const defaultForRequest =
      defaultBudgetMs != null
        ? defaultBudgetMs
        : type === 'snapshot' && platform === 'win32'
          ? WINDOWS_SNAPSHOT_BUDGET_MS
          : DEFAULT_BUDGET_MS
    const budgetMs = Math.max(
      15,
      request.budgetMs != null ? request.budgetMs : defaultForRequest + (warmed ? 0 : coldStartGraceMs),
    )
    const startedAt = now()
    const sentAt = Date.now()
    const id = (nextId = (nextId + 1) >>> 0 || 1)

    return new Promise((resolve) => {
      const entry = { id, startedAt, resolve, signal, onAbort: null, timer: null, settled: false }
      inFlight = entry

      entry.timer = setTimeout(() => {
        if (inFlight !== entry || entry.settled) return
        stalled = true
        settle(entry, {
          ok: false,
          reason: 'timeout',
          stats: { elapsedMs: roundMs(now() - startedAt), budgetExceeded: true },
        })
      }, budgetMs)

      if (signal) {
        entry.onAbort = () => {
          if (inFlight !== entry || entry.settled) return
          stalled = true
          settle(entry, {
            ok: false,
            reason: 'aborted',
            stats: { elapsedMs: roundMs(now() - startedAt) },
          })
        }
        signal.addEventListener('abort', entry.onAbort, { once: true })
      }

      try {
        const w = ensureWorker()
        w.postMessage({ id, type, request: { ...request, budgetMs, sentAt } })
      } catch {
        inFlight = null
        stalled = false
        settle(entry, {
          ok: false,
          reason: 'worker_error',
          stats: { elapsedMs: roundMs(now() - startedAt) },
        })
      }
    })
  }

  return {
    warmup() {
      if (closed || !SUPPORTED_AX_PLATFORMS.has(platform) || worker) return false
      try {
        const w = ensureWorker()
        w.postMessage({ type: 'warmup' })
        return true
      } catch {
        return false
      }
    },
    snapshot: (request, signal) => dispatch('snapshot', request, signal),
    hitTest: (request, signal) => dispatch('hitTest', request, signal),
    status: () => ({ active: Boolean(worker), busy: Boolean(inFlight), stalled, warmed, closed }),
    close() {
      if (closePromise) return closePromise
      closed = true
      const active = inFlight
      const wasStalled = stalled || Boolean(active)
      inFlight = null
      stalled = false
      if (active && !active.settled) {
        settle(active, { ok: false, reason: 'closed', stats: { elapsedMs: roundMs(now() - active.startedAt) } })
      }
      const w = worker
      worker = null
      if (!w) {
        closePromise = Promise.resolve()
        return closePromise
      }
      if (wasStalled) {
        closePromise = Promise.resolve(w.terminate?.()).catch(() => {})
        return closePromise
      }
      closePromise = new Promise((resolve) => {
        let done = false
        const finish = () => {
          if (done) return
          done = true
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          Promise.resolve(w.terminate?.())
            .catch(() => {})
            .finally(finish)
        }, CLOSE_GRACE_MS)
        timer.unref?.()
        w.once?.('exit', finish)
        try {
          w.postMessage({ type: 'close' })
        } catch {
          Promise.resolve(w.terminate?.())
            .catch(() => {})
            .finally(finish)
        }
      })
      return closePromise
    },
  }
}
