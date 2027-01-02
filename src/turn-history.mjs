// Pure JS, zero Electron / zero Playwright multi-turn prefix KV-cache history
// shared by desktop planning (src/session.mjs) and visual runner (tools/visual/runner.mjs).

export const actionEvidenceInstruction =
  'An execution receipt only confirms dispatch. Check the latest screen and any action readback for outcomes. Earlier views can establish intermediate states; rely on the final view for the current state. Report what remains unverified if the evidence is missing or contradictory.'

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
    completionViews() {
      const views = new Map([...checkpoints, ...undoFrames])
      if (copied) views.set(copied.frame, copied)
      // Keep bookends and prioritize explicit before/after undo evidence.
      const ordered = [...views.values()].sort((a, b) => a.frame - b.frame)
      return ordered.length <= 6 ? ordered : [ordered[0], ...ordered.slice(-5)]
    },
  }
}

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
