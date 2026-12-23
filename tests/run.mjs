import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir, realpath, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'

const base = 'http://127.0.0.1:17573'
const projectId = 'house-run-' + randomUUID()
const conversationId = randomUUID()
const project = '/api/projects/' + projectId
const agentId = 'deepseek-harness'
const model = 'local/template'
const message = '做一个蓝色的品牌网站，标题为北岸书屋，副标题为沿着海风读好书。'

async function query(path, data, method = data ? 'POST' : 'GET') {
  const response = await fetch(base+path, {
    method, signal:AbortSignal.timeout(30000), redirect:'error',
    headers: data ? {'Content-Type':'application/json'} : {},
    body: data ? JSON.stringify(data) : undefined
  })
  const body = await response.text()
  if (!response.ok) throw Error(path + ' ' + response.status + ' ' + body.slice(0,500))
  return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(body) : body
}
const status = await query('/api/daemon/status')
assert.equal(await realpath(status.dataDir), resolve(import.meta.dirname,'../.local/runtime/data'))
const agent = (await query('/api/agents')).agents.find(a=>a.id===agentId)
assert.equal(agent.path, resolve(import.meta.dirname,'../src/profile/dsh'))
assert.ok(agent.available && agent.models.some(m=>m.id===model))
for (const selection of ['default', model]) {
  const result = await query('/api/test/connection', {mode:'agent',agentId,model:selection})
  assert.equal(result.ok, true, result.kind)
  console.log('✓ Harness 本机连接测试', selection)
}
async function turn(message, file, expected) {
  const {runId} = await query('/api/runs', {
    projectId, conversationId, agentId, model, message,
    assistantMessageId: randomUUID(), userMessageId:randomUUID(), clientRequestId:randomUUID(),
  })
  assert.ok(runId)
  const route = '/api/runs/' + runId
  const stream = await query(route+'/events')
  const result = await query(route)
  if (result.status !== 'succeeded') console.error(stream.slice(-1600))
  assert.equal(result.status,'succeeded')
  assert.match(stream,/render_template/)
  const preview = await query(project+'/preview-url?file='+file)
  assert.ok(preview.url.startsWith(project+'/preview/'))
  const content = await query(preview.url)
  assert.ok(content.includes(expected), 'Unexpected preview: '+content.slice(0,300))
  assert.ok(!content.includes('open_design_prompt_bundle'))
  console.log('✓',result.agentId,model,'→',file,expected)
}
const storage = resolve(status.dataDir,'dsh/open-house-local')
const localSessions = () => readdir(storage).catch(error=>{
  if (error.code === 'ENOENT') return []
  throw error
})
const existing = new Set(await localSessions())
const created = await query('/api/projects', { id:projectId, name:projectId, conversationId,
  projectLocationId:'default',conversationMode:'chat',metadata:{kind:'prototype'} })
assert.equal(created.project.id,projectId)
assert.ok(!created.project.workspaceId && !created.project.metadata?.baseDir)
try {
  await turn(message,'index.html','北岸书屋')
  await turn('标题改为海风书局，主色改为绿色。','index-2.html','海风书局')
  const {messages} = await query(project+'/conversations/'+conversationId+'/messages')
  assert.equal(messages.filter(m=>m.role==='assistant').length,2)
  const first = await query(project+'/preview-url?file=index.html')
  const original = await query(first.url)
  assert.ok(original.includes('北岸书屋') && !original.includes('海风书局'))
  console.log('✓ 两轮对话和文件均已持久化')
} finally {
  assert.equal((await query(project)).project.name,projectId)
  await query(project,null,'DELETE')
  for (const name of await localSessions()) {
    if (existing.has(name) || !/^local_[0-9a-f]{32}\.json$/.test(name)) continue
    const path = resolve(storage,name)
    const data = JSON.parse(await readFile(path,'utf8'))
    if (data.global?.cwd === resolve(status.dataDir,'projects',projectId)) await unlink(path)
  }
}
