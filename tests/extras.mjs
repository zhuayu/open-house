// Run on Node 24 against an already-running local Open House server.
// Only temporary, locally managed projects and their own template are changed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import {
  emptySketchScene, parseSketchWorkspaceDocument,
  serializeExcalidrawSketchScene, sketchSceneHasContent,
} from '../design/apps/web/src/components/sketch-model.ts'

const base = process.argv[2]
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+\/?$/,
  'Usage: node tests/extras.mjs http://127.0.0.1:<port>')
const { origin } = new URL(base)
const JSZip = createRequire(new URL('../design/apps/daemon/package.json', import.meta.url))('jszip')
// One 1×1 RGB pixel in the fixture's brand color (#315842).
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwjHACAAGJAMzOqCVzAAAAAElFTkSuQmCC', 'base64')
const imagePath = 'assets/pixel.png'
const boardPath = 'board.sketch.json'
const css = ':root { --brand-color: #315842; --gap: 16px; } h1 { color: var(--brand-color); }'
const html = '<!doctype html><html><head><link href="site.css" rel="stylesheet"></head><body><h1>样板</h1></body></html>'
let requests = 0

async function request(path, method = 'GET', data, expected = 200) {
  const url = new URL(path, origin)
  assert.equal(url.origin, origin)
  assert.ok(url.pathname.startsWith('/api/'))
  const multipart = data instanceof FormData
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: data === undefined || multipart ? {} : { 'Content-Type': 'application/json' },
    body: multipart ? data : JSON.stringify(data),
  })
  if (response.status !== expected) {
    throw new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 400)}`)
  }
  requests++
  return response
}

async function json(...args) {
  return (await request(...args)).json()
}

async function withProject(metadata, run) {
  const id = `extras-${randomUUID()}`
  const path = `/api/projects/${id}`
  const verify = project => {
    assert.equal(project.id, id)
    assert.equal(project.name, id)
    assert.ok(!project.workspaceId && !project.metadata?.baseDir)
  }
  await json(path, 'GET', undefined, 404)
  const { project } = await json('/api/projects', 'POST', {
    id, name: id, metadata, conversationId: randomUUID(),
    projectLocationId: 'default', conversationMode: 'chat',
  })
  verify(project)
  try {
    await run({
      id, path,
      write: (name, content) => json(`${path}/files`, 'POST', { name, content }),
      read: async name => (await request(`${path}/files/${name}`)).text(),
    })
  } finally {
    verify((await json(path)).project)
    assert.ok((await json(path, 'DELETE')).ok)
    await json(path, 'GET', undefined, 404)
  }
}

async function checkAssets({ path }) {
  const data = new FormData()
  data.append('dir', 'assets')
  const blob = new Blob([png], { type: 'image/png' })
  data.append('files', blob, 'pixel.png')
  data.append('files', blob, 'pixel.png')
  const { files } = await json(`${path}/upload`, 'POST', data)
  assert.deepEqual(files.map(file => file.path), [imagePath, 'assets/pixel-1.png'])
  const listing = await json(`${path}/files`)
  for (const file of files) {
    assert.equal(file.size, png.length)
    assert.equal(listing.files.find(item => item.name === file.path)?.kind, 'image')
    const saved = await request(`${path}/files/${file.path}`)
    assert.deepEqual(Buffer.from(await saved.arrayBuffer()), png)
  }
  console.log('✓ 批量导入 PNG、子目录、重名处理和二进制回读')
}

async function checkSketch({ write, read }) {
  const scene = emptySketchScene('白板')
  scene.appState.openSidebar = { name: 'library' }
  scene.elements.push({
    id: randomUUID(), type: 'rectangle', x: 12, y: 20, width: 120, height: 60,
    strokeColor: '#232429', isDeleted: false,
  })
  for (const width of [120, 180]) {
    scene.elements[0].width = width
    const { file } = await write(boardPath, serializeExcalidrawSketchScene(scene))
    assert.equal(file.kind, 'sketch')
    const saved = parseSketchWorkspaceDocument(await read(boardPath))
    assert.equal(saved.format, 'excalidraw')
    assert.equal(saved.version, 2)
    assert.ok(sketchSceneHasContent(saved.scene))
    assert.deepEqual(saved.scene.elements, scene.elements)
    assert.equal(saved.scene.appState.name, '白板')
    assert.equal(saved.scene.appState.openSidebar, undefined)
  }
  console.log('✓ 白板场景序列化、修改、重新读取和临时编辑状态过滤')
}

async function checkDesign({ path, write }) {
  await write('site.css', css)
  await write('index.html', html)
  const query = new URLSearchParams({ file: 'index.html', props: 'color,gap', value_color: '#315842', value_gap: '16px' })
  const { suggestions } = await json(`${path}/design-token-suggestions?${query}`)
  for (const [prop, token] of [['color', '--brand-color'], ['gap', '--gap']]) {
    const first = suggestions.find(item => item.prop === prop)
    assert.equal(first?.token, token)
    assert.equal(first.sourceFile, 'site.css')
    assert.equal(first.value, query.get('value_' + prop))
  }
  console.log('✓ 从项目 CSS 匹配颜色和间距变量')
  const gradient = '<style>body {background:linear-gradient(#7c3aed, #fff)}</style>'
  for (const [source, flagged] of [[html.replace('</head>', gradient + '</head>'), true], [html, false]]) {
    const { findings } = await json('/api/artifacts/lint', 'POST', { html: source })
    assert.equal(findings.some(item => item.id === 'purple-gradient'), flagged)
  }
  console.log('✓ HTML 设计检查提示与修正后复查')
}

async function checkArchive({ path, read }) {
  const files = [imagePath, boardPath, 'index.html']
  const response = await request(`${path}/archive/batch`, 'POST', { files })
  assert.match(response.headers.get('content-type'), /application\/zip/)
  const zip = await JSZip.loadAsync(await response.arrayBuffer(), { checkCRC32: true })
  const entries = Object.values(zip.files).filter(file => !file.dir)
  assert.deepEqual(entries.map(file => file.name).sort(), files.sort())
  assert.deepEqual(await zip.file(imagePath).async('nodebuffer'), png)
  assert.equal(await zip.file(boardPath).async('string'), await read(boardPath))
  assert.equal(await zip.file('index.html').async('string'), html)
  console.log('✓ 选定文件导出 ZIP、校验压缩包与逐项解压比对')
}

async function checkTemplate(source) {
  const name = `template-${randomUUID()}`
  const { template } = await json('/api/templates', 'POST', { name, sourceProjectId: source.id })
  assert.match(template.id, /^[\w-]+$/)
  const path = `/api/templates/${template.id}`
  try {
    assert.equal(template.files.find(f => f.name === 'index.html')?.content, html)
    assert.ok(!template.files.some(f => f.name === imagePath))
    await withProject({ kind: 'template', templateId: template.id }, async clone => {
      assert.equal(await clone.read('site.css'), css)
      assert.equal(await clone.read('index.html'), html)
      await clone.write('site.css', 'body { margin: 0; }')
      assert.equal(await clone.read('site.css'), 'body { margin: 0; }')
      assert.equal(await source.read('site.css'), css)
    })
    console.log('✓ 将项目存为模板、以模板新建项目和独立修改')
  } finally {
    const current = (await json(path)).template
    assert.equal(current.id, template.id)
    assert.equal(current.name, name)
    assert.equal(current.sourceProjectId, source.id)
    assert.ok((await json(path, 'DELETE')).ok)
    await json(path, 'GET', undefined, 404)
  }
}

const status = await json('/api/daemon/status')
assert.ok(status.ok && !status.shuttingDown && status.bindHost === '127.0.0.1')
const root = await realpath(join(import.meta.dirname, '..'))
assert.ok((await realpath(status.dataDir)).startsWith(root + sep), 'Expected isolated Open House data')
await withProject({ kind: 'prototype' }, async project => {
  await checkAssets(project)
  await checkSketch(project)
  await checkDesign(project)
  await checkArchive(project)
  await checkTemplate(project)
})
console.log(`扩展验收通过，共 ${requests} 次本地请求。已验证两个临时项目及模板均被清理。`)
