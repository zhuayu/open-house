/** OpenDesign's one-request JSONL protocol over the 0.3 Harness plugin graph. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { installModelSelection } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import DeepSeekAuth from '@deepseek-ai/dsh-deepseek-auth'
import LlmRuntime, { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import * as ApiKey from '@deepseek-ai/dsh-llm-deepseek-api-key'
import { SessionId, type TurnEndReason } from '@deepseek-ai/dsh-session'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ExecuteCommand, ModelCatalogEntry } from '../../design/packages/dsh-runtime/src/protocol.ts'
import { modelInfo } from '../../harness/packages/llm/llm-deepseek/src/model-info.ts'
import { registerFiles } from './files.ts'
import { LocalOpenAI, localConfig, localProvider, type TurnImages } from './local-openai.ts'
import { selectedImages } from './local-images.ts'
import { registerLocalMcp } from './local-mcp.ts'

const provider = 'deepseek-official'
// Discovery is offline. The Harness checks the live deployment only on an explicit model run.
const connection = resolveAdapterOptions({})
const local = localConfig()
export const catalog: ModelCatalogEntry[] = connection.models.map(({ id }) => {
  const info = modelInfo(connection, provider, id)
  return {
    provider, provider_name: 'DeepSeek API', id, name: info.name,
    reasoning_options: (info.reasoning?.efforts ?? []).map(({ id, name }) => ({
      id, name, default: id === info.reasoning?.defaultEffort,
    })),
  }
})
if (local) catalog.push({
  provider: localProvider, provider_name: '本机 OpenAI 兼容服务', id: local.model, name: local.model,
})

export function writeFrame(frame: object) {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

// The daemon limits each JSONL event to 1 MiB. Tool previews can include a
// complete source file. Keep the original payload in the durable Harness log.
const previewLimit = 96 * 1024
function preview(text: string) {
  return text.length <= previewLimit ? text : text.slice(0, previewLimit) + '\n…'
}

function previewInput(args: string) {
  if (args.length <= previewLimit) return args
  return JSON.stringify({ preview: args.slice(0, previewLimit / 8) + '…' })
}

function sendText(send: (frame: object) => void, type: 'text' | 'thinking', text: string) {
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + previewLimit)
    const code = text.charCodeAt(end - 1)
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end--
    send({ type, content: text.slice(start, end) })
    start = end
  }
}

async function setup(ctx: Context, root: string, selectedProvider: string, images: TurnImages) {
  await ctx.plugin(LlmRuntime)
  if (selectedProvider === localProvider && local) {
    ctx.llm.registerAdapter([localProvider], new LocalOpenAI(local, images))
  } else {
    await ctx.plugin(DeepSeekAuth)
    await ctx.plugin(ApiKey, {})
  }
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {
    personaPrefix: 'You are a coding and design agent for OpenDesign. Follow the project brief and delivery format in the current user message.',
  })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  registerFiles(ctx, root)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
}

function describeError(error: unknown) {
  const detail = error as { code?: string; message?: string }
  const code = String(detail?.code || 'DSH_PROFILE_EXECUTION_FAILED')
  let message = String(detail?.message || 'DeepSeek Harness could not complete the request.')
  if (process.env.DEEPSEEK_API_KEY) message = message.replaceAll(process.env.DEEPSEEK_API_KEY, '[redacted]')
  return { code, message: preview(message) }
}

export async function execute(command: ExecuteCommand, signal: AbortSignal) {
  const sessionId = SessionId(command.resume_session_id ?? ('od-' + randomUUID()))
  const resumed = Boolean(command.resume_session_id)
  const send = (frame: object) => writeFrame({ v: 1, request_id: command.request_id, ...frame })
  const finish = (frame: object) => send({ type: 'result', session_id: sessionId, resume_rejected: false, ...frame })
  let started = false
  try {
    const home = process.env.DSH_HOME
    if (!home || !isAbsolute(home)) throw new Error('DSH_HOME must be an absolute path.')
    if (!/^od-[a-f0-9-]{36}$/i.test(sessionId)) throw new Error('Invalid session id.')
    const root = await realpath(command.cwd)
    if (root !== await realpath(process.cwd())) throw new Error('Workspace must match the agent working directory.')
    const dir = join(home, 'open-house-sessions')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, sessionId + '.json')
    const result = await withFileLock(file, async () => {
      const saved = resumed ? JSON.parse(await readFile(file, 'utf8')) : undefined
      if (resumed && (saved?.header?.id !== sessionId || saved.header.cwd !== root || !Array.isArray(saved.events))) {
        throw new Error('Saved session does not belong to this project.')
      }
      // Earlier snapshots only used the official route. Never send those to a
      // local server, or local history to a changed endpoint or official API.
      const previous = saved?.route as { provider: string; id: string; base?: string } | undefined
      const selected = command.model ?? previous ?? { provider, id: 'deepseek-flash' }
      const isLocal = selected.provider === localProvider
      if (isLocal && (!local || selected.id !== local.model)) {
        throw Object.assign(new Error('请检查本机模型设置 OPEN_HOUSE_LOCAL_BASE_URL 和 OPEN_HOUSE_LOCAL_MODEL，然后重新选择模型。'), { code: 'INVALID_CONFIG' })
      }
      if (resumed && ((previous?.provider ?? provider) !== selected.provider ||
        (isLocal && (previous?.base !== local?.base || previous?.id !== selected.id)))) {
        throw new Error('本机模型或服务地址已更改，请新建会话。')
      }
      if (!catalog.some(m => m.provider === selected.provider && m.id === selected.id)) {
        throw new Error('Choose a model from the OpenDesign model list.')
      }
      const selection = {
        provider: selected.provider, model: selected.id,
        ...(!isLocal && command.reasoning_effort ? { reasoningEffort: ReasoningEffortId(command.reasoning_effort) } : {}),
      }
      const ctx = new Context()
      try {
        if (command.local_images?.length && command.model?.provider !== localProvider) {
          throw new Error('图片仅供显式选择的本机模型使用。')
        }
        const images = await selectedImages(root, command.local_images ?? [], signal)
        const message = createUserMessage({
          content: [{ type: 'text', text: command.prompt }, ...images.blocks], source: { kind: 'user' },
        })
        await setup(ctx, root, selection.provider, { messageId: message.id, urls: images.urls })
        const data = resumed
          ? await ctx.sessionData.create(saved.header, { seed: saved.events })
          : await ctx.sessionData.create(sessionId, { cwd: root })
        const handle = await ctx.agents.createFromData(data, {
          mode: resumed ? 'restore' : 'create',
          agentOptions: selection,
          setup(scope) { installModelSelection(scope) },
        })
        const { agent } = handle
        const cancel = () => agent.cancel({ kind: 'user' })
        try {
          started = true
          send({ type: 'session', session_id: sessionId, resumed })
          await agent.whenIdle()
          if (signal.aborted) return { status: 'cancelled' }
          if (!isLocal && !process.env.DEEPSEEK_API_KEY?.trim()) {
            throw Object.assign(new Error('请设置 OPEN_HOUSE_DEEPSEEK_API_KEY 后重启 Open House，或选择「本地模板 · 离线」。'), { code: 'MISSING_CREDENTIAL' })
          }
          if (command.model?.provider === localProvider && command.mcp_servers.length) {
            await registerLocalMcp(ctx, command.mcp_servers, signal)
            signal.throwIfAborted()
          }
          if (resumed && (command.model || command.reasoning_effort)) agent.model.select(selection)
          const names = new Map<string, string>()
          let reason: TurnEndReason | undefined
          ctx.on('agent/assistant-stream', ({ agent: sender, frame }) => {
            if (sender.session.id !== sessionId || frame.type !== 'chunk') return
            const { chunk } = frame
            if (chunk.type === 'text-delta') sendText(send, 'text', chunk.text)
            if (chunk.type === 'reasoning-delta') sendText(send, 'thinking', chunk.text)
          })
          ctx.on('session/event', (session, event) => {
            if (session.id !== sessionId) return
            if (event.type === 'tool/call') {
              const { callId, name, arguments: args } = event.data
              names.set(callId, name)
              send({ type: 'tool_call', call_id: callId, name, arguments: previewInput(args) })
            } else if (event.type === 'tool/result') {
              const block = event.data.message
              const output = block.content.map(item => item.type === 'text' ? item.text : '').join('')
              send({ type: 'tool_result', call_id: block.toolCallId, name: names.get(block.toolCallId) ?? 'tool',
                output: preview(output), is_error: Boolean(block.isError) })
            } else if (event.type === 'assistant/message' && event.data.usage) {
              const usage = event.data.usage
              send({ type: 'usage', provider: selection.provider, model: selection.model,
                input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
                cache_read_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens })
            } else if (event.type === 'turn/end') reason = event.data.reason
          })
          signal.addEventListener('abort', cancel, { once: true })
          agent.followup(message)
          await agent.whenIdle()
          await ctx.sessions.flush(agent.session)
          const route = { provider: selected.provider, id: selected.id, base: isLocal ? local?.base : undefined }
          const state = { route, header: agent.session.header, events: await agent.session.readEvents() }
          await writeFileAtomic(file, JSON.stringify(state), { mode: 0o600, dirMode: 0o700 })
          if (signal.aborted || reason?.kind === 'aborted') return { status: 'cancelled' }
          if (reason?.kind === 'error') throw reason.error
          if (reason?.kind !== 'completed' && reason?.kind !== 'max-tokens') {
            throw new Error('Model stopped before completing this turn: ' + (reason?.kind ?? 'no turn end'))
          }
          return { status: 'completed', stop_reason: reason.kind }
        } finally {
          signal.removeEventListener('abort', cancel)
          await handle.dispose()
        }
      } finally { await ctx.fiber.dispose() }
    })
    finish(result)
  } catch (error) {
    if (signal.aborted && started) return finish({ status: 'cancelled' })
    const rejected = resumed && !started
    const detail = describeError(error)
    if (rejected) detail.code = 'DSH_PROFILE_RESUME_REJECTED'
    finish({ status: 'failed', resume_rejected: rejected, error: detail })
  }
}
