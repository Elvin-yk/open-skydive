import { parseResult } from '../src/actions.mjs'
import { plannerInstructions, requestText, withScreenshotCoordinates } from './vision.mjs'
import { planDeadline, requestPlan, StreamError } from './action-stream.mjs'

export const GEMINI_ORIGIN = 'https://generativelanguage.googleapis.com'
export const DEFAULT_GEMINI_MODEL = 'gemini-helium'
export const GEMINI_SAFETY_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
])

export function normalizeGeminiModel(value, key) {
  const raw = typeof value === 'string' ? value.trim().replace(/^models\//i, '') : ''
  if (!raw || raw === key || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(raw)) throw Error('Gemini 模型名称无效')
  return raw
}

export function geminiThinkingConfig(model, { minimal = false } = {}) {
  const name = String(model || '').trim().replace(/^models\//i, '')
  if (/^gemini-helium(?:-|$)/i.test(name)) return { thinkingLevel: minimal ? 'MINIMAL' : 'LOW' }
  if (/^gemini-4-(?:hydrogen|neon|carbon)(?:-|$)/i.test(name)) return { thinkingLevel: 'LOW' }
  return null
}

export function geminiEndpoint(model, stream = false) {
  const safe = normalizeGeminiModel(model)
  return new URL(
    `/v1beta/models/${encodeURIComponent(safe)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    GEMINI_ORIGIN,
  )
}

function splitImage(image) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(String(image || ''))
  if (!m) throw Error('Gemini 截图无效')
  return { mimeType: m[1], data: m[2] }
}

export function extractGeminiText(data) {
  if (data?.promptFeedback?.blockReason) {
    throw Error('Gemini 响应被安全策略拦截，已停止')
  }
  const candidate = Array.isArray(data?.candidates) && data.candidates.length === 1 ? data.candidates[0] : null
  if (!candidate) throw Error('Gemini 没有完成响应，已停止')
  const reason = candidate.finishReason
  if (GEMINI_SAFETY_REASONS.has(reason)) {
    throw Error('Gemini 响应被安全策略拦截，已停止')
  }
  if (reason !== 'STOP') {
    throw Error('Gemini 没有完成响应，已停止')
  }
  const parts = candidate.content?.parts
  if (!Array.isArray(parts)) throw Error('Gemini 没有完成响应，已停止')
  let text = ''
  for (const part of parts) {
    if (!part || typeof part !== 'object') throw Error('Gemini 没有完成响应，已停止')
    if (part.functionCall || part.executableCode || part.codeExecutionResult) {
      throw Error('Gemini 没有完成响应，已停止')
    }
    if (part.thought === true) continue
    if (typeof part.text === 'string') text += part.text
  }
  if (!text.trim()) throw Error('Gemini 没有完成响应，已停止')
  return text
}

// Native Google Gemini API vision planner. Uses x-goog-api-key header so
// credentials never appear in URLs, query parameters or request logs.
export async function planGemini(provider, task, image, signal, send = fetch, format) {
  signal?.throwIfAborted()
  const key = provider?.geminiKey?.trim()
  if (!key) throw Error('未配置 Gemini API 密钥')
  const model = normalizeGeminiModel(provider.model === undefined ? DEFAULT_GEMINI_MODEL : provider.model, key)
  const { mimeType, data: imgData } = splitImage(image)
  const effortThinking = geminiThinkingConfig(model, { minimal: format?.thinkingMinimal === true })
  const historyTurns = format?.turns ?? (!task?.reviewing ? task?.dialogueTurns : undefined)
  const userText = format ? JSON.stringify(format.context) : requestText(task)
  const body = {
    systemInstruction: {
      parts: [{ text: format?.instructions ?? withScreenshotCoordinates(plannerInstructions(task), task.screenshotSize) }],
    },
    contents: [
      ...(historyTurns ?? []).flatMap((turn) => [
        {
          role: 'user',
          parts: [
            { text: turn.userText },
            ...(turn.image ? [{ inlineData: splitImage(turn.image) }] : []),
          ],
        },
        {
          role: 'model',
          parts: [{ text: turn.assistantText }],
        },
      ]),
      {
        role: 'user',
        parts: [
          { text: userText },
          ...(format?.reference
            ? [
                ...[format.reference].flat().map((frame) => ({ inlineData: splitImage(frame) })),
                { text: format.referenceLabel ?? 'Earlier baseline screenshot for comparison. Latest screenshot follows.' },
              ]
            : []),
          { inlineData: { mimeType, data: imgData } },
        ],
      },
    ],
    generationConfig: {
      temperature: format?.temperature ?? 0,
      maxOutputTokens: format?.maxTokens ?? (task?.reviewing ? 2048 : 4096),
      responseMimeType: 'application/json',
      ...(effortThinking ? { thinkingConfig: effortThinking } : {}),
    },
  }
  const { signal: combined, expiresAt } = planDeadline(signal, 45000)
  let res, data, axContext
  try {
    const request = (options) =>
      send(geminiEndpoint(model, options?.stream === true).href, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: combined,
      })
    ;({ res, data, axContext } = await requestPlan(task, combined, request, {
      protocol: 'gemini',
      expiresAt,
      buffered: format?.buffered ?? Boolean(format?.decode),
    }))
  } catch (e) {
    signal?.throwIfAborted()
    if (e?.message === '无障碍观测已失效') throw e
    if (e instanceof StreamError) throw Error(e.message)
    throw Error(e.name === 'TimeoutError' ? 'Gemini 45 秒内没有响应' : 'Gemini 连接失败或响应无效')
  }
  signal?.throwIfAborted()
  if (!res.ok) throw Error('Gemini 请求失败 (HTTP ' + res.status + ')，请检查密钥、权限和额度')
  const text = extractGeminiText(data)
  if (format) return format.decode(text)
  const parsed = parseResult(text, task.controls, axContext)
  if (!task?.reviewing && typeof task?.recordDialogueTurn === 'function') {
    task.recordDialogueTurn({ userText, assistantText: text, image })
  }
  return parsed
}
