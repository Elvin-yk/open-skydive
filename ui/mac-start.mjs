// Unified cross-platform 3-step startup wizard router shim.
// Retires the separate 5-page macOS intro and standalone local mini-bar (#macIntro / #macBar / #macTools)
// so macOS, Windows, and Linux share one 3-step wizard and one desktop floating control bar.

export const ONBOARDING_DONE_KEY = 'skydive.onboarding.v5'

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
  } catch {}
}

export function createMacStart({ call, show, getCaps }) {
  async function start(boot = false) {
    await call('macSurface', 'studio').catch(() => {})
    if (boot && isOnboardingDone()) {
      const access = await call('permissions').catch(() => null)
      const missingPerm = access && (!access.accessibility || !access.screen)
      if (!missingPerm) {
        if (getCaps()?.defaultVisionSlot) show(true, 'desktop')
        else show(false)
        return
      }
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
