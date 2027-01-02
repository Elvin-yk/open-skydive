import { randomUUID } from 'node:crypto'

export const terraModel = 'gpt-6.1-terra'
export const terraConfig = {
  chatUrl: 'http://127.0.0.1:9999/v1/chat/completions',
  chatKey: '',
  chatModel: terraModel,
  modelSlot: 'chat',
}

export function responsesRequest(messages, cacheKey) {
  const input = []
  let instructions
  for (const { role, content } of messages) {
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content
    if (role === 'system') {
      instructions = parts.map(({ text }) => text).join('\n')
      continue
    }
    input.push({
      role,
      content: parts.map((part) => part.type === 'image_url'
        ? { type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail || 'high' }
        : { type: role === 'assistant' ? 'output_text' : 'input_text', text: part.text }),
    })
  }
  return {
    model: terraModel, instructions, input,
    reasoning: { effort: 'none' }, store: false, prompt_cache_key: cacheKey,
  }
}

export function chatResponse(response, fallback = '') {
  const content = response?.output
    ?.filter(({ type }) => type === 'message')
    .flatMap(({ content }) => content)
    .findLast(({ type, text }) => type === 'output_text' && text?.trim())?.text ?? fallback
  return Response.json({
    choices: [{ finish_reason: 'stop', message: { content } }],
    usage: response?.usage,
  })
}

export function terraTransport(proxy, key, { send = fetch } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/SKYDIVE_OPENAI_PROXY$/.test(proxy))
    throw Error('Start the agent through the Realtime-Bench launcher with usage_proxy enabled')
  if (!key?.trim()) throw Error('Set OPENAI_API_KEY in the launcher environment')
  const cacheKey = randomUUID()
  return async (_url, { body, signal }) => {
    const response = await send(proxy + '/responses', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key.trim(), 'content-type': 'application/json' },
      body: JSON.stringify(responsesRequest(JSON.parse(body).messages, cacheKey)),
      redirect: 'error',
      signal,
    })
    if (!response.ok) return response
    return chatResponse(await response.json())
  }
}
