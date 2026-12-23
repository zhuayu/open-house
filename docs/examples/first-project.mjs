// Run from the repository after npm run build. Default mode owns a disposable
// Web instance. --keep and --reopen target a running instance in this checkout.
import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { base as temporaryBase, sandbox } from '../../tests/sandbox.mjs'

const args = process.argv.slice(2)
const reopen = args.length === 3 && args[0] === '--reopen'
const keep = reopen || (args.length === 1 && args[0] === '--keep')
if (args.length && !keep) {
  throw new Error('Usage: node docs/examples/first-project.mjs [--keep | --reopen PROJECT_ID CONVERSATION_ID]')
}
const testId = process.env.OPEN_HOUSE_TEST_ID
if (testId !== undefined && !/^[a-f0-9]{12}$/.test(testId)) throw new Error('Invalid test instance.')
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
if (reopen && (!args[1].startsWith('bookshop-') || !uuid.test(args[1].slice(9)) || !uuid.test(args[2]))) {
  throw new Error('Expected the projectId and conversationId printed by --keep')
}
const root = resolve(import.meta.dirname, '../..')
const base = keep && !testId ? 'http://127.0.0.1:17573' : temporaryBase
const projectId = reopen ? args[1] : 'bookshop-' + randomUUID()
const conversationId = reopen ? args[2] : randomUUID()
const project = '/api/projects/' + projectId
const agentId = 'deepseek-harness'
const model = 'local/template'
const turns = [
  ['做一个蓝色的品牌网站，标题为北岸书屋，副标题为沿着海风读好书。', 'index.html', '北岸书屋', '#2655ba'],
  ['标题改为海风书局，主色改为绿色。', 'index-2.html', '海风书局', '#14735a'],
]

function check(condition, reason) {
  if (!condition) throw new Error(reason)
}

async function api(path, body) {
  const url = new URL(path, base)
  check(url.origin === base && url.pathname.startsWith('/api/'), 'Unexpected API destination')
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
  check(response.ok, url.pathname + ' returned HTTP ' + response.status)
  return response.headers.get('content-type')?.includes('application/json')
    ? response.json() : response.text()
}

async function createAndRevise() {
  const { agents } = await api('/api/agents')
  const agent = agents.find(a => a.id === agentId)
  check(agent?.available && agent.path === resolve(root, 'src/profile/dsh') &&
    agent.models?.some(m => m.id === model), 'Bundled offline model unavailable')

  const created = await api('/api/projects', {
    id: projectId, name: '北岸书屋 · ' + projectId.slice(-6), conversationId,
    conversationMode: 'chat', projectLocationId: 'default', metadata: { kind: 'prototype' },
  })
  check(created.project.id === projectId && !created.project.metadata?.baseDir &&
    !created.project.workspaceId, 'Unexpected project location')

  for (const [message] of turns) {
    const { runId } = await api('/api/runs', {
      agentId, model, projectId, conversationId, message,
      clientRequestId: randomUUID(), userMessageId: randomUUID(), assistantMessageId: randomUUID(),
    })
    check(runId, 'Missing run ID')
    const route = '/api/runs/' + encodeURIComponent(runId)
    // These short local runs finish the stream. A long-running client should
    // consume SSE incrementally and reconcile its state with the run endpoint.
    const stream = await api(route + '/events')
    const result = await api(route)
    check(result.status === 'succeeded' && stream.includes('render_template'), 'Template run failed')
  }
}

async function runExample(dir) {
  // Refuse to access a different checkout, even if it owns the expected port.
  const { dataDir } = await api('/api/daemon/status')
  check(await realpath(dataDir) === await realpath(resolve(dir, 'data')), 'Different data directory')
  if (!reopen) await createAndRevise()
  const { messages } = await api(project + '/conversations/' + conversationId + '/messages')
  check(messages.map(m => m.role).join() === 'user,assistant,user,assistant', 'Unexpected history')
  const files = []
  for (const [index, [message, file, title, color]] of turns.entries()) {
    check(messages[2 * index].content === message, 'Unexpected user message')
    check(messages[2 * index + 1].content.includes(file), 'Missing file reference in history')
    const { url } = await api(project + '/preview-url?file=' + encodeURIComponent(file))
    check(url.startsWith(project + '/preview/'), 'Unexpected preview path')
    const html = await api(url)
    check(html.includes('<h1>' + title + '</h1>'), 'Unexpected title in ' + file)
    check(html.includes('--accent: ' + color), 'Unexpected color in ' + file)
    check(html.includes('沿着海风读好书'), 'Missing original subtitle in ' + file)
    files.push(file)
  }
  return {
    ok: true, agentId, model, messages: messages.length, files, kept: keep,
    ...(keep ? { projectId, conversationId, reopened: reopen,
      url: base + '/projects/' + projectId + '/conversations/' + conversationId + '/files/' + files[1] } : {}),
  }
}

const qa = keep ? null : await sandbox()
let summary
try {
  summary = await runExample(qa?.dir ?? resolve(root, '.local', testId ? 'qa-' + testId : 'runtime'))
} catch (error) {
  if (keep) console.error('Check the project list for this example ID:', projectId)
  throw error
} finally {
  if (qa) await qa.close()
}
console.log(JSON.stringify(summary))
