// Desktop private persistence (atomic 0600 workflows.json) and stepwise
// semantic relocation + verification runner aligned with local AX access.
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { action, axTarget, delay, modelAction, observedLabel, pointInRawRect, toPoint } from '../src/actions.mjs'
import { isEditableRole } from '../src/safety-floor.mjs'
import {
  MAX_WORKFLOWS,
  WORKFLOW_SCHEMA_VERSION,
  assertNoSensitivePayload,
  assertSafeObjectTree,
  assertWorkflowInputFocus,
  assertWorkflowScope,
  buildNonPointerWorkflowAction,
  canvasStateChanged,
  findWorkflowByNameOrId,
  isSameFocusOwner,
  matchSemanticControl,
  parseWorkflowTrigger,
  renderWorkflowSteps,
  resolveCanvasWorkflowStep,
  resolveWorkflowParams,
  validateWorkflow,
  validateWorkflowStore,
  workflowRevision,
} from '../src/workflows.mjs'

const MAX_STORE_BYTES = 512 * 1024
const PERMISSION_ERROR_ZH = '无法确保工作流文件的当前用户私有权限，已拒绝写入'
const POINTER_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'drag', 'mark', 'arrow', 'move'])
const NON_MUTATING_ACTIONS = new Set(['wait', 'mark', 'arrow', 'clear', 'move'])

function currentUid(getuid = process.getuid) {
  return typeof getuid === 'function' ? getuid() : null
}

function assertRegularPrivateFile(filePath, { platform, getuid, windowsAcl }) {
  const st = lstatSync(filePath)
  if (st.isSymbolicLink() || !st.isFile()) {
    throw Error(PERMISSION_ERROR_ZH)
  }
  if (platform === 'win32') {
    if (windowsAcl) {
      const sid = windowsAcl.getCurrentUserSid()
      const check = windowsAcl.verify?.(windowsAcl.readSddl(filePath), sid)
      if (check && !check.ok) throw Error(PERMISSION_ERROR_ZH)
    }
    return
  }
  const uid = currentUid(getuid)
  if ((uid !== null && st.uid !== uid) || (st.mode & 0o777) !== 0o600) {
    throw Error(PERMISSION_ERROR_ZH)
  }
}

export function createWorkflowStore({
  directory,
  fileName = 'workflows.json',
  platform = process.platform,
  getuid = process.getuid,
  windowsAcl = null,
} = {}) {
  if (typeof directory !== 'string' || !directory.trim()) {
    throw Error('工作流存储目录无效')
  }
  const filePath = join(directory, fileName)

  function readState(strict = false) {
    const dirProbe = lstatSync(directory, { throwIfNoEntry: false })
    if (!dirProbe) return { version: WORKFLOW_SCHEMA_VERSION, entries: [] }
    if (dirProbe.isSymbolicLink() || !dirProbe.isDirectory()) {
      throw Error('工作流存储目录无效（已拒绝符号链接）')
    }
    const probe = lstatSync(filePath, { throwIfNoEntry: false })
    if (!probe) return { version: WORKFLOW_SCHEMA_VERSION, entries: [] }
    if (probe.isSymbolicLink() || !probe.isFile()) {
      throw Error('工作流文件必须是普通文件（已拒绝符号链接）')
    }
    if (probe.size > MAX_STORE_BYTES) {
      throw Error('工作流文件体积超出限制')
    }
    if (platform === 'win32') assertRegularPrivateFile(filePath, { platform, windowsAcl })
    let fd
    let raw
    try {
      const flags = constants.O_RDONLY | (platform !== 'win32' && constants.O_NOFOLLOW ? constants.O_NOFOLLOW : 0)
      fd = openSync(filePath, flags)
      const st = fstatSync(fd)
      if (!st.isFile() || st.size > MAX_STORE_BYTES) {
        throw Error('工作流文件无效或超出体积限制')
      }
      if (platform !== 'win32') {
        const uid = currentUid(getuid)
        if (uid !== null && st.uid !== uid) {
          throw Error('工作流文件不属于当前操作系统用户，已拒绝读取')
        }
        if ((st.mode & 0o077) !== 0) {
          fchmodSync(fd, 0o600)
        }
      }
      raw = readFileSync(fd, 'utf8')
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch {}
      }
    }
    assertNoSensitivePayload(raw)
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw Error('工作流文件 JSON 已损坏')
    }
    assertSafeObjectTree(parsed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw Error('工作流存储文件格式无效')
    }
    if (parsed.version != null && parsed.version !== WORKFLOW_SCHEMA_VERSION) {
      throw Error('不支持的工作流存储版本')
    }
    if (strict && !Array.isArray(parsed.workflows)) throw Error('WORKFLOW_IMPORT_STALE')
    if (parsed.workflows !== undefined && !Array.isArray(parsed.workflows)) {
      throw Error('工作流存储文件格式无效')
    }
    const list = Array.isArray(parsed.workflows) ? parsed.workflows : []
    if (list.length > MAX_WORKFLOWS) {
      throw Error(`工作流数量不能超过 ${MAX_WORKFLOWS} 条`)
    }
    const seenIds = new Set()
    const entries = []
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw Error('工作流存储文件包含无效条目')
      }
      const id = typeof item.id === 'string' ? item.id.trim() : ''
      if (!id) throw Error('工作流存储文件包含无效条目')
      if (seenIds.has(id)) throw Error(`存在重复的工作流 id：${id}`)
      seenIds.add(id)
      // Validate the whole workflow first. Only structurally valid entries
      // rejected solely by the newly added sensitive labels are kept as blocked
      // legacy records; structural errors and legacy-blocked labels still fail.
      const sensitive = []
      const workflow = validateWorkflow(item, {
        generateId: false,
        onSensitive: (finding) => sensitive.push(finding),
      })
      const legacy = sensitive.find((finding) => finding.legacy)
      if (legacy) throw Error(legacy.message)
      if (sensitive.length) entries.push({ id, blocked: item })
      else entries.push({ id: workflow.id, workflow })
    }
    return { version: WORKFLOW_SCHEMA_VERSION, entries }
  }

  function publicStore(state) {
    return {
      version: WORKFLOW_SCHEMA_VERSION,
      workflows: state.entries.filter((entry) => entry.workflow).map((entry) => entry.workflow),
    }
  }

  function readStore(strict = false) {
    return publicStore(readState(strict))
  }

  function writeState(state) {
    const valid = state.entries.filter((entry) => entry.workflow).map((entry) => entry.workflow)
    validateWorkflowStore({ version: WORKFLOW_SCHEMA_VERSION, workflows: valid })
    if (state.entries.length > MAX_WORKFLOWS) {
      throw Error(`工作流数量不能超过 ${MAX_WORKFLOWS} 条`)
    }
    const serialized = JSON.stringify(
      {
        version: WORKFLOW_SCHEMA_VERSION,
        workflows: state.entries.map((entry) => entry.workflow || entry.blocked),
      },
      null,
      2,
    ) + '\n'
    assertNoSensitivePayload(serialized)
    if (Buffer.byteLength(serialized, 'utf8') > MAX_STORE_BYTES) {
      throw Error('工作流集合超出存储大小上限')
    }
    mkdirSync(directory, { recursive: true })
    const dirStat = lstatSync(directory)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw Error(PERMISSION_ERROR_ZH)
    }
    const existing = lstatSync(filePath, { throwIfNoEntry: false })
    if (existing && (existing.isSymbolicLink() || !existing.isFile())) {
      throw Error(PERMISSION_ERROR_ZH)
    }

    const temp = join(directory, `.workflows-${randomUUID()}.tmp`)
    try {
      writeFileSync(temp, serialized, { flag: 'wx', mode: 0o600, flush: true })
      if (platform === 'win32') {
        if (windowsAcl) {
          const sid = windowsAcl.getCurrentUserSid()
          windowsAcl.restrict(temp, false, sid)
        }
        assertRegularPrivateFile(temp, { platform, getuid, windowsAcl })
        renameSync(temp, filePath)
        assertRegularPrivateFile(filePath, { platform, getuid, windowsAcl })
      } else {
        chmodSync(temp, 0o600)
        assertRegularPrivateFile(temp, { platform, getuid, windowsAcl })
        renameSync(temp, filePath)
        assertRegularPrivateFile(filePath, { platform, getuid, windowsAcl })
      }
      return publicStore(state)
    } catch (err) {
      try {
        unlinkSync(temp)
      } catch {}
      throw err
    }
  }

  function list() {
    return readStore().workflows
  }

  function get(idOrName, byName = false) {
    return findWorkflowByNameOrId(list(), idOrName, { byId: !byName })
  }

  function save(draft) {
    const state = readState()
    const entries = state.entries.slice()
    const nowIso = new Date().toISOString()
    const existingIndex =
      typeof draft?.id === 'string' && draft.id.trim()
        ? entries.findIndex((entry) => entry.id === draft.id.trim())
        : -1
    const existing = existingIndex >= 0 ? entries[existingIndex].workflow || entries[existingIndex].blocked : null
    const workflow = validateWorkflow(
      {
        ...draft,
        createdAt: existing?.createdAt || draft?.createdAt || nowIso,
        updatedAt: nowIso,
      },
      { generateId: true },
    )
    if (existingIndex >= 0) {
      entries[existingIndex] = { id: workflow.id, workflow }
    } else {
      if (entries.length >= MAX_WORKFLOWS) {
        throw Error(`最多保存 ${MAX_WORKFLOWS} 条工作流`)
      }
      entries.unshift({ id: workflow.id, workflow })
    }
    writeState({ version: WORKFLOW_SCHEMA_VERSION, entries })
    return workflow
  }

  function remove(id) {
    const state = readState()
    const entries = state.entries.filter((entry) => entry.id !== id)
    if (entries.length === state.entries.length) {
      return { removed: false, workflows: publicStore(state).workflows }
    }
    const next = { version: WORKFLOW_SCHEMA_VERSION, entries }
    writeState(next)
    return { removed: true, workflows: publicStore(next).workflows }
  }

  return {
    filePath,
    load: readStore,
    list,
    get,
    save,
    remove,
  }
}

function summarizeAxState(obs) {
  if (!obs || typeof obs !== 'object') return null
  const focused = Array.isArray(obs.candidates) ? obs.candidates.find((c) => c?.focused === true) : null
  const states = Array.isArray(obs.candidates)
    ? obs.candidates
        .filter((c) => c?.selected === true || c?.checked === true || c?.expanded === true)
        .map((c) => `${c.id}:${c.selected ? 's' : ''}${c.checked ? 'c' : ''}${c.expanded ? 'e' : ''}`)
        .join(',')
    : ''
  return {
    windowId: obs.windowId || '',
    focusedId: focused?.id || '',
    focusedName: focused?.name || '',
    states,
    count: Array.isArray(obs.candidates) ? obs.candidates.length : 0,
  }
}

function axStateChanged(before, after) {
  if (!before || !after) return false
  return (
    before.windowId !== after.windowId ||
    before.focusedId !== after.focusedId ||
    before.focusedName !== after.focusedName ||
    before.states !== after.states ||
    before.count !== after.count
  )
}

export function createWorkflowRunner({
  session,
  store,
  getConfig = () => session.config,
  hasControl = () => false,
  assertDisplay = () => {},
  getArea = () => null,
  getFocusToken = () => null,
  getFocusName = () => '',
  getLocalAx = () => null,
  restoreTargetFocus = null,
  getCanvasControls = null,
  locateOcr = null,
  hasAuthorizedVisionModel = () => false,
  relocateWithVision = null,
  captureEvidence = null,
  compareEvidence = null,
  verifyEffect = null,
  onEvent = () => {},
} = {}) {
  let pendingParams = null

  async function readLocalAx(signal) {
    const localAx = getLocalAx?.()
    if (!localAx) return null
    if (typeof localAx.isAuthorized === 'function' && !localAx.isAuthorized()) return null
    if (typeof localAx.snapshot !== 'function') return null
    const res = await localAx.snapshot({ budgetMs: 500 }, signal)
    signal?.throwIfAborted?.()
    return res
  }

  async function resolveStep(step, stepIndex, ctx, signal) {
    signal.throwIfAborted()
    const cfg = ctx.config ?? getConfig()
    const isDesktop = Boolean(cfg.desktop)
    const positionedScroll = isDesktop && step.name === 'scroll' && step.relativePos != null

    if (isDesktop) {
      const appHint = ctx.task.workflow.appHint
      if (appHint && ctx.focus != null && getFocusName(ctx.focus) !== appHint) {
        return { status: 'blocked', message: '当前应用与录制工作流的应用不符，请切换后重试。' }
      }
      if (!hasControl()) {
        return {
          status: 'blocked',
          reason: 'unauthorized_scope',
          message: '桌面控制未开启或共享区域未授权，已停止工作流重放。',
        }
      }
      try {
        assertDisplay()
      } catch (err) {
        return {
          status: 'blocked',
          reason: 'unauthorized_scope',
          message: err?.message || '共享显示器或区域已失效，已停止工作流重放。',
        }
      }
    }

    // Read live local AX observation when available on desktop so protectedRects
    // and sensitiveFocused are ALWAYS enforced for every step.
    let axRes = null
    let axObs = null
    let axCtx = null
    if (isDesktop) {
      if (!cfg.dryRun && !NON_MUTATING_ACTIONS.has(step.name) && restoreTargetFocus) {
        await restoreTargetFocus(ctx.focus, signal)
        signal.throwIfAborted()
        if (getFocusToken() !== ctx.focus) {
          return { status: 'blocked', message: '无法确认目标窗口，已停止工作流重放。' }
        }
      }
      const initialFocus = getFocusToken()
      axRes = await readLocalAx(signal)
      // Closing the parameter drawer resizes the panel during the first read.
      // Re-read the current scope once, only while the target keeps focus.
      if (axRes?.reason === 'scope_changed' && initialFocus != null && getFocusToken() === initialFocus) {
        await delay(40, signal)
        if (getFocusToken() === initialFocus) axRes = await readLocalAx(signal)
      }
      signal.throwIfAborted()
      if (axRes?.ok && axRes.observation) {
        axObs = axRes.observation
        axCtx = ctx.recordObservation(axObs)
      }
    }

    if (ctx.selectedCandidate && !axObs) {
      return { status: 'blocked', message: '无法复核所选控件，请重新运行工作流。' }
    }
    if (axRes && !axObs && !NON_MUTATING_ACTIONS.has(step.name)) {
      return { status: 'blocked', message: axRes.hint || '无法复核本地控件，已停止工作流重放。' }
    }
    if (axObs?.sensitiveBoundaryUnknown && !NON_MUTATING_ACTIONS.has(step.name)) {
      return { status: 'blocked', message: '无法确认敏感控件边界，已停止工作流重放。' }
    }

    if (positionedScroll && (!step.target || !axObs || typeof getLocalAx?.()?.hitTest !== 'function')) {
      return { status: 'pause', reason: 'local_target_required', message: '无法在本地确认工作流目标，已暂停重放。' }
    }

    const beforeEvidence =
      isDesktop && typeof captureEvidence === 'function' && !NON_MUTATING_ACTIONS.has(step.name)
        ? await captureEvidence(signal)
        : null
    signal.throwIfAborted()
    if (beforeEvidence) ctx.recordEvidence(beforeEvidence)

    const beforeCanvas =
      !isDesktop && typeof getCanvasControls === 'function'
        ? await getCanvasControls(signal)
        : null
    signal.throwIfAborted()

    const beforeFocus = isDesktop ? getFocusToken?.() : undefined
    const meta = {
      beforeEvidence,
      beforeAx: summarizeAxState(axObs),
      beforeCanvas,
      beforeFocus,
      beforeFocusName: isDesktop && beforeFocus != null ? getFocusName?.(beforeFocus) || '' : '',
    }

    // Non-pointer steps: type, key, scroll, wait, clear.
    if (!POINTER_ACTIONS.has(step.name) && !positionedScroll) {
      if (isDesktop && (step.name === 'type' || step.name === 'key')) {
        assertWorkflowInputFocus(step, axObs)
        if (axObs) {
          meta.recheckFocus = async () => {
            const current = await readLocalAx(signal)
            if (!current?.ok || !current.observation) throw Error('无法复核输入焦点，已停止工作流重放。')
            assertWorkflowInputFocus(step, current.observation)
          }
        }
      }
      return {
        status: 'ready',
        action: buildNonPointerWorkflowAction(step, isDesktop ? null : step.relativePos),
        mode: 'local',
        meta,
      }
    }

    // Practice canvas semantic relocation (no model needed).
    if (!isDesktop) {
      const resolvedCanvas = resolveCanvasWorkflowStep(step, beforeCanvas)
      return resolvedCanvas.status === 'ready' ? { ...resolvedCanvas, meta } : resolvedCanvas
    }

    // Desktop pointer steps:
    // Priority 1: Local AX semantic match (name + role + parent panel context).
    let selectedCandidate = ctx.selectedCandidate
    let semanticStep = step
    const nextStep = ctx.task.workflow?.steps?.[stepIndex + 1]
    if (axCtx && !selectedCandidate && !step.target && step.name === 'click' && step.relativePos &&
        !step.expectedEffect && !step.messageReview && nextStep?.name === 'type') {
      // Rebind an older unlabeled focus click only if its saved point is
      // inside the live AX textbox that already has keyboard focus.
      const focused = axObs.candidates.filter((candidate) => candidate.focused)
      const candidate = focused.length === 1 ? focused[0] : null
      const area = axCtx.scope?.area
      const point = area && toPoint(step.relativePos, area)
      if (candidate?.name && !candidate.disabled && isEditableRole(candidate.role) && point &&
          pointInRawRect(point, axObs.bindings?.[candidate.id]?.rawRect)) {
        assertWorkflowInputFocus(nextStep, axObs)
        const { id, name, role, x, y, context = '' } = candidate
        semanticStep = { ...step, target: name, role, context }
        selectedCandidate = { id, name, role, context, x, y }
        meta.allowUniformTarget = true
      }
    }
    if (axObs && axCtx && (semanticStep.target || selectedCandidate)) {
      const match = matchSemanticControl(semanticStep, axObs, { selectedCandidate })
      if (match.status === 'blocked_sensitive' || match.status === 'stale') {
        return { status: 'blocked', reason: match.reason, message: match.message }
      }
      if (match.status === 'read_only') {
        return { status: 'pause', reason: match.reason, message: match.message }
      }
      if (match.status === 'ambiguous') {
        return {
          status: 'pause',
          reason: 'ambiguous_target',
          message: match.message,
          candidates: match.candidates,
        }
      }
      if (match.status === 'matched') {
        let built
        if (positionedScroll) {
          const { candidate, binding } = match
          const area = axCtx.scope?.area
          const candidatePoint = area && toPoint(candidate, area)
          if (!axCtx.lookup(candidate.id) || !candidatePoint || !pointInRawRect(candidatePoint, binding.rawRect)) {
            return { status: 'pause', reason: 'local_target_required', message: '无法在本地确认工作流目标，已暂停重放。' }
          }
          // Older recordings may have borrowed a focused field's label. Do not
          // assume that a matching name outside the saved point is the right pane.
          const savedPoint = toPoint(step.relativePos, area)
          const containsSavedPoint = pointInRawRect(savedPoint, binding.rawRect)
          if (!containsSavedPoint && !ctx.selectedCandidate) {
            return {
              status: 'pause',
              reason: 'confirm_scroll_target',
              message: '工作流记录的滚动位置与当前控件不符，请确认目标。',
              candidates: [{ id: candidate.id, name: candidate.name, role: candidate.role || 'control',
                context: candidate.context || '', x: candidate.x, y: candidate.y }],
            }
          }
          const scrollPoint = containsSavedPoint ? step.relativePos : candidate
          const point = toPoint(scrollPoint, area)
          // Rebind the same semantic control immediately before wheel input.
          // A fresh match at different coordinates is not an approval to move again.
          meta.recheckFocus = async () => {
            assertDisplay()
            const fresh = await readLocalAx(signal)
            const observation = fresh?.ok && fresh.observation
            const current = observation && matchSemanticControl(step, observation, { selectedCandidate: ctx.selectedCandidate })
            const freshArea = observation?.scope?.area
            const freshPoint = current?.status === 'matched' && freshArea && toPoint(scrollPoint, freshArea)
            if (!freshPoint || observation.windowId !== axObs.windowId ||
                current.candidate.id !== candidate.id || current.candidate.name !== candidate.name ||
                current.candidate.role !== candidate.role || current.candidate.context !== candidate.context ||
                current.candidate.x !== candidate.x || current.candidate.y !== candidate.y ||
                current.binding.windowId !== binding.windowId ||
                current.binding.nativeId !== binding.nativeId ||
                JSON.stringify(current.binding.path) !== JSON.stringify(binding.path) ||
                freshPoint.x !== point.x || freshPoint.y !== point.y ||
                !pointInRawRect(freshPoint, current.binding.rawRect)) {
              throw Error('所选控件已变化，请重新确认。')
            }
            const hit = await getLocalAx().hitTest({ binding: current.binding, point: freshPoint }, signal)
            signal.throwIfAborted()
            if (hit?.ok !== true || hit.matched !== true) throw Error('无法复核所选控件，请重新运行工作流。')
          }
          built = buildNonPointerWorkflowAction(step, scrollPoint)
        } else if (step.name === 'click' || step.name === 'mark') {
          built = modelAction(
            {
              name: step.name,
              target: match.candidate.id,
              ...(step.expectedEffect ? { expectedEffect: step.expectedEffect } : {}),
              ...(step.name === 'mark'
                ? { shape: step.shape, color: step.color, label: step.label }
                : {}),
              ...(step.messageReview ? { messageReview: { ...step.messageReview } } : {}),
            },
            null,
            axCtx,
          )
          if (meta.allowUniformTarget) {
            // Keep the recorded caret placement. Dispatch still checks the
            // exact point against this native binding before pressing.
            const { x, y } = step.relativePos
            built = action({ ...built, x, y, [axTarget]: built[axTarget] })
          }
        } else {
          built = action({
            name: step.name,
            x: match.candidate.x,
            y: match.candidate.y,
            ...(step.relativeEnd ? { x2: step.relativeEnd.x, y2: step.relativeEnd.y } : {}),
            ...(step.name === 'arrow' ? { color: step.color, label: step.label } : {}),
            ...(step.expectedEffect ? { expectedEffect: step.expectedEffect } : {}),
          })
          if (match.candidate.name) built[observedLabel] = match.candidate.name
        }
        return {
          status: 'ready',
          action: built,
          mode: 'ax',
          controlLabel: match.candidate.name || step.target || '',
          meta,
        }
      }
      if (positionedScroll) return { status: 'pause', reason: match.reason, message: match.message }
    }
    if (positionedScroll) {
      return { status: 'pause', reason: 'local_target_required', message: '无法在本地确认工作流目标，已暂停重放。' }
    }

    // Priority 2: Local OCR when user explicitly enabled localOcr.
    if (cfg.localOcr === true && typeof locateOcr === 'function' && step.target && ['click', 'doubleClick', 'rightClick', 'mark'].includes(step.name)) {
      try {
        const located = await locateOcr({ name: 'locate', gesture: step.name, label: step.target }, signal)
        signal.throwIfAborted()
        if (located) {
          const area = axCtx?.scope?.area ?? getArea?.()
          if (axCtx && area && located.x != null && axCtx.hitsProtected(toPoint(located, area))) {
            return {
              status: 'blocked',
              reason: 'protected_rect',
              message: '目标位于受保护区域，已阻止工作流重放。',
            }
          }
          const built = action({
            ...located,
            ...(step.expectedEffect ? { expectedEffect: step.expectedEffect } : {}),
            ...(step.messageReview ? { messageReview: { ...step.messageReview } } : {}),
          })
          return {
            status: 'ready',
            action: built,
            mode: 'local',
            controlLabel: step.target,
            meta,
          }
        }
      } catch {
        signal.throwIfAborted()
      }
    }

    // Priority 3: Vision planner assisted relocation ONLY when user explicitly
    // configured and authorized a vision model. Never silently send screenshots
    // or blindly click stale coordinates.
    const visionAllowed = Boolean(cfg.mode === 'vision' && hasAuthorizedVisionModel?.() && typeof relocateWithVision === 'function')
    if (!visionAllowed) {
      return {
        status: 'pause',
        reason: 'no_model',
        message: `本地控件未能定位目标“${step.target || step.name}”，且当前未授权视觉模型，已暂停重放（未发生网络请求）。`,
      }
    }

    if (step.parameterizedTarget || !step.target) {
      return { status: 'pause', reason: 'local_target_required', message: '无法在本地确认工作流目标，已暂停重放。' }
    }
    // Only send a static target hint. AX context and parameter values stay local.
    const { name, target, relativePos } = step
    const goal = 'Locate only this control. Return one action or done if uncertain. ' +
      JSON.stringify({ name, target, relativePos })
    const visionResult = await relocateWithVision({
      step,
      task: { config: cfg, goal, rounds: 1, history: [], memory: [] },
      signal,
    })
    signal.throwIfAborted()
    if (!visionResult || visionResult.status !== 'ready' || !visionResult.action) {
      return {
        status: 'pause',
        reason: visionResult?.reason || 'target_not_found',
        message: visionResult?.message || `视觉定位未能确认目标“${step.target || step.name}”，已暂停重放。`,
      }
    }
    const candidateAction = action({
      ...visionResult.action,
      ...(step.expectedEffect && !visionResult.action.expectedEffect ? { expectedEffect: step.expectedEffect } : {}),
      ...(step.messageReview && !visionResult.action.messageReview ? { messageReview: { ...step.messageReview } } : {}),
    })
    const area = axCtx?.scope?.area ?? getArea?.()
    if (axCtx && area && candidateAction.x != null && axCtx.hitsProtected(toPoint(candidateAction, area))) {
      return {
        status: 'blocked',
        reason: 'protected_rect',
        message: '视觉定位落点位于受保护区域，已阻止工作流重放。',
      }
    }
    // Vision coordinates have no local OCR/AX proof of the control underneath:
    // NEVER forge observedLabel or local controlLabel from step.target.
    return {
      status: 'ready',
      action: candidateAction,
      mode: 'vision',
      controlLabel: '',
      meta,
    }
  }

  async function verifyStep(step, executedAction, stepIndex, ctx, signal) {
    signal.throwIfAborted()
    if (NON_MUTATING_ACTIONS.has(step.name)) return { ok: true }
    const cfg = ctx.config ?? getConfig()
    if (cfg.desktop) {
      try {
        assertDisplay()
      } catch (err) {
        return {
          ok: false,
          pause: false,
          reason: 'unauthorized_scope',
          message: err?.message || '共享显示器或区域已变化，已停止工作流重放。',
        }
      }
    }
    if (typeof verifyEffect === 'function') {
      return verifyEffect({ step, executedAction, stepIndex, ctx, signal })
    }
    const unverified = {
      ok: false,
      reason: 'effect_unverified',
      message: `未能确认步骤预期效果（${step.expectedEffect}），已停止重放，请检查屏幕。`,
    }
    if (!cfg.desktop) {
      if (!step.expectedEffect) return { ok: true }
      const afterCanvas = await getCanvasControls?.(signal)
      signal.throwIfAborted()
      return canvasStateChanged(ctx.meta?.beforeCanvas, afterCanvas) ? { ok: true } : unverified
    }
    // Check focus continuity: never treat departure to a foreign app as verified completion.
    const focusNow = getFocusToken?.()
    if (ctx.meta?.beforeFocus !== undefined) {
      if (focusNow == null) {
        return {
          ok: false,
          pause: false,
          reason: 'focus_lost',
          message: '目标窗口焦点已丢失，已停止工作流重放。',
        }
      }
      if (focusNow !== ctx.meta.beforeFocus) {
        const afterFocusName = getFocusName?.(focusNow) || ''
        if (!isSameFocusOwner(ctx.meta.beforeFocus, ctx.meta.beforeFocusName, focusNow, afterFocusName)) {
          return {
            ok: false,
            pause: false,
            reason: 'focus_departed',
            message: '焦点已偏离到其他应用，已停止工作流重放。',
          }
        }
        if (step.expectedEffect) return { ok: true }
      }
    }
    // Desktop post-step check: confirm window/AX/screen state moved when expectedEffect is declared.
    if (!step.expectedEffect) return { ok: true }
    if (ctx.meta?.beforeAx) {
      const afterAxRes = await readLocalAx(signal).catch(() => null)
      signal.throwIfAborted()
      if (afterAxRes?.ok && afterAxRes.observation) {
        if (axStateChanged(ctx.meta.beforeAx, summarizeAxState(afterAxRes.observation))) {
          return { ok: true }
        }
      }
    }
    if (ctx.meta?.beforeEvidence && typeof captureEvidence === 'function' && typeof compareEvidence === 'function') {
      const afterEvidence = await captureEvidence(signal).catch(() => null)
      signal.throwIfAborted()
      if (afterEvidence) {
        const diff = compareEvidence(ctx.meta.beforeEvidence, afterEvidence, executedAction)
        if (diff?.relevant) return { ok: true }
      }
    }
    return unverified
  }

  function trigger(idOrName, { providedParams = {}, voice = false, source = 'ui', byName = false } = {}) {
    const workflow = store.get(idOrName, byName)
    if (!workflow) {
      throw Error(`未找到名为“${idOrName}”的工作流`)
    }
    return startWorkflow(workflow, { providedParams, voice, source })
  }

  function startWorkflow(workflow, { providedParams, voice, source }) {
    assertWorkflowScope(workflow, getConfig().desktop)
    const { values, missing } = resolveWorkflowParams(workflow, providedParams)
    if (missing.length > 0) {
      if (session.task) session.stop()
      pendingParams = {
        workflowId: workflow.id,
        workflowName: workflow.name,
        version: workflowRevision(workflow),
        voice: Boolean(voice),
        source,
        providedParams: { ...providedParams },
      }
      onEvent?.('workflowParamsNeeded', {
        workflow,
        missing,
        providedParams: { ...providedParams },
        voice: Boolean(voice),
        source,
      })
      return {
        status: 'needs_params',
        workflow,
        missing,
        voice: Boolean(voice),
      }
    }
    pendingParams = null
    const renderedSteps = renderWorkflowSteps(workflow, values)
    const runPromise = session.submitWorkflow(
      {
        id: workflow.id,
        name: workflow.name,
        appHint: workflow.appHint,
        goal: `运行工作流：${workflow.name}`,
        steps: renderedSteps,
        resolveStep,
        verifyStep,
      },
      { voice: Boolean(voice) },
    )
    return {
      status: 'started',
      workflow,
      voice: Boolean(voice),
      flow: true,
      promise: runPromise,
    }
  }

  function submitPendingParams({ id, params = {}, voice = false } = {}) {
    const pending = pendingParams
    if (!pending || (id && id !== pending.workflowId)) throw Error('没有等待补齐参数的工作流')
    const targetId = pending.workflowId
    const workflow = store.get(targetId)
    // Compare the definition, not synthesized metadata dates on legacy reads.
    if (!workflow || workflowRevision(workflow) !== pending.version) {
      pendingParams = null
      throw Error('工作流已更改，请重新运行')
    }
    // Preserve voice provenance from the original spoken trigger even after UI fill-in.
    const effectiveVoice = Boolean(pending?.voice || voice)
    const merged = { ...(pending?.providedParams || {}), ...(params || {}) }
    // Use the checked snapshot; a second read could load an edited definition.
    return startWorkflow(workflow, {
      providedParams: merged,
      voice: effectiveVoice,
      source: pending?.source || 'ui',
    })
  }

  function cancelPendingParams() {
    pendingParams = null
  }

  function handleCommand(text, { voice = false } = {}) {
    const parsed = parseWorkflowTrigger(text)
    if (!parsed) return { matched: false }
    const result = trigger(parsed.name, {
      byName: true,
      providedParams: parsed.inlineParams,
      voice: Boolean(voice),
      source: voice ? 'voice' : 'text',
    })
    return { matched: true, trigger: parsed, ...result }
  }

  function getPendingParams() {
    return pendingParams ? { ...pendingParams } : null
  }

  return {
    trigger,
    submitPendingParams,
    cancelPendingParams,
    handleCommand,
    resolveStep,
    verifyStep,
    getPendingParams,
  }
}
