// Use an existing Open House desktop session. The vector /export/pdf endpoint
// opens a native Save dialog, so this test uses the in-memory PDF image route.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, sep } from 'node:path'
import { inflateSync } from 'node:zlib'

const base = process.argv[2]
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+\/?$/,
  'Usage: node tests/export.mjs http://127.0.0.1:<port>')
const { origin } = new URL(base)
const daemon = createRequire(new URL('../design/apps/daemon/package.json', import.meta.url))
const { PDFDocument, PDFName } = daemon('pdf-lib')
const JSZip = daemon('jszip')
const { PNG } = createRequire(new URL('../design/e2e/package.json', import.meta.url))('pngjs')
const id = 'export-' + randomUUID()
const projectPath = '/api/projects/' + id
const fileName = 'slides.html'
const width = 640
const height = 480
const slides = [
  { color: '174855', text: '港湾 Harbor' },
  { color: 'bd5428', text: '日出 Sunrise' },
]
const content = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>
  body { margin: 0; }
  .slide { position: absolute; inset: 0; width: ${width}px; height: ${height}px; color: white; }
  h1 { font: bold 48px sans-serif; margin: 32px; }
  .stripe { position: absolute; top: 0; right: 0; width: 25%; height: 100%; background: white; }
</style></head><body>${slides.map(({ color, text }) =>
  `<section class="slide" style="background:#${color}"><h1>${text}</h1><div class="stripe"></div></section>`
).join('')}</body></html>`

async function request(path, method = 'GET', data, expected = 200) {
  const url = new URL(path, origin)
  assert.equal(url.origin, origin)
  assert.ok(url.pathname === '/api/daemon/status' || url.pathname === projectPath ||
    url.pathname.startsWith(projectPath + '/') ||
    (url.pathname === '/api/projects' && method === 'POST' && data.id === id))
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: data === undefined ? {} : { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (response.status !== expected) {
    throw new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 400)}`)
  }
  return response
}

async function json(...args) {
  return (await request(...args)).json()
}

async function download(kind, mime, options = {}) {
  const response = await request(`${projectPath}/export/${kind}`, 'POST', {
    fileName, deck: true, title: 'Open House', width, height, ...options,
  })
  assert.equal(response.headers.get('content-type')?.split(';')[0], mime)
  assert.match(response.headers.get('content-disposition'), /^attachment;/)
  return Buffer.from(await response.arrayBuffer())
}

// Capture size follows the screen scale. Check aspect, page order, and paint
// on both sides of the stripe instead of assuming a fixed device pixel ratio.
function checkPixels(image, expected, channels = 4) {
  const { data, width: w, height: h } = image
  const pageHeight = h / expected.length
  assert.ok(w >= width && pageHeight >= height)
  assert.ok(Math.abs(w / pageHeight - width / height) < 0.005, `Unexpected size: ${w}×${h}`)
  assert.equal(data.length, w * h * channels)
  for (const [index, slide] of expected.entries()) {
    const y = Math.floor((index + 0.5) * pageHeight)
    for (const [x, hex] of [[0.5, slide.color], [0.875, 'ffffff']]) {
      const offset = channels * (y * w + Math.floor(w * x))
      const rgb = data.subarray(offset, offset + 3)
      // macOS can capture CSS sRGB values in the display's P3 color space.
      // The two fixture colors differ by 166 in red, well beyond this range.
      assert.ok(Buffer.from(hex, 'hex').every((v, c) => Math.abs(v - rgb[c]) <= 24),
        `${slide.text}: expected #${hex}, got #${rgb.toString('hex')}`)
      if (channels === 4) assert.equal(data[offset + 3], 255)
    }
  }
}

async function checkPng() {
  const single = PNG.sync.read(await download('image', 'image/png', { index: 1 }))
  checkPixels(single, [slides[1]])
  const combined = PNG.sync.read(await download('image', 'image/png'))
  checkPixels(combined, slides)
  const invalid = await json(`${projectPath}/export/image`, 'POST', {
    fileName, deck: true, index: slides.length, width, height,
  }, 422)
  assert.match(invalid.error.message, /out of range/)
  console.log(`✓ PNG 指定页 ${single.width}×${single.height}、拼接长图 ${combined.width}×${combined.height} 和页码越界检查`)
}

async function checkPdf() {
  const pdf = await PDFDocument.load(await download('pdf-image', 'application/pdf'))
  assert.equal(pdf.getPageCount(), slides.length)
  for (const [index, page] of pdf.getPages().entries()) {
    assert.ok(Math.abs(page.getWidth() / page.getHeight() - width / height) < 0.005)
    const objects = page.node.Resources().lookup(PDFName.of('XObject'))
    assert.equal(objects.keys().length, 1)
    const image = objects.lookup(objects.keys()[0])
    const prop = key => image.dict.lookup(PDFName.of(key))
    assert.equal(String(prop('Subtype')), '/Image')
    assert.equal(String(prop('ColorSpace')), '/DeviceRGB')
    assert.equal(String(prop('Filter')), '/FlateDecode')
    checkPixels({
      width: prop('Width').asNumber(), height: prop('Height').asNumber(),
      data: inflateSync(image.getContents()),
    }, [slides[index]], 3)
  }
  console.log('✓ 双页图像 PDF 的页面比例、内嵌图片解压及像素顺序')
}

async function checkPptx(editable) {
  const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  const zip = await JSZip.loadAsync(await download('pptx', mime, { editable }), { checkCRC32: true })
  const xml = path => zip.file(path).async('string')
  assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, slides.length)
  const presentation = await xml('ppt/presentation.xml')
  assert.equal(presentation.match(/<p:sldId\s/g)?.length, slides.length)
  const size = presentation.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/)
  assert.ok(size && Math.abs(size[1] / size[2] - width / height) < 0.005, `Bad slide size: ${size?.[0]}`)
  for (const [index, slide] of slides.entries()) {
    const name = `slide${index + 1}.xml`
    const body = await xml('ppt/slides/' + name)
    if (editable) {
      const text = [...body.matchAll(/<a:t\b[^>]*>([^<]*)<\/a:t>/g)].map(match => match[1]).join('')
      assert.ok(text.includes(slide.text), `Missing editable text: ${slide.text}, got ${text}`)
    } else {
      assert.match(body, /<p:pic>/)
      const rels = await xml(`ppt/slides/_rels/${name}.rels`)
      const ref = body.match(/r:embed="([^"]+)"/)?.[1]
      assert.ok(ref)
      const relation = rels.match(/<Relationship\b[^>]*>/g)?.find(tag => tag.includes(`Id="${ref}"`))
      const asset = relation?.match(/Target="\.\.\/(media\/[^"]+\.png)"/)?.[1]
      assert.ok(asset, `Missing embedded PNG: ${name}`)
      checkPixels(PNG.sync.read(await zip.file('ppt/' + asset).async('nodebuffer')), [slide])
    }
  }
  console.log(editable ? '✓ 双页可编辑 PPTX 的原生文本' : '✓ 双页图片 PPTX 的幻灯片关系与内嵌图片像素')
}

function verify(project) {
  assert.ok(project.id === id && project.name === id)
  assert.ok(!project.workspaceId && !project.metadata?.baseDir)
}

const status = await json('/api/daemon/status')
assert.ok(status.ok && !status.shuttingDown && status.bindHost === '127.0.0.1')
const root = await realpath(join(import.meta.dirname, '..'))
assert.ok((await realpath(status.dataDir)).startsWith(root + sep), 'Expected isolated Open House data')
await json(projectPath, 'GET', undefined, 404)
const { project } = await json('/api/projects', 'POST', {
  id, name: id, conversationId: randomUUID(), projectLocationId: 'default',
  conversationMode: 'chat', metadata: { kind: 'prototype' },
})
verify(project)
try {
  await json(projectPath + '/files', 'POST', { name: fileName, content, overwrite: false })
  await checkPng()
  await checkPdf()
  await checkPptx(false)
  await checkPptx(true)
} finally {
  verify((await json(projectPath)).project)
  assert.ok((await json(projectPath, 'DELETE')).ok)
  await json(projectPath, 'GET', undefined, 404)
  console.log('✓ 已删除并核实本次导出测试的临时项目')
}
