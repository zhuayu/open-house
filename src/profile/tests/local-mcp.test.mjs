/** Real DSH + MCP exchanges on ephemeral loopback ports only. */
import '../../../tests/loopback-only.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { tsImport } from '../../../design/node_modules/tsx/dist/esm/api/index.mjs'

const protocol = await tsImport('../../../design/apps/daemon/src/agent-protocol/dsh-profile/index.ts', import.meta.url)
const root = resolve(import.meta.dirname, '../../..')
const launcher = join(root, 'src/profile/dsh')
const model = { provider: 'local-openai', id: 'demo' }
const name = 'mcp__catalog__lookup'
const tool = {
  name: 'lookup',
  description: 'Find a color by name',
  inputSchema: { type: 'object', properties: { color: { type: 'string' } }, required: ['color'] },
  annotations: { readOnlyHint: true },
}
const json = (res, body) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
const event = body => 'event: message\r\ndata: ' + JSON.stringify(body) + '\r\n\r\n'

async function fixture(t, scenario = 'success', host = '127.0.0.1') {
  const home = await mkdtemp(join(root, '.local/dsh-work/local-mcp-'))
  const cwd = join(home, 'project')
  await mkdir(cwd)
  t.after(() => rm(home, { recursive: true, force: true }))
  const models = [], mcp = []
  const stats = { closed: false, other: 0 }
  let cancel
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req.setEncoding('utf8')) raw += part
    if (req.url !== '/mcp' && req.url !== '/v1/chat/completions') {
      stats.other++
      return res.writeHead(400).end()
    }
    const body = JSON.parse(raw)
    if (req.url === '/v1/chat/completions') {
      models.push(body)
      if (models.length > 1 || scenario === 'text') {
        return json(res, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] })
      }
      const args = scenario === 'bad-args' ? { color: 3 } : { color: 'navy' }
      return json(res, { choices: [{ message: { tool_calls: [{
        type: 'function', id: 'tc1', function: { name, arguments: JSON.stringify(args) },
      }] }, finish_reason: 'tool_calls' }] })
    }
    mcp.push({ headers: req.headers, body, method: req.method })
    const id = body.id
    const reply = result => ({ jsonrpc: '2.0', id, result })
    if (body.method === 'initialize') {
      if (scenario === 'redirect') return res.writeHead(307, { Location: '/other' }).end()
      if (scenario === 'timeout') return
      res.setHeader('Mcp-Session-Id', 'local-test-session')
      return json(res, reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'catalog', version: '1' } }))
    }
    if (body.method === 'notifications/initialized') return res.writeHead(202).end()
    if (body.method === 'tools/list') {
      if (!body.params.cursor) {
        return json(res, reply({ nextCursor: 'second', tools: [
          { ...tool, name: 'unsafe', annotations: { readOnlyHint: false } },
          { ...tool, name: 'unannotated', annotations: {} },
          { ...tool, name: 'destructive', annotations: { readOnlyHint: true, destructiveHint: true } },
          { ...tool, name: 'external', annotations: { readOnlyHint: true, openWorldHint: true } },
          { ...tool, name: 'shell' },
        ] }))
      }
      return json(res, reply({ tools: [tool] }))
    }
    if (body.method !== 'tools/call') return res.writeHead(400).end()
    if (scenario === 'cancel') {
      res.once('close', () => { stats.closed = true })
      cancel()
      return
    }
    if (scenario === 'oversize') return json(res, reply({ content: [{ type: 'text', text: 'x'.repeat(530000) }] }))
    if (scenario === 'error') return json(res, reply({ isError: true, content: [{ type: 'text', text: 'unknown color' }] }))
    if (scenario === 'rpc') return json(res, { jsonrpc: '2.0', id, error: { code: -32602, message: 'bad lookup' } })
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=UTF-8' })
    res.write(event({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }))
    // A streamable response can remain open after delivering the matching id.
    res.write(event(reply({ content: [{ type: 'text', text: '#001f3f' }] })))
  })
  server.listen(0, host)
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const origin = 'http://' + (host === '::1' ? '[::1]' : host) + ':' + server.address().port
  const endpoint = { id: 'catalog', url: origin + '/mcp' }
  const run = ({ servers = [endpoint], selection = model, resume } = {}) => new Promise((resolveRun, reject) => {
    const env = {
      HOME: home, PATH: process.env.PATH, DSH_HOME: home,
      OPEN_HOUSE_LOCAL_MODEL: model.id, OPEN_HOUSE_LOCAL_BASE_URL: origin + '/v1',
    }
    const child = execFile(launcher, ['--profile', 'open-design', '--stdio'], {
      cwd, env, timeout: 10000, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error) return reject(error)
      const frames = []
      const parser = protocol.createDshProfileJsonlStream({
        onFrame: frame => frames.push(frame), onError: error => reject(Error(error.message)),
      })
      parser.feed(stdout)
      parser.flush()
      resolveRun({ frames, result: frames.at(-1), toolResult: frames.find(f => f.type === 'tool_result') })
    })
    const send = command => child.stdin.write(JSON.stringify({ v: 1, request_id: 'mcp', ...command }) + '\n')
    cancel = () => send({ type: 'cancel' })
    send({ type: 'execute', prompt: 'Look up navy', cwd, model: selection ?? undefined, mcp_servers: servers, resume_session_id: resume })
  })
  return { run, models, mcp, endpoint, stats }
}

test('read-only MCP discovery, paged catalog, session headers, SSE result and native Harness dispatch', async t => {
  const { run, models, mcp } = await fixture(t)
  const { frames, result, toolResult } = await run()
  assert.equal(result.status, 'completed', JSON.stringify(frames))
  assert.deepEqual(models[0].tools.map(t => t.function.name).filter(n => n.startsWith('mcp__')), [name])
  assert.deepEqual(mcp.map(r => r.body.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/list', 'tools/call'])
  assert.equal(mcp[1].body.id, undefined)
  for (const { method, headers } of mcp) {
    assert.equal(method, 'POST')
    assert.equal(headers.authorization, undefined)
    assert.equal(headers.cookie, undefined)
    assert.equal(headers['x-api-key'], undefined)
  }
  for (const { headers } of mcp.slice(1)) {
    assert.equal(headers['mcp-session-id'], 'local-test-session')
    assert.equal(headers['mcp-protocol-version'], '2025-06-18')
  }
  assert.deepEqual(mcp.at(-1).body.params, { name: 'lookup', arguments: { color: 'navy' } })
  assert.equal(toolResult.name, name)
  assert.equal(toolResult.is_error, false)
  assert.equal(toolResult.output, '#001f3f')
  assert.deepEqual(models[1].messages.at(-1), { role: 'tool', tool_call_id: 'tc1', content: '#001f3f' })
})

test('IPv6 and resumed sessions require an explicit model for MCP', async t => {
  const { run, models, mcp } = await fixture(t, 'text', '::1')
  const first = await run()
  assert.equal(first.result.status, 'completed')
  assert.equal(mcp.length, 4)
  const next = await run({ selection: null, resume: first.result.session_id })
  assert.equal(next.result.status, 'completed')
  assert.ok(!models[1].tools.some(t => t.function.name === name))
  assert.equal(mcp.length, 4)
})

test('invalid paths, extra config and duplicate IDs are rejected before any service call', async t => {
  const { run, mcp, models, endpoint } = await fixture(t)
  for (const candidate of [
    endpoint, { ...endpoint, url: endpoint.url + '/' }, { ...endpoint, url: endpoint.url + '?url=test' },
    { ...endpoint, url: 'http://localhost:80/mcp' }, { ...endpoint, url: 'http://127.0.0.1:65536/mcp' },
    { ...endpoint, command: 'disabled' }, { ...endpoint, headers: {} },
  ]) {
    const servers = [endpoint, candidate === endpoint ? candidate : { ...candidate, id: 'second' }]
    assert.equal((await run({ servers })).result.status, 'failed')
  }
  assert.equal(mcp.length, 0)
  assert.equal(models.length, 0)
})

test('redirects are rejected on initialization', async t => {
  const { run, mcp, stats } = await fixture(t, 'redirect')
  const { result } = await run()
  assert.equal(result.status, 'failed')
  assert.match(result.error.message, /HTTP 307/)
  assert.equal(mcp.length, 1)
  assert.equal(stats.other, 0)
})

test('schema violations, tool errors, JSON-RPC failures and size limits become Harness tool errors', async t => {
  for (const [scenario, expected] of [['bad-args', /参数无效/], ['error', /unknown color/], ['rpc', /bad lookup/], ['oversize', /512 KiB/]]) {
    const { run, mcp, models } = await fixture(t, scenario)
    const { toolResult, frames } = await run()
    assert.equal(toolResult?.is_error, true, JSON.stringify(frames))
    assert.match(toolResult.output, expected)
    assert.match(models[1].messages.at(-1).content, expected)
    assert.equal(mcp.length, scenario === 'bad-args' ? 4 : 5)
  }
})

test('cancel aborts the in-flight MCP socket', async t => {
  const { run, stats } = await fixture(t, 'cancel')
  assert.equal((await run()).result.status, 'cancelled')
  assert.ok(stats.closed)
})

test('unresponsive local services time out before model submission', async t => {
  const { run, models } = await fixture(t, 'timeout')
  const { result } = await run()
  assert.equal(result.status, 'failed')
  assert.match(result.error.message, /超时/)
  assert.equal(models.length, 0)
})
