/** Exercise the real launcher, Harness agent loop and OpenDesign frame parser
 * against a private, credential-free HTTP server bound only to loopback. */
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { link, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { tsImport } from '../../../design/node_modules/tsx/dist/esm/api/index.mjs'

const protocol = await tsImport('../../../design/apps/daemon/src/agent-protocol/dsh-profile/index.ts', import.meta.url)
const root = resolve(import.meta.dirname, '../../..')
const launcher = join(root, 'src/profile/dsh')
const model = { provider: 'local-openai', id: 'org/demo:4b' }
const event = data => 'data: ' + JSON.stringify(data) + '\r\n\r\n'
const chunk = (delta, finish_reason = null) => event({ choices: [{ index: 0, delta, finish_reason }] })
const done = 'data: [DONE]\r\n\r\n'
const sse = res => res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
const args = JSON.stringify({ file_path: 'site/index.html', content: '<h1>你好</h1>' })
const tool = value => ({ tool_calls: [{ index: 0, type: 'function', id: 'w1', function: { name: 'write', arguments: value } }] })

async function fixture(t, respond, hostname = '127.0.0.1') {
  const home = await mkdtemp(join(root, '.local/dsh-work/local-openai-'))
  const cwd = join(home, 'project')
  await mkdir(cwd)
  t.after(() => rm(home, { recursive: true, force: true }))
  const requests = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const part of req.setEncoding('utf8')) text += part
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(text) })
    respond(res, requests.length)
  })
  server.listen(0, hostname)
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const base = 'http://' + (hostname === '::1' ? '[::1]' : hostname) + ':' + server.address().port + '/v1'
  function run({ mode = '--stdio', address = base, id = model.id, prompt = 'First', session, selected = model, cancel = false, images } = {}) {
    return new Promise((resolveRun, reject) => {
      const env = { PATH: process.env.PATH, HOME: home, DSH_HOME: home, OPEN_HOUSE_LOCAL_BASE_URL: address, OPEN_HOUSE_LOCAL_MODEL: id }
      const child = execFile(launcher, ['--profile', 'open-design', mode], { cwd, env, timeout: 10000, killSignal: 'SIGKILL' },
        (error, stdout) => {
          if (error) return reject(error)
          if (mode === '--models') return resolveRun(protocol.parseDshProfileModelsOutput(stdout))
          parser.flush()
          resolveRun({ frames, result: frames.at(-1) })
        })
      if (mode === '--models') return
      const frames = []
      const send = command => child.stdin.write(JSON.stringify({ v: 1, request_id: 'http', ...command }) + '\n')
      const parser = protocol.createDshProfileJsonlStream({
        onError: error => reject(new Error(error.message)),
        onFrame(frame) {
          frames.push(frame)
          if (cancel && frame.type === 'text') {
            cancel = false
            send({ type: 'cancel' })
          }
        },
      })
      child.stdout.on('data', data => parser.feed(data))
      send({ type: 'execute', prompt, cwd, model: selected ?? undefined, resume_session_id: session, mcp_servers: [], local_images: images })
    })
  }
  return { run, requests, base, cwd }
}

test('discovery is offline, explicit and limited to literal loopback endpoints', async t => {
  const { run, requests, base } = await fixture(t, res => res.end())
  const mode = '--models'
  const models = await run({ mode })
  assert.ok(models.some(m => m.provider === 'deepseek-official'))
  assert.ok(models.some(m => m.provider === 'local' && m.id === 'template'))
  assert.ok(models.some(m => m.provider === model.provider && m.id === model.id))
  for (const address of ['', base + '/', base + '?q', 'http://localhost:80/v1', 'http://127.0.0.2:80/v1',
    'http://127.0.0.1:0/v1', 'http://[::1]:65536/v1', 'http://127.0.0.1:80/v1#ignored']) {
    assert.ok(!(await run({ mode, address })).some(m => m.provider === model.provider), address)
  }
  for (const id of ['', 'model name', 'a'.repeat(187)]) {
    assert.ok(!(await run({ mode, id })).some(m => m.provider === model.provider))
  }
  assert.equal((await run({ address: base + '/' })).result.error.code, 'INVALID_CONFIG')
  assert.equal((await run({ id: 'other' })).result.error.code, 'INVALID_CONFIG')
  assert.equal(requests.length, 0)
})

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AfwD/2Q=='
const webp = 'UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='

test('explicit images use native user blocks, stay available through tools, and never replay on future turns', async t => {
  const { cwd, requests, run } = await fixture(t, (res, n) => {
    sse(res)
    if (n === 1) res.end(chunk(tool(args), 'tool_calls') + done)
    else res.end(chunk({ content: 'ok' }, 'stop') + done)
  })
  await mkdir(join(cwd, 'assets'))
  const files = [
    ['assets/pixel.png', 'png', png], ['a.jpg', 'jpeg', jpeg], ['b.jpeg', 'jpeg', jpeg], ['c.webp', 'webp', webp],
  ]
  for (const [path, , bytes] of files) await writeFile(join(cwd, path), Buffer.from(bytes, 'base64'))
  const first = await run({ images: files.map(f => f[0]) })
  assert.equal(first.result.status, 'completed', JSON.stringify(first.frames))
  assert.equal(requests.length, 2)
  for (const { body } of requests) {
    const parts = body.messages.find(m => m.role === 'user').content
    assert.deepEqual(parts, [
      { type: 'text', text: 'First' },
      ...files.map(([, format, bytes]) => ({ type: 'image_url', image_url: { url: 'data:image/' + format + ';base64,' + bytes } })),
    ])
  }
  const session = first.result.session_id
  const saved = await readFile(join(cwd, '../open-house-sessions', session + '.json'), 'utf8')
  assert.ok(saved.includes('"type":"image"') && saved.includes('"attachmentId":"sha256:'))
  assert.ok(!saved.includes(png) && !saved.includes(jpeg) && !saved.includes(webp))
  const next = await run({ prompt: 'Next', session, images: ['assets/pixel.png'] })
  assert.equal(next.result.status, 'completed', JSON.stringify(next.frames))
  assert.equal(requests[2].body.messages.find(m => m.role === 'user').content, 'First')
  assert.equal(requests[2].body.messages.at(-1).content.length, 2)
  await rm(join(cwd, 'assets/pixel.png'))
  const last = await run({ prompt: 'Last', session })
  assert.equal(last.result.status, 'completed', JSON.stringify(last.frames))
  assert.ok(!JSON.stringify(requests[3].body).includes('image_url'))
})

test('invalid images, links, traversal, excess files and non-local selections never reach HTTP', async t => {
  const { cwd, requests, run } = await fixture(t, res => res.writeHead(400).end())
  const bytes = Buffer.from(png, 'base64')
  await mkdir(join(cwd, 'assets'))
  await writeFile(join(cwd, 'assets/pixel.png'), bytes)
  await writeFile(join(cwd, '../outside.png'), bytes)
  await writeFile(join(cwd, 'big.png'), Buffer.concat([bytes, Buffer.alloc(1024 * 1024)]))
  await writeFile(join(cwd, 'fake.jpg'), bytes)
  await writeFile(join(cwd, 'truncated.png'), bytes.subarray(0, 36))
  await writeFile(join(cwd, '.hidden.png'), bytes)
  await symlink(join(cwd, '../outside.png'), join(cwd, 'link.png'))
  await symlink(join(cwd, '..'), join(cwd, 'linked-dir'))
  await link(join(cwd, '../outside.png'), join(cwd, 'hard.png'))
  for (const path of ['../outside.png', 'assets/../fake.jpg', join(cwd, 'assets/pixel.png'), 'https://invalid.test/a.png',
    'link.png', 'linked-dir/outside.png', 'hard.png', '.hidden.png', 'big.png', 'fake.jpg', 'truncated.png', 'missing.png']) {
    assert.equal((await run({ images: [path] })).result.status, 'failed', path)
  }
  for (const options of [
    { images: Array(5).fill('assets/pixel.png') },
    { images: ['assets/pixel.png'], selected: { provider: 'deepseek-official', id: 'deepseek-flash' } },
    { images: ['assets/pixel.png'], selected: null },
  ]) {
    assert.equal((await run(options)).result.type, 'protocol_error')
  }
  assert.equal(requests.length, 0)
})

test('split tool calls, actual project write, completion usage and persisted multi-turn history', async t => {
  const { run, requests, cwd } = await fixture(t, (res, n) => {
    if (n === 1) {
      sse(res)
      res.write(': heartbeat\r\n\r\n' + chunk({ role: 'assistant', reasoning_content: '先写页面' }))
      res.write(chunk(tool(args.slice(0, 23))))
      res.end(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(23) } }] }) + chunk({}, 'tool_calls') + done)
    } else if (n === 2) {
      sse(res)
      res.write(chunk({ content: '已' }))
      res.end(chunk({ content: '保存' }, 'stop') + event({
        choices: [], usage: { prompt_tokens: 17, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 2 } },
      }) + done)
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '第二轮' }, finish_reason: 'stop' }] }))
    }
  })
  const { frames, result } = await run()
  assert.equal(result.status, 'completed', JSON.stringify(frames))
  assert.equal(requests.length, 2)
  assert.equal(await readFile(join(cwd, 'site/index.html'), 'utf8'), '<h1>你好</h1>')
  assert.ok(frames.some(f => f.type === 'thinking' && f.content === '先写页面'))
  assert.deepEqual(frames.filter(f => f.type === 'text').map(f => f.content), ['已', '保存'])
  assert.ok(frames.some(f => f.type === 'tool_call' && f.name === 'write' && f.call_id === 'w1'))
  assert.ok(frames.some(f => f.type === 'tool_result' && f.call_id === 'w1' && !f.is_error))
  assert.ok(frames.some(f => f.type === 'usage' && f.provider === model.provider && f.model === model.id &&
    f.input_tokens === 15 && f.output_tokens === 5 && f.cache_read_tokens === 2))
  const calls = requests[1].body.messages
  assert.equal(calls.at(-2).tool_calls[0].function.arguments, args)
  assert.equal(calls.at(-1).role, 'tool')
  assert.equal(calls.at(-1).tool_call_id, 'w1')
  const session = result.session_id
  const next = await run({ prompt: 'Second', session, selected: null })
  assert.equal(next.result.status, 'completed', JSON.stringify(next.frames))
  assert.ok(next.frames.some(f => f.type === 'session' && f.resumed))
  assert.ok(next.frames.some(f => f.type === 'text' && f.content === '第二轮'))
  assert.equal(requests.length, 3)
  const messages = requests[2].body.messages
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.content), ['First', 'Second'])
  assert.equal(messages.at(-2).content, '已保存')
  for (const { url, method, headers, body } of requests) {
    assert.equal(method, 'POST')
    assert.equal(url, '/v1/chat/completions')
    assert.equal(headers.authorization, undefined)
    assert.equal(headers['x-api-key'], undefined)
    assert.equal(headers.cookie, undefined)
    assert.equal(body.model, model.id)
    assert.equal(body.stream, true)
    assert.ok(body.tools.some(t => t.type === 'function' && t.function.name === 'write' && t.function.parameters.properties.file_path))
  }
  const other = await fixture(t, res => res.end())
  assert.equal((await run({ session, address: other.base })).result.resume_rejected, true)
  assert.equal((await run({ session, selected: { provider: 'deepseek-official', id: 'deepseek-flash' } })).result.resume_rejected, true)
  assert.equal(other.requests.length, 0)
})

test('cancellation after a live token aborts the HTTP socket before stream end', async t => {
  let closed = false
  const { run } = await fixture(t, res => {
    res.once('close', () => { closed = true })
    sse(res)
    res.write(chunk({ content: 'first' }))
  })
  const { frames, result } = await run({ cancel: true })
  assert.equal(result.status, 'cancelled', JSON.stringify(frames))
  assert.ok(frames.some(f => f.type === 'text' && f.content === 'first'))
  assert.ok(closed)
})

test('IPv6 loopback works without credentials', async t => {
  const { run } = await fixture(t, res => {
    sse(res)
    res.end(chunk({ content: 'ok' }, 'stop') + done)
  }, '::1')
  const { frames, result } = await run()
  assert.equal(result.status, 'completed', JSON.stringify(frames))
})

test('redirects, HTTP errors and incomplete or malformed tool streams fail without writes', async t => {
  const cases = [
    ['HTTP_307', res => res.writeHead(307, { Location: '/redirect' }).end()],
    ['HTTP_503', res => res.writeHead(503).end('offline')],
    ['SERVER', res => sse(res).end(event({ error: { message: 'failed' } }))],
    ['MALFORMED_RESPONSE', res => sse(res).end('data: broken\n\n')],
    ['STREAM_CLOSED', res => sse(res).end(chunk(tool(args)))],
    ['INVALID_TOOL_ARGUMENTS', res => sse(res).end(chunk(tool('{'), 'tool_calls') + done)],
  ]
  for (const [code, respond] of cases) {
    const { run, requests, cwd } = await fixture(t, respond)
    const { frames, result } = await run()
    assert.equal(requests.length, 1)
    assert.equal(result.status, 'failed', JSON.stringify(frames))
    assert.equal(result.error.code, code, JSON.stringify(frames))
    assert.ok(!frames.some(f => f.type === 'tool_call'))
    await assert.rejects(readFile(join(cwd, 'site/index.html')), { code: 'ENOENT' })
  }
})
