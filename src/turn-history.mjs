// Pure JS, zero Electron / zero Playwright multi-turn prefix KV-cache history
// shared by desktop planning (src/session.mjs) and visual runner (tools/visual/runner.mjs).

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
    get length() {
      return entries.length
    },
    reset() {
      entries.length = 0
      pinnedImage = null
    },
  }
}
