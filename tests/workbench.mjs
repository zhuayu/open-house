// Use real Web and Electron renderers with a disposable project. The only
// model used here is the built-in template profile. No account is needed.
import './loopback-only.mjs'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { base, sandbox } from './sandbox.mjs'

const exec = promisify(execFile)
const expected = [
  'open-house:web:@deepseek-ai/dsh-client-modules',
  'open-house:web:@open-house/chat-scroll',
  'open-house:web:@open-house/workspace',
  'open-house:web:mounted',
]
function marks() {
  return performance.getEntriesByType('mark').map(entry => entry.name)
    .filter(name => name.startsWith('open-house:web:'))
}

const qa = await sandbox()
async function example(...args) {
  const { stdout } = await exec(process.execPath, ['docs/examples/first-project.mjs', ...args], {
    env: { PATH: process.env.PATH, OPEN_HOUSE_TEST_ID: qa.id },
    timeout: 120000,
  })
  return JSON.parse(stdout)
}
async function browserCheck(project) {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ locale: 'zh-CN' })
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === base || ['blob:', 'data:'].includes(url.protocol) ? route.continue() : route.abort()
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    assert.equal(new URL(project.url).origin, base)
    await page.goto(project.url)
    await page.getByTestId('chat-composer-input').waitFor()
    await page.getByText('标题改为海风书局，主色改为绿色。', { exact: true }).first().waitFor()
    assert.deepEqual(await page.evaluate(marks), expected)
    await page.locator('button.design-files-tab').click()
    // The workbench debounces its tab PUT. A URL change alone does not mean
    // the daemon has received the selected revision for another client.
    const tabs = base + '/api/projects/' + project.projectId + '/tabs'
    const [saved] = await Promise.all([
      page.waitForResponse(response => response.url() === tabs &&
        response.request().method() === 'PUT' && response.request().postDataJSON().active === 'index.html'),
      page.getByTestId('design-file-row-index.html').locator('.df-card-thumb').click(),
    ])
    assert.equal(saved.ok(), true)
    assert.equal((await (await fetch(tabs, { redirect: 'error' })).json()).active, 'index.html')
    await page.waitForURL(url => url.pathname.endsWith('/files/index.html'))
    await page.waitForFunction(() => Array.from(document.querySelectorAll('iframe'))
      .some(frame => frame.title === 'index.html' && frame.getBoundingClientRect().width))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
async function inspect(expression) {
  const { stdout } = await qa.run('inspect', 'desktop', 'eval', '--expr', expression, '--json')
  const result = JSON.parse(stdout)
  assert.equal(result.ok, true)
  return result.value
}
async function until(expression) {
  const start = Date.now()
  while (Date.now() - start < 30000) {
    if (await inspect(expression)) return
    await delay(300)
  }
  throw new Error('Electron did not reach state ' + expression)
}
try {
  const project = await example('--keep')
  assert.deepEqual(project.files, ['index.html', 'index-2.html'])
  await browserCheck(project)
  console.log('✓ Browser mounted Harness, displayed two turns and opened the first revision')
  await qa.run('stop')
  await qa.run('desktop')
  const status = await (await fetch(base + '/api/daemon/status', { redirect: 'error' })).json()
  assert.equal(status.dataDir, join(qa.dir, 'data'))
  await until("!!document.querySelector('[data-testid=home-hero-input]')")
  assert.deepEqual(await inspect('(' + marks.toString() + ')()'), expected)
  await until(`(() => {
    const card = Array.from(document.querySelectorAll('.recent-projects__card-name'))
      .find(node => node.getBoundingClientRect().width)?.closest('[role=button],button,a')
    if (card) { card.click(); return true }
    const button = Array.from(document.querySelectorAll('button'))
      .find(node => ['全部项目', 'All projects'].includes(node.ariaLabel) && node.getBoundingClientRect().width)
    if (button && location.pathname !== '/drafts') button.click()
    else if (!button) document.querySelector('.workspace-tab__rail-toggle')?.click()
    return false
  })()`)
  await until('location.pathname === ' + JSON.stringify(new URL(project.url).pathname.replace('index-2.html', 'index.html'))
    + ' && document.body.innerText.includes("海风书局") && !!document.querySelector(\'iframe[title="index.html"]\')')
  const reopened = await example('--reopen', project.projectId, project.conversationId)
  assert.equal(reopened.reopened, true)
  assert.deepEqual(reopened.files, project.files)
  assert.equal(reopened.messages, 4)
  console.log('✓ Electron reopened the same conversation, restored the selected revision and verified both previews')
  const { stdout } = await exec(process.execPath, ['tests/export.mjs', base], {
    env: { PATH: process.env.PATH, OPEN_HOUSE_TEST_ID: qa.id }, timeout: 120000,
  })
  process.stdout.write(stdout)
} finally {
  await qa.close()
}
