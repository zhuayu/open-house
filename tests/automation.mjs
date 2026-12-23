// A disposable, loopback-only instance. Pass --scheduled for an additional
// real timer tick on the next minute boundary. No live service is targeted.
import './loopback-only.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { base, sandbox } from './sandbox.mjs'

const scheduled = process.argv[2] === '--scheduled'
assert.deepEqual(process.argv.slice(2), scheduled ? ['--scheduled'] : [])
assert.equal(base, 'http://127.0.0.1:17574')
const agentId = 'deepseek-harness'
const model = 'local/template'
const projectId = 'automation-' + randomUUID()
const project = '/api/projects/' + projectId
const name = '离线简报 ' + projectId
const prompt = title => `做一个蓝色的品牌网站，标题为${title}，副标题为本机自动化验收。`
const instance = await sandbox()

async function request(path, method = 'GET', data, expected = 200) {
  const url = new URL(path, base)
  assert.equal(url.origin, base)
  assert.match(url.pathname, /^\/api\/(daemon\/status|agents|projects|memory|routines|runs)(\/|$)/)
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (response.status !== expected) {
    throw new Error(`${method} ${path}: expected ${expected}, got ${response.status} ${(await response.text()).slice(0, 320)}`)
  }
  if (expected === 204) return
  return response.headers.get('content-type')?.includes('application/json')
    ? response.json() : response.text()
}

async function verifySandbox() {
  const status = await request('/api/daemon/status')
  assert.equal(status.bindHost, '127.0.0.1')
  assert.equal(status.port, 17457)
  assert.equal(status.dataDir, resolve(import.meta.dirname, '../.local/qa-' + instance.id, 'data'))
  assert.equal(await realpath(status.dataDir), join(instance.dir, 'data'))
  const config = JSON.parse(await readFile(join(status.dataDir, 'app-config.json'), 'utf8'))
  assert.equal(config.agentId, agentId)
  assert.equal(config.agentModels[agentId].model, model)
  const agent = (await request('/api/agents')).agents.find(a => a.id === agentId)
  assert.equal(agent.path, resolve(import.meta.dirname, '../src/profile/dsh'))
  assert.ok(agent.available && agent.models.some(item => item.id === model))
}

async function memoryApi() {
  const path = '/api/memory'
  const id = 'project_' + instance.id
  const detail = path + '/' + id
  const original = await request(path)
  assert.equal(original.rootDir, join(instance.dir, 'data/memory'))
  assert.equal(original.enabled, true)
  assert.equal(original.chatExtractionEnabled, false)
  assert.deepEqual(original.entries, [])
  const draft = { id, name, description: '临时样例', type: 'project', body: '使用青色和白色。' }
  await request(detail, 'GET', undefined, 404)
  const { entry } = await request(path, 'POST', draft)
  assert.equal(entry.id, id)
  assert.equal(entry.source, 'manual')
  assert.equal((await request(detail)).entry.body.trim(), draft.body)
  const next = { ...draft, body: '使用蓝色和白色。' }
  await request(detail, 'PUT', next)
  const changed = await request(path + '/tree/' + id, 'PATCH', { name: '颜色 ' + instance.id, type: 'reference' })
  assert.equal(changed.entry.body.trim(), next.body)
  const { tree } = await request(path + '/tree')
  assert.equal(tree.find(node => node.id === id)?.path, '/reference/' + id)
  const index = (await request(path)).index
  assert.ok(index.includes(changed.entry.name) && index.split(id + '.md').length === 2)
  const compose = async () => (await request(path + '/system-prompt')).body
  assert.ok((await compose()).includes(next.body))
  await request(path + '/index', 'PUT', { index: original.index })
  assert.equal(await compose(), '')
  assert.equal((await request(detail)).entry.body.trim(), next.body)
  await request(path + '/index', 'PUT', { index })
  assert.ok((await compose()).includes(next.body))
  await request(path + '/config', 'PATCH', { enabled: false })
  assert.equal(await compose(), '')
  await request(path + '/config', 'PATCH', { enabled: true })
  assert.ok((await compose()).includes(next.body))
  assert.ok((await request(detail, 'DELETE')).ok)
  await request(detail, 'GET', undefined, 404)
  assert.deepEqual((await request(path)).entries, [])
  assert.equal(await compose(), '')
  console.log('✓ 记忆 API 新建、修改、分类、索引移除与恢复、总开关和删除')
}

async function finished(path, trigger) {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const { runs } = await request(path + '/runs')
    const record = runs.find(run => run.trigger === trigger)
    if (record && record.status !== 'running') {
      assert.equal(record.status, 'succeeded', record.error || record.summary)
      assert.ok(record.completedAt >= record.startedAt)
      assert.equal(record.projectId, projectId)
      assert.ok(record.conversationId && record.agentRunId)
      return record
    }
    await delay(150)
  }
  throw new Error(`No terminal history entry for ${trigger}`)
}

async function checkOutput(record, file, title) {
  const run = '/api/runs/' + record.agentRunId
  const agentRun = await request(run)
  assert.equal(agentRun.agentId, agentId)
  assert.equal(agentRun.status, 'succeeded')
  assert.match(await request(run + '/events'), /render_template/)
  const chat = project + '/conversations/' + record.conversationId
  const { messages } = await request(chat + '/messages')
  assert.ok(messages.some(m => m.role === 'user' && m.content === prompt(title)))
  assert.ok(messages.some(m => m.role === 'assistant'))
  const html = await request(project + '/files/' + file)
  assert.ok(html.includes(title), 'Expected title in ' + file)
  console.log(`✓ ${record.trigger} → ${agentId} ${model} → ${file}「${title}」，运行历史 ${record.status}`)
  return html
}

async function automation() {
  const created = await request('/api/projects', 'POST', {
    id: projectId, name, conversationId: randomUUID(), conversationMode: 'chat',
    projectLocationId: 'default', metadata: { kind: 'prototype' },
  })
  assert.equal(created.project.id, projectId)
  assert.ok(!created.project.workspaceId && !created.project.metadata?.baseDir)
  const { routine } = await request('/api/routines', 'POST', {
    name, agentId, enabled: false, target: { mode: 'reuse', projectId },
    schedule: { kind: 'hourly', minute: 17 }, prompt: prompt('北岸书屋'),
  }, 201)
  assert.equal(routine.agentId, agentId)
  assert.equal(routine.enabled, false)
  const path = '/api/routines/' + routine.id
  assert.deepEqual((await request(path + '/runs')).runs, [])
  const started = await request(path + '/run', 'POST', {}, 202)
  const manual = await finished(path, 'manual')
  assert.equal(manual.id, started.run.id)
  assert.equal(manual.agentRunId, started.agentRunId)
  assert.equal(manual.conversationId, started.conversationId)
  const original = await checkOutput(manual, 'index.html', '北岸书屋')
  const history = [manual]
  if (scheduled) {
    await verifySandbox()
    // Allow time for the PATCH to arrive before the target minute starts.
    const due = Math.ceil((Date.now() + 2500) / 60000) * 60000
    const enabled = await request(path, 'PATCH', {
      enabled: true, prompt: prompt('海风书局'),
      schedule: { kind: 'hourly', minute: new Date(due).getMinutes() },
    })
    assert.equal(enabled.routine.nextRunAt, due)
    console.log('等待隔离沙箱定时器', new Date(due).toISOString())
    await delay(Math.max(0, due - Date.now()))
    const timed = await finished(path, 'scheduled')
    await request(path, 'PATCH', { enabled: false })
    assert.ok(timed.startedAt >= due - 1000)
    assert.notEqual(timed.agentRunId, manual.agentRunId)
    assert.notEqual(timed.conversationId, manual.conversationId)
    history.unshift(timed)
    await checkOutput(timed, 'index-2.html', '海风书局')
    assert.equal(await request(project + '/files/index.html'), original)
  }
  const latest = (await request(path)).routine
  assert.equal(latest.enabled, false)
  assert.equal(latest.nextRunAt, null)
  assert.equal(latest.lastRun.runId, history[0].id)
  assert.equal(latest.lastRun.status, 'succeeded')
  assert.deepEqual((await request(path + '/runs')).runs, history)
  assert.deepEqual((await request(path + '/runs?limit=1')).runs, history.slice(0, 1))
  await request(path, 'DELETE', undefined, 204)
  await request(path, 'GET', undefined, 404)
  assert.ok((await request(project, 'DELETE')).ok)
  await request(project, 'GET', undefined, 404)
  console.log('✓ 历史倒序、最近一次、数量限制、暂停状态和对象清理')
}

try {
  await verifySandbox()
  await memoryApi()
  await automation()
} finally {
  await instance.close()
  await assert.rejects(realpath(instance.dir), { code: 'ENOENT' })
  console.log('✓ 沙箱已停止并删除')
}
