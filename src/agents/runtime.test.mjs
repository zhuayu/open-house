import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import test from 'node:test'
import { createAgentRuntime } from '../../.local/agents.mjs'
import { createChatRunService } from '../../design/apps/daemon/dist/runtimes/runs.js'

// Exercise the built workbench service and actual Harness registry in memory.
// No model, CLI login, network, workspace or disk-backed run store is needed.
async function fixture(t) {
  const runtime = await createAgentRuntime()
  t.after(() => runtime.dispose())
  const runs = createChatRunService({
    agentRuntime: runtime,
    createSseErrorPayload: (code, message) => ({ error: { code, message } }),
    shutdownGraceMs: 5,
  })
  const start = agentId => {
    const run = runs.create({ agentId, projectId: 'synthetic' })
    runs.start(run, async current => { current.status = 'running' })
    return run
  }
  return { runtime, runs, start }
}

test('each CLI runs as a Harness job until the workbench terminal event', async t => {
  const { runtime, runs, start } = await fixture(t)
  const agents = ['codex', 'claude', 'deepseek-harness', 'other-cli']
  const active = agents.map(start)
  await tick()
  assert.deepEqual(runtime.list().map(job => [job.kind, job.label, job.status]),
    agents.map(name => ['open-house', name, 'running']))
  runs.finish(active[0], 'succeeded', 0)
  const first = runs.cancel(active[1], 'user_stop')
  const second = runs.cancel(active[1], 'project_cleanup')
  assert.equal(runtime.list().find(job => job.label === 'claude').status, 'stopping')
  assert.equal((await first).cancelOrigin, 'user_stop')
  assert.equal((await second).cancelOrigin, 'user_stop')
  await tick()
  assert.deepEqual(runtime.list().map(job => job.label), agents.slice(2))
  await runs.shutdownActive()
  await tick()
  assert.deepEqual(runtime.list(), [])
  assert.deepEqual(active.map(run => run.status), ['succeeded', 'canceled', 'canceled', 'canceled'])
  assert.equal(active[2].cancelOrigin, 'daemon_shutdown')
})

test('resume isolates the new attempt from prior cleanup and cancellation clears retry backoff', async t => {
  const { runtime, runs, start } = await fixture(t)
  const run = start('codex')
  const oldId = runtime.list()[0].id
  runs.finish(run, 'failed', 1)
  runs.prepareRestart(run)
  runs.start(run, async current => { current.status = 'running' })
  await tick()
  assert.equal(runtime.list().length, 1)
  assert.notEqual(runtime.list()[0].id, oldId)
  run.retryRestartTimer = setTimeout(() => assert.fail('unexpected retry'), 1000).unref()
  await runs.cancel(run, 'user_stop')
  assert.equal(run.retryRestartTimer, null)
  await tick()
  assert.deepEqual(runtime.list(), [])
})

test('failed launch, drop and cancellation before dispatch release workbench waiters', async t => {
  const { runtime, runs, start } = await fixture(t)
  const failed = runs.create({ agentId: 'claude' })
  runs.start(failed, async () => { throw new Error('synthetic launch failure') })
  assert.equal((await runs.wait(failed)).status, 'failed')
  const dropped = start('codex')
  runs.drop(dropped)
  const queued = runs.create({ agentId: 'deepseek-harness' })
  assert.equal((await runs.cancel(queued, 'user_stop')).status, 'canceled')
  await tick()
  assert.deepEqual(runtime.list(), [])
})

test('Cordis disposal stops all live jobs without imposing an unrelated global quota', async () => {
  const runtime = await createAgentRuntime()
  const runs = createChatRunService({ agentRuntime: runtime, shutdownGraceMs: 5 })
  const active = Array.from({ length: 12 }, (_, i) => {
    const run = runs.create({ agentId: 'deepseek-harness', projectId: 'fixture-' + i })
    return runs.start(run, async current => { current.status = 'running' })
  })
  assert.equal(runtime.list().length, active.length)
  await runtime.dispose()
  assert.ok(active.every(run => run.status === 'canceled' && run.cancelOrigin === 'daemon_shutdown'))
  assert.throws(() => runtime.start({}, {}), /shutting down/)
})
