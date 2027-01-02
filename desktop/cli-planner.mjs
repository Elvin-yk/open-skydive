import { execFile as execFileCb, spawn as spawnChild } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { parseResult } from '../src/actions.mjs'
import { StalePlan } from '../src/planning-turn.mjs'
import { cliEnvironment } from './codex-bootstrap.mjs'
import { isolatedPlannerView, plannerInstructions, requestText, withScreenshotCoordinates } from './vision.mjs'

const execFileAsync = promisify(execFileCb)
const PROBE_PROMPT = 'What color is the square? Reply in JSON as {"color":"one lowercase English word"}.'
const NO_TOOLS_GUARD =
  'Do not invoke any tools, shell commands, or file operations. Inspect only the attached image and reply with ONLY a valid JSON object.'

export const CLI_PROVIDERS = Object.freeze(['claude-cli', 'agy-cli', 'opencode-cli'])

export const CLI_SPECS = Object.freeze({
  'claude-cli': Object.freeze({
    id: 'claude-cli',
    binName: 'claude',
    label: 'Claude Code',
    envVar: 'SKYDIVE_CLAUDE_PATH',
    defaultModel: 'claude-sonnet-5-6',
    models: Object.freeze(['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-sonnet-4-6']),
    efforts: Object.freeze(['low', 'medium', 'high']),
    endpointLabel: 'Claude Code CLI (local)',
    candidates: (home) => [
      join(home, '.local', 'bin', 'claude'),
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
      'claude',
    ],
  }),
  'agy-cli': Object.freeze({
    id: 'agy-cli',
    binName: 'agy',
    label: 'Antigravity CLI',
    envVar: 'SKYDIVE_AGY_PATH',
    defaultModel: 'gemini-helium',
    models: Object.freeze(['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon']),
    efforts: Object.freeze(['low', 'medium', 'high']),
    endpointLabel: 'Antigravity CLI (local)',
    candidates: (home) => [
      join(home, '.local', 'bin', 'agy'),
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
      'agy',
    ],
  }),
  'opencode-cli': Object.freeze({
    id: 'opencode-cli',
    binName: 'opencode',
    label: 'OpenCode',
    envVar: 'SKYDIVE_OPENCODE_PATH',
    defaultModel: 'anthropic/claude-sonnet-5-6',
    models: Object.freeze(['anthropic/claude-sonnet-5-6', 'openai/gpt-6.1-terra', 'google/gemini-helium']),
    efforts: Object.freeze(['low', 'medium', 'high']),
    endpointLabel: 'OpenCode CLI (local)',
    candidates: (home) => [
      join(home, '.opencode', 'bin', 'opencode'),
      join(home, '.local', 'bin', 'opencode'),
      '/opt/homebrew/bin/opencode',
      '/usr/local/bin/opencode',
      'opencode',
    ],
  }),
})

export const isCliProvider = (provider) => CLI_PROVIDERS.includes(provider)

const CLI_MESSAGES = Object.freeze({
  cliMissing: '未检测到对应的本机 CLI，请先安装并确认可在终端运行。',
  cliUnauthenticated: '本机 CLI 尚未登录，请先完成账号登录。',
  cliTerminalLogin: '请在终端运行登录命令完成绑定后点击刷新状态。',
  cliToolBlocked: 'CLI 规划会话尝试调用本机工具，已立即拦截并中止。',
  cliIncompatible: '当前 CLI 版本与 Valen Skydive 的协议不兼容。请将两者更新到最新版本后重试。',
  unavailableModel: '所选 CLI 模型不可用，请检查模型名称。',
  quota: 'CLI 账号已达到当前用量或频率限制，请稍后再试。',
  timeout: 'CLI 规划超时，请稍后重试。',
  network: 'CLI 连接中断或响应异常，请重试。',
  invalid: 'CLI 没有返回有效的规划结果。',
})

function codedError(code, detail) {
  const err = Error(CLI_MESSAGES[code] || CLI_MESSAGES.network)
  err.code = code
  if (detail) err.detail = detail
  return err
}

function readEnvVar(env, name) {
  if (!env || typeof env !== 'object') return undefined
  if (env[name] !== undefined) return env[name]
  const lower = name.toLowerCase()
  const key = Object.keys(env).find((k) => k.toLowerCase() === lower && env[k] !== undefined)
  return key === undefined ? undefined : env[key]
}

const isPathLike = (value) => typeof value === 'string' && (value.includes('/') || value.includes('\\'))

function buildCliEnv(env = process.env, platform = process.platform) {
  const base = { ...cliEnvironment(env, '', platform) }
  delete base.CLAUDECODE
  const sep = platform === 'win32' ? win32.delimiter : posix.delimiter
  const pathOps = platform === 'win32' ? win32 : posix
  const home =
    (platform === 'win32' ? readEnvVar(env, 'USERPROFILE') : readEnvVar(env, 'HOME')) || homedir()
  const extras = [pathOps.join(home, '.local', 'bin'), pathOps.join(home, '.opencode', 'bin')]
  if (platform === 'win32') {
    const appData = readEnvVar(env, 'APPDATA')
    if (appData) extras.unshift(win32.join(appData, 'npm'))
  }
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') || 'PATH'
  const parts = String(base[pathKey] || '').split(sep).filter(Boolean)
  for (const dir of extras) {
    if (dir && !parts.includes(dir)) parts.unshift(dir)
  }
  base[pathKey] = parts.join(sep)
  return base
}

function windowsCliCandidates(spec, env) {
  const name = spec.binName
  const home = readEnvVar(env, 'USERPROFILE') || homedir()
  const appData = readEnvVar(env, 'APPDATA')
  const localAppData = readEnvVar(env, 'LOCALAPPDATA')
  const pathDirs = String(readEnvVar(env, 'PATH') || '')
    .split(';')
    .map((p) => p.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
  const dirs = []
  if (home) {
    if (name === 'opencode') dirs.push(win32.join(home, '.opencode', 'bin'))
    dirs.push(win32.join(home, '.local', 'bin'))
  }
  if (localAppData) {
    if (name === 'claude') dirs.push(win32.join(localAppData, 'Programs', 'claude'))
    if (name === 'agy') dirs.push(win32.join(localAppData, 'Programs', 'Antigravity', 'bin'))
    if (name === 'opencode') dirs.push(win32.join(localAppData, 'Programs', 'opencode', 'bin'))
  }
  if (appData) dirs.push(win32.join(appData, 'npm'))
  dirs.push(...pathDirs)
  const out = []
  for (const dir of new Set(dirs)) {
    out.push(win32.join(dir, `${name}.exe`), win32.join(dir, `${name}.cmd`))
  }
  out.push(`${name}.exe`)
  return [...new Set(out)]
}

function resolveWindowsNodeBinary(cmdDir, env, exists) {
  const localNode = win32.join(cmdDir, 'node.exe')
  if (exists(localNode)) return { command: localNode, envPatch: null }
  if (env === process.env && process.platform === 'win32' && !process.versions.electron) {
    return { command: process.execPath, envPatch: null }
  }
  for (const rawDir of String(readEnvVar(env, 'PATH') || '').split(';')) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    const candidate = win32.join(dir, 'node.exe')
    if (exists(candidate)) return { command: candidate, envPatch: null }
  }
  const progFiles = readEnvVar(env, 'ProgramFiles') || 'C:\\Program Files'
  const stdNode = win32.join(progFiles, 'nodejs', 'node.exe')
  if (exists(stdNode)) return { command: stdNode, envPatch: null }
  return { command: process.execPath, envPatch: { ELECTRON_RUN_AS_NODE: '1' } }
}

// Parse npm / pnpm Windows .cmd shims into a direct executable + script target
// so child processes never enable cmd.exe shell interpolation.
export function resolveWindowsCmdTarget(
  cmdPath,
  { env = process.env, exists = existsSync, readFile = readFileSync } = {},
) {
  let content = ''
  try {
    content = String(readFile(cmdPath, 'utf8') || '')
  } catch {
    return null
  }
  const cmdDir = win32.dirname(cmdPath)
  const matches = [...content.matchAll(/%(?:~)?dp0%?[\\/]?([^"%\r\n]+?\.(?:exe|mjs|cjs|js))(?=["'\s]|$)/gi)]
  for (let i = matches.length - 1; i >= 0; i--) {
    const rel = matches[i][1].replace(/\//g, '\\')
    if (/^node\.exe$/i.test(win32.basename(rel))) continue
    const target = win32.resolve(cmdDir, rel)
    if (!exists(target)) continue
    if (/\.exe$/i.test(target)) {
      return { command: target, prefixArgs: [], envPatch: null }
    }
    const nodeBin = resolveWindowsNodeBinary(cmdDir, env, exists)
    return { command: nodeBin.command, prefixArgs: [target], envPatch: nodeBin.envPatch }
  }
  return null
}

function splitImage(image) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(String(image || ''))
  if (!m) throw codedError('invalid')
  return { mimeType: m[1], data: m[2] }
}

export function cleanJsonText(raw) {
  const trimmed = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('{')) return trimmed
  const first = trimmed.indexOf('{')
  const last = trimmed.lastIndexOf('}')
  return first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed
}

function classifyCliFailure(err) {
  if (err?.code && Object.hasOwn(CLI_MESSAGES, err.code)) return err.code
  if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return 'timeout'
  const msg = String(err?.message || '').toLowerCase()
  if (/enoent|not found.*cli|cannot find/i.test(msg)) return 'cliMissing'
  if (/not logged in|not signed in|unauthenticated|authentication|login required|unauthorized|401/i.test(msg))
    return 'cliUnauthenticated'
  if (/quota|rate.?limit|too many requests|429/i.test(msg)) return 'quota'
  if (/model.*not.*found|unknown model|invalid model|unsupported model/i.test(msg)) return 'unavailableModel'
  if (/timeout|timed out/i.test(msg)) return 'timeout'
  return 'network'
}

function stripAnsi(value) {
  return String(value || '').replace(/\x1b\[[0-9;]*m/g, '')
}

export async function detectCliBinary(
  cliProvider,
  {
    binary,
    env = process.env,
    exists = existsSync,
    readFile = readFileSync,
    execFile = execFileAsync,
    platform = process.platform,
  } = {},
) {
  const spec = CLI_SPECS[cliProvider]
  if (!spec) return null
  const runEnv = buildCliEnv(env, platform)
  const explicit = binary || readEnvVar(env, spec.envVar)?.trim() || ''
  const home = (platform === 'win32' ? readEnvVar(env, 'USERPROFILE') : readEnvVar(env, 'HOME')) || homedir()
  const list = explicit
    ? [explicit]
    : platform === 'win32'
      ? windowsCliCandidates(spec, env)
      : spec.candidates(home)
  for (const candidate of list) {
    if (!candidate) continue
    if (isPathLike(candidate) && !explicit && !exists(candidate)) continue
    let command = candidate
    let prefixArgs = []
    let envPatch = null
    if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(candidate)) {
      if (isPathLike(candidate) && !exists(candidate)) {
        if (explicit) return null
        continue
      }
      const unwrapped = resolveWindowsCmdTarget(candidate, { env, exists, readFile })
      if (!unwrapped) {
        if (explicit) return null
        continue
      }
      command = unwrapped.command
      prefixArgs = unwrapped.prefixArgs
      envPatch = unwrapped.envPatch
    } else if (platform === 'win32' && /\.(?:mjs|cjs|js)$/i.test(candidate)) {
      if (isPathLike(candidate) && !exists(candidate)) {
        if (explicit) return null
        continue
      }
      const nodeBin = resolveWindowsNodeBinary(win32.dirname(candidate), env, exists)
      command = nodeBin.command
      prefixArgs = [candidate]
      envPatch = nodeBin.envPatch
    }
    try {
      const { stdout, stderr } = await execFile(command, [...prefixArgs, '--version'], {
        env: envPatch ? { ...runEnv, ...envPatch } : runEnv,
        timeout: 10000,
        windowsHide: true,
      })
      const raw = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim().split(/\r?\n/)[0] || ''
      const verMatch = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(raw)
      return {
        binary: command,
        prefixArgs,
        envPatch,
        displayPath: candidate,
        version: verMatch ? verMatch[1] : raw.slice(0, 48),
        source: explicit ? 'env' : isPathLike(candidate) ? 'path' : 'PATH',
      }
    } catch {
      if (explicit) return null
    }
  }
  return null
}

export function resolveAcpModelId(availableModels, requestedModel, effort = 'low') {
  const requested = typeof requestedModel === 'string' ? requestedModel.trim() : ''
  if (!requested) return ''
  const list = Array.isArray(availableModels)
    ? availableModels.map((m) => String(m?.modelId || m?.id || '')).filter(Boolean)
    : []
  if (!list.length) return requested
  if (list.includes(requested)) return requested
  const tier = effort === 'high' ? 'high' : effort === 'medium' ? 'medium' : 'low'
  const withTier = `${requested}-${tier}`
  if (list.includes(withTier)) return withTier
  const withLow = `${requested}-low`
  if (list.includes(withLow)) return withLow
  const prefixMatch = list.find((id) => id.startsWith(requested + '-'))
  return prefixMatch || requested
}

function killChild(child) {
  if (!child || child.killed) return
  try {
    child.kill('SIGTERM')
    setTimeout(() => {
      try {
        if (!child.killed) child.kill('SIGKILL')
      } catch {}
    }, 800).unref?.()
  } catch {}
}

async function runClaudeTurn({
  binary,
  prefixArgs = [],
  model = '',
  effort = 'low',
  promptText,
  image,
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
  beforeSend,
}) {
  const { mimeType, data } = splitImage(image)
  const args = [
    ...prefixArgs,
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--tools',
    '',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--effort',
    ['low', 'medium', 'high'].includes(effort) ? effort : 'low',
    ...(model ? ['--model', model] : []),
  ]
  await beforeSend?.()
  signal?.throwIfAborted()
  const child = spawn(binary, args, {
    cwd: tmpdir(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  activeChildren.add(child)

  return await new Promise((resolve, reject) => {
    let settled = false
    let buf = ''
    let stderr = ''
    const assistantParts = []

    const finish = (err, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      activeChildren.delete(child)
      killChild(child)
      if (err) reject(err)
      else resolve(value)
    }
    const onAbort = () => finish(codedError('timeout'))
    signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => finish(codedError('timeout')), timeoutMs)

    child.on('error', (err) => finish(codedError(classifyCliFailure(err))))
    child.stdin?.on('error', () => {})
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 8192) stderr += String(chunk)
    })
    child.stdout?.on('data', (chunk) => {
      buf += String(chunk)
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line.startsWith('{')) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
          for (const block of msg.message.content) {
            if (block?.type === 'tool_use') return finish(codedError('cliToolBlocked'))
            if (block?.type === 'text' && typeof block.text === 'string') assistantParts.push(block.text)
          }
        } else if (msg.type === 'result') {
          if (msg.is_error) {
            return finish(codedError(classifyCliFailure({ message: `${msg.result || ''} ${stderr}` })))
          }
          const out = typeof msg.result === 'string' && msg.result.trim() ? msg.result : assistantParts.join('')
          return finish(null, out)
        }
      }
    })
    child.on('close', (code) => {
      if (settled) return
      const combinedText = assistantParts.join('').trim()
      if (code === 0 && combinedText) return finish(null, combinedText)
      finish(codedError(classifyCliFailure({ message: stderr || `exit ${code}` })))
    })

    try {
      const payload = JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image', source: { type: 'base64', media_type: mimeType, data } },
          ],
        },
      })
      child.stdin.write(payload + '\n')
      child.stdin.end()
    } catch (err) {
      finish(codedError(classifyCliFailure(err)))
    }
  })
}

function readAcpModels(session) {
  // Antigravity returns both lists, but only `models` includes the effort suffix, so it wins when present.
  const legacyModels = session.models?.availableModels || []
  const modelOption = legacyModels.length
    ? undefined
    : session.configOptions?.find((option) => option.type === 'select' && option.id === 'model')
  if (!modelOption) return { availableModels: legacyModels, usesModelOption: false }
  return {
    availableModels: modelOption.options
      .flatMap((entry) => entry.options || entry)
      .map(({ value }) => ({ modelId: value })),
    usesModelOption: true,
  }
}

async function openAcpSession({
  cliProvider,
  binary,
  prefixArgs = [],
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
}) {
  const subArgs =
    cliProvider === 'agy-cli'
      ? ['acp', '--sandbox', '--include-default-customizations=false']
      : ['acp']
  const args = [...prefixArgs, ...subArgs]
  const child = spawn(binary, args, {
    cwd: tmpdir(),
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  activeChildren.add(child)

  let nextId = 1
  let buf = ''
  let stderr = ''
  let closed = false
  const pending = new Map()
  const chunks = []
  let onToolBlocked = null

  const close = () => {
    if (closed) return
    closed = true
    activeChildren.delete(child)
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(codedError('network'))
    }
    pending.clear()
    killChild(child)
  }

  const sendJson = (obj) => {
    if (!closed && child.stdin?.writable) child.stdin.write(JSON.stringify(obj) + '\n')
  }

  child.stdin?.on('error', () => {})
  child.stderr?.on('data', (chunk) => {
    if (stderr.length < 8192) stderr += String(chunk)
  })
  child.on('error', (err) => {
    const code = classifyCliFailure(err)
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(codedError(code))
    }
    pending.clear()
    close()
  })
  child.on('close', () => {
    if (closed) return
    const code = classifyCliFailure({ message: stderr })
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer)
      reject(codedError(code))
    }
    pending.clear()
    close()
  })

  child.stdout?.on('data', (chunk) => {
    buf += String(chunk)
    let nl
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line.startsWith('{')) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }
      if (msg.id != null && typeof msg.method === 'string') {
        if (msg.method === 'session/request_permission') {
          sendJson({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } })
        } else {
          sendJson({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32601, message: 'Method disabled in read-only vision planner' },
          })
        }
        continue
      }
      if (msg.method === 'session/update') {
        const u = msg.params?.update
        const updateKind = u?.sessionUpdate || ''
        if (
          updateKind === 'tool_call' ||
          updateKind === 'tool_call_update' ||
          u?.type === 'tool_call' ||
          u?.type === 'tool_call_update'
        ) {
          onToolBlocked?.()
          continue
        }
        if (
          (!updateKind || updateKind === 'agent_message_chunk') &&
          u?.type !== 'agent_thought_chunk' &&
          u?.type !== 'user_message_chunk'
        ) {
          if (u?.content?.type === 'text' && typeof u.content.text === 'string') {
            chunks.push(u.content.text)
          } else if (typeof u?.text === 'string') {
            chunks.push(u.text)
          }
        }
        continue
      }
      if (msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id)
        pending.delete(msg.id)
        clearTimeout(entry.timer)
        if (msg.error) {
          entry.reject(
            codedError(
              msg.error.code === -32601
                ? 'cliIncompatible'
                : classifyCliFailure({
                    message: `${msg.error.message || ''} ${JSON.stringify(msg.error.data || '')} ${stderr}`,
                  }),
            ),
          )
        } else {
          entry.resolve(msg.result)
        }
      }
    }
  })

  function request(method, params, rpcTimeout = timeoutMs) {
    if (closed) return Promise.reject(codedError('network'))
    signal?.throwIfAborted()
    const id = nextId++
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id)
        clearTimeout(timer)
        reject(codedError('timeout'))
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        pending.delete(id)
        reject(codedError('timeout'))
      }, rpcTimeout)
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, {
        resolve: (val) => {
          signal?.removeEventListener('abort', onAbort)
          resolve(val)
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
        timer,
      })
      onToolBlocked = () => {
        signal?.removeEventListener('abort', onAbort)
        pending.delete(id)
        clearTimeout(timer)
        reject(codedError('cliToolBlocked'))
      }
      sendJson({ jsonrpc: '2.0', id, method, params })
    })
  }

  let session
  try {
    await request('initialize', { protocolVersion: 1, clientCapabilities: {} }, Math.min(timeoutMs, 12000))
    session = await request('session/new', { cwd: tmpdir(), mcpServers: [] }, Math.min(timeoutMs, 12000))
  } catch (err) {
    close()
    throw err
  }
  let models
  try {
    if (!session.sessionId) throw codedError('invalid')
    models = readAcpModels(session)
  } catch {
    close()
    throw codedError('invalid')
  }
  return {
    sessionId: session.sessionId,
    ...models,
    currentModelId: session.models?.currentModelId || '',
    chunks,
    request,
    close,
  }
}

async function runAcpTurn({
  cliProvider,
  binary,
  prefixArgs = [],
  model = '',
  effort = 'low',
  promptText,
  image,
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
  beforeSend,
}) {
  const { mimeType, data } = splitImage(image)
  const acp = await openAcpSession({ cliProvider, binary, prefixArgs, env, spawn, signal, timeoutMs })
  try {
    const targetModel = resolveAcpModelId(acp.availableModels, model, effort)
    if (targetModel) {
      const list = acp.availableModels.map((m) => String(m?.modelId || m?.id || '')).filter(Boolean)
      if (list.length && !list.includes(targetModel)) throw codedError('unavailableModel')
      if (acp.usesModelOption) {
        await acp.request(
          'session/set_config_option',
          { sessionId: acp.sessionId, configId: 'model', value: targetModel },
          8000,
        )
      } else {
        await acp.request('session/set_model', { sessionId: acp.sessionId, modelId: targetModel }, 8000)
      }
    }
    acp.chunks.length = 0
    await beforeSend?.()
    const result = await acp.request(
      'session/prompt',
      {
        sessionId: acp.sessionId,
        prompt: [
          { type: 'text', text: promptText },
          { type: 'image', data, mimeType },
        ],
      },
      timeoutMs,
    )
    const text = acp.chunks.join('') || (typeof result?.text === 'string' ? result.text : '')
    return text
  } finally {
    acp.close()
  }
}

const activeChildren = new Set()
let activeCliLogin = null

export function cancelCliLogin() {
  if (!activeCliLogin) return false
  activeCliLogin.cancel()
  return true
}

export function closeCliRuntime() {
  cancelCliLogin()
  for (const child of activeChildren) killChild(child)
  activeChildren.clear()
}

export async function readCliStatus(
  cliProvider,
  {
    binary,
    env = process.env,
    exists = existsSync,
    readFile = readFileSync,
    execFile = execFileAsync,
    spawn = spawnChild,
    platform = process.platform,
  } = {},
) {
  const spec = CLI_SPECS[cliProvider]
  if (!spec) return { ok: false, code: 'cliMissing', installed: false, loggedIn: false }
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, readFile, execFile, platform })
  if (!cli) {
    return {
      ok: false,
      code: 'cliMissing',
      provider: cliProvider,
      installed: false,
      cliVersion: '',
      binarySource: null,
      loggedIn: false,
      accountLabel: '',
      models: [...spec.models],
      defaultModel: spec.defaultModel,
    }
  }
  const baseEnv = buildCliEnv(env, platform)
  const runEnv = cli.envPatch ? { ...baseEnv, ...cli.envPatch } : baseEnv
  const prefixArgs = cli.prefixArgs || []
  let loggedIn = false
  let accountLabel = ''
  let discoveredModels = [...spec.models]

  if (cliProvider === 'claude-cli') {
    let raw = ''
    try {
      const { stdout } = await execFile(cli.binary, [...prefixArgs, 'auth', 'status'], {
        env: runEnv,
        timeout: 6000,
        windowsHide: true,
      })
      raw = String(stdout || '')
    } catch (err) {
      raw = String(err?.stdout || '')
    }
    try {
      const parsed = JSON.parse(cleanJsonText(raw))
      loggedIn = parsed?.loggedIn === true
      accountLabel = [parsed?.email, parsed?.subscriptionType].filter(Boolean).join(' · ')
    } catch {
      loggedIn = false
    }
  } else if (cliProvider === 'agy-cli') {
    try {
      const { stdout, stderr } = await execFile(cli.binary, [...prefixArgs, 'login', '--status'], {
        env: runEnv,
        timeout: 6000,
        windowsHide: true,
      })
      const out = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim()
      loggedIn = out.length > 0 && !/not signed in|not logged in|signed out/i.test(out)
      const emailMatch = /Signed in as\s+([^\s()]+)/i.exec(out)
      accountLabel = emailMatch ? emailMatch[1] : ''
    } catch {
      loggedIn = false
    }
  } else if (cliProvider === 'opencode-cli') {
    const authList = (...flags) =>
      execFile(cli.binary, [...prefixArgs, 'auth', 'list', ...flags], {
        env: runEnv,
        timeout: 6000,
        windowsHide: true,
      })
    let authChecked = false
    let integrations
    try {
      integrations = JSON.parse((await authList('--format', 'json')).stdout)
    } catch {
      // Older versions only print text.
    }
    if (Array.isArray(integrations)) {
      authChecked = true
      loggedIn = integrations.some((item) => Array.isArray(item?.connections) && item.connections.length > 0)
    } else {
      try {
        const { stdout, stderr } = await authList()
        const out = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim()
        authChecked = true
        loggedIn =
          out.length > 0 &&
          !/\b0 credentials\b|no credentials|not logged in|empty/i.test(out) &&
          (/[●•✓]|anthropic|openai|google|github|copilot|api|oauth/i.test(out))
      } catch {
        authChecked = false
      }
    }
    if (!authChecked) {
      try {
        const acp = await openAcpSession({
          cliProvider,
          binary: cli.binary,
          prefixArgs,
          env: runEnv,
          spawn,
          timeoutMs: 6000,
        })
        loggedIn = Boolean(acp.sessionId)
        const ids = acp.availableModels.map((m) => String(m?.modelId || m?.id || '')).filter(Boolean)
        if (ids.length) discoveredModels = ids
        acp.close()
      } catch {
        loggedIn = false
      }
    }
  }

  return {
    ok: loggedIn,
    code: loggedIn ? 'ready' : 'cliUnauthenticated',
    provider: cliProvider,
    installed: true,
    cliVersion: cli.version,
    binarySource: cli.source,
    loggedIn,
    accountLabel,
    models: discoveredModels,
    defaultModel: discoveredModels[0] || spec.defaultModel,
  }
}

export async function startCliLogin(
  cliProvider,
  {
    onAuthUrl,
    binary,
    env = process.env,
    exists = existsSync,
    readFile = readFileSync,
    execFile = execFileAsync,
    spawn = spawnChild,
    platform = process.platform,
    timeoutMs = 180000,
  } = {},
) {
  if (activeCliLogin) return { ok: false, code: 'busy' }
  if (cliProvider === 'opencode-cli') return { ok: false, code: 'cliTerminalLogin' }
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, readFile, execFile, platform })
  if (!cli) return { ok: false, code: 'cliMissing' }

  const baseEnv = buildCliEnv(env, platform)
  const runEnv = cli.envPatch ? { ...baseEnv, ...cli.envPatch } : baseEnv
  const subArgs = cliProvider === 'claude-cli' ? ['auth', 'login'] : ['acp', '--login']
  const args = [...(cli.prefixArgs || []), ...subArgs]
  const child = spawn(cli.binary, args, {
    cwd: tmpdir(),
    env: runEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  activeChildren.add(child)

  let cancelled = false
  let openedUrl = false
  const cancel = () => {
    cancelled = true
    killChild(child)
  }
  activeCliLogin = { cancel }

  try {
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        killChild(child)
        resolve('timeout')
      }, timeoutMs)
      const inspectText = (chunk) => {
        if (openedUrl) return
        const m = /https:\/\/[^\s"'<>]+/.exec(stripAnsi(String(chunk || '')))
        if (m) {
          openedUrl = true
          Promise.resolve(onAuthUrl?.(m[0])).catch(() => {})
        }
      }
      child.stdout?.on('data', inspectText)
      child.stderr?.on('data', inspectText)
      child.on('error', () => {
        clearTimeout(timer)
        resolve('network')
      })
      child.on('close', (exitCode) => {
        clearTimeout(timer)
        if (cancelled) return resolve('cancelled')
        resolve(exitCode === 0 ? 'ok' : 'cliUnauthenticated')
      })
    })
    if (code !== 'ok') return { ok: false, code }
    const status = await readCliStatus(cliProvider, {
      binary: cli.displayPath || cli.binary,
      env,
      exists,
      readFile,
      execFile,
      spawn,
      platform,
    })
    return status.loggedIn ? { ok: true, code: 'ready', ...status } : { ok: false, code: 'cliUnauthenticated' }
  } finally {
    activeChildren.delete(child)
    if (activeCliLogin?.cancel === cancel) activeCliLogin = null
    killChild(child)
  }
}

export async function probeCli({
  provider: cliProvider,
  model = '',
  effort = 'low',
  image,
  timeout = 35000,
  signal,
  binary,
  env = process.env,
  exists = existsSync,
  readFile = readFileSync,
  execFile = execFileAsync,
  spawn = spawnChild,
  platform = process.platform,
} = {}) {
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, readFile, execFile, platform })
  if (!cli) return 'cliMissing'
  const baseEnv = buildCliEnv(env, platform)
  const runEnv = cli.envPatch ? { ...baseEnv, ...cli.envPatch } : baseEnv
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), timeout)
  const promptText = `${NO_TOOLS_GUARD}\n\n${PROBE_PROMPT}`
  try {
    const raw =
      cliProvider === 'claude-cli'
        ? await runClaudeTurn({
            binary: cli.binary,
            prefixArgs: cli.prefixArgs,
            model,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn,
            signal: combined,
            timeoutMs: timeout,
          })
        : await runAcpTurn({
            cliProvider,
            binary: cli.binary,
            prefixArgs: cli.prefixArgs,
            model,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn,
            signal: combined,
            timeoutMs: timeout,
          })
    const parsed = JSON.parse(cleanJsonText(raw))
    return String(parsed?.color || '').toLowerCase() === 'blue' ? 'vision' : 'invalid'
  } catch (err) {
    if (controller.signal.aborted && !signal?.aborted) return 'timeout'
    if (err?. name === 'SyntaxError') return 'invalid'
    return classifyCliFailure(err)
  } finally {
    clearTimeout(timer)
  }
}

export async function planCli(provider, task, image, signal, options = {}) {
  signal?.throwIfAborted()
  const view = isolatedPlannerView(task)
  const cliProvider = provider?.cliProvider
  const spec = CLI_SPECS[cliProvider]
  if (!spec) throw codedError('cliMissing')
  const env = options.env || process.env
  const platform = options.platform || process.platform
  const cli = await detectCliBinary(cliProvider, {
    binary: options.binary,
    env,
    exists: options.exists,
    readFile: options.readFile,
    execFile: options.execFile,
    platform,
  })
  if (!cli) throw codedError('cliMissing')
  const baseEnv = buildCliEnv(env, platform)
  const runEnv = cli.envPatch ? { ...baseEnv, ...cli.envPatch } : baseEnv
  const requestedModel = provider?.requestedModel || ''
  const effort = provider?.effort || 'low'
  const promptText =
    withScreenshotCoordinates(plannerInstructions(view), task.screenshotSize) +
    '\n' +
    NO_TOOLS_GUARD +
    '\n\n' +
    requestText(view, { bindAxObservation: true })
  async function beforeSend() {
    await task.checkSummary?.()
    if (view.axContext && !view.axContext.active) throw new StalePlan('ax')
  }

  const finish = task.activity?.budget && task.activity.request()
  let raw
  try {
    raw =
      cliProvider === 'claude-cli'
        ? await runClaudeTurn({
            binary: cli.binary,
            prefixArgs: cli.prefixArgs,
            model: requestedModel,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn: options.spawn,
            signal,
            beforeSend,
            timeoutMs: 45000,
          })
        : await runAcpTurn({
            cliProvider,
            binary: cli.binary,
            prefixArgs: cli.prefixArgs,
            model: requestedModel,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn: options.spawn,
            signal,
            beforeSend,
            timeoutMs: 45000,
          })
  } finally {
    finish?.()
  }
  signal?.throwIfAborted()
  if (view.axContext && !view.axContext.active) throw new StalePlan('ax')
  const cleaned = cleanJsonText(raw)
  if (!cleaned) throw codedError('invalid')
  return parseResult(cleaned, task.controls, view.axContext, undefined, { requireAxObservationId: true })
}
