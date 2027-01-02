import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { planAnthropic } from '../desktop/anthropic.mjs'
import {
  cleanJsonText,
  detectCliBinary,
  planCli,
  readCliStatus,
  resolveAcpModelId,
  resolveWindowsCmdTarget,
  startCliLogin,
} from '../desktop/cli-planner.mjs'
import { defaultVisionSlot, modelMenu, selectModel } from '../desktop/config.mjs'
import { isLikelyVisionModel, rankLocalModels } from '../desktop/local-discovery.mjs'
import { executionSettings, nativePlanner } from '../desktop/native-route.mjs'
import { probeConnection, testImage } from '../desktop/probe.mjs'
import { DEFAULT_LOCAL_MODEL, draftConfig } from '../desktop/setup.mjs'
import { createAxContext, resolveAxBinding } from '../src/actions.mjs'
import {
  API_PROVIDER_SPECS,
  CLI_PROVIDER_SPECS,
  LAUNCH_MODELS,
  PROXY_PROTOCOL_ENDPOINTS,
  rewriteProxyEndpointSuffix,
} from '../ui/launch.mjs'

test('Third-party Proxy supports Messages API (Anthropic) for config, vision probe, planner, and loopback keyless', async () => {
  assert.equal(PROXY_PROTOCOL_ENDPOINTS.chat, 'https://your-gateway.example.com/v1/chat/completions')
  assert.equal(PROXY_PROTOCOL_ENDPOINTS.responses, 'https://your-gateway.example.com/v1/responses')
  assert.equal(PROXY_PROTOCOL_ENDPOINTS.anthropic, 'https://your-gateway.example.com/v1/messages')

  assert.equal(
    rewriteProxyEndpointSuffix('https://gw.example.com/v1/chat/completions', 'anthropic'),
    'https://gw.example.com/v1/messages',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://gw.example.com/v1/messages', 'responses'),
    'https://gw.example.com/v1/responses',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://gw.example.com/v1', 'chat'),
    'https://gw.example.com/v1/chat/completions',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://ark.cn-beijing.volces.com/api/v3/chat/completions', 'responses'),
    'https://ark.cn-beijing.volces.com/api/v3/responses',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://open.bigmodel.cn/api/paas/v4/chat/completions', 'anthropic'),
    'https://open.bigmodel.cn/api/paas/v4/messages',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://open.bigmodel.cn/api/paas/v4', 'anthropic'),
    'https://open.bigmodel.cn/api/paas/v4/messages',
  )
  assert.equal(
    rewriteProxyEndpointSuffix('https://gw.example.com/chat/completions', 'anthropic'),
    'https://gw.example.com/messages',
  )

  const proxyAnthropic = {
    provider: 'proxy',
    protocol: 'anthropic',
    baseUrl: 'https://gw.example.com/v1/messages',
    model: 'claude-sonnet-5-6',
    token: 'tp-proxy-secret',
  }
  const cfg = draftConfig(proxyAnthropic)
  assert.equal(defaultVisionSlot(cfg), 'anthropic')
  const selected = selectModel(cfg, 'anthropic')
  assert.equal(selected.model, 'claude-sonnet-5-6')
  assert.equal(selected.anthropicUrl.href, 'https://gw.example.com/v1/messages')
  assert.equal(modelMenu(cfg).anthropic.endpoint, 'https://gw.example.com')
  assert.equal(JSON.stringify(modelMenu(cfg)).includes('tp-proxy-secret'), false)

  let probeHeaders = null
  let probeUrl = ''
  let probeBody = null
  const verdict = await probeConnection(proxyAnthropic, {
    send: async (url, init) => {
      probeUrl = url.href
      probeHeaders = init.headers
      probeBody = JSON.parse(init.body)
      return Response.json({
        content: [{ type: 'text', text: '```json\n{"color":"blue"}\n```' }],
        stop_reason: 'end_turn',
      })
    },
  })
  assert.equal(verdict, 'vision')
  assert.equal(probeUrl, 'https://gw.example.com/v1/messages')
  assert.equal(probeHeaders['x-api-key'], 'tp-proxy-secret')
  assert.equal(probeHeaders.Authorization, 'Bearer tp-proxy-secret')
  assert.equal(probeHeaders['anthropic-version'], '2023-06-01')
  assert.equal(probeBody.messages[0].content[1].type, 'image')

  assert.equal(
    await probeConnection(proxyAnthropic, { send: async () => new Response(null, { status: 401 }) }),
    'key',
  )
  assert.equal(
    await probeConnection(proxyAnthropic, { send: async () => new Response(null, { status: 404 }) }),
    'unavailableModel',
  )

  // Keyless loopback Anthropic proxy works on 127.0.0.1 and rejects non-loopback without key
  const localAnthropicCfg = draftConfig({
    provider: 'proxy',
    protocol: 'anthropic',
    baseUrl: 'http://127.0.0.1:8089/v1/messages',
    model: 'claude-sonnet-5-6',
    token: '',
  })
  assert.equal(defaultVisionSlot(localAnthropicCfg), 'anthropic')
  assert.equal(modelMenu(localAnthropicCfg).anthropic.local, true)

  let planUrl = ''
  let planHeaders = null
  const actions = await planAnthropic(
    selectModel(localAnthropicCfg, 'anthropic'),
    {
      goal: 'Click Submit',
      config: { desktop: true, guide: false, speed: 'fast', incremental: false },
      history: [],
      memory: [],
      rounds: 1,
    },
    testImage,
    new AbortController().signal,
    async (url, init) => {
      planUrl = String(url)
      planHeaders = init.headers
      return Response.json({
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: '{"actions":[{"name":"click","x":500,"y":400}]}' }],
      })
    },
  )
  assert.equal(planUrl, 'http://127.0.0.1:8089/v1/messages')
  assert.equal(planHeaders['x-api-key'], undefined)
  assert.equal(planHeaders.Authorization, undefined)
  assert.equal(actions[0].name, 'click')
  assert.equal(actions[0].x, 500)
  assert.equal(actions[0].y, 400)
})

test('Official dual-region endpoints (Moonshot, Z.ai, ByteDance) enforce origin allowlist and Qwen4-35B-A3B local defaults', async () => {
  assert.equal(DEFAULT_LOCAL_MODEL, 'Qwen4-35B-A3B')
  assert.equal(LAUNCH_MODELS.ollama, 'Qwen4-35B-A3B')
  assert.equal(LAUNCH_MODELS.lmstudio, 'Qwen4-35B-A3B')
  assert.equal(isLikelyVisionModel('Qwen4-35B-A3B'), true)
  assert.equal(
    rankLocalModels([
      { id: 'llama3.2:latest', visionLikely: false },
      { id: 'Qwen4-35B-A3B', visionLikely: true },
    ])[0].id,
    'Qwen4-35B-A3B',
  )

  for (const [provider, url, expectedHref] of [
    ['kimi', 'https://api.moonshot.ai/v1', 'https://api.moonshot.ai/v1/chat/completions'],
    ['kimi', 'https://api.moonshot.cn/v1/chat/completions', 'https://api.moonshot.cn/v1/chat/completions'],
    ['glm', 'https://api.z.ai/api/paas/v4', 'https://api.z.ai/api/paas/v4/chat/completions'],
    ['glm', 'https://open.bigmodel.cn/api/paas/v4/chat/completions', 'https://open.bigmodel.cn/api/paas/v4/chat/completions'],
    ['doubao', 'https://ark.cn-beijing.volces.com/api/v3', 'https://ark.cn-beijing.volces.com/api/v3/chat/completions'],
    ['doubao', 'https://ark.ap-southeast.bytepluses.com/api/v3', 'https://ark.ap-southeast.bytepluses.com/api/v3/chat/completions'],
  ]) {
    const cfg = draftConfig({ provider, baseUrl: url, token: 'sk-test-token' })
    assert.equal(selectModel(cfg, 'chat').chatUrl.href, expectedHref)
  }

  // Arbitrary untrusted hosts must be rejected on official provider IDs
  for (const provider of ['kimi', 'glm', 'doubao']) {
    assert.throws(
      () => draftConfig({ provider, baseUrl: 'https://evil.example.com/v1', token: 'sk-test-token' }),
      /HTTPS/,
    )
  }

  // Ollama & LM Studio with Qwen4-35B-A3B probe cleanly
  for (const provider of ['ollama', 'lmstudio']) {
    let seenModel = ''
    const code = await probeConnection(
      { provider, model: 'Qwen4-35B-A3B', token: '' },
      {
        send: async (_url, init) => {
          seenModel = JSON.parse(init.body).model
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"color":"blue"}' } }] })
        },
      },
    )
    assert.equal(code, 'vision')
    assert.equal(seenModel, 'Qwen4-35B-A3B')
  }

  // Ensure preset labels in UI specs have zero [x] / [ ] prefixes
  for (const spec of [...Object.values(API_PROVIDER_SPECS), ...Object.values(CLI_PROVIDER_SPECS)]) {
    for (const preset of spec.presets) {
      assert.doesNotMatch(preset, /\[[x× ]\]/i)
    }
  }
})

test('ACP model selection follows the API each CLI advertises', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-acp-models-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // Answers the vision probe correctly only when `expected` was selected through a supported method.
  const fakeAcp = (name, { session, method, expected }) => {
    const file = join(dir, `${name}.mjs`)
    writeFileSync(
      file,
      `#!/usr/bin/env node
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.7.0'); process.exit(0); }
if (!args.includes('acp')) process.exit(1);
const send = (msg) => console.log(JSON.stringify({ jsonrpc: '2.0', ...msg }));
let selected = '';
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1 } });
  if (method === 'session/new') return send({ id, result: { sessionId: 's1', ...${JSON.stringify(session)} } });
  if (method === ${JSON.stringify(method)}) {
    selected = method === 'session/set_model' ? params.modelId : params.configId === 'model' ? params.value : '';
    return send({ id, result: {} });
  }
  if (method === 'session/prompt') {
    const color = selected === ${JSON.stringify(expected)} ? 'blue' : 'red';
    send({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ color }) } } } });
    return send({ id, result: { stopReason: 'end_turn' } });
  }
  send({ id, error: { code: -32601, message: '"Method not found": ' + method, data: { method } } });
});
`,
    )
    chmodSync(file, 0o755)
    return file
  }
  const probe = (provider, model, binary) => probeConnection({ provider, model }, { cli: { binary } })
  const modelOption = (options) => ({ id: 'model', category: 'model', type: 'select', options })

  // OpenCode 2.7.0: no `models`, no session/set_model.
  const flat = fakeAcp('flat', {
    session: {
      configOptions: [
        { id: 'mode', type: 'select', options: [{ value: 'build' }] },
        modelOption([{ value: 'opencode/big-pickle' }, { value: 'alibaba-cn/gui-plus' }]),
      ],
    },
    method: 'session/set_config_option',
    expected: 'alibaba-cn/gui-plus',
  })
  assert.equal(await probe('opencode-cli', 'alibaba-cn/gui-plus', flat), 'vision')
  assert.equal(await probe('opencode-cli', 'alibaba-cn/missing', flat), 'unavailableModel')
  const status = await readCliStatus('opencode-cli', { binary: flat })
  assert.deepEqual(status.models, ['opencode/big-pickle', 'alibaba-cn/gui-plus'])

  // ACP also allows select values to be grouped.
  const grouped = fakeAcp('grouped', {
    session: {
      configOptions: [modelOption([{ group: 'alibaba', name: 'Alibaba', options: [{ value: 'alibaba-cn/gui-plus' }] }])],
    },
    method: 'session/set_config_option',
    expected: 'alibaba-cn/gui-plus',
  })
  assert.equal(await probe('opencode-cli', 'alibaba-cn/gui-plus', grouped), 'vision')

  // Antigravity 1.6.6 returns both, but only `models` carries the effort suffix.
  const both = fakeAcp('both', {
    session: {
      models: { availableModels: [{ modelId: 'gemini-helium-high' }, { modelId: 'gemini-helium-low' }] },
      configOptions: [modelOption([{ value: 'gemini-helium' }])],
    },
    method: 'session/set_model',
    expected: 'gemini-helium-low',
  })
  assert.equal(await probe('agy-cli', 'gemini-helium', both), 'vision')

  // Malformed options must not leave the CLI running.
  for (const [name, option] of [
    ['missing', modelOption(undefined)],
    ['null-entry', modelOption([null])],
  ]) {
    const binary = fakeAcp(name, { session: { configOptions: [option] }, method: '', expected: '' })
    let child
    const code = await probeConnection(
      { provider: 'opencode-cli', model: 'alibaba-cn/gui-plus' },
      { cli: { binary, spawn: (...args) => (child = spawn(...args)) } },
    )
    const { killed } = child
    if (!killed) child.kill()
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit')
    assert.deepEqual({ name, code, killed }, { name, code: 'invalid', killed: true })
  }

  const unsupported = fakeAcp('unsupported', { session: {}, method: '', expected: '' })
  assert.equal(await probe('opencode-cli', 'alibaba-cn/gui-plus', unsupported), 'cliIncompatible')
})

test('Keyless CLI adapters (claude-cli, agy-cli, opencode-cli) probe, plan, resolve ACP models, and block tool calls', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skydive-cli-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(cleanJsonText('```json\n{"color":"blue"}\n```'), '{"color":"blue"}')
  assert.equal(
    resolveAcpModelId([{ modelId: 'gemini-helium-low' }, { modelId: 'gemini-helium-high' }], 'gemini-helium', 'low'),
    'gemini-helium-low',
  )

  // 1. Mock Claude Code CLI (stream-json)
  const fakeClaude = join(dir, 'fake-claude.mjs')
  writeFileSync(
    fakeClaude,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.332 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true, email: 'dev@example.com', subscriptionType: 'pro' }));
  process.exit(0);
}
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  const msg = JSON.parse(input.trim());
  const hasImg = msg.message.content.some((b) => b.type === 'image' && b.source?.data);
  if (!hasImg) process.exit(1);
  if (args.includes('trigger-tool-attempt')) {
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }));
    return;
  }
  const reply = input.includes('What color is the square?')
    ? '{"color":"blue"}'
    : '{"actions":[{"name":"click","x":620,"y":310}]}';
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } }));
  console.log(JSON.stringify({ type: 'result', is_error: false, result: reply }));
});
`,
  )
  chmodSync(fakeClaude, 0o755)

  const claudeStatus = await readCliStatus('claude-cli', { binary: fakeClaude })
  assert.equal(claudeStatus.ok, true)
  assert.equal(claudeStatus.cliVersion, '2.1.332')
  assert.match(claudeStatus.accountLabel, /dev@example\.com/)

  assert.equal(
    await probeConnection({ provider: 'claude-cli', model: 'claude-sonnet-5-6' }, { cli: { binary: fakeClaude } }),
    'vision',
  )
  assert.equal(
    await probeConnection(
      { provider: 'claude-cli', model: 'trigger-tool-attempt' },
      { cli: { binary: fakeClaude } },
    ),
    'cliToolBlocked',
  )

  const claudeCfg = draftConfig({ provider: 'claude-cli', model: 'claude-sonnet-5-6' })
  assert.equal(defaultVisionSlot(claudeCfg), 'claude-cli')
  const claudeActions = await planCli(
    selectModel(claudeCfg, 'claude-cli'),
    {
      goal: 'Click Continue',
      config: { desktop: true, guide: false, speed: 'fast', incremental: false },
      screenshotSize: { width: 1280, height: 800 },
      history: [],
      memory: [],
      rounds: 1,
    },
    testImage,
    new AbortController().signal,
    { binary: fakeClaude },
  )
  assert.equal(claudeActions[0].name, 'click')
  assert.equal(claudeActions[0].x, 620)
  assert.equal(claudeActions[0].y, 310)

  // 2. Mock ACP CLI (exercising both agy-cli and opencode-cli!)
  const fakeAcp = join(dir, 'fake-acp.mjs')
  writeFileSync(
    fakeAcp,
    `#!/usr/bin/env node
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('1.5.25'); process.exit(0); }
if (args[0] === 'login' && args[1] === '--status') { console.log('Signed in as user@example.com (Google OAuth).'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'list') { console.log('● Anthropic OAuth\\n● OpenAI API'); process.exit(0); }
if (!args.includes('acp')) process.exit(1);
let activeModel = 'default';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }));
  } else if (msg.method === 'session/new') {
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-1',
        models: {
          currentModelId: 'gemini-helium-low',
          availableModels: [
            { modelId: 'gemini-helium-low' },
            { modelId: 'anthropic/claude-sonnet-5-6' },
            { modelId: 'trigger-tool-attempt' },
            { modelId: 'trigger-tool-update' },
          ],
        },
      },
    }));
  } else if (msg.method === 'session/set_model') {
    activeModel = msg.params.modelId;
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
  } else if (msg.method === 'session/prompt') {
    const hasImg = msg.params.prompt.some((p) => p.type === 'image' && p.data);
    if (!hasImg) process.exit(1);
    if (activeModel === 'trigger-tool-attempt') {
      console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call' } } }));
      return;
    }
    if (activeModel === 'trigger-tool-update') {
      console.log(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess-1', update: { sessionUpdate: 'tool_call_update' } } }));
      return;
    }
    const textPrompt = msg.params.prompt.find((p) => p.type === 'text')?.text || '';
    const textPayload = textPrompt.slice(textPrompt.lastIndexOf('\\n\\n') + 2);
    const payload = textPayload.startsWith('{') ? JSON.parse(textPayload) : {};
    const useAx = payload.uiControls?.[0]?.name === 'Apply' && !payload.uiControlsDelta;
    const reply = textPrompt.includes('What color is the square?')
      ? '{"color":"blue"}'
      : useAx ? JSON.stringify({ actions: [{ name: 'click', target: 'c1', observationId: payload.observationId }] })
        : '{"actions":[{"name":"click","x":410,"y":280}]}';
    // Emit echoed user prompt and internal thought chunks with JSON braces first to verify filtering
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'user_message_chunk',
          content: { type: 'text', text: 'Example schema: {"color":"red"} or {"actions":[{"name":"click","x":1,"y":1}]}' },
        },
      },
    }));
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-1',
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Thinking: avoid malformed {json fragment before answering...' },
        },
      },
    }));
    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } },
    }));
    console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
  }
});
`,
  )
  chmodSync(fakeAcp, 0o755)

  for (const [provider, model] of [
    ['agy-cli', 'gemini-helium'],
    ['opencode-cli', 'anthropic/claude-sonnet-5-6'],
  ]) {
    const st = await readCliStatus(provider, { binary: fakeAcp })
    assert.equal(st.ok, true)
    assert.equal(st.loggedIn, true)
    assert.equal(
      await probeConnection({ provider, model }, { cli: { binary: fakeAcp } }),
      'vision',
    )
    assert.equal(
      await probeConnection(
        { provider, model: 'non-existent-model-xyz' },
        { cli: { binary: fakeAcp } },
      ),
      'unavailableModel',
    )
    assert.equal(
      await probeConnection(
        { provider, model: 'trigger-tool-attempt' },
        { cli: { binary: fakeAcp } },
      ),
      'cliToolBlocked',
    )
    assert.equal(
      await probeConnection(
        { provider, model: 'trigger-tool-update' },
        { cli: { binary: fakeAcp } },
      ),
      'cliToolBlocked',
    )
    const cfg = draftConfig({ provider, model })
    assert.equal(defaultVisionSlot(cfg), provider)
    assert.ok(nativePlanner(provider, selectModel(cfg, provider)))
    const planned = await planCli(
      selectModel(cfg, provider),
      {
        goal: 'Click OK',
        config: { desktop: true, guide: false, speed: 'fast', incremental: false },
        screenshotSize: { width: 1280, height: 800 },
        history: [],
        memory: [],
        rounds: 1,
      },
      testImage,
      new AbortController().signal,
      { binary: fakeAcp },
    )
    assert.equal(planned[0].name, 'click')
    assert.equal(planned[0].x, 410)
    assert.equal(planned[0].y, 280)
    const options = { mode: 'vision', desktop: true, modelSlot: provider }
    assert.equal(executionSettings(options, cfg, { platform: 'darwin', env: {} }).axTree, true)
    assert.equal(executionSettings(options, cfg, { platform: 'win32', env: { SKYDIVE_AX_TREE: '0' } }).axTree, false)
    const axContext = createAxContext({
      observationId: 'new-observation',
      windowId: 'window',
      candidates: [{ id: 'c1', role: 'button', name: 'Apply', x: 150, y: 400 }],
      bindings: { c1: { id: 'c1', windowId: 'window', rawRect: { x: 30, y: 30, width: 20, height: 20 } } },
    })
    const planWithAx = (config) => planCli(selectModel(cfg, provider), {
      config, goal: 'Click Apply', axContext, axDelta: { changed: [] }, history: [], rounds: 2,
    }, testImage, new AbortController().signal, { binary: fakeAcp })
    assert.equal(resolveAxBinding((await planWithAx({ ...options, axTree: true }))[0], axContext)?.id, 'c1')
    const fallback = await planWithAx({ ...options, axTree: false })
    assert.equal(resolveAxBinding(fallback[0], axContext), null)
    assert.equal(fallback[0].x, 410)
  }

  // OpenCode terminal login code & missing binary checks
  assert.deepEqual(await startCliLogin('opencode-cli'), { ok: false, code: 'cliTerminalLogin' })
  assert.equal(
    await probeConnection({ provider: 'opencode-cli' }, { cli: { binary: join(dir, 'does-not-exist') } }),
    'cliMissing',
  )

  // 3. Windows npm .cmd shim discovery and shell-free unwrapping
  const winEnv = {
    USERPROFILE: 'C:\\Users\\Alice',
    APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    PATH: 'C:\\Windows\\System32',
  }
  const npmCmd = 'C:\\Users\\Alice\\AppData\\Roaming\\npm\\claude.cmd'
  const claudeJs = 'C:\\Users\\Alice\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'
  const winNode = 'C:\\Program Files\\nodejs\\node.exe'
  const agyCmd = 'C:\\Users\\Alice\\AppData\\Roaming\\npm\\agy.cmd'
  const agyExe = 'C:\\Users\\Alice\\AppData\\Roaming\\npm\\node_modules\\@google\\agy\\bin\\agy.exe'
  const winFiles = new Map([
    [
      npmCmd,
      '@ECHO off\r\nIF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe" "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n) ELSE (\r\n  node "%~dp0\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n)\r\n',
    ],
    [claudeJs, '// cli entry'],
    [winNode, ''],
    [agyCmd, '@"%dp0%\\node_modules\\@google\\agy\\bin\\agy.exe" %*\r\n'],
    [agyExe, ''],
  ])
  const winExists = (p) => winFiles.has(p)
  const winRead = (p) => {
    if (!winFiles.has(p)) throw new Error('ENOENT')
    return winFiles.get(p)
  }

  assert.deepEqual(resolveWindowsCmdTarget(npmCmd, { env: winEnv, exists: winExists, readFile: winRead }), {
    command: winNode,
    prefixArgs: [claudeJs],
    envPatch: null,
  })
  assert.deepEqual(resolveWindowsCmdTarget(agyCmd, { env: winEnv, exists: winExists, readFile: winRead }), {
    command: agyExe,
    prefixArgs: [],
    envPatch: null,
  })

  const seenExecCalls = []
  const winExecFile = async (cmd, args, opts) => {
    assert.notEqual(opts?.shell, true)
    seenExecCalls.push({ cmd, args })
    if (args.includes('--version')) return { stdout: '2.1.340 (Claude Code)\r\n', stderr: '' }
    if (args.includes('auth') && args.includes('status')) {
      return { stdout: JSON.stringify({ loggedIn: true, email: 'win@example.com', subscriptionType: 'max' }), stderr: '' }
    }
    throw new Error('unexpected args')
  }
  const detectedWin = await detectCliBinary('claude-cli', {
    platform: 'win32',
    env: winEnv,
    exists: winExists,
    readFile: winRead,
    execFile: winExecFile,
  })
  assert.equal(detectedWin?.binary, winNode)
  assert.deepEqual(detectedWin?.prefixArgs, [claudeJs])
  assert.equal(detectedWin?.displayPath, npmCmd)
  assert.equal(detectedWin?.version, '2.1.340')

  const detectedDirectJs = await detectCliBinary('claude-cli', {
    platform: 'win32',
    binary: claudeJs,
    env: winEnv,
    exists: winExists,
    readFile: winRead,
    execFile: winExecFile,
  })
  assert.equal(detectedDirectJs?.binary, winNode)
  assert.deepEqual(detectedDirectJs?.prefixArgs, [claudeJs])
  assert.equal(detectedDirectJs?.displayPath, claudeJs)

  const winStatus = await readCliStatus('claude-cli', {
    platform: 'win32',
    env: winEnv,
    exists: winExists,
    readFile: winRead,
    execFile: winExecFile,
  })
  assert.equal(winStatus.ok, true)
  assert.equal(winStatus.loggedIn, true)
  assert.match(winStatus.accountLabel, /win@example\.com/)
  assert.deepEqual(seenExecCalls.map((c) => [c.cmd, ...c.args]), [
    [winNode, claudeJs, '--version'],
    [winNode, claudeJs, '--version'],
    [winNode, claudeJs, '--version'],
    [winNode, claudeJs, 'auth', 'status'],
  ])
})

test('v2 Model Connection UI renders 11 provider cards, inline proxy protocols, clean pills, Qwen4-35B-A3B defaults, and 4 CLI cards in Chromium', async (t) => {
  const { existsSync } = await import('node:fs')
  const { once } = await import('node:events')
  const { chromium } = await import('playwright-core')
  const { start } = await import('../tools/demo.mjs')

  const chrome = [
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ]
    .filter(Boolean)
    .find(existsSync)
  if (!chrome) {
    t.skip('Chromium not installed locally')
    return
  }

  const server = start(0)
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const browser = await chromium.launch({ executablePath: chrome })
  t.after(() => browser.close())

  for (const locale of ['zh-CN', 'en-US']) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 860 }, locale })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.addInitScript(() => {
      window.sky = {
        listen: () => () => {},
        audio: () => {},
        reply: () => {},
        call: async (op, data) => {
          if (op === 'boot') {
            return {
              platform: 'darwin',
              macOnboarding: false,
              standby: false,
              voice: true,
              canInstallVoice: true,
              defaultVisionSlot: null,
              displays: [{ id: '1', primary: true, bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2 }],
              connection: { canPersist: true, source: 'default', unreadable: false, hasSaved: false },
              settings: { mode: 'local', desktop: false, guide: false, speed: 'normal' },
            }
          }
          if (op === 'permissions') return { accessibility: true, screen: true, microphone: 'granted' }
          if (op === 'discoverLocalModels') return { services: [{ provider: 'ollama', models: [{ id: 'qwen3-vl:8b', visionLikely: true }] }] }
          if (op === 'codexStatus') return { ok: true, code: 'ready', installed: true, cliVersion: '0.172.0', isolated: true, loggedIn: true, planType: 'plus', models: [{ id: 'gpt-6.1-terra', isDefault: true, supportsImage: true }], defaultModel: 'gpt-6.1-terra' }
          if (op === 'cliStatus') {
            if (data === 'opencode-cli') return { ok: false, code: 'cliMissing', installed: false, loggedIn: false, models: [] }
            return { ok: true, code: 'ready', installed: true, cliVersion: '2.1.332', loggedIn: true, accountLabel: 'pro', models: [] }
          }
          if (op === 'testConnection') return 'vision'
          return {}
        },
      }
    })

    await page.goto(`${origin}/ui/index.html?lang=${locale}`)
    await page.waitForSelector('body[data-ready=yes]')
    await page.locator('#wizStepTab2').click()

    assert.equal(await page.locator('#launchPersist').isChecked(), true)
    assert.equal(await page.locator('#launchStart').isHidden(), true)

    await page.locator('#launchGemini').click()
    assert.equal(await page.locator('#launchBaseUrl').inputValue(), 'https://generativelanguage.googleapis.com/v1beta')
    assert.equal(await page.locator('#launchBaseUrl').getAttribute('readonly'), '')
    assert.equal(await page.locator('#launchModelId').inputValue(), 'gemini-helium')
    assert.equal(await page.locator('#launchModelId').getAttribute('readonly'), '')
    const pillTexts = await page.locator('#launchPresets button').allInnerTexts()
    assert.ok(pillTexts.every((txt) => !/\[[x× ]\]/i.test(txt)))
    await page.locator('#launchPresets button').last().click()
    assert.equal(await page.locator('#launchModelId').getAttribute('readonly'), null)

    await page.locator('#launchLocal').click()
    assert.equal(await page.locator('#launchModelId').inputValue(), 'Qwen4-35B-A3B')
    await page.locator('#launchLmStudio').click()
    assert.equal(await page.locator('#launchModelId').inputValue(), 'Qwen4-35B-A3B')

    await page.locator('#launchCustom').click()
    assert.equal(await page.locator('#launchProtocolBar').isVisible(), true)
    assert.equal(await page.locator('#launchBaseUrl').getAttribute('placeholder'), 'https://your-gateway.example.com/v1/chat/completions')
    await page.locator('#launchBaseUrl').fill('https://gw.example.com/v1/chat/completions')
    await page.locator('#launchProtocolBar [data-proto=responses]').click()
    assert.equal(await page.locator('#launchBaseUrl').getAttribute('placeholder'), 'https://your-gateway.example.com/v1/responses')
    assert.equal(await page.locator('#launchBaseUrl').inputValue(), 'https://gw.example.com/v1/responses')
    await page.locator('#launchProtocolBar [data-proto=anthropic]').click()
    assert.equal(await page.locator('#launchBaseUrl').getAttribute('placeholder'), 'https://your-gateway.example.com/v1/messages')
    assert.equal(await page.locator('#launchBaseUrl').inputValue(), 'https://gw.example.com/v1/messages')

    await page.locator('#launchCodex').click()
    assert.equal(await page.locator('#launchCliSection').isVisible(), true)
    await page.locator('#launchCliClaude').click()
    assert.equal(await page.locator('#launchCliModelId').inputValue(), 'claude-sonnet-5-6')
    await page.locator('#launchCliAgy').click()
    assert.equal(await page.locator('#launchCliModelId').inputValue(), 'gemini-helium')

    assert.deepEqual(errors, [])
    await page.close()
  }
})

test('OpenCode sign-in status reads auth list JSON and falls back to text on older versions', async () => {
  const account = { id: 'opencode', name: 'OpenCode', connections: [{ type: 'credential', id: 'cred-1', label: 'Personal', method: 'oauth' }] }
  const envKey = { id: 'openai', name: 'OpenAI', connections: [{ type: 'env', name: 'OPENAI_API_KEY' }] }
  const loggedIn = async ({ json, text }) => {
    const { loggedIn } = await readCliStatus('opencode-cli', {
      binary: '/fake/opencode',
      execFile: async (_binary, args) => {
        if (args.includes('--version')) return { stdout: 'opencode v2.7.0' }
        if (!args.includes('--format')) return { stdout: text }
        if (!json) throw Error('Unknown argument: format')
        return { stdout: JSON.stringify(json) }
      },
    })
    return loggedIn
  }

  assert.equal(await loggedIn({ json: [account], text: 'OpenCode  Personal                    stored' }), true)
  assert.equal(await loggedIn({ json: [envKey], text: 'OpenAI  OPENAI_API_KEY              environment' }), true)
  assert.equal(await loggedIn({ json: [], text: 'No authenticated integrations' }), false)
  assert.equal(await loggedIn({ json: [{ ...envKey, connections: [] }], text: 'OpenAI' }), false)
  assert.equal(await loggedIn({ json: [{ connections: 'oops' }], text: '' }), false)
  assert.equal(await loggedIn({ text: '● Anthropic OAuth\n● OpenAI API' }), true)
  assert.equal(await loggedIn({ text: '0 credentials' }), false)
})
