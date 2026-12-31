import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { posix } from 'node:path'
import { promisify } from 'node:util'

const bundleId = 'org.valenteam.open-skydive'
const services = { accessibility: 'Accessibility', screen: 'ScreenCapture', microphone: 'Microphone' }

// This requests consent without enumerating windows or acquiring a frame.
let requestScreenAccess
function requestScreen() {
  if (!requestScreenAccess) {
    const cg = createRequire(import.meta.url)('koffi').load('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    requestScreenAccess = cg.func('bool CGRequestScreenCaptureAccess(void)')
  }
  return requestScreenAccess()
}

function confirmation(kind, lang) {
  const pick = (en, zh, es, pt) => lang === 'zh' ? zh : lang === 'es' ? es : lang === 'pt' ? pt : en
  const name = {
    accessibility: pick('Accessibility', '辅助功能', 'Accesibilidad', 'Acessibilidade'),
    screen: pick('Screen Recording', '屏幕录制', 'Grabación de pantalla', 'Gravação de tela'),
    microphone: pick('Microphone', '麦克风', 'Micrófono', 'Microfone'),
  }[kind]
  return {
    type: 'warning',
    message: pick(`Request ${name} again?`, `重新授权「${name}」？`, `¿Volver a solicitar ${name}?`, `Solicitar ${name} novamente?`),
    detail: pick(
      'If you replaced Valen Skydive with a newer build, macOS may still hold the previous build\'s entry even when the switch looks on. Restart first if you just enabled it; otherwise this clears only this Valen Skydive permission and asks macOS again.',
      '如果你刚刚覆盖更新了 Valen Skydive，macOS 可能仍沿用旧版本的授权记录，导致开关已开却不生效。若刚打开开关，请先退出并重开；否则继续将仅清除 Valen Skydive 的这一项旧记录并再次弹窗授权，不影响其他权限和配置。',
      'Si reemplazaste Valen Skydive por una versión nueva, macOS puede conservar el registro anterior aunque el interruptor esté activado. Reinicia primero si acabas de activarlo; si no, solo se borrará este permiso de Valen Skydive y se solicitará de nuevo.',
      'Após uma atualização, o macOS pode manter a permissão da versão anterior. Se você acabou de ativá-la, reinicie o aplicativo primeiro. Ao continuar, apenas esta permissão do Valen Skydive será redefinida e solicitada novamente.',
    ),
    buttons: [pick('Cancel', '取消', 'Cancelar', 'Cancelar'), pick('Reset and request', '重置并重新申请', 'Restablecer y solicitar', 'Redefinir e solicitar')],
    defaultId: 0,
    cancelId: 0,
  }
}

export function createMacPermissionRequest({
  systemPreferences, dialog, win, bundle, available,
  screen = requestScreen, run = promisify(execFile),
}) {
  let busy = false
  const granted = (kind) => kind === 'accessibility'
    ? systemPreferences.isTrustedAccessibilityClient(false)
    : systemPreferences.getMediaAccessStatus(kind) === 'granted'
  return async (kind, reset, lang) => {
    if (typeof kind !== 'string' || !Object.hasOwn(services, kind) || busy || !available() || granted(kind)) return false
    busy = true
    try {
      if (reset) {
        if (!bundle) return false
        const { response } = await dialog.showMessageBox(win, confirmation(kind, lang))
        if (response !== 1) return false
        const { stdout } = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', posix.join(bundle, 'Contents/Info.plist')])
        if (stdout.trim() !== bundleId || !available() || granted(kind)) return false
        await run('/usr/bin/tccutil', ['reset', services[kind], bundleId], { timeout: 10000 })
        if (!available()) return false
      }
      if (kind === 'accessibility') systemPreferences.isTrustedAccessibilityClient(true)
      else if (kind === 'screen') screen()
      else await systemPreferences.askForMediaAccess('microphone')
      return true
    } finally {
      busy = false
    }
  }
}

export const MAC_SETTINGS_URLS = Object.freeze({
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
})

export async function setupPermissions({
  systemPreferences,
  platform = process.platform,
  macBundle = null,
} = {}) {
  if (platform !== 'darwin') {
    return {
      platform,
      accessibility: 'granted',
      screen: 'granted',
      microphone: 'granted',
      urls: {},
    }
  }
  const accessibility = systemPreferences?.isTrustedAccessibilityClient?.(false) ? 'granted' : 'not-determined'
  const screen = systemPreferences?.getMediaAccessStatus?.('screen') || 'not-determined'
  const microphone = systemPreferences?.getMediaAccessStatus?.('microphone') || 'not-determined'
  return {
    platform: 'darwin',
    canReauthorize: Boolean(macBundle),
    accessibility,
    screen,
    microphone,
    urls: { ...MAC_SETTINGS_URLS },
  }
}
