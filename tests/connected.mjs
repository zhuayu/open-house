/** Full loopback only: OpenDesign HTTP API → DSH CLI → local model → project tools. */
import './loopback-only.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { base, sandbox } from './sandbox.mjs'

const agentId = 'deepseek-harness'
const modelId = 'org/demo:4b'
const model = 'local-openai/' + modelId
const projectId = 'connected-' + randomUUID()
const conversationId = randomUUID()
const project = '/api/projects/' + projectId
const first = '参考 Apple 设计系统，创建蓝色的北岸书屋主页。'
const second = '把主标题改为海风书局，保留配色。'
const html = '<!doctype html><html lang="zh"><meta charset="utf-8"><title>书店</title><style>h1{color:#0071e3}</style><h1>北岸书屋</h1></html>'
const file = { file_path: 'index.html' }
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const mcpCalls = []
function mcp(body,res) {
  mcpCalls.push(body.method)
  const params = body.params
  const reply = result => res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:body.id,result}))
  if(body.method==='initialize') return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'catalog',version:'1'}})
  if(body.method==='notifications/initialized') return res.writeHead(202).end()
  if(body.method==='tools/list') return reply({tools:[{
    name:'lookup',description:'Look up a book',annotations:{readOnlyHint:true,openWorldHint:false},
    inputSchema:{type:'object',properties:{title:{type:'string'}},required:['title']},
  }]})
  assert.equal(body.method,'tools/call')
  assert.deepEqual(params,{name:'lookup',arguments:{title:'潮汐'}})
  reply({content:[{type:'text',text:'馆藏 32 册'}]})
}
const calls = [
  ['search_design_resources', { kind: 'design-systems', query: 'apple' }],
  ['read_design_resource', { kind: 'design-systems', id: 'apple' }],
  ['write', { ...file, content: html }],
  '已保存书店主页。',
  ['read', file],
  ['edit', { ...file, old_string: '北岸书屋', new_string: '海风书局' }],
  '已更新主标题。',
  ['mcp__catalog__lookup', {title:'潮汐'}],
  ['read',{file_path:'task-input:attachments/attachment-002.txt'}],
  '馆藏 32 册。',
]
const requests = []
let failure
const packet = (delta, finish_reason = null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
const local = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers['x-api-key'], undefined)
    assert.equal(req.headers.cookie, undefined)
    let raw = ''
    for await (const chunk of req.setEncoding('utf8')) raw += chunk
    const body = JSON.parse(raw)
    if(req.url==='/mcp') return mcp(body,res)
    assert.equal(req.url, '/v1/chat/completions')
    assert.equal(body.model, modelId)
    assert.equal(body.stream, true)
    assert.equal(body.stream_options.include_usage, true)
    const index = requests.length
    requests.push(body)
    const action = index === 0 ? 'ok' : calls[index - 1]
    assert.ok(action, 'Unexpected model call ' + index)
    if (Array.isArray(action)) {
      const [name, args] = action
      const schema = body.tools.find(t => t.type === 'function' && t.function.name === name)?.function.parameters
      assert.ok(schema, 'Tool unavailable: ' + name)
      for (const key of Object.keys(args)) assert.ok(schema.properties[key], 'Missing tool parameter ' + key)
      const id = 'call_' + index
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(packet({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: '{' } }] }))
      res.write(packet({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args).slice(1) } }] }))
      res.write(packet({}, 'tool_calls'))
    } else {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(packet({ role: 'assistant', content: action[0] }))
      res.write(packet({ content: action.slice(1) }, 'stop'))
    }
    res.end('data: {"choices":[],"usage":{"prompt_tokens":33,"completion_tokens":7}}\n\ndata: [DONE]\n\n')
  } catch (error) {
    failure ??= error
    res.writeHead(400).end()
  }
})

async function query(path, data, method = data ? 'POST' : 'GET') {
  const url = new URL(path, base)
  assert.equal(url.origin, base)
  const response = await fetch(url, {
    method, signal: AbortSignal.timeout(30000), redirect: 'error',
    headers: data ? { 'Content-Type': 'application/json' } : {},
    body: data ? JSON.stringify(data) : undefined,
  })
  const body = await response.text()
  if (failure) throw failure
  if (!response.ok) throw Error(path + ' ' + response.status + ' ' + body.slice(0, 400))
  return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(body) : body
}

function output(index) {
  const history = requests[index + 1].messages
  const tool = history.at(-1)
  assert.equal(tool.role, 'tool')
  assert.equal(tool.tool_call_id, 'call_' + index)
  const previous = history.at(-2).tool_calls[0]
  assert.equal(previous.id, tool.tool_call_id)
  assert.deepEqual([previous.function.name, JSON.parse(previous.function.arguments)], calls[index - 1])
  return tool.content
}

async function turn(message, tools, expected, dir, attachments=[]) {
  const { runId } = await query('/api/runs', {
    projectId, conversationId, agentId, model, message, attachments,
    assistantMessageId: randomUUID(), userMessageId: randomUUID(), clientRequestId: randomUUID(),
  })
  assert.ok(runId)
  const route = '/api/runs/' + runId
  const stream = await query(route + '/events')
  const result = await query(route)
  assert.equal(result.status, 'succeeded', stream.slice(-900))
  assert.equal(result.agentId, agentId)
  for (const tool of tools) assert.ok(stream.includes(tool), 'Missing tool event ' + tool)
  const preview = await query(project + '/preview-url?file=index.html')
  assert.ok(preview.url.startsWith(project + '/preview/'))
  const content = await query(preview.url)
  assert.ok(content.includes(expected), 'Unexpected preview')
  assert.equal(await readFile(join(dir, 'data/projects', projectId, 'index.html'), 'utf8'), expected)
}

const instance = await sandbox({mcpIds:'catalog'})
try {
  local.listen(0, '127.0.0.1')
  await once(local, 'listening')
  const env = {
    OPEN_HOUSE_LOCAL_MODEL: modelId,
    OPEN_HOUSE_LOCAL_BASE_URL: 'http://127.0.0.1:' + local.address().port + '/v1',
  }
  const { config } = await query('/api/app-config')
  await query('/api/app-config', {
    ...config, agentCliEnv: { [agentId]: env }, agentModels: { [agentId]: { model } },
  }, 'PUT')
  const { agentCliEnv } = (await query('/api/app-config')).config
  assert.deepEqual(agentCliEnv[agentId], env)
  const agent = (await query('/api/agents')).agents.find(item => item.id === agentId)
  assert.equal(agent.path, resolve(import.meta.dirname, '../src/profile/dsh'))
  assert.ok(agent.available && agent.models.some(m => m.id === model), 'Local model missing from daemon catalog')
  assert.equal(requests.length, 0)
  const connection = await query('/api/test/connection', { mode: 'agent', agentId, model, agentCliEnv })
  assert.ok(connection.ok, connection.kind + ' ' + connection.detail)
  assert.equal(requests.length, 1)
  assert.match(requests[0].messages.at(-1).content, /only: ok/i)
  console.log('✓ 本机配置、模型列表与无密钥连接测试')
  const { project: created } = await query('/api/projects', {
    id: projectId, name: projectId, conversationId, projectLocationId: 'default',
    conversationMode: 'chat', metadata: { kind: 'prototype' },
  })
  assert.equal(created.id, projectId)
  assert.ok(!created.workspaceId && !created.metadata?.baseDir)
  await turn(first, ['search_design_resources', 'read_design_resource', 'write'], html, instance.dir)
  assert.equal(requests.length, 5)
  assert.ok(requests[1].messages.at(-1).content.includes(first))
  assert.equal(JSON.parse(output(1)).items[0].id, 'apple')
  assert.match(JSON.parse(output(2)).content, /Design System Inspired by Apple/)
  assert.equal(output(3), 'Saved index.html')
  console.log('✓ 检索和读取内置设计系统、写入 HTML、项目预览')
  await turn(second, ['read', 'edit'], html.replace('北岸书屋', '海风书局'), instance.dir)
  assert.equal(requests.length, 8)
  const replay = requests[5].messages
  assert.ok(replay.at(-1).content.includes(second))
  assert.ok(replay.some(m => m.role === 'user' && m.content.includes(first)))
  assert.ok(replay.some(m => m.role === 'assistant' && m.content === calls[3]))
  assert.ok(replay.some(m => m.role === 'tool' && m.tool_call_id === 'call_3'))
  assert.equal(output(5), html)
  assert.equal(output(6), 'Saved index.html')
  const { messages } = await query(project + '/conversations/' + conversationId + '/messages')
  assert.equal(messages.filter(m => m.role === 'assistant').length, 2)
  const sessions = await readdir(join(instance.dir, 'data/dsh/open-house-sessions'))
  assert.equal(sessions.filter(name => name.endsWith('.json')).length, 2, 'Connection check + one resumed project session')
  console.log('✓ 跨进程续聊、读取与局部修改同一 HTML、持久化和预览')
  await query(project+'/files',{name:'brief.txt',content:'周末读书会',overwrite:false})
  const form = new FormData()
  form.append('dir','assets')
  form.append('files',new Blob([Buffer.from(pixel,'base64')],{type:'image/png'}),'pixel.png')
  const upload = await fetch(base+project+'/upload',{method:'POST',body:form,redirect:'error'})
  assert.ok(upload.ok,'image upload '+upload.status)
  const imagePath = (await upload.json()).files[0].path
  assert.equal(imagePath,'assets/pixel.png')
  const url = 'http://127.0.0.1:' + local.address().port + '/mcp'
  const service={id:'catalog',enabled:true,transport:'http',url,authMode:'none'}
  const cfg=await query('/api/mcp/servers',{servers:[service,{...service,id:'excluded'}]},'PUT')
  assert.equal(cfg.servers.length,2)
  assert.equal(mcpCalls.length,0)
  await turn('查看这张图，并查询《潮汐》的馆藏。',['mcp__catalog__lookup'],html.replace('北岸书屋','海风书局'),instance.dir,[imagePath,'brief.txt'])
  assert.deepEqual(mcpCalls,['initialize','notifications/initialized','tools/list','tools/call'])
  assert.equal(requests.length,11)
  assert.equal(output(9),'周末读书会')
  assert.equal(output(8),'馆藏 32 册')
  const vision = requests[8].messages.at(-1).content
  assert.ok(Array.isArray(vision))
  assert.equal(vision.find(b=>b.type==='image_url')?.image_url.url,'data:image/png;base64,'+pixel)
  assert.ok(!requests[8].tools.some(t=>t.function.name.startsWith('mcp__excluded__')))
  console.log('✓ 项目图片上传、本机模型图像请求、MCP 服务筛选、只读工具发现与调用')
} finally {
  local.closeAllConnections()
  local.close()
  await instance.close()
}
