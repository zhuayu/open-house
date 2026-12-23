// Run the report in file: mode. No HTTP server, browser or remote assets.
import './loopback-only.mjs'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const { JSDOM, VirtualConsole } = createRequire(new URL('../design/apps/web/package.json', import.meta.url))('jsdom')
const url = new URL('../acceptance/index.html', import.meta.url)
const html = await readFile(url, 'utf8')
const records = JSON.parse(await readFile(new URL('comparison.json', url), 'utf8'))
const group = item => item.id.startsWith('chat-') ? '对话' : item.group
const number = value => value.toLocaleString('zh-CN')
const find = id => records.find(item => item.id === id)
const first = find('chat-turns') || find('studio') || records[0]

async function open(t, hash = '', fixture) {
  const errors = []
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', error => errors.push(error))
  const options = { url: url.href + hash, runScripts: 'dangerously', virtualConsole }
  const dom = fixture
    ? new JSDOM(html.replace('<script src="comparison.js"></script>', ''), {
        ...options, beforeParse(window) { window.measurements = fixture },
      })
    : await JSDOM.fromFile(fileURLToPath(url), { ...options, resources: 'usable' })
  const { window } = dom
  const { document } = window
  t.after(() => {
    window.close()
    assert.deepEqual(errors, [])
  })
  if (document.readyState !== 'complete') {
    await new Promise(resolve => window.addEventListener('load', resolve, { once: true }))
  }
  assert.equal(window.location.protocol, 'file:')
  assert.deepEqual(errors, [])
  const get = id => document.getElementById(id)
  const fire = (id, type) => get(id).dispatchEvent(new window.Event(type, { bubbles: true }))
  return { window, document, get, fire }
}

function checkSelected(view, item) {
  const { get } = view
  assert.equal(get('page').value, item.id)
  assert.equal(get('title').textContent, item.title)
  assert.equal(get('delta').textContent, item.exactPercent + '%')
  assert.equal(get('count').textContent, number(item.changed))
  assert.equal(get('obvious').textContent, number(item.above8))
  assert.equal(get('maximum').textContent, String(item.max))
  assert.equal(get('size').textContent, item.width + ' × ' + item.height)
  assert.equal(get('permalink').hash, '#' + item.id)
  assert.equal(get('extension').hidden, item.id !== 'harness')
  assert.ok(get('bounds').textContent.includes(number(item.total)))
  if (item.note) assert.ok(get('note').textContent.includes(item.note))
  assert.equal(get('entries').querySelector('[aria-current=true]').dataset.page, item.id)
  for (const [img, link, suffix] of [['before', 'original', 'reference'], ['after', 'copy', 'open-house']]) {
    const expected = new URL(item.prefix + item.id + '-' + suffix + '.jpg', url)
    assert.equal(get(img).src, expected.href)
    assert.equal(get(link).href, expected.href)
    assert.equal(get(img).width, item.width)
    assert.equal(get(img).height, item.height)
  }
}

test('离线加载原始 comparison.js，逐项核对测量、深链、两张原图与清单', async t => {
  const view = await open(t)
  const { get, document, window, fire } = view
  assert.deepEqual(JSON.parse(JSON.stringify(window.measurements)), records)
  assert.equal(get('page').options.length, records.length)
  assert.equal(get('entries').rows.length, records.length)
  assert.equal(get('total').textContent, String(records.length))
  for (const [id, predicate] of [
    ['desktop', item => item.surface === 'desktop'],
    ['web', item => item.surface === 'web'],
    ['chats', item => item.id.startsWith('chat-')],
    ['identical', item => item.bytesEqual],
  ]) assert.equal(get(id).textContent, String(records.filter(predicate).length))
  checkSelected(view, first)
  const rows = new Map(Array.from(get('entries').rows, row => [row.dataset.page, row]))
  for (const item of records) {
    get('page').value = item.id
    fire('page', 'change')
    checkSelected(view, item)
    assert.equal(window.location.hash, '#' + item.id)
    const cells = rows.get(item.id).cells
    assert.equal(cells[0].textContent, group(item))
    assert.equal(cells[1].querySelector('a').hash, '#' + item.id)
    assert.equal(Boolean(cells[1].querySelector('.extra')), item.id === 'harness')
    assert.deepEqual(Array.from(cells).slice(2, 7).map(cell => cell.textContent), [
      item.exactPercent + '%', number(item.changed), number(item.above8), String(item.max),
      item.bytesEqual ? '一致' : '不同',
    ])
    const links = Array.from(cells[7].querySelectorAll('a'), link => link.href)
    assert.deepEqual(links, [get('original').href, get('copy').href])
    const images = await Promise.all(links.map(href => readFile(new URL(href))))
    for (const bytes of images) assert.equal(bytes.readUInt16BE(), 0xffd8)
    assert.equal(images[0].equals(images[1]), item.bytesEqual)
  }
  for (const link of document.querySelectorAll('a[href]:not([href^="#"])')) {
    const target = new URL(link.href)
    assert.equal(target.protocol, 'file:')
    assert.ok(target.href.startsWith(new URL('.', url).href))
    await access(target)
  }
  t.diagnostic(records.length + ' 对原图和全部清单记录已核对')
})

test('按组切换、循环翻页、键盘、筛选与跨组选择', async t => {
  const view = await open(t, '#harness')
  const { get, window, document, fire } = view
  checkSelected(view, find('harness'))
  assert.match(get('extension').textContent, /有意新增/)
  const [all, ...groups] = get('groups').children
  assert.equal(groups.length, new Set(records.map(group)).size)
  for (const button of groups) {
    const subset = records.filter(item => group(item) === button.dataset.group)
    button.click()
    assert.equal(button.getAttribute('aria-pressed'), 'true')
    assert.deepEqual(Array.from(get('page').options, option => option.value), subset.map(item => item.id))
    get('page').selectedIndex = 0
    fire('page', 'change')
    get('previous').click()
    checkSelected(view, subset.at(-1))
    get('next').click()
    checkSelected(view, subset[0])
  }
  const link = get('entries').querySelector('a[href="#home"]')
  link.click()
  checkSelected(view, find('home'))
  assert.equal(all.getAttribute('aria-pressed'), 'true')
  const index = get('page').selectedIndex
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight' }))
  assert.equal(get('page').selectedIndex, (index + 1) % records.length)
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft' }))
  checkSelected(view, find('home'))
  for (const keyword of ['HARNESS', '无此项-xyz', '']) {
    get('filter').value = keyword
    fire('filter', 'input')
    const matches = Array.from(get('entries').rows).filter(row => !row.hidden)
    const expected = keyword === 'HARNESS'
      ? records.filter(item => /harness/i.test([item.title, item.id, group(item)].join(' '))).length
      : keyword === '' ? records.length : 0
    assert.equal(matches.length, expected)
    assert.equal(get('noResults').hidden, matches.length > 0)
  }
})

test('拖动、并排、差异和滑杆切换保留当前页', async t => {
  const view = await open(t, '#studio')
  const { get, window, document, fire } = view
  for (const mode of ['split', 'diff', 'swipe']) {
    const button = document.querySelector('[data-mode="' + mode + '"]')
    button.click()
    assert.equal(get('comparison-viewport').className, mode)
    assert.equal(get('cut').hidden, mode !== 'swipe')
    assert.equal(button.getAttribute('aria-pressed'), 'true')
    assert.equal(document.querySelectorAll('[data-mode][aria-pressed=true]').length, 1)
    checkSelected(view, find('studio'))
  }
  const frame = get('comparison-viewport')
  get('cut').value = 26
  fire('cut', 'input')
  assert.equal(frame.style.getPropertyValue('--cut'), '26%')
  frame.getBoundingClientRect = () => ({ left: 100, width: 400 })
  let captured
  frame.setPointerCapture = id => { captured = id }
  frame.hasPointerCapture = id => id === captured
  for (const [type, clientX, percent] of [['pointerdown', 400, '75%'], ['pointermove', 0, '0%'], ['pointermove', 650, '100%']]) {
    frame.dispatchEvent(new window.PointerEvent(type, { clientX, pointerId: 1, button: 0 }))
    assert.equal(frame.style.getPropertyValue('--cut'), percent)
  }
})

test('对话优先、缺项回退、深链变化、备注纯文本与空数据', async t => {
  const sample = find('studio')
  const chat = { ...sample, id: 'chat-turns', title: '多轮对话', note: '固定样例 <b>原文</b>' }
  const fixture = [sample, find('home'), chat, { ...chat, id: 'chat-local', title: '运行记录' }]
  const view = await open(t, '', fixture)
  checkSelected(view, chat)
  assert.equal(view.get('page').options[0].value, 'chat-turns')
  assert.equal(view.get('groups').children[1].dataset.group, '对话')
  assert.equal(view.get('chats').textContent, '2')
  assert.equal(view.get('note').childElementCount, 0)
  assert.match(view.get('note').textContent, /Harness/)
  view.get('groups').children[1].click()
  for (const hash of ['#home', '#chat-local', '#%invalid']) {
    const changed = new Promise(resolve => view.window.addEventListener('hashchange', resolve, { once: true }))
    view.window.location.hash = hash
    await changed
    checkSelected(view, fixture.find(item => '#' + item.id === hash) || chat)
  }
  checkSelected(await open(t, '', [find('home'), sample]), sample)
  assert.equal((await open(t, '', [])).get('empty').hidden, false)
})
