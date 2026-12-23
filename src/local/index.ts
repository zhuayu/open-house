/** One-process, one-turn OpenDesign JSONL profile for offline template editing. */
import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LlmRuntime, { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import { identityFrame, modelsFrame, parseHostCommand, type ExecuteCommand } from '../../design/packages/dsh-runtime/src/protocol.ts'
import { brief, kind, render, revise, type Draft } from './template.ts'

const version = '0.3.0-rc.4'
const toolName = 'render_template'
const emit = (body: object) => process.stdout.write(JSON.stringify(body) + '\n')
type Snapshot = { cwd: string; events: readonly SessionEvent[]; draft: Draft; revision: number }

/** Versioned exclusive creation preserves both pre-existing files and manual edits. */
async function publish(html: string, revision: number, signal: AbortSignal) {
  if (!Number.isSafeInteger(revision) || revision < 1) throw Error('本地模板版本无效。')
  for (let number = revision; number < revision + 1000; number++) {
    signal.throwIfAborted()
    const file = number === 1 ? 'index.html' : `index-${number}.html`
    try {
      await writeFile(file, html, { flag: 'wx', mode: 0o600 })
      return { file, number }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw Error('没有可用的项目文件名。')
}

class LocalAdapter extends LlmAdapter {
  private dispatched = false

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const last = options.messages.at(-1)
    const message = last?.content[0]
    if (last?.role === 'user' && message?.type === 'text' && message.text !== 'Reply with only: ok') {
      if (this.dispatched) throw Error('本次请求已执行。')
      this.dispatched = true
      const id = ToolCallId(randomUUID())
      const args = JSON.stringify({ instruction: message.text })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name: toolName, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name: toolName, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    let text = 'ok'
    if (last?.role === 'tool') {
      if (last.isError || message?.type !== 'text') throw Error('模板写入失败。')
      text = message.text + ' 可继续输入“标题改为…”、“副标题改为…”或“主色改为蓝色”。'
    } else if (message?.type !== 'text') {
      throw Error('无法读取本地模板需求。')
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    for (const sentence of text.split(/(?<=。)/)) {
      if (sentence) yield { type: 'text-delta', index: 0, text: sentence }
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function execute(command: ExecuteCommand, controller: AbortController) {
  const { signal } = controller
  const ctx = new Context()
  const session = SessionId(command.resume_session_id ?? 'local_' + randomUUID().replaceAll('-', ''))
  const respond = (body: object) => emit({ v: 1, request_id: command.request_id, ...body })
  let started = false
  try {
    const cwd = await realpath(command.cwd)
    if (cwd !== await realpath('.')) throw Error('工作目录与当前项目不一致。')
    if (!/^local_[a-f0-9]{32}$/.test(session)) throw Error('无法使用其他模型的会话。')
    const root = process.env.DSH_HOME
      ? join(process.env.DSH_HOME, 'open-house-local')
      : join(import.meta.dirname, 'template-sessions')
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root })
    await mkdir(root, { recursive: true, mode: 0o700 })
    await withFileLock(join(root, session + '.json'), async () => {
      const db = await ctx.storage.backend.get('json').kv!.open({
        name: session, version: 1, tables: [], hasGlobal: true,
      })
      const saved = (await db.loadAll()).global as Snapshot | null
      if (command.resume_session_id && (!saved || saved.cwd !== cwd || !Array.isArray(saved.events)
        || !Number.isSafeInteger(saved.revision) || saved.revision < 1)) {
        throw Error('未找到此项目的本地模板会话。')
      }
      await ctx.plugin(LlmRuntime)
      await ctx.plugin(SessionStore)
      await ctx.plugin(PersistedSessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      await ctx.plugin(AgentRegistry)
      await ctx.plugin(AgentLoop, {})
      ctx.llm.registerAdapter(['local'], new LocalAdapter())
      let change: { draft: Draft; revision: number } | undefined
      ctx.tools.register(defineTool({
        name: toolName,
        description: '将需求套用到本地模板并保存为新版本的 HTML。',
        parameters: { instruction: { type: 'string', required: true } },
        output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
        async execute({ instruction }, exec) {
          const draft = revise(instruction, saved?.draft)
          const html = await render(draft)
          const { file, number } = await publish(html, (saved?.revision ?? 0) + 1, exec.signal)
          change = { draft, revision: number }
          return `已用本地${kind(draft)}模板保存 \`${file}\`。未调用在线模型。`
        },
      }))
      const { agent } = await ctx.agents.create({
        sessionId: session, agentOptions: { provider: 'local', model: 'template' },
        meta: { cwd }, ...(saved ? { seed: saved.events } : {}),
      })
      started = true
      respond({ type: 'session', session_id: session, resumed: Boolean(saved) })
      ctx.on('agent/assistant-stream', ({ frame }) => {
        if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') {
          respond({ type: 'text', content: frame.chunk.text })
        }
      })
      ctx.on('session/event', (_session, event) => {
        if (event.type === 'tool/call') {
          respond({ type: 'tool_call', call_id: event.data.callId, name: event.data.name, arguments: event.data.arguments })
        }
        if (event.type === 'tool/result') {
          const result = event.data.message
          const item = result.content[0]
          respond({ type: 'tool_result', call_id: result.toolCallId, name: toolName,
            output: item?.type === 'text' ? item.text : '', is_error: result.isError === true })
        }
      })
      signal.throwIfAborted()
      signal.addEventListener('abort', () => agent.cancel({ kind: 'user' }), { once: true })
      const text = brief(command.prompt)
      if (!text) throw Error('请输入设计需求。')
      await agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await agent.whenIdle()
      signal.throwIfAborted()
      const events = await agent.session.readEvents()
      const end = events.findLast(event => event.type === 'turn/end')
      if (end?.data.reason.kind !== 'completed' || (!change && text !== 'Reply with only: ok')) {
        throw Error('未完成模板创作，请检查项目目录和可写权限。')
      }
      if (change) await db.setGlobal({ cwd, events, ...change })
    })
    respond({ type: 'result', session_id: session, status: 'completed', resume_rejected: false })
  } catch (error) {
    const cancelled = signal.aborted && started
    const rejected = Boolean(command.resume_session_id) && !started
    respond({ type: 'result', session_id: session, status: cancelled ? 'cancelled' : 'failed',
      resume_rejected: rejected,
      ...cancelled ? {} : { error: { code: rejected ? 'DSH_PROFILE_RESUME_REJECTED' : 'LOCAL_TEMPLATE_FAILED',
        message: error instanceof Error ? error.message : '本地模板创作失败。' } },
    })
  } finally {
    await ctx.fiber.dispose()
  }
}

async function serve() {
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  if (!process.argv.includes('--ready-sent')) emit(identityFrame('ready', version))
  const controller = new AbortController()
  let active: string | undefined
  let work: Promise<void> | undefined
  for await (const line of input) {
    try {
      const command = parseHostCommand(JSON.parse(line))
      if (command.type === 'cancel') {
        if (active === command.request_id) controller.abort()
      } else if (!active) {
        active = command.request_id
        work = execute(command, controller).finally(() => {
          input.close()
          process.stdin.pause()
        })
      }
    } catch {
      controller.abort()
      if (!active) emit({ v: 1, type: 'protocol_error', code: 'BAD_REQUEST', message: '无效的执行请求。' })
      break
    }
  }
  await work
}

if (process.argv.includes('--version')) console.log(version)
else if (process.argv.includes('--probe')) emit(identityFrame('probe', version))
else if (process.argv.includes('--models')) {
  emit(modelsFrame([{ provider: 'local', provider_name: '离线', id: 'template', name: '本地模板' }]))
} else if (process.argv.includes('--stdio')) await serve()
else process.exitCode = 2
