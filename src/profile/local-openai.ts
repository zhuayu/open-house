/** Credential-free Chat Completions transport for an explicitly selected loopback model. */
import { request, type IncomingMessage } from 'node:http'
import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import {
  LlmAdapter, LlmError, ToolCallId, type GenerateOptions, type StreamChunk, type TokenUsage,
} from '@deepseek-ai/dsh-llm'

export const localProvider = 'local-openai'
export function localConfig() {
  const base = process.env.OPEN_HOUSE_LOCAL_BASE_URL ?? ''
  const model = process.env.OPEN_HOUSE_LOCAL_MODEL ?? ''
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/v1$/.exec(base)
  if (!match || Number(match[2]) > 65535 || !/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,185}$/.test(model)) return
  return { base, model, hostname: match[1] === '[::1]' ? '::1' : '127.0.0.1', port: Number(match[2]) }
}

type Config = NonNullable<ReturnType<typeof localConfig>>
export type TurnImages = { messageId: string; urls: ReadonlyMap<string, string> }

function payload(options: GenerateOptions, images: TurnImages) {
  const messages: object[] = []
  if (options.system) messages.push({ role: 'system', content: options.system })
  for (const message of options.messages) {
    const content = message.content.map(b => b.type === 'text' ? b.text : '').join('')
    if (message.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: message.toolCallId, content })
    } else if (message.role === 'assistant') {
      const calls = message.content.filter(b => b.type === 'tool-call').map(b => ({
        id: b.id, type: 'function', function: { name: b.name, arguments: b.arguments },
      }))
      if (content || calls.length) messages.push({
        role: 'assistant', content: content || null, tool_calls: calls.length ? calls : undefined,
      })
    } else if (message.role === 'user' && message.id === images.messageId && images.urls.size) {
      // A prior turn can have the same attachment hash. Only the newly selected
      // user message is allowed to resolve its refs to actual image bytes.
      const parts: object[] = [{ type: 'text', text: content }]
      for (const block of message.content) {
        if (block.type !== 'image' || block.offloaded) continue
        const url = images.urls.get(block.attachment.attachmentId)
        if (!url) throw new LlmError('没有可用的本轮图片。', 'UNSUPPORTED_CONTENT')
        parts.push({ type: 'image_url', image_url: { url } })
      }
      messages.push({ role: 'user', content: parts })
    } else if (content) {
      messages.push({ role: message.role === 'developer' ? 'system' : message.role, content })
    }
  }
  return JSON.stringify({
    model: options.model, messages, stream: true, stream_options: { include_usage: true },
    temperature: options.temperature, max_tokens: options.maxTokens, stop: options.stop,
    tools: options.tools?.length ? options.tools.map(({ name, description, parameters }) => ({
      type: 'function', function: { name, description, parameters },
    })) : undefined,
  })
}

// A literal IP + a new HTTP agent avoids proxy settings, name lookup, cookies,
// automatic redirects and any headers from the separate DeepSeek transport.
function post(config: Config, options: GenerateOptions, images: TurnImages) {
  const body = payload(options, images)
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request({
      hostname: config.hostname, port: config.port, agent: false, signal: options.signal,
      method: 'POST', path: '/v1/chat/completions',
      headers: {
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        Accept: 'text/event-stream, application/json',
      },
    }, resolve)
    req.once('error', reject)
    req.setTimeout(120_000, () => req.destroy(new LlmError('本机模型响应超时。', 'TIMEOUT')))
    req.end(body)
  })
}

const malformed = () => new LlmError('本机服务返回的 Chat Completions 数据格式无效。', 'MALFORMED_RESPONSE')
const maxBytes = 32 * 1024 * 1024

async function* records(response: IncomingMessage) {
  const status = response.statusCode ?? 0
  if (status !== 200) throw new LlmError('本机模型服务返回 HTTP ' + status, `HTTP_${status}`)
  const json = response.headers['content-type']?.toLowerCase().startsWith('application/json')
  const queue: string[] = []
  const parser = createParser({
    onEvent: event => queue.push(event.data),
    onError: () => { throw malformed() },
  })
  let size = 0
  for await (const part of response.setEncoding('utf8')) {
    size += Buffer.byteLength(part)
    if (size > maxBytes) throw new LlmError('本机模型响应超过 32 MiB。', 'INVALID_RESPONSE')
    // Some local servers accept stream=true but only return a complete message.
    if (json) queue.push(part)
    else {
      parser.feed(part)
      for (const data of queue) {
        if (data.trim() === '[DONE]') return
        yield data
      }
      queue.length = 0
    }
  }
  if (json) yield queue.join('')
}

const count = z.number().int().nonnegative()
const fragment = z.object({
  content: z.string().nullish(),
  reasoning_content: z.string().nullish(),
  reasoning: z.string().nullish(),
  refusal: z.string().nullish(),
  tool_calls: z.array(z.object({
    index: count.optional(), id: z.string().nullish(), type: z.literal('function').nullish(),
    function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).optional(),
  })).nullish(),
})
const completion = z.object({
  choices: z.array(z.object({
    delta: fragment.nullish(), message: fragment.nullish(), finish_reason: z.string().nullish(),
  })).max(1),
  usage: z.object({
    prompt_tokens: count, completion_tokens: count,
    prompt_tokens_details: z.object({ cached_tokens: count.nullish() }).nullish(),
  }).nullish(),
})

function parseRecord(data: string) {
  let value
  try { value = JSON.parse(data) } catch { throw malformed() }
  if (value?.error) throw new LlmError('本机模型推理出错，请检查模型及服务日志。', 'SERVER')
  const parsed = completion.safeParse(value)
  if (!parsed.success) throw malformed()
  return parsed.data
}

/** Stream visible text immediately. Hold tool calls until the complete response
 * has been checked so a truncated or rejected turn cannot perform an edit. */
async function* decode(response: IncomingMessage): AsyncIterable<StreamChunk> {
  const blocks = new Map<'text' | 'reasoning', { index: number; text: string }>()
  const calls = new Map<number, { id: string; name: string; args: string }>()
  let usage: TokenUsage | undefined
  let finish: string | undefined
  for await (const data of records(response)) {
    const packet = parseRecord(data)
    if (packet.usage) {
      const { prompt_tokens, completion_tokens, prompt_tokens_details } = packet.usage
      const cached = prompt_tokens_details?.cached_tokens ?? 0
      if (cached > prompt_tokens) throw malformed()
      usage = { inputTokens: prompt_tokens - cached, outputTokens: completion_tokens, cacheReadTokens: cached }
    }
    const choice = packet.choices[0]
    if (!choice) continue
    if (finish) throw malformed()
    const delta = choice.delta ?? choice.message
    if (delta?.refusal || choice.finish_reason === 'content_filter') {
      throw new LlmError('本机模型拒绝了本次请求。', 'CONTENT_REFUSED')
    }
    for (const kind of ['reasoning', 'text'] as const) {
      const text = kind === 'text' ? delta?.content : delta?.reasoning_content ?? delta?.reasoning
      if (!text) continue
      let block = blocks.get(kind)
      if (!block) {
        block = { index: blocks.size, text: '' }
        blocks.set(kind, block)
        yield { type: 'block-start', index: block.index, blockType: kind }
      }
      block.text += text
      yield { type: kind === 'text' ? 'text-delta' : 'reasoning-delta', index: block.index, text }
    }
    for (const [position, tool] of (delta?.tool_calls ?? []).entries()) {
      const index = tool.index ?? position
      const call = calls.get(index) ?? { id: '', name: '', args: '' }
      if (tool.id && call.id && tool.id !== call.id) throw malformed()
      if (tool.id) call.id = tool.id
      call.name += tool.function?.name ?? ''
      call.args += tool.function?.arguments ?? ''
      calls.set(index, call)
      if (calls.size > 128) throw malformed()
    }
    if (choice.finish_reason) finish = choice.finish_reason
  }
  if (!finish) throw new LlmError('本机模型响应提前中断。', 'STREAM_CLOSED')
  if (!['length', 'stop', 'tool_calls'].includes(finish) || (finish === 'tool_calls') !== Boolean(calls.size)) {
    throw malformed()
  }
  if (!calls.size && !blocks.has('text')) throw new LlmError('本机模型没有返回内容。', 'EMPTY_RESPONSE')
  const ids = new Set<string>()
  for (const call of calls.values()) {
    if (!call.id || !call.name || ids.has(call.id)) throw malformed()
    ids.add(call.id)
    let args
    try { args = JSON.parse(call.args) } catch { /* fail before dispatch */ }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new LlmError('本机模型返回了无效的工具参数。', 'INVALID_TOOL_ARGUMENTS')
    }
  }
  for (const [type, { index, text }] of blocks) {
    yield { type: 'block-end', index, block: { type, text } }
  }
  let index = blocks.size
  for (const call of calls.values()) {
    const id = ToolCallId(call.id)
    yield { type: 'block-start', index, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index, id, name: call.name, argumentsDelta: call.args }
    yield { type: 'block-end', index, block: { type: 'tool-call', id, name: call.name, arguments: call.args } }
    index++
  }
  if (usage) yield { type: 'usage', usage }
  yield { type: 'finish', reason: { kind: calls.size ? 'tool-calls' : finish === 'length' ? 'max-tokens' : 'stop' } }
}

export class LocalOpenAI extends LlmAdapter {
  constructor(private readonly config: Config, private readonly images: TurnImages) { super() }

  override async listModels(provider: string) {
    return [{ provider, id: this.config.model, name: this.config.model }]
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (options.provider !== localProvider || options.model !== this.config.model) {
      throw new LlmError('请在模型列表重新选择本机模型。', 'UNKNOWN_MODEL')
    }
    let response
    try {
      response = await post(this.config, options, this.images)
      yield* decode(response)
    } catch (error) {
      options.signal?.throwIfAborted()
      if (error instanceof LlmError) throw error
      throw new LlmError('无法连接本机模型或连接中断，请检查服务地址及运行状态。', 'TRANSPORT')
    } finally {
      response?.destroy()
    }
  }
}
