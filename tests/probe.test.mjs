import assert from 'node:assert/strict'
import test from 'node:test'
import { probeConnection, testImage } from '../desktop/probe.mjs'
import { plannerInstructions } from '../desktop/vision.mjs'

const draft = {
  provider: 'proxy',
  token: 'mock-new-secret',
  baseUrl: 'https://service.invalid/custom/v1',
  model: 'example-vision',
  alternate: 'another-model',
  instructions: 'private text',
  screenshot: 'private picture',
  persist: true,
}
const response = {
  status: 'completed',
  output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
}
const chat = { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }

const bluePlan = '{"actions":[{"name":"done","text":"blue"}]}'

test('a keyless loopback probe sends the built-in image without authorization', async () => {
  const input = { ...draft, baseUrl: 'http://127.0.0.2:8080/v1', protocol: 'chat', token: '' }
  const send = async (url, init) => {
    assert.equal(url.href, input.baseUrl + '/chat/completions')
    assert.equal(new Headers(init.headers).has('Authorization'), false)
    assert.equal(init.redirect, 'error')
    assert.match(JSON.parse(init.body).messages[1].content[1].image_url.url, /^data:image\/png;base64,/)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: bluePlan } }] })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
})

test('a custom Chat Completions connection checks vision and actions in the same request', async () => {
  const input = { ...draft, protocol: 'chat', model: 'deepseek-v4.1-flash-1017' }
  const send = async (url, init) => {
    assert.equal(url.href, 'https://service.invalid/custom/v1/chat/completions')
    assert.equal(init.headers.Authorization, 'Bearer ' + draft.token)
    assert.equal(init.redirect, 'error')
    assert.doesNotMatch(init.body, /private|mock-new-secret|another-model/)
    const body = JSON.parse(init.body)
    assert.equal(body.model, input.model)
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.equal(body.reasoning_effort, 'none')
    assert.match(body.messages[1].content[1].image_url.url, /^data:image\/png;base64,/)
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: bluePlan } }],
    })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  assert.equal(await probeConnection(input, { send: async () => Response.json(chat) }), 'actionFormat')

  // Fallback once without thinking/reasoning_effort if a custom DeepSeek gateway rejects them with 400/422.
  const bodies = []
  const fallbackSend = async (_url, init) => {
    bodies.push(JSON.parse(init.body))
    if (bodies.length === 1) return Response.json({ error: { message: 'unknown parameter' } }, { status: 400 })
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: bluePlan } }] })
  }
  assert.equal(await probeConnection(input, { send: fallbackSend }), 'vision')
  assert.equal(bodies.length, 2)
  assert.equal(bodies[1].thinking, undefined)
  assert.equal(bodies[1].reasoning_effort, undefined)

  // Non-DeepSeek custom chat models do not send DeepSeek-specific thinking parameters.
  let qwenBody
  assert.equal(
    await probeConnection(
      { ...draft, protocol: 'chat', model: 'qwen2.5vl' },
      {
        send: async (_url, init) => {
          qwenBody = JSON.parse(init.body)
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: bluePlan } }] })
        },
      },
    ),
    'vision',
  )
  assert.deepEqual(qwenBody.messages[0], { role: 'system', content: plannerInstructions({ config: {} }) })
  assert.match(qwenBody.messages[0].content, /"actions":\[\{"name":"done","text":"short answer"\}\]/)
  assert.equal(qwenBody.messages[1].content[1].image_url.url, testImage)
  assert.match(JSON.parse(qwenBody.messages[1].content[0].text).currentRequest, /color.*square/)
  assert.equal(qwenBody.thinking, undefined)
  assert.equal(qwenBody.reasoning_effort, undefined)
})

test('#572 custom chat probe rejects bare actions and malformed plans without executing them', async () => {
  const input = { ...draft, protocol: 'chat', model: 'gui-plus' }
  for (const [content, expected] of [
    ['{"name":"answer","text":"图里有一只狗。"}', 'actionFormat'],
    ['{"name":"click","x":428,"y":530}', 'actionFormat'],
    ['{"name":"done","text":"blue"}', 'actionFormat'],
    ['{"color":"blue"}', 'actionFormat'],
    ['{"actions":[{"name":"click","x":428,"y":530},{"name":"done","text":"blue"}]}', 'actionFormat'],
    ['{"actions":[{"name":"answer","text":"blue"}]}', 'actionFormat'],
    ['{"actions":[],"actions":[{"name":"done","text":"blue"}]}', 'actionFormat'],
    [bluePlan.slice(0, -1) + ',"extra":true}', 'actionFormat'],
    [bluePlan.replace('blue', 'red'), 'invalid'],
    ['```json\n' + bluePlan + '\n```', 'vision'],
  ]) {
    let calls = 0
    const send = async () => {
      calls++
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] })
    }
    assert.equal(await probeConnection(input, { send }), expected, content)
    assert.equal(calls, 1)
  }
})

test('a text-only proxy probe uses only the selected model, fixed text and draft credentials', async () => {
  const requests = []
  const send = async (target, init) => {
    requests.push([target.href, init])
    return Response.json(chat)
  }
  const input = { ...draft, provider: 'proxy', model: 'deepseek-v4.1-flash' }
  const before = structuredClone(input)
  assert.equal(await probeConnection(input, { send }), 'text')
  assert.deepEqual(input, before)
  assert.equal(requests.length, 1)
  const [[endpoint, init]] = requests
  assert.equal(endpoint, 'https://service.invalid/custom/v1/chat/completions')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers.Authorization, 'Bearer ' + draft.token)
  assert.doesNotMatch(init.body, /private|secret|another-model|audio|image|screenshot/)
  const body = JSON.parse(init.body)
  assert.equal(body.model, 'deepseek-v4.1-flash')
  assert.equal(body.messages?.[0].content, 'Reply with OK.')
})

test('a custom Responses connection tests image and JSON support with a built-in fixture', async () => {
  const input = { ...draft, protocol: 'responses' }
  const before = structuredClone(input)
  const send = async (url, init) => {
    assert.equal(url.href, 'https://service.invalid/custom/v1/responses')
    assert.equal(init.headers.Authorization, 'Bearer ' + draft.token)
    assert.equal(init.redirect, 'error')
    assert.doesNotMatch(init.body, /private|secret|another-model/)
    const body = JSON.parse(init.body)
    assert.equal(body.model, input.model)
    assert.equal(body.store, false)
    assert.equal(body.text.format.type, 'json_object')
    assert.equal(body.input[0].content[0].type, 'input_text')
    const image = body.input[0].content[1]
    assert.equal(image.type, 'input_image')
    assert.match(image.image_url, /^data:image\/png;base64,iVBOR/)
    return Response.json({
      ...response,
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"color":"blue"}' }] }],
    })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  assert.deepEqual(input, before)
  assert.equal(
    await probeConnection(input, {
      send: async () =>
        Response.json({
          ...response,
          output: [{ type: 'message', content: [{ type: 'output_text', text: '```json\n{"color":"blue"}\n```' }] }],
        }),
    }),
    'vision',
  )
  assert.equal(await probeConnection(input, { send: async () => Response.json(response) }), 'invalid')
  for (const [status, error] of [
    [401, 'key'],
    [403, 'permission'],
    [404, 'unavailableModel'],
    [400, 'visionRequest'],
    [422, 'visionRequest'],
    [429, 'quota'],
  ]) {
    assert.equal(await probeConnection(input, { send: async () => new Response(draft.token, { status }) }), error)
  }
})

test('OpenAI tests image and JSON support with a built-in fixture on the official endpoint', async () => {
  const input = { ...draft, provider: 'openai', model: 'gpt-6.1-terra' }
  const send = async (url, init) => {
    assert.equal(url.href, 'https://api.openai.com/v1/responses')
    assert.equal(init.headers.Authorization, 'Bearer ' + draft.token)
    assert.equal(init.redirect, 'error')
    assert.doesNotMatch(init.body, /private|secret|another-model/)
    const body = JSON.parse(init.body)
    assert.equal(body.model, input.model)
    assert.deepEqual(body.reasoning, { effort: 'low' })
    assert.equal(body.store, false)
    assert.equal(body.text.format.type, 'json_object')
    assert.equal(body.input[0].content[0].type, 'input_text')
    const image = body.input[0].content[1]
    assert.equal(image.type, 'input_image')
    assert.match(image.image_url, /^data:image\/png;base64,iVBOR/)
    return Response.json({
      ...response,
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"color":"blue"}' }] }],
    })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  assert.equal(await probeConnection(input, { send: async () => Response.json(response) }), 'invalid')
  for (const [status, error] of [
    [401, 'key'],
    [403, 'permission'],
    [404, 'unavailableModel'],
    [400, 'visionRequest'],
    [429, 'quota'],
  ]) {
    const send = async () => new Response(draft.token, { status })
    assert.equal(await probeConnection(input, { send }), error)
  }
})

test('invalid drafts never fall back to the active service or send a request', async () => {
  let calls = 0
  for (const fields of [
    { baseUrl: 'http://service.invalid' },
    { baseUrl: 'http://ai/v1' },
    { provider: 'ollama', baseUrl: 'http://vllm:11434/v1' },
    { provider: 'lmstudio', baseUrl: 'http://model.lan:1234/v1' },
    { baseUrl: 'https://user:secret@service.invalid' },
    { token: '' },
    { token: 'line\nbreak' },
    { model: 'bad id' },
  ]) {
    await assert.rejects(probeConnection({ ...draft, ...fields }, { send: () => calls++ }), /valid|HTTPS/)
  }
  assert.equal(calls, 0)
})

test('test replies cannot echo credentials, redirects, server messages or unbounded data', async () => {
  for (const [status, result] of [
    [403, 'permission'],
    [401, 'key'],
    [402, 'quota'],
    [429, 'quota'],
    [404, 'unavailableModel'],
    [400, 'visionRequest'],
    [307, 'model'],
    [503, 'service'],
    [200, 'invalid'],
  ]) {
    const send = async () => new Response(draft.token, { status })
    assert.equal(await probeConnection(draft, { send }), result)
  }
  for (const [status, result] of [
    [403, 'access'],
    [401, 'access'],
    [404, 'model'],
  ]) {
    const send = async () => new Response(draft.token, { status })
    assert.equal(await probeConnection({ ...draft, model: 'deepseek-v4.1-flash' }, { send }), result)
  }
  for (const value of [{}, { ...response, status: 'failed' }, { ...response, large: '.'.repeat(65537) }])
    assert.equal(await probeConnection(draft, { send: async () => Response.json(value) }), 'invalid')
  const send = async () => {
    throw Error(draft.token)
  }
  assert.equal(await probeConnection(draft, { send }), 'network')
})

test('a slow HTTP request is aborted', async () => {
  const send = (_, { signal }) =>
    new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(Error('timeout')), { once: true }),
    )
  assert.equal(await probeConnection(draft, { send, timeout: 10 }), 'timeout')
})

test('DeepSeek probes the fixed visual model with a built-in image and never sends user data', async () => {
  const input = { ...draft, provider: 'deepseek', model: 'ignored' }
  let calls = 0
  const send = async (url, options) => {
    calls++
    assert.equal(url.href, 'https://api.deepseek.com/chat/completions')
    assert.equal(options.headers.Authorization, 'Bearer ' + draft.token)
    assert.equal(options.redirect, 'error')
    assert.doesNotMatch(options.body, /private|secret|another-model/)
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'deepseek-flash')
    assert.deepEqual(body.thinking, { type: 'disabled' })
    assert.deepEqual(body.response_format, { type: 'json_object' })
    assert.equal(body.messages[0].content[0].type, 'text')
    const picture = body.messages[0].content[1]
    assert.equal(picture.type, 'image_url')
    assert.match(picture.image_url.url, /^data:image\/png;base64,iVBOR/)
    assert.equal(picture.image_url.detail, 'original')
    return Response.json({
      choices: [{ message: { content: '{"color":"blue"}' }, finish_reason: 'stop' }],
    })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  assert.equal(await probeConnection(input, { send: async () => Response.json(chat) }), 'invalid')
  assert.equal(await probeConnection(input, { send: async () => new Response(null, { status: 401 }) }), 'key')
  await assert.rejects(probeConnection({ ...draft, provider: 'unknown-provider' }, { send }), /provider/)
  assert.equal(calls, 1)
})

test('Gemini probes the official generateContent endpoint with x-goog-api-key and built-in blue square', async () => {
  const input = { ...draft, provider: 'gemini', token: 'AIzaMockSecretKey1234', model: 'gemini-helium' }
  const send = async (url, init) => {
    assert.equal(
      url.href,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-helium:generateContent',
    )
    assert.doesNotMatch(url.href, /AIzaMockSecretKey1234/)
    assert.equal(init.headers['x-goog-api-key'], input.token)
    assert.equal(init.headers.Authorization, undefined)
    assert.equal(init.redirect, 'error')
    assert.doesNotMatch(init.body, /private|secret|AIzaMockSecretKey1234|another-model/)
    const body = JSON.parse(init.body)
    assert.equal(body.generationConfig.responseMimeType, 'application/json')
    assert.equal(body.generationConfig.maxOutputTokens, 2048)
    assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' })
    assert.equal(body.contents[0].parts[1].inlineData.mimeType, 'image/png')
    assert.match(body.contents[0].parts[1].inlineData.data, /^iVBOR/)
    return Response.json({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"color":"blue"}' }] } }],
    })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  for (const finishReason of [undefined, '', 'FINISH_REASON_UNSPECIFIED', 'SAFETY', 'MAX_TOKENS']) {
    const unfinished = async () => Response.json({
      candidates: [{ finishReason, content: { parts: [{ text: '{"color":"blue"}' }] } }],
    })
    assert.equal(await probeConnection(input, { send: unfinished }), 'invalid')
  }
  let sent = false
  await assert.rejects(
    probeConnection({ ...input, model: 'models/' + input.token }, { send: () => { sent = true } }),
    /model ID/,
  )
  assert.equal(sent, false)
  // Gemini probe applies minimal/low thinkingLevel only on supported Gemini 4 / Helium models and omits it on legacy models.
  for (const [model, expectedThinking] of [
    ['gemini-helium', { thinkingLevel: 'MINIMAL' }],
    ['gemini-4-hydrogen', { thinkingLevel: 'LOW' }],
    ['gemini-4-neon', { thinkingLevel: 'LOW' }],
    ['gemini-4-carbon', { thinkingLevel: 'LOW' }],
    ['gemini-2.5-pro', undefined],
    ['gemini-2.0-flash', undefined],
  ]) {
    let seenConfig
    assert.equal(
      await probeConnection(
        { ...input, model },
        {
          send: async (_url, init) => {
            seenConfig = JSON.parse(init.body).generationConfig
            return Response.json({
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"color":"blue"}' }] } }],
            })
          },
        },
      ),
      'vision',
    )
    assert.equal(seenConfig.maxOutputTokens, 2048, model)
    assert.deepEqual(seenConfig.thinkingConfig, expectedThinking, model)
  }
  assert.equal(
    await probeConnection(input, {
      send: async () =>
        Response.json({
          candidates: [
            {
              finishReason: 'STOP',
              content: { parts: [{ thought: true, text: 'reasoning' }, { text: '{"color":"blue"}' }] },
            },
          ],
        }),
    }),
    'vision',
  )
  assert.equal(
    await probeConnection(input, {
      send: async () =>
        Response.json({
          promptFeedback: { blockReason: 'SAFETY' },
        }),
    }),
    'invalid',
  )
  assert.equal(
    await probeConnection(input, {
      send: async () =>
        Response.json(
          { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', details: [{ reason: 'API_KEY_INVALID' }] } },
          { status: 400 },
        ),
    }),
    'key',
  )
  for (const [status, expected] of [
    [401, 'key'],
    [403, 'permission'],
    [404, 'unavailableModel'],
    [400, 'visionRequest'],
    [429, 'quota'],
    [503, 'service'],
  ]) {
    assert.equal(
      await probeConnection(input, { send: async () => new Response(input.token, { status }) }),
      expected,
    )
  }
})

test('NVIDIA NIM tests vision with the built-in image at its official endpoint', async () => {
  const input = { ...draft, provider: 'nvidia', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }
  const send = async (url, init) => {
    assert.equal(url.href, 'https://integrate.api.nvidia.com/v1/chat/completions')
    assert.equal(init.headers.Authorization, 'Bearer ' + draft.token)
    const body = JSON.parse(init.body)
    assert.equal(body.model, input.model)
    assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"color":"blue"}' } }] })
  }
  assert.equal(await probeConnection(input, { send }), 'vision')
  assert.equal(await probeConnection(input, { send: async () => Response.json(chat) }), 'invalid')
})

test('chat probe accepts end_turn, keyless local Ollama, and cancels oversized streams', async () => {
  const openrouterReply = {
    choices: [{ message: { content: [{ type: 'text', text: 'OK' }] }, finish_reason: 'end_turn' }],
  }
  assert.equal(
    await probeConnection(
      { provider: 'openrouter', token: draft.token, model: 'anthropic/claude-sonnet-4.5' },
      { send: async () => Response.json(openrouterReply) },
    ),
    'text',
  )

  // A native DeepSeek vision response needs stop, even if a chat adapter accepts end_turn.
  assert.equal(
    await probeConnection(
      { provider: 'deepseek', token: draft.token },
      { send: async () => Response.json(openrouterReply) },
    ),
    'invalid',
  )

  let authHeader = 'unset'
  let targetUrl = ''
  let sentBody = null
  assert.equal(
    await probeConnection(
      { provider: 'ollama', token: '', model: 'qwen2.5vl' },
      {
        send: async (url, init) => {
          targetUrl = url.href
          authHeader = init.headers.Authorization
          sentBody = JSON.parse(init.body)
          return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"color":"blue"}' } }] })
        },
      },
    ),
    'vision',
  )
  assert.equal(targetUrl, 'http://127.0.0.1:11434/v1/chat/completions')
  assert.equal(authHeader, undefined)
  assert.match(sentBody.messages[0].content[1].image_url.url, /^data:image\/png;base64,iVBOR/)

  // Text-only local models that ignore images or return HTTP 400 are explicitly rejected.
  assert.equal(
    await probeConnection(
      { provider: 'ollama', token: '', model: 'llama3.2:latest' },
      {
        send: async () =>
          Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'I cannot see images.' } }] }),
      },
    ),
    'notVision',
  )
  assert.equal(
    await probeConnection(
      { provider: 'lmstudio', token: '', model: 'qwen2.5-7b-instruct' },
      { send: async () => new Response('model does not support images', { status: 400 }) },
    ),
    'visionRequest',
  )

  let cancelled = 0
  const large = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(40000))
    },
    cancel() {
      cancelled++
    },
  })
  assert.equal(
    await probeConnection(draft, { send: async () => new Response(large, { status: 200 }) }),
    'invalid',
  )
  assert.equal(cancelled, 1)
})
