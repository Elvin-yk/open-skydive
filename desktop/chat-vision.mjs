import { parseResult, sameAction } from '../src/actions.mjs'
import { plannerInstructions, requestText, withScreenshotCoordinates } from './vision.mjs'
import { StreamError, planDeadline, requestPlan } from './action-stream.mjs'
import { isDeepSeekTextModel } from './text-model.mjs'
import { isLoopbackUrl } from '../src/key-detect.mjs'

export { isLoopbackUrl }

export function isDeepSeekVisionModel(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  return Boolean(name) && (isDeepSeekTextModel(name) || /(?:^|\/)deepseek(?:[-_.]|$)/i.test(name))
}

export function isKimiVisionModel(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  return /(?:^|\/)(?:kimi|moonshot)(?:[-_.]|$)/i.test(name)
}

export function isDoubaoVisionModel(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  return /(?:^|\/)doubao(?:[-_.]|$)/i.test(name)
}

export function isGlmVisionModel(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  return /(?:^|\/)glm(?:[-_.]|$)/i.test(name)
}

export function isClaudeVisionModel(model) {
  const name = typeof model === 'string' ? model.trim() : ''
  return /(?:^|\/)claude(?:[-_.]|$)/i.test(name)
}

export function usesNormalizedChatCoords(model) {
  return isDoubaoVisionModel(model)
}

function isPrivateIpv4([a, b, c, d]) {
  if ([a, b, c, d].some((octet) => octet > 255)) return false
  return (
    a === 10 || // RFC 1918 10.0.0.0/8
    (a === 172 && b >= 16 && b <= 31) || // RFC 1918 172.16.0.0/12
    (a === 192 && b === 168) || // RFC 1918 192.168.0.0/16
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10 (e.g. Tailscale)
    (a === 169 && b === 254) // link-local 169.254.0.0/16
  )
}

// Only IP literals establish a private destination. Even a short name or a
// name ending in .lan can resolve to a public address.
export function isPrivateNetworkUrl(value) {
  const url = value instanceof URL ? value : URL.parse(typeof value === 'string' ? value.trim() : '')
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false
  if (url.hostname.startsWith('[')) {
    const host = url.hostname.slice(1, -1)
    // IPv6 unique-local fc00::/7 and link-local fe80::/10.
    const first = Number.parseInt(host.split(':')[0] || '0', 16)
    if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return true
    // IPv4-mapped ::ffff:a.b.c.d (URL normalises it to ::ffff:xxxx:xxxx).
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
    if (!mapped) return false
    const high = Number.parseInt(mapped[1], 16)
    const low = Number.parseInt(mapped[2], 16)
    return isPrivateIpv4([high >> 8, high & 0xff, low >> 8, low & 0xff])
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(url.hostname)) return false
  return isPrivateIpv4(url.hostname.split('.').map(Number))
}

// A late close or response from an old socket must only affect its own requests.
let hub
function openHub(endpoint) {
  const socket = new WebSocket(endpoint)
  const pending = new Map()
  let sequence = 0
  const disconnect = () => {
    if (hub?.socket === socket) hub = undefined
    for (const entry of pending.values()) entry.finish(Error('WS hub 连接断开'))
  }
  socket.addEventListener('error', disconnect)
  socket.addEventListener('close', disconnect)
  socket.addEventListener('open', () => {
    for (const entry of pending.values()) entry.send()
  })
  socket.addEventListener('message', ({ data }) => {
    let message
    try {
      message = JSON.parse(data)
    } catch {
      return
    }
    pending.get(message?.id)?.receive(message)
  })

  function request(url, { body, headers, signal }) {
    signal.throwIfAborted()
    const id = String(++sequence)
    const path = new URL(url).pathname
    const forwarded = Object.fromEntries(Object.entries(headers).filter(([key]) => /^x-desk-/i.test(key)))
    const payload = JSON.stringify({ type: 'req', id, path, headers: forwarded, body: JSON.parse(body) })
    return new Promise((resolve, reject) => {
      let controller
      let sent = false
      function finish(error) {
        if (!pending.delete(id)) return
        signal.removeEventListener('abort', cancel)
        if (!controller) reject(error ?? Error('WS hub 缺少响应头'))
        else if (error) controller.error(error)
        else controller.close()
      }
      function cancel() {
        if (!pending.has(id)) return
        finish(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        if (sent && socket.readyState === 1) socket.send(JSON.stringify({ type: 'cancel', id }))
      }
      function send() {
        if (!pending.has(id) || sent) return
        try {
          sent = true
          socket.send(payload)
        } catch (error) {
          finish(error)
        }
      }
      function receive(message) {
        try {
          if (message.type === 'head' && !controller) {
            const stream = new ReadableStream({
              start(c) { controller = c },
              cancel,
            })
            resolve(new Response(stream, { status: message.status, headers: message.headers }))
          } else if (message.type === 'chunk' && controller && typeof message.data === 'string') {
            controller.enqueue(Buffer.from(message.data, 'base64'))
          } else if (message.type === 'end') finish()
          else finish(Error('WS hub 响应无效'))
        } catch (error) {
          reject(error)
          finish(error)
        }
      }
      pending.set(id, { send, receive, finish })
      signal.addEventListener('abort', cancel, { once: true })
      if (socket.readyState === 1) send()
    })
  }
  return { socket, endpoint, request }
}

function localHubSend(endpoint, url) {
  const ws = URL.parse(endpoint)
  if (!ws || !['ws:', 'wss:'].includes(ws.protocol) || ws.username || ws.password || ws.search || ws.hash ||
      !isLoopbackUrl(ws.href.replace(/^ws/, 'http')) || url.username || url.password || url.search || url.hash)
    throw Error('WS hub 需要本机地址且不能包含凭据、查询或片段')
  return (target, init) => {
    init.signal.throwIfAborted()
    if (hub?.endpoint !== ws.href || hub.socket.readyState > 1) {
      hub?.socket.close()
      hub = openHub(ws.href)
    }
    return hub.request(target, init)
  }
}

// Optional local Paint integration. Card text and IDs are untrusted. Project
// one drawing surface to geometry only, never into the app's trusted AX map.
const canvasName = /^(?:在画布上使用.+工具|drawing canvas|paint canvas)$/i
export function deskCanvasRect(controls) {
  if (!Array.isArray(controls)) throw Error('画布信息无效')
  const matches = controls.filter((c) => typeof c?.name === 'string' && canvasName.test(c.name.trim()) &&
    typeof c.role === 'string' && c.role.toLowerCase() === 'group')
  if (!matches.length) return null
  const { x, y, w, h, visible, offscreen, enabled } = matches[0]
  if (matches.length !== 1 || visible === false || offscreen === true || enabled === false ||
      ![x, y, w, h].every(Number.isFinite) || w < 4 || h < 4 ||
      x - w / 2 < 0 || y - h / 2 < 0 || x + w / 2 > 1000 || y + h / 2 > 1000) {
    throw Error('无法确定唯一的可见画布范围')
  }
  // Round inward and keep strokes clear of the window border and toolbar.
  return {
    left: Math.floor(x - w / 2) + 1, right: Math.ceil(x + w / 2) - 1,
    top: Math.floor(y - h / 2) + 1, bottom: Math.ceil(y + h / 2) - 1,
  }
}

function deskCanvasToScreen(a, r) {
  const sx = (x) => r.left + Math.round((x / 1000) * (r.right - r.left))
  const sy = (y) => r.top + Math.round((y / 1000) * (r.bottom - r.top))
  if (a.name === 'draw') return { ...a, points: a.points.map(([x, y]) => [sx(x), sy(y)]) }
  return { ...a, x: sx(a.x), y: sy(a.y), x2: sx(a.x2), y2: sy(a.y2) }
}

export function deskCanvasOutside(a, r) {
  const outside = (x, y) => x < r.left || x > r.right || y < r.top || y > r.bottom
  if (a.name === 'draw') return a.points.some(([x, y]) => outside(x, y))
  return (a.name === 'drag' || a.name === 'arrow') && (outside(a.x, a.y) || outside(a.x2, a.y2))
}

async function paintBounds(task, chatUrl, signal, send) {
  const endpoint = process.env.SKYDIVE_UI_CARD_URL?.trim()
  const { config } = task
  if (!endpoint || !isLoopbackUrl(chatUrl) || !config.desktop || config.region || config.guide || config.dryRun ||
      task.reviewing || task.controls || task.landmarks || task.unit) return null
  const url = URL.parse(endpoint)
  if (!url || url.origin !== chatUrl.origin || url.href !== url.origin + '/desk/card') return null
  try {
    const response = await send(url.href, {
      method: 'GET', redirect: 'error', credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    })
    if (!response.ok || !response.body) throw Error()
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > 128 * 1024) throw Error()
      chunks.push(chunk)
    }
    const card = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const rect = deskCanvasRect(card.controls)
    if (rect && (config.displayId == null || !['string', 'number'].includes(typeof card.displayId) ||
        String(card.displayId) !== String(config.displayId))) throw Error()
    return rect
  } catch {
    signal.throwIfAborted()
    throw Error('无法安全读取本机画布范围，请检查画布服务和显示器设置')
  }
}

const canvasInstructions = 'For drag, arrow and draw on the visible Paint canvas, keep all points inside drawingArea. ' +
  'Use "space":"canvas" to express stroke coordinates relative to that area, from (0,0) to (1000,1000). ' +
  'Otherwise use whole-image coordinates. Never draw on a toolbar.'

// Generic OpenAI-compatible Chat Completions vision planner (Ollama, LM Studio,
// OpenRouter, Qwen-VL, etc.). Empty API keys are permitted on loopback and private-network hosts only.
export async function planChatVision(provider, task, image, signal, send = fetch, format) {
  signal?.throwIfAborted()
  if (!provider?.chatUrl) throw Error('未配置兼容视觉模型地址')
  const url = provider.chatUrl instanceof URL ? provider.chatUrl : new URL(String(provider.chatUrl))
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('未配置兼容视觉模型地址')
  const key = provider.chatKey?.trim() || ''
  if (!key && !isLoopbackUrl(url) && !isPrivateNetworkUrl(url)) throw Error('远程视觉模型需要 API 密钥')
  const model = typeof provider.model === 'string' ? provider.model.trim() : ''
  if (!model) throw Error('未配置兼容视觉模型名称')
  const imageUriRe = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/
  if (typeof image !== 'string' || !imageUriRe.test(image)) {
    throw Error('视觉模型截图无效')
  }
  const headers = { 'Content-Type': 'application/json' }
  if (key) headers.Authorization = 'Bearer ' + key
  const deepseek = isDeepSeekVisionModel(model)
  const kimi = isKimiVisionModel(model)
  const doubao = isDoubaoVisionModel(model)
  const glm = isGlmVisionModel(model)
  const claude = isClaudeVisionModel(model)
  const disableThinking = deepseek || kimi || doubao
  const { signal: combined, expiresAt } = planDeadline(signal, 45000)
  const bounds = !format && process.env.SKYDIVE_UI_CARD_URL ? await paintBounds(task, url, combined, send) : null
  if ((send === fetch || send?.isConnectionPool) && isLoopbackUrl(url) && process.env.SKYDIVE_WS_HUB)
    send = localHubSend(process.env.SKYDIVE_WS_HUB, url)
  const mapCanvas = bounds ? (a) => deskCanvasToScreen(a, bounds) : undefined
  const prompt = format?.instructions ?? plannerInstructions(task) + (bounds ? '\n' + canvasInstructions : '')
  const userText = format ? JSON.stringify(format.context) : requestText(task)
  const historyTurns = format?.turns ?? (!task?.reviewing ? task?.dialogueTurns : undefined)
  if (format?.reference && !imageUriRe.test(format.reference)) throw Error('对照截图无效')
  if (historyTurns) {
    for (const turn of historyTurns) {
      if (turn.image && !imageUriRe.test(turn.image)) throw Error('对照截图无效')
    }
  }
  const canvasRequest = bounds ? { ...JSON.parse(userText), drawingArea: bounds } : null
  const detail = format?.imageDetail ? { detail: format.imageDetail } : {}
  const rawTemp = format?.temperature ?? 0
  const wantDisableThinking =
    format?.disableThinking ?? ((task.reviewing && disableThinking) || (!format && (kimi || doubao)))
  const wantReasoningEffort =
    format?.reasoningEffort ?? (!wantDisableThinking && glm ? 'none' : !wantDisableThinking && deepseek ? 'low' : undefined)
  const wantResponseFormat =
    format?.responseFormat ?? (wantDisableThinking || glm || deepseek ? { type: 'json_object' } : undefined)
  const wantCacheSystem = claude && (format?.cacheSystemPrompt === true || Boolean(historyTurns?.length))
  const baseBody = {
    model,
    // Kimi K2.5/K3/K3.2 strictly rejects arbitrary temperatures (e.g. 0 -> HTTP 400); omit temperature so gateway uses valid model default (0.6 when thinking disabled).
    ...(kimi ? (rawTemp > 0 ? { temperature: 0.6 } : {}) : { temperature: rawTemp }),
    max_tokens: format?.maxTokens ?? (task.reviewing ? 200 : 1400),
    ...(wantDisableThinking ? { thinking: { type: 'disabled' } } : {}),
    ...(!wantDisableThinking && !claude && wantReasoningEffort ? { reasoning_effort: wantReasoningEffort } : {}),
    ...(wantResponseFormat ? { response_format: wantResponseFormat } : {}),
    messages: [
      {
        role: 'system',
        content:
          wantCacheSystem
            ? [
                {
                  type: 'text',
                  text: format ? prompt : withScreenshotCoordinates(prompt, task.screenshotSize),
                  cache_control: { type: 'ephemeral' },
                },
              ]
            : format
              ? prompt
              : withScreenshotCoordinates(prompt, task.screenshotSize),
      },
      ...(historyTurns ?? []).flatMap((turn, idx, arr) => [
        {
          role: 'user',
          content: [
            { type: 'text', text: turn.userText },
            ...(turn.image ? [{ type: 'image_url', image_url: { url: turn.image, ...detail } }] : []),
          ],
        },
        {
          role: 'assistant',
          content:
            claude && idx === arr.length - 1
              ? [{ type: 'text', text: turn.assistantText, cache_control: { type: 'ephemeral' } }]
              : turn.assistantText,
        },
      ]),
      {
        role: 'user',
        content: [
          { type: 'text', text: bounds ? JSON.stringify(canvasRequest) : userText },
          ...(format?.reference
            ? [
                { type: 'image_url', image_url: { url: format.reference, ...detail } },
                { type: 'text', text: format.referenceLabel ?? 'Earlier baseline screenshot for comparison. Latest screenshot follows.' },
              ]
            : []),
          { type: 'image_url', image_url: { url: image, ...detail } },
        ],
      },
    ],
  }
  const optionalParamsList = [
    ...(wantDisableThinking || wantReasoningEffort || wantResponseFormat
      ? ['thinking', 'reasoning_effort', 'response_format', 'temperature']
      : []),
  ]
  const optionalParams = optionalParamsList.length ? [...new Set(optionalParamsList)] : undefined
  let retriedCanvas = false
  let maxTokens = baseBody.max_tokens
  if (format?.stream && !bounds) {
    const sendStream = async (payloadObj) => {
      try {
        return await send(url.toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify(payloadObj),
          redirect: 'error',
          signal: combined,
        })
      } catch (e) {
        signal?.throwIfAborted()
        throw Error(e.name === 'TimeoutError' ? '模型 45 秒内没有响应' : '模型连接失败，请检查网络和基础地址')
      }
    }
    const streamBody = { ...baseBody, max_tokens: maxTokens, stream: format.stream !== false }
    let res = await sendStream(streamBody)
    signal?.throwIfAborted()
    if (
      !res.ok &&
      (res.status === 400 || res.status === 422) &&
      ['thinking', 'reasoning_effort', 'temperature'].some((k) => Object.hasOwn(streamBody, k))
    ) {
      const { thinking: _t, reasoning_effort: _r, temperature: _temp, ...fallbackBody } = streamBody
      res = await sendStream(fallbackBody)
      signal?.throwIfAborted()
    }
    if (!res.ok) throw Error('模型请求失败 (HTTP ' + res.status + ')，请检查模型名称、权限和额度')
    const ctype = (res.headers.get('content-type') || '').toLowerCase()
    let contentFallback = ''
    let earlyFired = false
    const tryFireEarly = (raw) => {
      if (earlyFired || typeof format.onEarlyStep !== 'function') return
      const keyIdx = raw.indexOf('"actions"')
      if (keyIdx < 0) return
      const openArr = raw.indexOf('[', keyIdx)
      if (openArr < 0) return
      const openObj = raw.indexOf('{', openArr)
      if (openObj < 0) return
      let depth = 0,
        inStr = false,
        esc = false
      for (let i = openObj; i < raw.length; i++) {
        const ch = raw[i]
        if (esc) {
          esc = false
          continue
        }
        if (ch === '\\') {
          esc = true
          continue
        }
        if (ch === '"') {
          inStr = !inStr
          continue
        }
        if (inStr) continue
        if (ch === '{') depth++
        else if (ch === '}' && --depth === 0) {
          earlyFired = true
          try {
            format.onEarlyStep(JSON.parse(raw.slice(openObj, i + 1)))
          } catch {}
          return
        }
      }
    }
    const consumeBufferedJson = (rawText) => {
      let parsed
      try {
        parsed = JSON.parse(rawText)
      } catch {
        return
      }
      const msg = parsed?.choices?.[0]?.message
      if (typeof msg?.content === 'string') {
        contentFallback = msg.content
        tryFireEarly(contentFallback)
      }
    }
    let sawSse = false
    const consumeSseLine = (line) => {
      if (!line.startsWith('data:')) return
      sawSse = true
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') return
      let ev
      try {
        ev = JSON.parse(payload)
      } catch {
        return
      }
      const text = ev?.choices?.[0]?.delta?.content
      if (typeof text === 'string') {
        contentFallback += text
        tryFireEarly(contentFallback)
      }
    }
    try {
      if (ctype.includes('application/json') || format.stream === false || !res.body?.getReader) {
        consumeBufferedJson(await res.text())
      } else {
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = '',
          rawAll = ''
        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            const chunk = dec.decode(value, { stream: true })
            rawAll += chunk
            buf += chunk
            let nl
            while ((nl = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, nl).trim()
              buf = buf.slice(nl + 1)
              consumeSseLine(line)
            }
          }
          const tail = dec.decode()
          rawAll += tail
          buf += tail
          if (buf.trim()) consumeSseLine(buf.trim())
        } finally {
          reader.releaseLock()
        }
        if (!sawSse && rawAll.trim().startsWith('{')) consumeBufferedJson(rawAll)
      }
    } catch (e) {
      signal?.throwIfAborted()
      throw Error(e.name === 'TimeoutError' ? '模型 45 秒内没有响应' : '模型连接失败，请检查网络和基础地址')
    }
    signal?.throwIfAborted()
    if (!contentFallback.trim()) throw Error('模型没有完成响应')
    return format.decode(contentFallback)
  }
  let buffered = format?.buffered ?? Boolean(format?.decode)
  let retriedLength = false
  for (;;) {
    let res, data, axContext
    // A later stroke can invalidate the entire plan. Hold the channel until
    // all points pass, so a corrective retry cannot repeat an earlier input.
    const pending = []
    const planTask = bounds && typeof task.onStreamAction === 'function'
      ? { ...task, onStreamAction: (candidate) => pending.push(candidate) }
      : task
    try {
      const request = ({ omit, ...options }) => {
        if (omit) for (const name of omit) delete baseBody[name]
        return send(url.toString(), {
          method: 'POST',
          headers,
          body: JSON.stringify({ ...baseBody, max_tokens: maxTokens, ...options }),
          redirect: 'error',
          signal: combined,
        })
      }
      ;({ res, data, axContext } = await requestPlan(planTask, combined, request, {
        protocol: 'chat',
        expiresAt,
        mapCanvas,
        buffered,
        optionalParams: optionalParams?.filter((name) => Object.hasOwn(baseBody, name)),
      }))
    } catch (e) {
      signal?.throwIfAborted()
      if (e?.message === '无障碍观测已失效') throw e
      if (e instanceof StreamError) {
        if (e.truncated && !e.emitted && !retriedLength) {
          retriedLength = true
          buffered = true
          maxTokens = Math.min(3200, Math.max(768, maxTokens * 2))
          continue
        }
        throw Error(e.message)
      }
      throw Error(e.name === 'TimeoutError' ? '模型 45 秒内没有响应' : '模型连接失败，请检查网络和基础地址')
    }
    signal?.throwIfAborted()
    if (!res.ok) throw Error('模型请求失败 (HTTP ' + res.status + ')，请检查模型名称、权限和额度')
    const choice = data?.choices?.[0]
    const rawFinish = choice?.finish_reason
    const finishReason = typeof rawFinish === 'string' ? rawFinish.trim().toLowerCase() : rawFinish
    if (finishReason === 'length' && !choice?.message?.refusal && !retriedLength) {
      retriedLength = true
      buffered = true
      maxTokens = Math.min(3200, Math.max(768, maxTokens * 2))
      continue
    }
    if (
      choice?.message?.refusal ||
      (finishReason != null && finishReason !== '' && !['stop', 'end_turn'].includes(finishReason))
    ) {
      throw Error('模型没有完成响应')
    }
    const content = choice?.message?.content
    const text = Array.isArray(content)
      ? content
          .filter((c) => c?.type === 'text' && typeof c.text === 'string')
          .map((c) => c.text)
          .join('')
      : content
    if (typeof text !== 'string' || !text.trim()) throw Error('模型没有完成响应')
    if (format) return format.decode(text)
    const actions = parseResult(text, task.controls, axContext, mapCanvas)
    if (bounds && actions.some((a) => deskCanvasOutside(a, bounds))) {
      if (retriedCanvas) throw Error('画布区域校验未通过，请在画布内绘制')
      retriedCanvas = true
      canvasRequest.validationFeedback = 'A stroke exceeded drawingArea. Keep every stroke inside x ' +
        bounds.left + '..' + bounds.right + ' and y ' + bounds.top + '..' + bounds.bottom + ' in screenshot coordinates.'
      baseBody.messages.at(-1).content[0].text = JSON.stringify(canvasRequest)
      continue
    }
    if (pending.length && (pending.length !== actions.length || pending.some((a, i) => !sameAction(a, actions[i]))))
      throw Error('流式动作与最终计划不匹配')
    for (const [i, candidate] of pending.entries()) {
      if (axContext && (!axContext.active || axContext.consumed)) throw Error('无障碍观测已失效')
      combined.throwIfAborted()
      task.onStreamAction(candidate, i)
    }
    if (!task?.reviewing && typeof task?.recordDialogueTurn === 'function') {
      task.recordDialogueTurn({
        userText: bounds ? JSON.stringify(canvasRequest) : userText,
        assistantText: text,
        image,
      })
    }
    return actions
  }
}
