// Run explicitly with the local Open House daemon or web origin as argv[2].
// Message persistence uses the editor API. No agent, model or renderer is invoked.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'

const base = process.argv[2]
assert.match(base ?? '', /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/?$/,
  'Usage: node tests/features.mjs http://127.0.0.1:<port>')
const { origin } = new URL(base)
const projectId = `open-house-test-${randomUUID()}`
const project = `/api/projects/${projectId}`
const conversationId = randomUUID()
const conversation = `${project}/conversations/${conversationId}`
const name = `本地验收 ${projectId}`
let requests = 0

async function request(path, method = 'GET', data, expected = 200) {
  const url = new URL(path, origin)
  assert.equal(url.origin, origin)
  assert.ok(url.pathname.startsWith('/api/'))
  if (method !== 'GET') {
    assert.ok(url.pathname === project || url.pathname.startsWith(`${project}/`)
      || (method === 'POST' && url.pathname === '/api/projects' && data?.id === projectId))
  }
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  if (response.status !== expected) {
    const reason = (await response.text()).slice(0, 500)
    throw new Error(`${method} ${url.pathname}: expected ${expected}, got ${response.status} ${reason}`)
  }
  requests++
  return response
}

async function json(...args) {
  return (await request(...args)).json()
}

async function checkRuntime() {
  const status = await json('/api/daemon/status')
  assert.ok(status.ok && !status.shuttingDown)
  assert.ok(['127.0.0.1', '::1', 'localhost'].includes(status.bindHost))
  const root = await realpath(join(import.meta.dirname, '..'))
  const data = await realpath(status.dataDir)
  assert.ok(data.startsWith(root + sep), 'Refusing to test a data directory outside open-house')
  const health = await json('/api/health')
  const ready = await json('/api/ready')
  assert.ok(health.ok && ready.ok && ready.ready)
  assert.equal(health.version, status.version)
  assert.equal(ready.version, status.version)
  console.log(`✓ 本地服务 ${status.version} 已就绪`)
}

async function checkCatalogs() {
  const counts = {}
  for (const [route, key, sample] of [
    ['skills', 'skills', 'animate'],
    ['design-templates', 'designTemplates', 'dashboard'],
    ['design-systems', 'designSystems', 'apple'],
    ['plugins', 'plugins', 'od-default'],
    ['atoms', 'atoms'],
    ['automation-templates', 'templates'],
    ['prompt-templates', 'promptTemplates'],
  ]) {
    const path = `/api/${route}`
    const list = (await json(path))[key]
    assert.ok(Array.isArray(list) && list.length > 0, `Empty catalog: ${path}`)
    counts[key] = list.length
    const item = sample ? list.find(entry => entry.id === sample) : list[0]
    assert.ok(item?.id, `Missing ${sample} from ${path}`)
    const slug = route === 'prompt-templates'
      ? `${encodeURIComponent(item.surface)}/${encodeURIComponent(item.id)}`
      : encodeURIComponent(item.id)
    const detail = await json(`${path}/${slug}`)
    const record = detail.template ?? detail.promptTemplate ?? detail
    assert.equal(record.id, item.id, path)
    if (item.hasBody || route === 'design-systems') assert.ok(record.body?.trim(), path)
    if (route === 'prompt-templates') assert.ok(record.prompt?.trim(), path)
  }
  for (const path of ['/api/design-systems/apple/preview', '/api/skills/dashboard/example']) {
    const preview = await request(path)
    assert.match(preview.headers.get('content-type'), /^text\/html/)
    assert.match(await preview.text(), /<html\b/i)
  }
  console.log('✓ 本地目录、详情、模板和设计体系预览', counts)
}

async function checkConversations() {
  const { conversations } = await json(`${project}/conversations`)
  assert.deepEqual(conversations.map(c => c.id), [conversationId])
  const title = '界面方案'
  const edited = await json(conversation, 'PATCH', { title, sessionMode: 'plan' })
  assert.equal(edited.conversation.title, title)
  assert.equal(edited.conversation.sessionMode, 'plan')
  const message = { id: randomUUID(), role: 'user', content: '本地草稿，测试保存和分支', createOnly: true }
  const messagePath = `${conversation}/messages/${message.id}`
  await json(messagePath, 'PUT', message)
  await json(messagePath, 'PUT', { ...message, content: '重复保存' })
  const { messages } = await json(`${conversation}/messages`)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].content, message.content)
  const { conversation: fork } = await json(`${project}/conversations`, 'POST', {
    seedFromConversationId: conversationId, forkAfterMessageId: message.id, sessionMode: 'chat',
  })
  assert.notEqual(fork.id, conversationId)
  const branch = `${project}/conversations/${fork.id}`
  const copied = (await json(`${branch}/messages`)).messages
  assert.equal(copied[0].content, message.content)
  assert.notEqual(copied[0].id, message.id)
  assert.ok((await json(branch, 'DELETE')).ok)
  console.log('✓ 会话改名、模式切换、重复保存、分支及删除')
}

async function checkFiles() {
  const files = `${project}/files`
  const entry = 'index.html'
  const styles = 'assets/site.css'
  const css = 'body { color: #315842; }'
  const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${styles}"></head><body><h1>${name}</h1></body></html>`
  await json(`${project}/folders`, 'POST', { name: 'assets' })
  assert.ok((await json(`${project}/folders`)).folders.some(f => f.path === 'assets'))
  const first = await json(files, 'POST', { name: 'draft.html', content: html, overwrite: false })
  assert.ok(first.version?.id)
  const renamed = await json(`${files}/rename`, 'POST', { from: 'draft.html', to: entry })
  assert.equal(renamed.newName, entry)
  const missing = await json(`${project}/export/html`, 'POST', { fileName: entry }, 422)
  assert.equal(missing.error.details.kind, 'missing-local-dependency')
  await json(files, 'POST', { name: styles, content: css })
  await json(files, 'POST', { name: styles, content: 'duplicate', overwrite: false }, 409)
  assert.equal(await (await request(`${files}/${styles}`)).text(), css)
  const changed = html.replace(name, '第二版')
  await json(files, 'POST', { name: entry, content: changed, parentVersionId: first.version.id })
  const history = `${files}/${entry}/versions`
  const { versions } = await json(history)
  assert.ok(versions.length >= 2)
  const initial = `${history}/${first.version.id}`
  assert.equal((await json(initial)).content, html)
  assert.equal(await (await request(`${files}/${entry}`)).text(), changed)
  await json(`${initial}/restore`, 'POST', {})
  assert.equal(await (await request(`${files}/${entry}`)).text(), html)
  assert.ok((await json(files)).files.some(file => file.name === entry))
  const search = await json(`${project}/search?q=${projectId}`)
  assert.ok(search.matches.some(match => match.file === entry))
  console.log('✓ 文件夹、文件改名、覆盖保护、版本恢复和全文检索')

  const scope = await json(`${project}/preview-url?file=${entry}`)
  assert.ok(scope.opaqueOrigin && scope.url.startsWith(`${project}/preview/`))
  const preview = await request(scope.url)
  assert.equal(preview.headers.get('content-security-policy'), scope.csp)
  assert.ok((await preview.text()).includes(name))
  const stylesheet = new URL(styles, new URL(scope.url, origin))
  assert.equal(await (await request(stylesheet)).text(), css)
  const manifest = await json(`${project}/export/manifest`)
  assert.equal(manifest.entryFile, entry)
  assert.ok(manifest.files.some(file => file.name === styles && file.included))
  const exported = await request(`${project}/export/html`, 'POST', { fileName: entry })
  assert.equal(exported.headers.get('x-open-design-external-dependencies'), '0')
  const standalone = await exported.text()
  assert.ok(standalone.includes(name) && standalone.includes('#315842'))
  assert.ok(!standalone.includes(`href="${styles}"`))
  const archive = await request(`${project}/archive`)
  assert.match(archive.headers.get('content-type'), /application\/zip/)
  const zip = Buffer.from(await archive.arrayBuffer())
  assert.equal(zip.readUInt32LE(), 0x04034b50)
  assert.ok(zip.includes(entry) && zip.includes(styles))
  console.log('✓ 受限预览及资源加载、缺失依赖报错、单文件 HTML 和 ZIP 导出')

  const tabs = [entry, styles]
  await json(`${project}/tabs`, 'PUT', { tabs, active: entry })
  const newName = `${name} · 已改名`
  await json(project, 'PATCH', { name: newName })
  const reopened = await json(project)
  assert.equal(reopened.project.name, newName)
  assert.equal(reopened.project.designSystemId, 'apple')
  assert.equal(reopened.project.skillId, 'animate')
  const saved = await json(`${project}/tabs`)
  assert.deepEqual(saved.tabs, tabs)
  assert.equal(saved.active, entry)
  assert.ok((await json('/api/projects')).projects.some(p => p.id === projectId && p.name === newName))
  assert.equal((await json(`${conversation}/messages`)).messages.length, 1)
  console.log('✓ 项目改名后重新读取列表、详情、标签页与会话')
}

await checkRuntime()
await checkCatalogs()
await json(project, 'GET', undefined, 404)
const created = await json('/api/projects', 'POST', {
  id: projectId, name, conversationId, projectLocationId: 'default', conversationMode: 'chat',
  skillId: 'animate', designSystemId: 'apple', metadata: { kind: 'prototype' },
})
assert.equal(created.project.id, projectId)
assert.equal(created.project.name, name)
assert.equal(created.conversationId, conversationId)
assert.ok(!created.project.workspaceId && !created.project.metadata?.baseDir)
try {
  await checkConversations()
  await checkFiles()
} finally {
  const { project: current } = await json(project)
  assert.ok(current.id === projectId && current.name.includes(projectId))
  assert.ok(!current.workspaceId && !current.metadata?.baseDir)
  assert.ok((await json(project, 'DELETE')).ok)
  await json(project, 'GET', undefined, 404)
  console.log('✓ 仅清理本次临时项目', projectId)
}
console.log(`本地验收通过，共完成 ${requests} 次请求。`)
