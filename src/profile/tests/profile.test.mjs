import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { initializeProfile } from '../setup.mjs'
import { tsImport } from '../../../design/node_modules/tsx/dist/esm/api/index.mjs'

const root = resolve(import.meta.dirname, '../../..')
const launcher = join(root, 'src/profile/dsh')
const mock = new URL('provider.mjs', import.meta.url).href
const protocol = await tsImport('../../../design/apps/daemon/src/agent-protocol/dsh-profile/index.ts', import.meta.url)

async function setup(t) {
  const home = await mkdtemp(join(root, '.local/dsh-work/test-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await initializeProfile(home)
  const cwd = join(home, 'workspace')
  await mkdir(cwd)
  return (scenario, prompt, session, mode = '--stdio') => new Promise((resolveRun, reject) => {
    const env = {
      PATH: process.env.PATH, DSH_HOME: home, NODE_OPTIONS: '--import=' + mock, SCENARIO: scenario,
      DEEPSEEK_BASE_URL: 'http://127.0.0.1:1/test',
      ...(scenario === 'missing' ? {} : { OPEN_HOUSE_DEEPSEEK_API_KEY: 'test-fixture-only' }),
    }
    const child = execFile(launcher, ['--profile', 'open-design', mode], { cwd, env, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) return reject(error)
      try {
        const frames = []
        if (mode === '--models') frames.push({ models: protocol.parseDshProfileModelsOutput(stdout) })
        else if (mode === '--probe') frames.push(protocol.parseDshProfileProbeOutput(stdout))
        else {
          const parser = protocol.createDshProfileJsonlStream({
            onFrame: frame => frames.push(frame),
            onError: error => reject(new Error(error.message)),
          })
          parser.feed(stdout)
          parser.flush()
        }
        resolveRun({ frames, cwd, result: frames.at(-1) })
      } catch (err) { reject(err) }
    })
    if (mode !== '--stdio') return
    const envelope = { v: 1, request_id: 'unit' }
    child.stdin.write(JSON.stringify({ ...envelope, type: 'execute', prompt, cwd, resume_session_id: session, mcp_servers: [] }) + '\n')
    if (scenario === 'cancel') child.stdin.write(JSON.stringify({ ...envelope, type: 'cancel' }) + '\n')
    if (scenario === 'midstream') {
      let pending = ''
      child.stdout.on('data', chunk => {
        pending += chunk
        if (pending.includes('"type":"text"') && !pending.includes('"type":"result"')) {
          child.stdin.write(JSON.stringify({ ...envelope, type: 'cancel' }) + '\n')
          pending = ''
        }
      })
    }
    // Keep stdin open like the daemon until the one-shot child exits.
  })
}

test('offline model discovery and compatibility', async t => {
  const run = await setup(t)
  const probe = (await run('missing', null, null, '--probe')).result
  assert.equal(probe.protocol_version, 1)
  const models = (await run('missing', null, null, '--models')).result.models
  assert.ok(models.some(m => m.provider === 'deepseek-official'))
  assert.ok(models.some(m => m.provider === 'local' && m.id === 'template'))
})

test('the agent launcher routes the offline option to the local template runtime', async t => {
  const home = await mkdtemp(join(root, '.local/dsh-work/local-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'workspace')
  await mkdir(cwd)
  const child = execFile(launcher, ['--profile', 'open-design', '--stdio', '--local-template'], {
    cwd, env: { PATH: process.env.PATH, DSH_HOME: home }, timeout: 5000,
  })
  const closed = once(child, 'close')
  const events = []
  const session = protocol.attachDshProfileSession({
    child, cwd, requestId: 'test', model: 'local/template', prompt: 'Reply with only: ok',
    send: (_, message) => events.push(message),
  })
  assert.equal((await closed)[0], 0)
  assert.equal(session.completedSuccessfully(), true, JSON.stringify(events))
  assert.ok(events.some(frame => frame.type === 'text_delta' && frame.delta === 'ok'))
})

test('DeepSeek Messages transport drives tool dispatch, streams usage and restores a session', async t => {
  const run = await setup(t)
  const { frames, result, cwd } = await run('write', 'First question')
  assert.equal(result.status, 'completed', JSON.stringify(frames))
  assert.ok(frames.some(f => f.type === 'tool_call' && f.name === 'write'))
  assert.ok(frames.some(f => f.type === 'tool_result' && !f.is_error), JSON.stringify(frames))
  assert.ok(frames.some(f => f.type === 'text' && f.content === 'Fixture response'))
  assert.ok(frames.some(f => f.type === 'usage' && f.output_tokens === 8))
  assert.equal(await readFile(join(cwd, 'site/index.html'), 'utf8'), '<h1>Open House</h1>')
  const next = await run('resume', 'Second question', result.session_id)
  assert.equal(next.result.status, 'completed', JSON.stringify(next.frames))
  assert.equal(next.frames[1].resumed, true)
})

test('the file tool rejects a write outside the project and reports the denial to the model', async t => {
  const { frames, cwd } = await (await setup(t))('escape', 'Test file access')
  assert.ok(frames.some(f => f.type === 'tool_result' && f.is_error), JSON.stringify(frames))
  await assert.rejects(readFile(join(cwd, '../outside.html')), { code: 'ENOENT' })
})

test('a file larger than the daemon frame limit is written without truncating project contents', async t => {
  const { result, cwd } = await (await setup(t))('large', 'Create a large file')
  assert.equal(result.status, 'completed')
  assert.equal((await readFile(join(cwd, 'site/index.html'))).length, 1100000)
})

test('missing credentials, rejected resume and cancellation are explicit', async t => {
  const run = await setup(t)
  assert.equal((await run('missing', 'No credentials')).result.error.code, 'MISSING_CREDENTIAL')
  assert.equal((await run('missing', 'Resume', 'invalid-id')).result.resume_rejected, true)
  assert.equal((await run('cancel', 'Cancel')).result.status, 'cancelled')
  assert.equal((await run('midstream', 'Cancel after a text delta')).result.status, 'cancelled')
})
