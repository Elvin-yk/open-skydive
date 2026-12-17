import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isLoopbackUrl, isPrivateNetworkUrl } from './chat-vision.mjs'
import { tesseractEnv } from './ocr.mjs'
import { modelFiles } from './speech.mjs'

const execFileAsync = promisify(execFile)

export const MAC_SETTINGS_URLS = Object.freeze({
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
})

function checkNode(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number)
  const ok = major > 22 || (major === 22 && minor >= 12)
  return {
    id: 'node',
    label: 'Node.js',
    status: ok ? 'ok' : 'missing',
    detail: `v${version}`,
    fix: ok ? '' : 'Install Node.js 22.12 or newer.',
  }
}

async function checkTesseract(exec, env, platform) {
  try {
    const { stdout } = await exec('tesseract', ['--list-langs'], {
      timeout: 3000,
      windowsHide: true,
      env: tesseractEnv(env, platform),
    })
    const langs = String(stdout)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('List of available'))
    const hasEng = langs.includes('eng')
    const hasZh = langs.includes('chi_sim')
    return {
      id: 'tesseract',
      label: 'Local OCR (Tesseract)',
      status: hasEng ? 'ok' : 'warn',
      detail: langs.length ? `langs: ${langs.slice(0, 6).join(', ')}${langs.length > 6 ? '…' : ''}` : 'installed',
      fix: hasEng
        ? hasZh
          ? ''
          : 'Optional: install chi_sim and set SKYDIVE_OCR_LANG=eng+chi_sim for Chinese OCR.'
        : 'Install the English Tesseract language pack (eng).',
    }
  } catch {
    return {
      id: 'tesseract',
      label: 'Local OCR (Tesseract)',
      status: 'warn',
      detail: 'not found on PATH (optional)',
      fix: 'Install Tesseract for quoted label clicks and text-only OCR mode.',
    }
  }
}

function checkPlatformPermissions(platform, env, systemPreferences, arch) {
  if (platform === 'darwin') {
    if (systemPreferences) {
      const trusted = Boolean(systemPreferences.isTrustedAccessibilityClient?.(false))
      const screen = systemPreferences.getMediaAccessStatus?.('screen') || 'unknown'
      const mic = systemPreferences.getMediaAccessStatus?.('microphone') || 'unknown'
      return [
        {
          id: 'accessibility',
          label: 'macOS Accessibility',
          status: trusted ? 'ok' : 'missing',
          detail: trusted ? 'granted' : 'not granted',
          fix: trusted ? '' : 'Enable Open Skydive in System Settings → Privacy & Security → Accessibility.',
          settingsUrl: MAC_SETTINGS_URLS.accessibility,
        },
        {
          id: 'screen',
          label: 'macOS Screen Recording',
          status: screen === 'granted' ? 'ok' : 'missing',
          detail: screen,
          fix: screen === 'granted' ? '' : 'Enable Open Skydive in System Settings → Privacy & Security → Screen Recording.',
          settingsUrl: MAC_SETTINGS_URLS.screen,
        },
        {
          id: 'microphone',
          label: 'macOS Microphone',
          status: mic === 'granted' ? 'ok' : 'warn',
          detail: mic,
          fix: mic === 'granted' ? '' : 'Optional: allow Microphone access for voice input.',
          settingsUrl: MAC_SETTINGS_URLS.microphone,
        },
      ]
    }
    return [
      {
        id: 'macos',
        label: 'macOS Permissions',
        status: 'warn',
        detail: 'check inside the desktop app',
        fix: 'Grant Accessibility & Screen Recording (and Microphone for voice) in System Settings → Privacy & Security.',
        settingsUrl: MAC_SETTINGS_URLS.accessibility,
      },
    ]
  }
  if (platform === 'linux') {
    const xwayland = Boolean(env.DISPLAY) && env.XDG_SESSION_TYPE === 'wayland'
    const wayland = Boolean(env.WAYLAND_DISPLAY || env.XDG_SESSION_TYPE === 'wayland') && !env.DISPLAY
    const ok = Boolean(env.DISPLAY) && !xwayland
    return [
      {
        id: 'display',
        label: 'Linux Display',
        status: ok ? 'ok' : 'warn',
        detail: ok
          ? `X11 (${env.DISPLAY})`
          : xwayland
            ? `Wayland session (XDG_SESSION_TYPE=wayland, DISPLAY=${env.DISPLAY})`
            : wayland
              ? 'Wayland only (no X11 DISPLAY)'
              : 'no DISPLAY set',
        fix: ok ? '' : 'Desktop control requires an X11 session; practice canvas works on Wayland.',
      },
    ]
  }
  if (platform === 'win32') {
    const ok = arch === 'x64' || arch === 'arm64'
    return [
      {
        id: 'display',
        label: 'Desktop Driver',
        status: ok ? 'ok' : 'warn',
        detail: ok ? `Windows Win32 driver (${arch})` : `unsupported Windows architecture (${arch})`,
        fix: ok
          ? ''
          : 'Windows desktop control requires 64-bit Windows (x64 or arm64); practice canvas works without it.',
      },
    ]
  }
  return [
    {
      id: 'display',
      label: 'Desktop Driver',
      status: 'warn',
      detail: `unsupported (${platform})`,
      fix: '',
    },
  ]
}

function checkModels(config) {
  const ready = []
  if (
    config?.deepseekKey ||
    (config?.deepseekUrl && (isLoopbackUrl(config.deepseekUrl) || isPrivateNetworkUrl(config.deepseekUrl)))
  ) {
    ready.push(
      config?.deepseekUrl
        ? `DeepSeek Vision (${config.deepseekModel || 'deepseek-flash'} @ ${config.deepseekUrl.origin})`
        : 'DeepSeek Vision',
    )
  }
  if (config?.anthropicKey) ready.push(`Anthropic (${config.anthropicModel || 'claude-sonnet-4-5'})`)
  if (config?.chatUrl && (config.chatKey || isLoopbackUrl(config.chatUrl) || isPrivateNetworkUrl(config.chatUrl)))
    ready.push(`Chat (${config.chatModel || 'local'} @ ${config.chatUrl.origin})`)
  if (config?.token) ready.push(`Responses (${config.model})`)
  if (config?.valenUrl) ready.push(`Valen (${config.valenModel || 'valen-2b'})`)
  return {
    id: 'models',
    label: 'Configured Models',
    status: ready.length ? 'ok' : 'warn',
    detail: ready.length ? ready.join(', ') : 'local commands only',
    fix: ready.length ? '' : 'Use built-in Valen-Decision or connect a provider in Settings.',
  }
}

export async function runDoctor({
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.versions.node,
  env = process.env,
  systemPreferences = null,
  config = null,
  exec = execFileAsync,
  checkVoice = modelFiles,
} = {}) {
  const voiceReady = Boolean(checkVoice(config?.voicePath || env.SKYDIVE_ASR_DIR))
  const checks = [
    checkNode(nodeVersion),
    ...checkPlatformPermissions(platform, env, systemPreferences, arch),
    await checkTesseract(exec, env, platform),
    {
      id: 'speech',
      label: 'Offline Speech Pack',
      status: voiceReady ? 'ok' : 'warn',
      detail: voiceReady ? 'Sherpa-ONNX (Mandarin & English) ready' : 'not installed (optional)',
      fix: voiceReady ? '' : 'Run `npm run voice:install` or click Settings → Download speech pack.',
    },
    checkModels(config),
  ]
  const ok = checks.every((c) => c.status !== 'missing')
  return { ok, platform, checks }
}
