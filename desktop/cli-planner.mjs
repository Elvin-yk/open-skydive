import { execFile as execFileCb, spawn as spawnChild } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { promisify } from 'node:util'
import { parseResult } from '../src/actions.mjs'
import { cliEnvironment } from './codex-bootstrap.mjs'
import { plannerInstructions, requestText, withScreenshotCoordinates } from './vision.mjs'

const execFileAsync = promisify(execFileCb)
const PROBE_PROMPT = 'What color is the square? Reply in JSON as {"color":"one lowercase English word"}.'
const NO_TOOLS_GUARD =
  'Do not invoke any tools, shell commands, or file operations. Inspect only the attached image and reply with ONLY a valid JSON object.'

export const CLI_PROVIDERS = Object.freeze(['claude-cli', 'agy-cli', 'opencode-cli'])

export const CLI_SPECS = Object.freeze({
  'claude-cli': Object.freeze({
    id: 'claude-cli',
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

function buildCliEnv(env = process.env, platform = process.platform) {
  const base = { ...cliEnvironment(env, platform) }
  delete base.CLAUDECODE
  const home = homedir()
  const extras = [join(home, '.local', 'bin'), join(home, '.opencode', 'bin')]
  const pathKey = Object.keys(base).find((k) => k.toUpperCase() === 'PATH') || 'PATH'
  const parts = String(base[pathKey] || '').split(delimiter).filter(Boolean)
  for (const dir of extras) {
    if (!parts.includes(dir)) parts.unshift(dir)
  }
  base[pathKey] = parts.join(delimiter)
  return base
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
  { binary, env = process.env, exists = existsSync, execFile = execFileAsync, platform = process.platform } = {},
) {
  const spec = CLI_SPECS[cliProvider]
  if (!spec) return null
  const runEnv = buildCliEnv(env, platform)
  const explicit = binary || env?.[spec.envVar]?.trim() || ''
  const home = homedir()
  const list = explicit ? [explicit] : spec.candidates(home)
  for (const candidate of list) {
    if (!candidate) continue
    if (candidate.includes('/') && !explicit && !exists(candidate)) continue
    try {
      const { stdout, stderr } = await execFile(candidate, ['--version'], {
        env: runEnv,
        timeout: 4000,
        windowsHide: true,
      })
      const raw = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim().split(/\r?\n/)[0] || ''
      const verMatch = /\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(raw)
      return {
        binary: candidate,
        version: verMatch ? verMatch[1] : raw.slice(0, 48),
        source: explicit ? 'env' : candidate.includes('/') ? 'path' : 'PATH',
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
  model = '',
  effort = 'low',
  promptText,
  image,
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
}) {
  const { mimeType, data } = splitImage(image)
  const args = [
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

async function openAcpSession({
  cliProvider,
  binary,
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
}) {
  const args =
    cliProvider === 'agy-cli'
      ? ['acp', '--sandbox', '--include-default-customizations=false']
      : ['acp']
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
        if (u?.sessionUpdate === 'tool_call' || u?.type === 'tool_call') {
          onToolBlocked?.()
          continue
        }
        if (u?.content?.type === 'text' && typeof u.content.text === 'string') {
          chunks.push(u.content.text)
        } else if (typeof u?.text === 'string') {
          chunks.push(u.text)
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
              classifyCliFailure({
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
  if (!session?.sessionId) {
    close()
    throw codedError('invalid')
  }
  return {
    sessionId: session.sessionId,
    availableModels: session.models?.availableModels || [],
    currentModelId: session.models?.currentModelId || '',
    chunks,
    request,
    close,
  }
}

async function runAcpTurn({
  cliProvider,
  binary,
  model = '',
  effort = 'low',
  promptText,
  image,
  env,
  spawn = spawnChild,
  signal,
  timeoutMs = 45000,
}) {
  const { mimeType, data } = splitImage(image)
  const acp = await openAcpSession({ cliProvider, binary, env, spawn, signal, timeoutMs })
  try {
    const targetModel = resolveAcpModelId(acp.availableModels, model, effort)
    if (targetModel) {
      const list = acp.availableModels.map((m) => String(m?.modelId || m?.id || '')).filter(Boolean)
      if (list.length && !list.includes(targetModel)) throw codedError('unavailableModel')
      await acp.request('session/set_model', { sessionId: acp.sessionId, modelId: targetModel }, 8000)
    }
    acp.chunks.length = 0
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
    execFile = execFileAsync,
    spawn = spawnChild,
    platform = process.platform,
  } = {},
) {
  const spec = CLI_SPECS[cliProvider]
  if (!spec) return { ok: false, code: 'cliMissing', installed: false, loggedIn: false }
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, execFile, platform })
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
  const runEnv = buildCliEnv(env, platform)
  let loggedIn = false
  let accountLabel = ''
  let discoveredModels = [...spec.models]

  if (cliProvider === 'claude-cli') {
    let raw = ''
    try {
      const { stdout } = await execFile(cli.binary, ['auth', 'status'], {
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
      const { stdout, stderr } = await execFile(cli.binary, ['login', '--status'], {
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
    let authChecked = false
    try {
      const { stdout, stderr } = await execFile(cli.binary, ['auth', 'list'], {
        env: runEnv,
        timeout: 6000,
        windowsHide: true,
      })
      const out = stripAnsi(`${stdout || ''}\n${stderr || ''}`).trim()
      authChecked = true
      loggedIn =
        out.length > 0 &&
        !/\b0 credentials\b|no credentials|not logged in|empty/i.test(out) &&
        (/[●•✓]|anthropic|openai|google|github|copilot|api|oauth/i.test(out))
    } catch {
      authChecked = false
    }
    if (!authChecked) {
      try {
        const acp = await openAcpSession({
          cliProvider,
          binary: cli.binary,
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
    execFile = execFileAsync,
    spawn = spawnChild,
    platform = process.platform,
    timeoutMs = 180000,
  } = {},
) {
  if (activeCliLogin) return { ok: false, code: 'busy' }
  if (cliProvider === 'opencode-cli') return { ok: false, code: 'cliTerminalLogin' }
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, execFile, platform })
  if (!cli) return { ok: false, code: 'cliMissing' }

  const runEnv = buildCliEnv(env, platform)
  const args = cliProvider === 'claude-cli' ? ['auth', 'login'] : ['acp', '--login']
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
    const status = await readCliStatus(cliProvider, { binary: cli.binary, env, exists, execFile, spawn, platform })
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
  execFile = execFileAsync,
  spawn = spawnChild,
  platform = process.platform,
} = {}) {
  const cli = await detectCliBinary(cliProvider, { binary, env, exists, execFile, platform })
  if (!cli) return 'cliMissing'
  const runEnv = buildCliEnv(env, platform)
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const timer = setTimeout(() => controller.abort(), timeout)
  const promptText = `${NO_TOOLS_GUARD}\n\n${PROBE_PROMPT}`
  try {
    const raw =
      cliProvider === 'claude-cli'
        ? await runClaudeTurn({
            binary: cli.binary,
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
  const cliProvider = provider?.cliProvider
  const spec = CLI_SPECS[cliProvider]
  if (!spec) throw codedError('cliMissing')
  const env = options.env || process.env
  const platform = options.platform || process.platform
  const cli = await detectCliBinary(cliProvider, {
    binary: options.binary,
    env,
    exists: options.exists,
    execFile: options.execFile,
    platform,
  })
  if (!cli) throw codedError('cliMissing')
  const runEnv = buildCliEnv(env, platform)
  const requestedModel = provider?.requestedModel || ''
  const effort = provider?.effort || 'low'
  const promptText =
    withScreenshotCoordinates(plannerInstructions(task), task.screenshotSize) +
    '\n' +
    NO_TOOLS_GUARD +
    '\n\n' +
    requestText(task)

  const finish = task.activity?.budget && task.activity.request()
  let raw
  try {
    await task.checkSummary?.()
    raw =
      cliProvider === 'claude-cli'
        ? await runClaudeTurn({
            binary: cli.binary,
            model: requestedModel,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn: options.spawn,
            signal,
            timeoutMs: 45000,
          })
        : await runAcpTurn({
            cliProvider,
            binary: cli.binary,
            model: requestedModel,
            effort,
            promptText,
            image,
            env: runEnv,
            spawn: options.spawn,
            signal,
            timeoutMs: 45000,
          })
  } finally {
    finish?.()
  }
  signal?.throwIfAborted()
  const cleaned = cleanJsonText(raw)
  if (!cleaned) throw codedError('invalid')
  return parseResult(cleaned, task.controls, task.axContext)
}
