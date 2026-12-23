/** Offline native-agent transport test. No model CLI, credentials or external service. */
import './loopback-only.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import { base, sandbox } from './sandbox.mjs'

const projectId = 'offline-agents-' + randomUUID()
const conversationId = randomUUID()
const messagesPath = '/api/projects/' + projectId + '/conversations/' + conversationId + '/messages'
const turns = ['claude', 'claude', 'codex', 'codex'].map((agentId, i) => ({
  agentId, message: '离线传输测试 ' + agentId + ' ' + (i + 1) + ' ' + randomUUID(),
  reply: '离线回执 ' + agentId + ' ' + (i + 1) + ' ' + randomUUID(),
  userMessageId: randomUUID(), assistantMessageId: randomUUID(), clientRequestId: randomUUID(),
}))

// Serialize this function into the isolated HOME. Only synthetic turn indexes
// and protocol verbs are recorded. No prompts, argv or environment snapshots.
async function fixture({ agent, turns, home, cwd, log, threadId }) {
  const fs = require('node:fs')
  const lines = require('node:readline')
  const argv = process.argv.slice(2)
  const print = frame => fs.writeSync(1, JSON.stringify(frame) + '\n')
  if (process.env.HOME !== home) process.exit(80)
  if (argv.includes('--version')) return console.log(agent === 'claude' ? 'claude-code 2.1.233 (Claude Code)' : 'codex-cli 0.149.1')
  if (argv.includes('--help')) return console.log(agent === 'claude' ? 'Usage: claude -p --input-format stream-json' : 'Usage: codex app-server')
  if (agent === 'claude' ? !argv.includes('-p') : !argv.includes('app-server')) return
  let transport = 'stream-json'
  function answer(text, resumed) {
    if (process.cwd() !== cwd) process.exit(81)
    const i = turns.findLastIndex(t => t.agentId === agent && text.includes(t.message))
    if (i < 0) process.exit(82)
    fs.appendFileSync(log, JSON.stringify({ agent, i, transport, resumed }) + '\n')
    return turns[i].reply
  }
  const input = lines.createInterface({ input: process.stdin, crlfDelay: Infinity })
  for await (const line of input) {
    const frame = JSON.parse(line)
    if (agent === 'claude') {
      if (frame.type !== 'user' || !argv.includes('stream-json')) process.exit(83)
      const text = answer(frame.message.content.map(part => part.text).join(''), argv.includes('--resume'))
      const session_id = argv[argv.indexOf(argv.includes('--resume') ? '--resume' : '--session-id') + 1]
      print({ type: 'system', subtype: 'init', session_id, model: 'offline' })
      print({ type: 'assistant', message: { id: 'offline', content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
      print({ type: 'result', subtype: 'success', is_error: false, result: text, session_id })
      process.exit(0)
    }
    if (frame.id === undefined) continue
    const respond = result => print({ id: frame.id, result })
    if (frame.method === 'initialize') respond({ userAgent: 'codex/0.149.1' })
    else if (frame.method === 'thread/start' || frame.method === 'thread/resume') {
      transport = frame.method
      if (transport === 'thread/resume' && frame.params.threadId !== threadId) process.exit(84)
      respond({ thread: { id: threadId, cwd } })
    } else if (frame.method === 'turn/start') {
      if (frame.params.threadId !== threadId) process.exit(85)
      const text = answer(frame.params.input.map(part => part.text).join(''), transport === 'thread/resume')
      const turnId = 'turn-1'
      const item = { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text }
      const notify = (method, data) => print({ method, params: { threadId, turnId, ...data } })
      respond({ turn: { id: turnId, status: 'inProgress' } })
      notify('turn/started', { turn: { id: turnId, status: 'inProgress' } })
      notify('item/started', { item: { ...item, text: '' } })
      notify('item/agentMessage/delta', { itemId: item.id, delta: text })
      notify('item/completed', { item })
      notify('turn/completed', { turn: { id: turnId, status: 'completed', error: null } })
    } else if (frame.method === 'model/list') respond({ data: [], nextCursor: null })
    else respond({})
  }
}

async function request(path, data, method = data ? 'POST' : 'GET') {
  const url = new URL(path, base)
  assert.equal(url.origin, 'http://127.0.0.1:17574')
  const res = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
  })
  assert.ok(res.ok, method + ' ' + path + ' HTTP ' + res.status)
  return res.headers.get('content-type')?.includes('application/json') ? res.json() : res.text()
}

async function verify(dir) {
  const home = join(dir, 'home')
  const cwd = join(dir, 'data/projects', projectId)
  const log = join(home, 'offline-turns.jsonl')
  const clients = join(home, 'offline-clients')
  await mkdir(clients)
  const agentCliEnv = {}
  for (const agent of ['claude', 'codex']) {
    const bin = join(clients, agent + '-fixture.cjs')
    const settings = { agent, home, cwd, turns, log, threadId: randomUUID() }
    const script = '#!/usr/bin/env node\n(' + fixture.toString() + ')(' + JSON.stringify(settings) + ')\n'
    await writeFile(bin, script, { mode: 0o700, flag: 'wx' })
    const configDir = join(home, '.' + agent)
    await mkdir(configDir, { recursive: true })
    agentCliEnv[agent] = agent === 'claude'
      ? { CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: configDir }
      : { CODEX_BIN: bin, CODEX_HOME: configDir }
  }
  await request('/api/app-config', { agentCliEnv }, 'PUT')
  const config = (await request('/api/app-config')).config
  assert.deepEqual(config.agentCliEnv, agentCliEnv)
  const created = await request('/api/projects', {
    id: projectId, name: projectId, conversationId, projectLocationId: 'default',
    conversationMode: 'chat', metadata: { kind: 'prototype' }, skipDiscoveryBrief: true,
  })
  assert.equal(created.project.id, projectId)
  assert.ok(!created.project.workspaceId && !created.project.metadata?.baseDir)
  for (const [index, turn] of turns.entries()) {
    const { agentId, message, reply, userMessageId, assistantMessageId, clientRequestId } = turn
    await request(messagesPath + '/' + userMessageId, {
      id: userMessageId, role: 'user', content: message, createdAt: Date.now(), createOnly: true,
    }, 'PUT')
    const { runId } = await request('/api/runs', {
      projectId, conversationId, agentId, message, currentPrompt: message, userMessageId, assistantMessageId, clientRequestId,
    })
    assert.ok(runId)
    const path = '/api/runs/' + runId
    const events = await request(path + '/events')
    const run = await request(path)
    assert.equal(run.agentId, agentId)
    assert.equal(run.status, 'succeeded', agentId + ' ' + run.status + ' ' + run.errorCode)
    assert.ok(events.includes(reply), 'Missing protocol reply in run events')
    const { messages } = await request(messagesPath)
    const user = messages.find(m => m.id === userMessageId)
    const assistant = messages.find(m => m.id === assistantMessageId)
    assert.equal(user?.role, 'user')
    assert.equal(user.content, message)
    assert.equal(assistant?.role, 'assistant')
    assert.equal(assistant.content, reply)
    console.log('✓ ' + agentId + ' 离线样例，第 ' + (index + 1) + ' 轮项目事件和消息已核对')
  }
  const { messages } = await request(messagesPath)
  assert.deepEqual(messages.map(m => m.id), turns.flatMap(t => [t.userMessageId, t.assistantMessageId]))
  const calls = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(calls, turns.map(({ agentId }, i) => ({
    agent: agentId, i, transport: i < 2 ? 'stream-json' : i === 2 ? 'thread/start' : 'thread/resume', resumed: i % 2 === 1,
  })))
  console.log('✓ 两种传输均已通过会话续接检查，切换代理后同一项目保留 8 条消息')
}

// Block unconfigured PATH launches even during QA startup. Only the absolute
// CLI overrides verified above can return a successful synthetic response.
const guards = await mkdtemp(resolve(import.meta.dirname, '../.local/qa-agents-'))
const original = process.env.PATH
try {
  for (const command of ['claude', 'codex']) {
    await writeFile(join(guards, command), '#!/usr/bin/env node\nprocess.exit(91)\n', { mode: 0o700, flag: 'wx' })
  }
  process.env.PATH = guards + delimiter + original
  const instance = await sandbox()
  try { await verify(instance.dir) }
  finally { await instance.close() }
} finally {
  process.env.PATH = original
  await rm(guards, { recursive: true, force: true })
}
