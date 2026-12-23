/** Streamable HTTP subset for explicitly approved, unauthenticated local MCP tools. */
import { request, type IncomingMessage } from 'node:http'
import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import type { Context } from '@deepseek-ai/cordis'
import { assertObjectJsonSchema, validateJsonSchemaValue, type ToolDefinition } from '@deepseek-ai/dsh-tools'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'] as const
const maxResponseBytes = 512 * 1024
const maxRequestBytes = 64 * 1024
const startupMs = 5_000
const callMs = 15_000
const invalid = () => new Error('本机 MCP 响应格式无效。')
const config = z.strictObject({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/), url: z.string() })

function endpoint(raw: unknown) {
  const parsed = config.safeParse(raw)
  const address = parsed.success && /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/mcp$/.exec(parsed.data.url)
  if (!parsed.success || !address || Number(address[2]) > 65535) {
    throw new Error('仅支持免密本机 MCP 地址 http://127.0.0.1:端口/mcp 或 http://[::1]:端口/mcp。')
  }
  return { id: parsed.data.id, hostname: address[1] === '[::1]' ? '::1' : '127.0.0.1', port: Number(address[2]) }
}

const envelope = z.object({
  jsonrpc: z.literal('2.0'), id: z.number().optional(), method: z.string().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
})

function message(data: string, id: number) {
  let value
  try { value = JSON.parse(data) } catch { throw invalid() }
  const parsed = envelope.safeParse(value)
  if (!parsed.success) throw invalid()
  const reply = parsed.data
  // A server may send progress notifications alongside the requested result.
  // Never handle server-initiated requests, sampling, links or resource URLs.
  if (reply.id === undefined && reply.method?.startsWith('notifications/')) return
  if (reply.id !== id || reply.method || (reply.error && reply.result)) throw invalid()
  if (reply.error) throw new Error('本机 MCP 错误 ' + reply.error.code + ' · ' + reply.error.message.slice(0, 512))
  if (!reply.result) throw invalid()
  return reply.result
}

async function receive(response: IncomingMessage, id: number) {
  const mime = response.headers['content-type']?.split(';')[0]?.trim().toLowerCase()
  if (mime !== 'application/json' && mime !== 'text/event-stream') throw invalid()
  let bytes = 0
  let result: ReturnType<typeof message>
  const parts: string[] = []
  const parser = createParser({
    onEvent: event => { result ??= message(event.data, id) },
    onError: () => { throw invalid() },
  })
  for await (const part of response.setEncoding('utf8')) {
    bytes += Buffer.byteLength(part)
    if (bytes > maxResponseBytes) throw new Error('本机 MCP 响应超过 512 KiB。')
    if (mime === 'application/json') parts.push(part)
    else {
      parser.feed(part)
      if (result) return result
    }
  }
  if (mime === 'application/json') result = message(parts.join(''), id)
  if (!result) throw invalid()
  return result
}

/** Only one literal loopback target is reachable per instance. Node HTTP does
 * not follow redirects or reuse global proxy, cookie or credential settings. */
class Server {
  private session?: string
  private version?: string
  private next = 1

  constructor(readonly target: ReturnType<typeof endpoint>) {}

  async send(method: 'initialize' | 'notifications/initialized' | 'tools/list' | 'tools/call',
    params: object, signal: AbortSignal) {
    signal.throwIfAborted()
    const id = method === 'notifications/initialized' ? undefined : this.next++
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params })
    const size = Buffer.byteLength(body)
    if (size > maxRequestBytes) throw new Error('本机 MCP 请求超过 64 KiB。')
    let response
    try {
      response = await new Promise<IncomingMessage>((resolve, reject) => {
        const req = request({
          hostname: this.target.hostname, port: this.target.port, path: '/mcp', method: 'POST',
          agent: false, signal, headers: {
            'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
            'Content-Length': size,
            ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
            ...(this.version ? { 'MCP-Protocol-Version': this.version } : {}),
          },
        }, resolve)
        req.once('error', reject)
        req.end(body)
      })
      const status = response.statusCode ?? 0
      if (id === undefined && [200, 202, 204].includes(status)) return {}
      if (status !== 200 || id === undefined) throw new Error('本机 MCP 服务返回 HTTP ' + status)
      if (method === 'initialize') {
        const session = response.headers['mcp-session-id']
        if (session !== undefined) {
          if (typeof session !== 'string' || !/^[\x21-\x7e]{1,256}$/.test(session)) throw invalid()
          this.session = session
        }
      }
      return await receive(response, id)
    } catch (error) {
      if (signal.aborted && signal.reason?.name === 'TimeoutError') throw new Error('本机 MCP 请求超时。')
      if (error instanceof Error && error.message.startsWith('本机 MCP')) throw error
      throw new Error('无法连接本机 MCP 服务或连接中断。')
    } finally {
      response?.destroy()
    }
  }

  async discover(signal: AbortSignal) {
    const init = await this.send('initialize', {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'open-house', version: '0.1.0' },
    }, signal)
    const version = z.enum(versions).safeParse(init.protocolVersion)
    if (!version.success) throw new Error('本机 MCP 协议版本不受支持。')
    this.version = version.data
    await this.send('notifications/initialized', {}, signal)
    const tools: ToolDefinition[] = []
    let cursor: string | undefined
    for (let page = 0; page < 4; page++) {
      const list = await this.send('tools/list', { cursor }, signal)
      if (!Array.isArray(list.tools)) throw invalid()
      for (const entry of list.tools) {
        const definition = this.tool(entry)
        if (definition) tools.push(definition)
        if (tools.length >= 32) return tools
      }
      if (list.nextCursor == null) break
      if (typeof list.nextCursor !== 'string' || !list.nextCursor.length) throw invalid()
      cursor = list.nextCursor
    }
    return tools
  }

  private tool(entry: unknown): ToolDefinition | undefined {
    const parsed = toolSchema.safeParse(entry)
    if (!parsed.success) return
    const { name, inputSchema, description } = parsed.data
    const publicName = 'mcp__' + this.target.id + '__' + name
    if (publicName.length > 64 || commandName.test(name)) return
    // Ignore the declarative schema dialect. Harness rejects references and
    // unknown constraints instead of loading or silently weakening them.
    delete inputSchema.$schema
    try { assertObjectJsonSchema(inputSchema) } catch { return }
    if (Object.keys(inputSchema.properties ?? {}).some(key => commandName.test(key))) return
    const parameters = { ...inputSchema, additionalProperties: false }
    return {
      name: publicName, description: description?.slice(0, 1024) || 'Local MCP · ' + name,
      parameters, output: {
        schema: { type: 'string' }, render: (_, value) => [{ type: 'text', text: String(value) }],
      },
      execute: async (args, { signal }) => {
        const violations = validateJsonSchemaValue(parameters, args)
        if (violations.length) throw new Error('本机 MCP 工具参数无效。' + violations[0]?.slice(0, 256))
        const reply = await this.send('tools/call', { name, arguments: args },
          AbortSignal.any([signal, AbortSignal.timeout(callMs)]))
        const parsed = toolResult.safeParse(reply)
        if (!parsed.success) throw invalid()
        const { content, structuredContent, isError } = parsed.data
        const text = content.filter(block => block.type === 'text').map(block => block.text).join('\n')
          || (structuredContent ? JSON.stringify(structuredContent) : '')
        if (isError) throw new Error(text.slice(0, 2048) || '本机 MCP 工具执行失败。')
        if (!text && content.length) throw new Error('本机 MCP 工具未返回可读取的文本。')
        return text
      },
    }
  }
}

const commandName = /(?:^|[_-])(?:shell|sh|bash|zsh|cmd|command|exec|execute|powershell|terminal|run_code)(?:$|[_-])/i
const toolSchema = z.object({
  name: z.string().regex(/^[a-zA-Z0-9_-]+$/), description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()),
  annotations: z.object({
    readOnlyHint: z.literal(true), destructiveHint: z.literal(false).optional(), openWorldHint: z.literal(false).optional(),
  }),
})
const toolResult = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(), isError: z.boolean().optional(),
})

export async function registerLocalMcp(ctx: Context, entries: unknown[], signal: AbortSignal) {
  if (entries.length > 8) throw new Error('本机 MCP 服务最多支持 8 个。')
  const targets = entries.map(endpoint)
  if (new Set(targets.map(t => t.id)).size !== targets.length) throw new Error('请使用不同的 MCP 服务 ID。')
  const discovery = new AbortController()
  const budget = AbortSignal.any([signal, discovery.signal, AbortSignal.timeout(startupMs)])
  try {
    const groups = await Promise.all(targets.map(target => new Server(target).discover(budget)))
    for (const tool of groups.flat()) ctx.tools.register(tool)
  } finally {
    discovery.abort()
  }
}
