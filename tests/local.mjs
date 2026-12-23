import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { spawnSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { parseDshProfileRuntimeFrame, parseDshProfileModelsOutput, parseDshProfileProbeOutput,
  attachDshProfileSession } from '../design/apps/daemon/dist/agent-protocol/dsh-profile/index.js'
import { serializeOdNextPromptBundleV1, serializeOdNextPromptBundleV2 } from '../design/packages/contracts/dist/index.mjs'

const binary = resolve(import.meta.dirname, '../.local/local.mjs')

async function workspace(t) {
  const root = await mkdtemp(join(import.meta.dirname, '../.local/template-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const cwd = join(root, 'project')
  await mkdir(cwd)
  const env = { DSH_HOME: join(root, 'data') }
  function run(prompt, options = {}, cancel = false) {
    const command = { v: 1, type: 'execute', request_id: 'turn', prompt, cwd, mcp_servers: [], ...options }
    const commands = [command]
    if (cancel) commands.push({ v: 1, type: 'cancel', request_id: command.request_id })
    const result = spawnSync(process.execPath, [binary, '--stdio'], { cwd, env, timeout: 5000,
      input: commands.map(item => JSON.stringify(item) + '\n').join(''), encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim().split('\n').map(line => parseDshProfileRuntimeFrame(JSON.parse(line)))
  }
  return { env, cwd, root, run }
}

test('catalog and probe are parsed by OpenDesign', () => {
  const ask = arg => spawnSync(process.execPath, [binary, arg], { encoding: 'utf8', timeout: 5000 }).stdout
  assert.equal(parseDshProfileProbeOutput(ask('--probe')).runtime, 'open-design')
  const [model] = parseDshProfileModelsOutput(ask('--models'))
  assert.equal(model.provider + '/' + model.id, 'local/template')
})

test('OpenDesign session controller receives a single matched tool call and a completed stream', { timeout: 8000 }, async t => {
  const { cwd, env } = await workspace(t)
  const launcher = resolve(import.meta.dirname, '../src/profile/dsh')
  const child = spawn(launcher, ['--profile', 'open-design', '--stdio', '--local-template'], { cwd, env, timeout: 5000 })
  const closed = once(child, 'close')
  const events = []
  const session = attachDshProfileSession({
    child, cwd, requestId: 'web', model: 'local/template',
    prompt: '# Instructions\n\nprivate setup\n\n---\n# User request\n\n## user\n做一个网站，标题为星海旅行',
    send: (_, data) => events.push(data),
  })
  const [code] = await closed
  assert.equal(code, 0)
  assert.equal(session.completedSuccessfully(), true, JSON.stringify(events))
  assert.deepEqual(events.map(e => e.type), ['status', 'tool_use', 'tool_result', 'text_delta', 'text_delta', 'text_delta'])
  assert.equal(events[1].id, events[2].toolUseId)
  assert.equal(events[2].isError, false)
  assert.match(events[2].content, /index\.html/)
  const html = await readFile(join(cwd, 'index.html'), 'utf8')
  assert.doesNotMatch(html, /private setup/)
  assert.match(html, /<h1>星海旅行<\/h1>/)
})

test('both Prompt Bundle generations keep private configuration out of the render tool', async t => {
  const { run } = await workspace(t)
  const brief = '做一张海报，标题为春游'
  const privateText = 'private instructions'
  const legacy = serializeOdNextPromptBundleV1({
    systemPrompt: privateText, userPrompt: brief, taskConfig: privateText, context: privateText,
  })
  const next = serializeOdNextPromptBundleV2({
    coreSystemPrompt: {
      executionBoundary: privateText, nativeExecution: { profile: 'filesystem', body: privateText },
      discoveryAndPlanningSurface: privateText, coreStrategy: privateText, outputContract: privateText, echoGuard: privateText,
    },
    sessionSkills: {
      generalOrchestrationSkill: { skillName: 'general', body: privateText },
      taskTypeSkill: { skillName: 'prototype', body: privateText },
    },
    activeStages: [{ name: 'generate', atoms: [{ name: 'file-write' }] }],
    taskMetadata: { taskType: 'prototype' },
    context: { recipeIdentity: { recipe: 'local', strategyId: 'local', strategyVersion: '2',
      appliedSnapshot: 'snapshot', taskProfileVersion: '2' } },
    userFirstPrompt: brief,
  })
  for (const bundle of [legacy, next]) {
    const frames = run(bundle)
    assert.equal(frames.at(-1).status, 'completed')
    const call = frames.find(frame => frame.type === 'tool_call')
    assert.equal(JSON.parse(call.arguments).instruction, brief)
    assert.ok(!JSON.stringify(frames).includes(privateText))
  }
})

test('resume replays the same session, escapes user markup, and preserves manually edited files', async t => {
  const { cwd, root, run } = await workspace(t)
  const first = run('做一张海报，标题为日光旅行，主色调为蓝色')
  assert.equal(first.at(-1).status, 'completed')
  const html = await readFile(join(cwd, 'index.html'), 'utf8')
  assert.match(html, /<title>日光旅行<\/title>/)
  assert.match(html, /#2655ba/)
  const session = first.at(-1).session_id
  await writeFile(join(cwd, 'index.html'), 'manual edit')
  const outside = join(root, 'outside')
  await writeFile(outside, 'private')
  await symlink(outside, join(cwd, 'index-2.html'))
  const next = run('Follow the current user request. video\n' + 'gate'.repeat(500) +
    '\n\nCurrent user request:\n标题改为<script>alert(1)</script>', { resume_session_id: session })
  assert.equal(next[1].resumed, true)
  assert.equal(next.at(-1).session_id, session)
  assert.equal(next.at(-1).status, 'completed')
  assert.equal(await readFile(outside, 'utf8'), 'private')
  assert.equal(await readFile(join(cwd, 'index.html'), 'utf8'), 'manual edit')
  const changed = await readFile(join(cwd, 'index-3.html'), 'utf8')
  assert.match(changed, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(changed, /<script>/)
  assert.match(changed, /#2655ba/)
  assert.match(changed, /class="poster"/)
})

test('connection checks, cancellation, cross-project requests and invalid resume IDs cannot publish', async t => {
  const { run, cwd, root } = await workspace(t)
  assert.equal(run('Reply with only: ok').at(-2).content, 'ok')
  assert.equal(run('做网站', {}, true).at(-1).status, 'cancelled')
  assert.equal(run('做网站', { cwd: root }).at(-1).status, 'failed')
  assert.equal(run('做网站', { resume_session_id: '../other' }).at(-1).resume_rejected, true)
  assert.deepEqual(await readdir(cwd), [])
})

test('a missing local session returns the OpenDesign recovery code without writing a draft', async t => {
  const { run, cwd } = await workspace(t)
  const resume_session_id = 'local_' + '1'.repeat(32)
  const result = run('做网站', { resume_session_id }).at(-1)
  assert.equal(result.status, 'failed')
  assert.equal(result.session_id, resume_session_id)
  assert.equal(result.resume_rejected, true)
  assert.equal(result.error.code, 'DSH_PROFILE_RESUME_REJECTED')
  assert.deepEqual(await readdir(cwd), [])
})

for (const [prompt, expected] of [
  ['做一组幻灯片，标题为三月，春日，清晨，午后', /data-od-id="slide-3"/],
  ['展示运营数据看板', /示例数据/],
  ['做一个动画，标题为环游地球', /class="globe"/],
]) {
  test(`renders ${prompt} offline`, async t => {
    const { run, cwd } = await workspace(t)
    assert.equal(run(prompt).at(-1).status, 'completed')
    const html = await readFile(join(cwd, 'index.html'), 'utf8')
    assert.match(html, expected)
    assert.doesNotMatch(html, /(?:src|href)="https?:/)
  })
}
