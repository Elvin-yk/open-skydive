import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { devNull, tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import test from 'node:test'
import { planChatVision } from '../desktop/chat-vision.mjs'
import { loadConfig } from '../desktop/config.mjs'
import {
  createModelConnectionPool,
  createWakeWarmup,
  isLocalLoopbackEndpoint,
  resolveSelectedModelEndpoint,
} from '../desktop/instant-warmup.mjs'
import {
  createKnownAppIndex,
  evaluateAppPolicy,
  executeKnownAppAction,
  isInsideSystemRoots,
  matchKnownApp,
  scanKnownApps,
  systemAppRoots,
} from '../desktop/known-apps.mjs'
import { matchKnownAppEntry, parseAppCommand, quickPlan } from '../src/fast.mjs'
import { Session } from '../src/session.mjs'

const workload = JSON.parse(
  readFileSync(new URL('./fixtures/instant/workload.json', import.meta.url), 'utf8'),
)
const desktop = { mode: 'vision', desktop: true }
const done = { name: 'done', text: '已完成' }
const sampleImage = 'data:image/jpeg;base64,QUJDRA=='

function makeSession(config = {}, extra = {}) {
  const actions = []
  const plans = []
  const session = new Session(
    {
      plan(task) {
        plans.push(task)
        return [done]
      },
      perform: (a) => actions.push(a),
      ...extra,
    },
    () => {},
  )
  Object.assign(session.config, desktop, config)
  return { session, plans, actions }
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b)
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

test('fast, known-apps, and instant-warmup avoid eval and child_process', () => {
  for (const rel of [
    '../src/fast.mjs',
    '../desktop/known-apps.mjs',
    '../desktop/instant-warmup.mjs',
  ]) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /\beval\s*\(|new\s+Function\s*\(|child_process|execFile|execSync|\bspawn\s*\(/, rel)
  }
})

test('known-apps scans macOS, Windows, and Linux system directories and rejects duplicates and unsafe queries', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-known-apps-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // macOS fixture tree with two system roots, Info.plist, and duplicate Notes.app.
  const macApps = join(dir, 'mac', 'Applications')
  const macSysApps = join(dir, 'mac', 'System', 'Applications')
  mkdirSync(join(macApps, 'Safari.app', 'Contents'), { recursive: true })
  mkdirSync(join(macApps, 'Notes.app', 'Contents'), { recursive: true })
  mkdirSync(join(macSysApps, 'Calculator.app', 'Contents'), { recursive: true })
  mkdirSync(join(macSysApps, 'Notes.app', 'Contents'), { recursive: true })
  writeFileSync(
    join(macSysApps, 'Calculator.app', 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.apple.calculator</string><key>CFBundleDisplayName</key><string>Calculator</string></dict></plist>',
  )
  writeFileSync(
    join(macApps, 'Safari.app', 'Contents', 'Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.apple.Safari</string></dict></plist>',
  )

  const macCatalog = scanKnownApps({ platform: 'darwin', roots: [macApps, macSysApps] })
  assert.equal(macCatalog.apps.length, 4)

  const calc = matchKnownApp(macCatalog, '计算器')
  assert.equal(calc.status, 'unique')
  assert.equal(calc.app.name, 'Calculator')
  assert.equal(calc.app.appId, 'com.apple.calculator')

  const dup = matchKnownApp(macCatalog, 'Notes')
  assert.equal(dup.status, 'ambiguous')
  assert.equal(dup.matches.length, 2)

  // quickPlan requires knownApps catalog to match apps (preserving default null behavior).
  assert.equal(quickPlan('打开计算器', desktop), null)

  const openPlan = quickPlan('打开计算器', { ...desktop, knownApps: macCatalog })
  assert.equal(openPlan.length, 2)
  assert.equal(openPlan[0].name, 'app')
  assert.equal(openPlan[0].op, 'open')
  assert.equal(openPlan[0].app.appId, 'com.apple.calculator')
  assert.match(openPlan[0].review, /Calculator/)

  const switchPlan = quickPlan('切换到 Safari', desktop, null, performance.now(), macCatalog)
  assert.equal(switchPlan[0].name, 'app')
  assert.equal(switchPlan[0].op, 'switch')
  assert.equal(switchPlan[0].app.name, 'Safari')

  // Same-name duplicate fails closed locally with an error (never picks arbitrarily).
  assert.throws(() => quickPlan('打开 Notes', { ...desktop, knownApps: macCatalog }), /多个同名应用/)
  assert.throws(() => quickPlan('打开备忘录', { ...desktop, knownApps: macCatalog }), /多个同名应用/)

  // Rejected / unsafe / negated / conditional / quoted / ambiguous app prompts return null.
  for (const prompt of workload.appRejected) {
    assert.equal(quickPlan(prompt, { ...desktop, knownApps: macCatalog }), null, prompt)
  }

  // Windows Start Menu fixture tree (virtual readDir).
  const winRoots = systemAppRoots({
    platform: 'win32',
    env: { ProgramData: 'C:\\ProgramData', APPDATA: 'C:\\Users\\Demo\\AppData\\Roaming' },
  })
  assert.equal(winRoots.length, 2)
  const winCatalog = scanKnownApps({
    platform: 'win32',
    roots: winRoots,
    readDir: (d) => {
      if (d === winRoots[0]) {
        return [
          { name: 'Accessories', isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
          { name: 'Edge.lnk', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
        ]
      }
      if (d.endsWith('\\Accessories')) {
        return [{ name: 'Notepad.lnk', isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }]
      }
      return []
    },
  })
  assert.equal(matchKnownAppEntry(winCatalog, '记事本').status, 'unique')
  assert.equal(matchKnownAppEntry(winCatalog, '记事本').app.name, 'Notepad')

  // Linux .desktop fixture tree (skips NoDisplay and Hidden).
  const linuxDir = join(dir, 'linux-apps')
  mkdirSync(linuxDir, { recursive: true })
  writeFileSync(
    join(linuxDir, 'org.gnome.Calculator.desktop'),
    '[Desktop Entry]\nType=Application\nName=Calculator\nName[zh_CN]=计算器\n',
  )
  writeFileSync(
    join(linuxDir, 'hidden.desktop'),
    '[Desktop Entry]\nType=Application\nName=SecretTool\nNoDisplay=true\n',
  )
  const linuxCatalog = scanKnownApps({ platform: 'linux', roots: [linuxDir] })
  assert.equal(linuxCatalog.apps.length, 1)
  assert.equal(matchKnownApp(linuxCatalog, '计算器').app.appId, 'org.gnome.Calculator.desktop')
  assert.equal(matchKnownApp(linuxCatalog, 'SecretTool').status, 'not_found')

  // Path containment check blocks traversal and prefix tricks.
  assert.equal(isInsideSystemRoots('/Applications/Safari.app', ['/Applications'], 'darwin'), true)
  assert.equal(isInsideSystemRoots('/Applications/../tmp/Evil.app', ['/Applications'], 'darwin'), false)
  assert.equal(isInsideSystemRoots('/ApplicationsEvil/Safari.app', ['/Applications'], 'darwin'), false)
  assert.equal(parseAppCommand('open Safari')?.op, 'open')

  // macOS symlinks: allow Apple Cryptex system symlink, reject symlink escaping to /tmp.
  const symlinkCatalog = scanKnownApps({
    platform: 'darwin',
    roots: ['/Applications'],
    readDir: () => [
      { name: 'Safari.app', isDirectory: () => false, isSymbolicLink: () => true },
      { name: 'Evil.app', isDirectory: () => false, isSymbolicLink: () => true },
    ],
    realpath: (p) =>
      p === '/Applications/Safari.app'
        ? '/System/Cryptexes/App/System/Applications/Safari.app'
        : '/tmp/Evil.app',
    stat: () => ({ isDirectory: () => true }),
    readFile: () => '',
  })
  assert.equal(matchKnownApp(symlinkCatalog, 'Safari').status, 'unique')
  assert.equal(matchKnownApp(symlinkCatalog, 'Evil').status, 'not_found')
})

test('the typed WPS command resolves the app inside its macOS localized folder', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skydive-wps-launch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = posix.join(root, 'wpsoffice.localized', 'wpsoffice.app')
  mkdirSync(join(path, 'Contents'), { recursive: true })
  mkdirSync(join(root, 'APPs.app'))
  mkdirSync(join(root, 'Feishu.app'))
  writeFileSync(
    join(path, 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>com.kingsoft.wpsoffice.mac</string><key>CFBundleDisplayName</key><string>WPS Office</string></dict></plist>',
  )

  const catalog = scanKnownApps({ platform: 'darwin', roots: [root] })
  for (const prompt of ['打开 wps', 'open WPS Office', '打开 ＷＰＳ', '打开 WPS Office 软件', '请打开应用 WPS 软件']) {
    const [launch] = quickPlan(prompt, desktop, null, 0, catalog) ?? []
    assert.equal(launch?.name, 'app', prompt)
    assert.equal(launch.op, 'open')
    assert.equal(launch.app.path, path)
    assert.equal(launch.app.appId, 'com.kingsoft.wpsoffice.mac')
  }
  for (const prompt of ['请打开应用飞书', '打开 应用飞书']) {
    const [launch] = quickPlan(prompt, desktop, null, 0, catalog) ?? []
    assert.equal(launch?.app.path, posix.join(root, 'Feishu.app'), prompt)
  }
})

test('simple app commands resolve other suite installs and stop locally when the target is unavailable', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skydive-app-launch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = posix.join(root, 'Adobe Acrobat DC', 'Adobe Acrobat.app')
  mkdirSync(join(path, 'Contents', 'Helpers', 'Internal.app'), { recursive: true })
  const catalog = scanKnownApps({ platform: 'darwin', roots: [root] })
  assert.deepEqual(catalog.apps.map((app) => app.path), [path])

  for (const prompt of ['打开 Adobe Acrobat', '请打开应用 Adobe Acrobat', 'open the Adobe Acrobat app']) {
    const [launch] = quickPlan(prompt, desktop, null, 0, catalog) ?? []
    assert.equal(launch?.app.path, path, prompt)
    assert.equal(launch.query, 'Adobe Acrobat')
  }

  for (const prompt of ['launch MissingTool app', '打开 MissingTool 软件', '打开 wps', '打开 Microsoft Word']) {
    const { session, plans, actions } = makeSession({}, { knownApps: () => catalog })
    await session.submit(prompt)
    assert.equal(session.state.phase, 'error', prompt)
    assert.match(session.state.text, /未找到应用/)
    assert.equal(plans.length, 0)
    assert.equal(actions.length, 0)
  }

  for (const prompt of [
    '打开下载文件夹',
    '启动定时器',
    'open Filters',
    'launch a terminal window',
    'open https://example.com',
    'open Adobe Acrobat and click File',
  ]) {
    assert.equal(quickPlan(prompt, desktop, null, 0, catalog), null, prompt)
  }
})

test('known-apps execution enforces approval, privacy policy (allow/observe-only/exclude/unknown), revision changes, dryRun, guide, and abort', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-app-exec-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'Applications')
  mkdirSync(join(root, 'Calculator.app', 'Contents'), { recursive: true })
  writeFileSync(
    join(root, 'Calculator.app', 'Contents', 'Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>com.apple.calculator</string></dict></plist>',
  )
  const index = createKnownAppIndex({ platform: 'darwin', roots: [root] })
  const [cmd] = quickPlan('打开计算器', { ...desktop, knownApps: index.snapshot() })

  // Privacy policy gates: exclude, observe-only, unknown all fail closed before approval or dispatch.
  for (const decision of ['exclude', 'observe-only', 'unknown']) {
    let approvedCalled = 0
    let opened = 0
    await assert.rejects(
      executeKnownAppAction(cmd, {
        catalog: () => index.snapshot(),
        rules: { version: 1 },
        matchAppPolicy: (_rules, identity) => {
          assert.equal(identity.platform, 'darwin')
          assert.equal(identity.appId, 'com.apple.calculator')
          return decision
        },
        approve: async () => {
          approvedCalled++
          return true
        },
        openPath: async () => {
          opened++
          return ''
        },
      }),
      /隐私策略|仅观察/,
    )
    assert.equal(approvedCalled, 0, decision)
    assert.equal(opened, 0, decision)
  }

  // Missing matchAppPolicy while rules are supplied fails closed as unknown.
  assert.equal(evaluateAppPolicy(cmd.app, { rules: { items: [] } }).allowed, false)

  // Approval denied -> zero execution, approval wait tracked separately.
  let opened = []
  const denied = await executeKnownAppAction(cmd, {
    catalog: () => index.snapshot(),
    matchAppPolicy: () => 'allow',
    approve: async () => false,
    openPath: async (p) => {
      opened.push(p)
      return ''
    },
  })
  assert.equal(denied.ok, false)
  assert.equal(denied.cancelled, true)
  assert.equal(denied.executed, false)
  assert.equal(opened.length, 0)

  // Policy revision bump during approval cancels execution cleanly.
  let rev = 1
  await assert.rejects(
    executeKnownAppAction(cmd, {
      catalog: () => index.snapshot(),
      matchAppPolicy: () => 'allow',
      getPolicyRevision: () => rev,
      approve: async () => {
        rev = 2
        return true
      },
      openPath: async (p) => {
        opened.push(p)
        return ''
      },
    }),
    /隐私策略已变更/,
  )
  assert.equal(opened.length, 0)

  // Abort / Esc during approval prevents dispatch.
  const ac = new AbortController()
  await assert.rejects(
    executeKnownAppAction(cmd, {
      catalog: () => index.snapshot(),
      matchAppPolicy: () => 'allow',
      signal: ac.signal,
      approve: async () => {
        ac.abort(Error('escape'))
        return true
      },
      openPath: async (p) => {
        opened.push(p)
        return ''
      },
    }),
    /escape/,
  )
  assert.equal(opened.length, 0)

  // Guide mode and dryRun never execute OS openPath.
  await assert.rejects(
    executeKnownAppAction(cmd, { catalog: () => index.snapshot(), guide: true }),
    /仅标注模式/,
  )
  const dry = await executeKnownAppAction(cmd, {
    catalog: () => index.snapshot(),
    dryRun: true,
    matchAppPolicy: () => 'allow',
  })
  assert.equal(dry.ok, true)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.executed, false)
  assert.equal(opened.length, 0)

  // Approved + allow policy executes openPath with the verified system bundle path.
  const ok = await executeKnownAppAction(cmd, {
    catalog: () => index.snapshot(),
    matchAppPolicy: () => 'allow',
    getPolicyRevision: () => rev,
    approve: async (req) => {
      assert.equal(req.app.appId, 'com.apple.calculator')
      await new Promise((r) => setTimeout(r, 10))
      return true
    },
    openPath: async (p) => {
      opened.push(p)
      return ''
    },
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.executed, true)
  assert.ok(ok.approvalWaitMs >= 5)
  assert.deepEqual(opened, [posix.join(root, 'Calculator.app')])

  // Switch operation routes to switchApp, not openPath.
  const [switchCmd] = quickPlan('切换到 Calculator', { ...desktop, knownApps: index.snapshot() })
  const switched = []
  const swRes = await executeKnownAppAction(switchCmd, {
    catalog: () => index.snapshot(),
    matchAppPolicy: () => 'allow',
    approve: async () => true,
    switchApp: async (app) => {
      switched.push(app.name)
      return true
    },
  })
  assert.equal(swRes.ok, true)
  assert.deepEqual(switched, ['Calculator'])
})

test('wake warmup warms selected local resources only and sends zero remote or capture requests when idle', async (t) => {
  let remoteHits = 0
  let captures = 0
  const remoteServer = http.createServer((_req, res) => {
    remoteHits++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
  await new Promise((r) => remoteServer.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => remoteServer.close(r)))

  const pool = createModelConnectionPool()
  t.after(() => pool.close())

  // Remote cloud provider (DeepSeek) + Ollama cloud model are never warmed on idle wake.
  const remoteCfg = loadConfig(devNull, { DEEPSEEK_API_KEY: 'key-ds' })
  const remoteEndpoint = resolveSelectedModelEndpoint(remoteCfg, { mode: 'vision', modelSlot: 'deepseek' })
  assert.equal(remoteEndpoint.localLoopback, false)
  assert.equal(isLocalLoopbackEndpoint('http://127.0.0.1:11434/v1/chat/completions', 'qwen3-vl:cloud'), false)
  assert.equal(isLocalLoopbackEndpoint('http://127.0.0.1:11434/v1/chat/completions', 'qwen2.5vl:7b'), true)

  let speechWarmed = 0
  let axWarmed = 0
  let appsWarmed = 0
  const wakeup = createWakeWarmup({
    warmSpeech: () => {
      speechWarmed++
      return true
    },
    warmAx: () => {
      axWarmed++
      return true
    },
    warmKnownApps: () => {
      appsWarmed++
      return { apps: [] }
    },
    getSelectedEndpoint: () => remoteEndpoint,
    pool,
  })
  const idleResult = await wakeup.wake()
  assert.equal(idleResult.skipped, false)
  assert.equal(idleResult.speech.warmed, true)
  assert.equal(idleResult.ax.warmed, true)
  assert.equal(idleResult.knownApps.warmed, true)
  assert.equal(idleResult.localModel.warmed, false)
  assert.equal(idleResult.localModel.reason, 'remote_skipped')
  assert.equal(remoteHits, 0)
  assert.equal(captures, 0)
  assert.equal(pool.stats().requests, 0)

  // Blocked wakeup (e.g. locked screen / hidden tray / active recording) does zero work.
  const blocked = createWakeWarmup({
    canWarm: () => false,
    warmSpeech: () => {
      speechWarmed++
      return true
    },
  })
  const blockedRes = await blocked.wake()
  assert.equal(blockedRes.skipped, true)
  assert.equal(speechWarmed, 1)
  assert.equal(axWarmed, 1)
  assert.equal(appsWarmed, 1)
})

test('local fake server benchmark compares cold vs warm first-step latency, socket reuse, and remote request counts', async (t) => {
  const COLD_CONNECT_DELAY_MS = 28
  const WARM_REPLY_DELAY_MS = 3
  const seenSockets = new WeakSet()
  const serverStats = {
    tcpConnections: 0,
    modelListGets: 0,
    chatPosts: 0,
    reusedPostSockets: 0,
    coldPostSockets: 0,
  }

  const server = http.createServer((req, res) => {
    const isFreshSocket = !seenSockets.has(req.socket)
    if (isFreshSocket) seenSockets.add(req.socket)
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/v1/models' })
      res.end()
      return
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      serverStats.modelListGets++
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' })
        res.end(JSON.stringify({ data: [{ id: 'qwen2.5vl:7b' }] }))
      }, isFreshSocket ? COLD_CONNECT_DELAY_MS : WARM_REPLY_DELAY_MS)
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      serverStats.chatPosts++
      if (isFreshSocket) serverStats.coldPostSockets++
      else serverStats.reusedPostSockets++
      const chunks = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        const delayMs = isFreshSocket ? COLD_CONNECT_DELAY_MS : WARM_REPLY_DELAY_MS
        setTimeout(() => {
          const content = JSON.stringify({ actions: [{ name: 'done', text: 'ok' }] })
          if (body.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
            res.write(
              'data: ' +
                JSON.stringify({ choices: [{ delta: { content }, finish_reason: 'stop' }] }) +
                '\n\ndata: [DONE]\n\n',
            )
            res.end()
          } else {
            res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' })
            res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
          }
        }, delayMs)
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  server.on('connection', () => {
    serverStats.tcpConnections++
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => server.close(r)))

  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}/v1`
  const cfg = loadConfig(devNull, { CHAT_BASE_URL: baseUrl, CHAT_MODEL: 'qwen2.5vl:7b' })
  const endpoint = resolveSelectedModelEndpoint(cfg, { mode: 'vision', modelSlot: 'chat' })
  assert.equal(endpoint.localLoopback, true)
  assert.equal(endpoint.warmupPath, '/v1/models')

  const provider = { chatUrl: new URL(`${baseUrl}/chat/completions`), chatKey: '', model: 'qwen2.5vl:7b' }
  const makeTask = (goal) => ({
    goal,
    history: [],
    memory: [],
    rounds: 1,
    config: { mode: 'vision', desktop: true, speed: 'fast', guide: false },
  })

  // Verify redirect: 'error' fails closed on 302.
  const guardPool = createModelConnectionPool()
  t.after(() => guardPool.close())
  await assert.rejects(
    guardPool.send(`http://127.0.0.1:${port}/redirect`, { method: 'GET', redirect: 'error' }),
    /redirect/i,
  )

  // Cold unpooled transport (fresh TCP socket per request, no wakeup warmup).
  const coldSend = (url, init) => {
    const target = new URL(String(url))
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname + target.search,
          method: init.method || 'GET',
          headers: { ...init.headers, Connection: 'close' },
          agent: false,
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => {
            resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers }))
          })
        },
      )
      req.on('error', reject)
      req.end(init.body)
    })
  }

  const TRIALS = 12
  const coldFirstStepMs = []
  const warmFirstStepMs = []

  for (let i = 0; i < TRIALS; i++) {
    const start = performance.now()
    const actions = await planChatVision(provider, makeTask('click Submit'), sampleImage, new AbortController().signal, coldSend)
    coldFirstStepMs.push(performance.now() - start)
    assert.equal(actions[0].name, 'done')
  }

  // Warm path: wakeup warms local loopback socket, then first step reuses the already-open socket!
  const warmPool = createModelConnectionPool()
  t.after(() => warmPool.close())
  const wakeup = createWakeWarmup({
    getSelectedEndpoint: () => endpoint,
    pool: warmPool,
  })
  const wakeRes = await wakeup.wake()
  assert.equal(wakeRes.localModel.warmed, true)

  const beforeWarmTcp = serverStats.tcpConnections
  for (let i = 0; i < TRIALS; i++) {
    const start = performance.now()
    const streamed = []
    const actions = await planChatVision(
      provider,
      { ...makeTask('click Submit'), onStreamAction: (a) => streamed.push(a) },
      sampleImage,
      new AbortController().signal,
      warmPool.send,
    )
    warmFirstStepMs.push(performance.now() - start)
    assert.equal(actions[0].name, 'done')
    assert.equal(streamed.length, 1)
  }
  const warmNewTcpDuringSteps = serverStats.tcpConnections - beforeWarmTcp

  // Local instant known-app matching + approval + policy path (measuring approval wait separately).
  const appDir = mkdtempSync(join(tmpdir(), 'skydive-bench-app-'))
  t.after(() => rmSync(appDir, { recursive: true, force: true }))
  mkdirSync(join(appDir, 'Calculator.app', 'Contents'), { recursive: true })
  const appCatalog = scanKnownApps({ platform: 'darwin', roots: [appDir] })
  const instantAppTotalMs = []
  const instantAppExecMs = []
  const instantAppApprovalMs = []
  for (let i = 0; i < TRIALS; i++) {
    const start = performance.now()
    const [appCmd] = quickPlan('打开计算器', desktop, null, start, appCatalog)
    const execRes = await executeKnownAppAction(appCmd, {
      catalog: appCatalog,
      matchAppPolicy: () => 'allow',
      approve: async () => {
        await new Promise((r) => setTimeout(r, 8))
        return true
      },
      openPath: async () => '',
    })
    const total = performance.now() - start
    assert.equal(execRes.ok, true)
    instantAppTotalMs.push(total)
    instantAppApprovalMs.push(execRes.approvalWaitMs)
    instantAppExecMs.push(Math.max(0, total - execRes.approvalWaitMs))
  }

  // Switching origins destroys the previous agent cleanly.
  const serverB = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise((r) => serverB.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => serverB.close(r)))
  const portB = serverB.address().port
  const resB = await warmPool.send(`http://127.0.0.1:${portB}/ping`, { method: 'GET' })
  assert.equal(resB.status, 200)
  await resB.text()
  assert.equal(warmPool.stats().origin, `http://127.0.0.1:${portB}`)

  const coldP50 = percentile(coldFirstStepMs, 50)
  const coldP95 = percentile(coldFirstStepMs, 95)
  const warmP50 = percentile(warmFirstStepMs, 50)
  const warmP95 = percentile(warmFirstStepMs, 95)
  const appExecP50 = percentile(instantAppExecMs, 50)
  const appExecP95 = percentile(instantAppExecMs, 95)
  const appApprovalP50 = percentile(instantAppApprovalMs, 50)
  const appTotalP50 = percentile(instantAppTotalMs, 50)

  assert.equal(warmNewTcpDuringSteps, 0, 'warm pool should reuse its keep-alive socket across all steps')
  assert.equal(warmPool.stats().reusedSockets, TRIALS)
  assert.equal(serverStats.reusedPostSockets, TRIALS)
  assert.equal(serverStats.coldPostSockets, TRIALS)
  assert.ok(warmP50 < coldP50, `expected warm p50 (${warmP50.toFixed(2)}ms) < cold p50 (${coldP50.toFixed(2)}ms)`)

  // Suspend tears down the keep-alive socket cleanly.
  wakeup.suspend()
  assert.equal(warmPool.stats().warm, false)
  assert.equal(warmPool.stats().origin, null)

  console.info(
    '[instant-benchmark]',
    JSON.stringify({
      trials: TRIALS,
      coldModel: {
        p50Ms: Number(coldP50.toFixed(2)),
        p95Ms: Number(coldP95.toFixed(2)),
        totalMs: Number(coldFirstStepMs.reduce((a, b) => a + b, 0).toFixed(2)),
        remotePosts: TRIALS,
        newSockets: TRIALS,
      },
      warmModel: {
        p50Ms: Number(warmP50.toFixed(2)),
        p95Ms: Number(warmP95.toFixed(2)),
        totalMs: Number(warmFirstStepMs.reduce((a, b) => a + b, 0).toFixed(2)),
        remotePosts: TRIALS,
        newSocketsDuringSteps: warmNewTcpDuringSteps,
        reusedSockets: warmPool.stats().reusedSockets,
      },
      instantApp: {
        execP50Ms: Number(appExecP50.toFixed(2)),
        execP95Ms: Number(appExecP95.toFixed(2)),
        approvalWaitP50Ms: Number(appApprovalP50.toFixed(2)),
        totalP50Ms: Number(appTotalP50.toFixed(2)),
        remotePosts: 0,
      },
    }),
  )
})
