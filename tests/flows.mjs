// Run after building Open House. Uses the supplied local server plus two
// isolated stores to avoid writing to the real memory index or running an agent.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import * as memory from '../design/apps/daemon/dist/memory.js'
import * as systems from '../design/apps/daemon/dist/design-systems/index.js'

const base = process.argv[2]
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+\/?$/,
  'Usage: node tests/flows.mjs http://127.0.0.1:<port>')
const { origin } = new URL(base)
const JSZip = createRequire(new URL('../design/apps/daemon/package.json', import.meta.url))('jszip')
const key = randomUUID().replaceAll('-', '')
const id = 'flows-' + key
const projectPath = '/api/projects/' + id
const title = 'Flow ' + key
const first = `# ${title}\n\n## Palette\n\n- Sea: #174855\n`
const second = first.replace('#174855', '#286939')
const local = await realpath(join(import.meta.dirname, '..', '.local'))
const journal = join(local, id + '.json')
const pending = new Set()
let count = 0

// Persist paths while the service is in use. If it restarts unexpectedly,
// keep the exact ids for cleanup instead of guessing from a project list.
async function track(path) {
  pending.add(path)
  await writeFile(journal, JSON.stringify({ id, origin, pending: [...pending] }), { mode: 0o600 })
}

async function request(path, method = 'GET', data, expected = 200) {
  const url = new URL(path, origin)
  assert.equal(url.origin, origin)
  assert.ok(url.pathname.startsWith('/api/'))
  if (url.pathname.startsWith('/api/routines')) {
    assert.match(url.pathname, /^\/api\/routines(?:\/routine-[\da-f-]+(?:\/runs)?)?$/)
    if (method === 'POST') assert.equal(url.pathname, '/api/routines')
    if (method === 'POST' || method === 'PATCH') assert.equal(data.enabled, false)
  }
  if (method === 'DELETE') assert.ok(pending.has(path))
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (response.status !== expected) {
    throw new Error(`${method} ${path}: wanted ${expected}, got ${response.status} ${(await response.text()).slice(0, 320)}`)
  }
  count++
  return response
}

async function json(...args) {
  return (await request(...args)).json()
}

async function remove(path, expected = 200) {
  const response = await request(path, 'DELETE', undefined, expected)
  if (expected === 200) assert.ok((await response.json()).ok)
  await json(path, 'GET', undefined, 404)
  pending.delete(path)
  if (pending.size === 0) await rm(journal)
  else await writeFile(journal, JSON.stringify({ id, origin, pending: [...pending] }))
}

async function checkRoutine() {
  const target = { mode: 'reuse', projectId: id }
  const name = 'paused-' + key
  const schedule = { kind: 'weekly', weekday: 2, time: '14:30', timezone: 'Asia/Shanghai' }
  const { routine } = await json('/api/routines', 'POST', {
    name, target, schedule, prompt: '本地暂停草稿', enabled: false,
  }, 201)
  assert.match(routine.id, /^routine-[\da-f-]+$/)
  const path = '/api/routines/' + routine.id
  await track(path)
  const paused = item => {
    assert.equal(item.enabled, false)
    assert.equal(item.nextRunAt, null)
    assert.equal(item.lastRun, null)
    assert.deepEqual(item.target, target)
  }
  try {
    paused(routine)
    assert.deepEqual(routine.schedule, schedule)
    const patch = { schedule: { kind: 'hourly', minute: 37 }, prompt: '已编辑的暂停草稿', enabled: false }
    paused((await json(path, 'PATCH', patch)).routine)
    await json(path, 'PATCH', { enabled: false, schedule: { kind: 'hourly', minute: 60 } }, 400)
    const saved = (await json(path)).routine
    paused(saved)
    assert.deepEqual(saved.schedule, patch.schedule)
    assert.equal(saved.prompt, patch.prompt)
    assert.deepEqual((await json(path + '/runs')).runs, [])
    console.log('✓ 暂停自动化的周计划、按小时修改、拒绝无效分钟，运行记录为零')
  } finally {
    const current = (await json(path)).routine
    assert.equal(current.name, name)
    assert.equal(current.target.projectId, id)
    await remove(path, 204)
  }
}

async function checkLibrary() {
  // Unique bytes prevent a content-hash match with an existing library item.
  const upload = { filename: id + '.txt', text: '临时配色说明 ' + key, mime: 'text/plain' }
  const ingest = tags => json('/api/library/ingest', 'POST', { ...upload, tags })
  const { asset, deduped } = await ingest(['sample'])
  assert.equal(deduped, false)
  assert.match(asset.id, /^[\da-f-]+$/)
  const path = '/api/library/assets/' + asset.id
  await track(path)
  let copy
  try {
    assert.equal(asset.storage, 'owned')
    assert.ok(!Object.hasOwn(asset, 'filePath'))
    const again = await ingest(['sample', 'palette'])
    assert.ok(again.deduped)
    assert.equal(again.asset.id, asset.id)
    assert.deepEqual(again.asset.tags.toSorted(), ['palette', 'sample'])
    assert.equal(await (await request(path + '/raw')).text(), upload.text)
    const { relPath } = await json(path + '/apply', 'POST', { projectId: id, dir: 'references' })
    assert.match(relPath, /^references\/[a-f\d]{12}\.txt$/)
    copy = projectPath + '/files/' + relPath
    assert.equal(await (await request(copy)).text(), upload.text)
  } finally {
    const current = (await json(path)).asset
    assert.equal(current.id, asset.id)
    assert.equal(current.contentHash, asset.contentHash)
    assert.equal(await (await request(path + '/raw')).text(), upload.text)
    await remove(path)
  }
  assert.equal(await (await request(copy)).text(), upload.text)
  console.log('✓ 资料库导入、去重、标签合并、应用到项目，删除原件后副本仍在')
}

async function checkDesignSystem() {
  const { designSystem: created } = await json('/api/design-systems', 'POST', {
    title, body: first, status: 'draft', surface: 'web', category: 'Custom',
  }, 201)
  assert.match(created.id, /^user:[\w-]+$/)
  const path = '/api/design-systems/' + encodeURIComponent(created.id)
  await track(path)
  try {
    const original = (await json(path)).designSystem
    assert.ok(original.canMutate)
    assert.equal(original.status, 'draft')
    assert.equal(original.body, first)
    await json(path, 'PATCH', { body: second, category: 'Editorial' })
    const edited = (await json(path)).designSystem
    assert.equal(edited.body, second)
    assert.equal(edited.category, 'Editorial')
    assert.equal(edited.status, 'draft')
    assert.ok((await json(path + '/files')).files.some(f => f.path === 'DESIGN.md'))
    assert.equal((await json(path + '/file?path=DESIGN.md')).file.content, second)
    assert.deepEqual((await json(path + '/revisions')).revisions, [])
    const archive = await request(path + '/archive')
    const zip = await JSZip.loadAsync(await archive.arrayBuffer(), { checkCRC32: true })
    assert.equal(await zip.file('DESIGN.md').async('string'), second)
    assert.ok((await zip.file('SKILLS.md').async('string')).includes(title))
    console.log('✓ 设计体系草稿、手动修改、文件、修订列表和带使用说明的 ZIP')
  } finally {
    const current = (await json(path)).designSystem
    assert.equal(current.id, created.id)
    assert.equal(current.title, title)
    assert.ok(!current.workspaceId)
    await remove(path, 204)
  }
}

async function checkProjectKinds() {
  // The project chips in the web client are computed from kind and intent.
  // Never route these metadata-only changes through a generation endpoint.
  for (const [kind, intent] of [
    ['deck'], ['brand'], ['image'], ['video'], ['audio'],
    ['prototype', 'web-clone'], ['prototype', 'live-artifact'], ['prototype'],
  ]) {
    await json(projectPath, 'PATCH', { metadata: { kind, intent } })
    const { project } = await json(projectPath)
    assert.equal(project.metadata.kind, kind)
    assert.equal(project.metadata.intent ?? undefined, intent)
  }
  console.log('✓ 八组项目类别元数据互换、回读及清除旧意图')
}

async function checkRevisions(root) {
  // Provide the proposal directly to the daemon module. No generation job.
  const { id } = await systems.createUserDesignSystem(root, { title, body: first })
  const read = () => systems.readDesignSystem(root, id, { idPrefix: 'user:' })
  const propose = () => systems.createUserDesignSystemRevision(root, id, {
    baseBody: first, proposedBody: second, feedback: '更新配色',
  })
  for (const status of ['rejected', 'accepted']) {
    const revision = await propose()
    assert.equal(revision.status, 'pending')
    assert.equal(await read(), first)
    const changed = await systems.updateUserDesignSystemRevisionStatus(root, id, revision.id, status)
    assert.equal(changed.status, status)
    assert.equal(await read(), status === 'accepted' ? second : first)
  }
  const history = await systems.listUserDesignSystemRevisions(root, id)
  assert.deepEqual(history.map(r => r.status).sort(), ['accepted', 'rejected'])
  const stale = await systems.createUserDesignSystemRevision(root, id, {
    baseBody: second, proposedBody: first, feedback: '恢复上一版配色',
  })
  const manual = second + '\n保留刚保存的排版说明。\n'
  await systems.updateUserDesignSystem(root, id, { body: manual })
  await assert.rejects(
    systems.updateUserDesignSystemRevisionStatus(root, id, stale.id, 'accepted'),
    { code: 'DESIGN_SYSTEM_REVISION_CONFLICT' },
  )
  assert.equal(await read(), manual)
  assert.equal((await systems.readUserDesignSystemRevision(root, id, stale.id)).status, 'pending')
  assert.ok(await systems.deleteUserDesignSystem(root, id))
  assert.equal(await read(), null)
  console.log('✓ 隔离存储中的设计修订提议、拒绝、接受、历史和过期修订保护')
}

async function checkMemory(root) {
  const id = 'project_' + key
  const draft = { id, name: title, description: '临时项目配色', type: 'project', body: first }
  const created = await memory.upsertMemoryEntry(root, draft)
  assert.equal(created.source, 'manual')
  assert.equal(created.id, id)
  assert.ok((await memory.readMemoryIndex(root)).includes(id + '.md'))
  const updated = await memory.updateMemoryTreeNode(root, id, {
    name: title + ' Updated', type: 'reference', body: second,
  })
  assert.equal(updated.body.trim(), second.trim())
  const nodes = await memory.buildMemoryTree(root)
  assert.equal(nodes.find(node => node.id === id)?.path, '/reference/' + id)
  const index = await memory.readMemoryIndex(root)
  assert.ok(index.includes(updated.name) && index.split(id + '.md').length === 2)
  assert.ok((await memory.composeMemoryBody(root)).includes(updated.name))
  await memory.writeMemoryIndex(root, '')
  assert.equal(await memory.composeMemoryBody(root), '')
  assert.equal((await memory.readMemoryEntry(root, id)).name, updated.name)
  await memory.writeMemoryIndex(root, index)
  assert.ok((await memory.composeMemoryBody(root)).includes('#286939'))
  await memory.deleteMemoryEntry(root, id)
  assert.equal(await memory.readMemoryEntry(root, id), null)
  assert.ok(!(await memory.readMemoryIndex(root)).includes(id + '.md'))
  assert.deepEqual(await memory.listMemoryEntries(root), [])
  console.log('✓ 隔离存储中的手动记忆、编辑、分类移动、索引停用、恢复和删除')
}

function verify(project) {
  assert.ok(project.id === id && project.name === id)
  assert.ok(!project.workspaceId && !project.metadata?.baseDir)
}

const status = await json('/api/daemon/status')
assert.ok(status.ok && !status.shuttingDown && status.bindHost === '127.0.0.1')
assert.ok((await realpath(status.dataDir)).startsWith(local + sep), 'Expected isolated Open House data')
const temp = await mkdtemp(join(local, 'flows-'))
try {
  await checkMemory(join(temp, 'private'))
  await checkRevisions(join(temp, 'systems'))
} finally {
  await rm(temp, { recursive: true, force: true })
}
await checkDesignSystem()
await json(projectPath, 'GET', undefined, 404)
const { project } = await json('/api/projects', 'POST', {
  id, name: id, metadata: { kind: 'prototype' }, conversationId: randomUUID(),
  projectLocationId: 'default', conversationMode: 'chat',
})
verify(project)
await track(projectPath)
try {
  await checkRoutine()
  await checkLibrary()
  await checkProjectKinds()
} finally {
  verify((await json(projectPath)).project)
  await remove(projectPath)
}
assert.equal(pending.size, 0)
console.log(`本地流程通过，服务版本 ${status.version}，${count} 次请求。已清理所有测试对象并验证删除。`)
