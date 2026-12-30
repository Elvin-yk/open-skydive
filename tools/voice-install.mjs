// Download only on explicit request. Never extract an unverified model.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { VoiceSourceError } from './voice-download.mjs'
import {
  DEFAULT_SPEECH_PACK,
  installSpeechPack,
  resolveTarCommand,
} from '../desktop/speech-packs.mjs'

export { resolveTarCommand }

export function parseVoiceInstallArgs(argv = []) {
  const download = {}
  let pack
  let target
  let downloadOnly
  let vadFile
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--pack' || arg.startsWith('--pack=')) {
      const value = arg.includes('=') ? arg.slice('--pack='.length) : argv[++i]
      if (!value || value.startsWith('--')) throw Error('Missing value for --pack')
      pack = value
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      const value = arg.includes('=') ? arg.slice('--target='.length) : argv[++i]
      if (!value || value.startsWith('--')) throw Error('Missing value for --target')
      target = value
    } else if (arg === '--download-only' || arg.startsWith('--download-only=')) {
      const value = arg.includes('=') ? arg.slice('--download-only='.length) : argv[++i]
      if (!value || value.startsWith('--')) throw Error('Missing value for --download-only')
      downloadOnly = value
    } else if (arg === '--vad' || arg.startsWith('--vad=')) {
      const value = arg.includes('=') ? arg.slice('--vad='.length) : argv[++i]
      if (!value || value.startsWith('--')) throw Error('Missing value for --vad')
      vadFile = value
    } else if (arg === '--resume') {
      download.resume = true
    } else {
      throw Error('Unknown option: ' + arg)
    }
  }
  if (downloadOnly && target) {
    throw Error('--download-only cannot be combined with --target')
  }
  if (!pack && !vadFile) return { target, downloadOnly, ...download }
  return { pack: pack ?? DEFAULT_SPEECH_PACK, target, downloadOnly, vadFile, ...download }
}

export const parseInstallArgs = parseVoiceInstallArgs

export async function installVoice(options) {
  return (await installSpeechPack(options)).installed
}

function isMain() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1])
  } catch {
    return false
  }
}

if (isMain()) {
  const controller = new AbortController()
  const desktop = process.env.SKYDIVE_VOICE_INSTALL_IPC === '1'
  if (desktop) process.stdin.resume().once('end', () => controller.abort())
  try {
    let nextProgress = 0
    await installVoice({
      ...parseVoiceInstallArgs(process.argv.slice(2)),
      signal: controller.signal,
      onProgress(received, total) {
        if (!desktop || (Date.now() < nextProgress && received !== total)) return
        nextProgress = Date.now() + 500
        console.log('progress', received, total ?? 0)
      },
    })
  } catch (error) {
    if (controller.signal.aborted) process.exitCode = 3
    else {
      if (!(error instanceof VoiceSourceError)) throw error
      console.error(error.message)
      process.exitCode = 2
    }
  } finally {
    if (desktop) process.stdin.destroy()
  }
}
