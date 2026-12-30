// Unified cross-platform 3-step startup console router and non-sensitive saved
// connection metadata helpers (actual credentials remain sealed in Keychain).

export const ONBOARDING_DONE_KEY = 'skydive.onboarding.v5'
export const PERM_CHECKED_KEY = 'skydive.permCheckedOnce'
export const SAVED_CONN_META_KEY = 'skydive.savedConnectionMeta'

export function isOnboardingDone(storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(ONBOARDING_DONE_KEY) === 'done' || storage?.getItem?.('macSetupV4') === 'done'
  } catch {
    return false
  }
}

export function markOnboardingDone(storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(ONBOARDING_DONE_KEY, 'done')
    storage?.setItem?.(PERM_CHECKED_KEY, 'done')
  } catch {}
}

export function hasPermCheckedOnce(storage = globalThis.localStorage) {
  try {
    return storage?.getItem?.(PERM_CHECKED_KEY) === 'done' || isOnboardingDone(storage)
  } catch {
    return false
  }
}

export function markPermCheckedOnce(storage = globalThis.localStorage) {
  try {
    storage?.setItem?.(PERM_CHECKED_KEY, 'done')
  } catch {}
}

export function readSavedConnectionMeta(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(SAVED_CONN_META_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const provider = typeof parsed.provider === 'string' ? parsed.provider.slice(0, 48) : ''
    const model = typeof parsed.model === 'string' ? parsed.model.slice(0, 160) : ''
    const label = typeof parsed.label === 'string' ? parsed.label.slice(0, 200) : ''
    if (!label && !model && !provider) return null
    return { provider, model, label }
  } catch {
    return null
  }
}

export function writeSavedConnectionMeta(meta, storage = globalThis.localStorage) {
  try {
    if (!meta || typeof meta !== 'object') return
    const provider = typeof meta.provider === 'string' ? meta.provider.trim().slice(0, 48) : ''
    const model = typeof meta.model === 'string' ? meta.model.trim().slice(0, 160) : ''
    const label = typeof meta.label === 'string' ? meta.label.trim().slice(0, 200) : ''
    if (!label && !model && !provider) return
    storage?.setItem?.(SAVED_CONN_META_KEY, JSON.stringify({ provider, model, label }))
  } catch {}
}

export function clearSavedConnectionMeta(storage = globalThis.localStorage) {
  try {
    storage?.removeItem?.(SAVED_CONN_META_KEY)
  } catch {}
}

export function isPermissionGranted(value) {
  return value === true || value === 'granted'
}

export function createMacStart({ call, show, getCaps, autoStartDesktop }) {
  async function start(boot = false) {
    if (boot) {
      const access = await call('permissions').catch(() => null)
      const missingPerm =
        !access || !isPermissionGranted(access.accessibility) || !isPermissionGranted(access.screen)
      const snap = getCaps?.()
      const ready =
        Boolean(snap?.defaultVisionSlot) &&
        snap?.connection?.source !== 'locked' &&
        !snap?.connection?.unreadable
      if (!missingPerm && ready && isOnboardingDone() && typeof autoStartDesktop === 'function') {
        markPermCheckedOnce()
        if (await autoStartDesktop()) return
      }
      await call('macSurface', 'studio').catch(() => {})
      if (missingPerm) {
        show(true, 'welcome')
        return
      }
      if (
        hasPermCheckedOnce() ||
        snap?.defaultVisionSlot ||
        snap?.connection?.source === 'locked' ||
        snap?.connection?.hasSaved
      ) {
        markPermCheckedOnce()
        show(true, ready && isOnboardingDone() ? 'shortcuts' : 'desktop')
        return
      }
    } else {
      await call('macSurface', 'studio').catch(() => {})
    }
    show(true, 'welcome')
  }

  return {
    start,
    render() {
      document.body.dataset.mac = ''
    },
  }
}
