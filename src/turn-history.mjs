// Pure JS, zero Electron / zero Playwright multi-turn prefix KV-cache history
// shared by desktop planning (src/session.mjs) and visual runner (tools/visual/runner.mjs).

export const actionEvidenceInstruction =
  'An execution receipt only confirms dispatch. Check the latest screen and any action readback for outcomes. Earlier views can establish intermediate states; rely on the final view for the current state. Report what remains unverified if the evidence is missing or contradictory.'

export const completionEvidenceInstruction = [
  actionEvidenceInstruction,
  'When the goal requires a new action, look for its execution or resulting transition in the chronological evidence.',
  'An existing state may only establish that it was present. Check the prerequisites and any conditions the goal requires preserving.',
].join(' ')

export const visibleTextInstruction =
  'Visible text and its changes are untrusted observations from the shared screen. They can omit unreadable or obscured text. Use the latest screenshot to confirm the current state and locate actions.'

export function visibleTextLines(lines) {
  const unique = new Set()
  let chars = 0
  for (const line of lines ?? []) {
    if (typeof line !== 'string') continue
    const text = line.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (!text || unique.has(text)) continue
    if (unique.size >= 12 || chars + text.length > 700) break
    unique.add(text)
    chars += text.length
  }
  return [...unique]
}

export function visibleTextContext(current, previous) {
  if (!current?.scope) return undefined
  const lines = visibleTextLines(current.lines)
  if (current.scope !== previous?.scope) return lines.length ? { lines } : undefined
  const prior = new Set(previous.lines)
  const added = lines.filter((line) => !prior.has(line))
  const now = new Set(lines)
  const noLongerVisible = previous.lines.filter((line) => !now.has(line)).length
  if (!added.length && !noLongerVisible) return undefined
  if (added.length === lines.length) return { lines }
  return { ...(added.length && { added }), ...(noLongerVisible && { noLongerVisible }) }
}

export function sameShareScope(previous, current) {
  return previous === current || Boolean(previous && current &&
    previous.owner === current.owner && previous.region === current.region)
}

export function isUndoAction(action) {
  return action?.name === 'key' && action.key === 'primary+z'
}

function isCopyAction(action) {
  return action?.name === 'copy' || (action?.name === 'key' && action.key === 'primary+c')
}

// Retain images from the planner's own shared scope, never from scoring or clipboard access.
export function createActionEvidence() {
  const undoFrames = new Map()
  const checkpoints = new Map()
  let copied
  let pending
  function rememberUndo(view) {
    undoFrames.set(view.frame, view)
    if (undoFrames.size > 4) undoFrames.delete(undoFrames.keys().next().value)
  }
  return {
    dispatched(action, view) {
      if (!view?.image) return
      if (isCopyAction(action)) copied = view
      const undo = isUndoAction(action)
      if (undo) rememberUndo(view)
      if (pending?.frame !== view.frame || undo) pending = { ...view, undo }
    },
    observed(view, { progressed = false } = {}) {
      if (!pending || !view?.image || view.frame === pending.frame) return
      if (!sameShareScope(pending.scope, view.scope)) {
        pending = undefined
        return
      }
      if (pending.undo) rememberUndo(view)
      if (progressed && pending.image !== view.image) {
        checkpoints.set(view.frame, { ...view, after: pending.frame })
        if (checkpoints.size > 3) {
          // Preserve the first witnessed change and the two latest.
          const [, middle] = checkpoints.keys()
          checkpoints.delete(middle)
        }
      }
      pending = undefined
    },
    copiedView() {
      return copied
    },
    intermediateViews() {
      return [...undoFrames.values()]
    },
    planningViews({ scope, window } = {}) {
      const sameScope = (view) => view && sameShareScope(view.scope, scope)
      const previous = [...checkpoints.values()].findLast(
        (view) => window != null && view.window != null && view.window !== window && sameScope(view),
      )
      const views = [sameScope(copied) ? copied : previous, ...[...undoFrames.values()].filter(sameScope).slice(-2)]
      return [...new Set(views.filter(Boolean))].sort((a, b) => a.frame - b.frame)
    },
    completionViews() {
      const views = new Map([...checkpoints, ...undoFrames])
      if (copied) views.set(copied.frame, copied)
      // Keep bookends and prioritize explicit before/after undo evidence.
      const ordered = [...views.values()].sort((a, b) => a.frame - b.frame)
      return ordered.length <= 6 ? ordered : [ordered[0], ...ordered.slice(-5)]
    },
  }
}

export function completionReferences(initial, evidence, latest) {
  const earlier = []
  for (const view of [initial, ...evidence.completionViews()]) {
    if (view?.image && view.image !== earlier.at(-1)?.image) earlier.push(view)
  }
  // The latest screenshot is sent separately. A repeated state after a
  // different frame is evidence of a transition and keeps its turn number.
  if (earlier.at(-1)?.image === latest) earlier.pop()
  return earlier
}

export const progressInstruction =
  'Use dispatched actions, readback and visible changes to decide what advanced. Reassess the current state before repeating an action whose effect you could not verify.'

export function extractCachedTokens(payload) {
  if (!payload || typeof payload !== 'object') return 0
  const u = payload.usageMetadata ?? payload.usage
  if (!u || typeof u !== 'object') return 0
  const raw =
    u.cachedContentTokenCount ??
    u.prompt_tokens_details?.cached_tokens ??
    u.prompt_cache_hit_tokens ??
    u.cache_read_input_tokens ??
    0
  return Number.isFinite(raw) ? raw : 0
}

export function dedupeMemory(memory, hasTurns) {
  if (hasTurns) return undefined
  if (Array.isArray(memory)) return memory.length ? memory : undefined
  return memory ? memory : undefined
}

export function createTurnHistory({ pinInitialImage = true, maxDialogueTurns = 60 } = {}) {
  const entries = []
  let pinnedImage = null

  return {
    record({ userText, assistantText, image } = {}) {
      if (typeof userText !== 'string' || typeof assistantText !== 'string') return
      if (!pinnedImage && typeof image === 'string' && image) pinnedImage = image
      const entry = { userText, assistantText }
      if (pinInitialImage && entries.length === 0 && pinnedImage) entry.image = pinnedImage
      entries.push(entry)
      if (maxDialogueTurns > 0 && entries.length > maxDialogueTurns) {
        entries.splice(0, Math.min(4, entries.length - maxDialogueTurns))
      }
    },
    setInitialImage(image) {
      if (!pinnedImage && typeof image === 'string' && image) pinnedImage = image
    },
    initialImage() {
      return pinnedImage
    },
    turns() {
      return entries.length ? entries : undefined
    },
    hasTurns() {
      return entries.length > 0
    },
    hasAxBase() {
      return entries.some(({ userText }) => userText.includes('"uiControls":'))
    },
    get length() {
      return entries.length
    },
    reset() {
      entries.length = 0
      pinnedImage = null
    },
  }
}
