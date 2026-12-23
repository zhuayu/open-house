// Offline audit of the paired runs. No CLI, network, user profile or live service needed.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'

const read = name => readFile(new URL('../' + name, import.meta.url))
const audit = JSON.parse(await read('acceptance/codex-plugins/repair/evidence.json'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const expected = {
  web: ['SKILL.md', 'assets/template.html', 'references/layouts.md'],
  skill: ['SKILL.md', 'example.md'],
}
const enabled = Object.keys(audit.before.enabled).sort()
assert.equal(enabled.length, 8)
assert(Object.values(audit.before.enabled).every(Boolean))
for (const check of [audit.configurationUnchanged, audit.configurationAfterShutdown]) {
  for (const key of ['hash', 'mtime', 'ctime', 'inode', 'plugins']) assert.equal(check[key], true)
}
assert.equal(audit.projects.length, 10)
assert.equal(new Set(audit.projects.map(t => t.runId)).size, 10)
assert.equal(new Set(audit.projects.map(t => t.project)).size, 10)
const markers = new Set()
for (const app of ['original', 'house']) {
  const inv = audit.runtimeInventory[app]
  assert.deepEqual(Object.keys(inv.local).sort(), enabled)
  assert(inv.plan && enabled.every(id => inv.local[id].enabled && inv.local[id].installed))
  const house = app === 'house'
  for (const kind of ['web', 'mixed', 'skill', 'duo', 'automatic']) {
    const t = audit.projects.find(r => r.app === app && r.case === kind)
    const msg = audit.syntheticPrompts[kind]
    assert(t && t.projectKind === 'prototype' && t.messageMatch)
    assert(t.agentId === 'codex' && t.status === 'succeeded' && t.exitCode === 0)
    assert.equal(t.launches.length, 1)
    const launch = t.launches[0]
    assert(launch.project === t.project && launch.transport === 'app-server' && launch.configMatches)
    assert(!launch.pluginArg && !launch.disableEnv && !launch.apiKeyEnv)
    const web = kind === 'web' || kind === 'mixed'
    const withPlan = kind === 'mixed' || kind === 'duo'
    assert.equal(msg.includes('$plan:plan'), withPlan)
    if (withPlan) assert(t.planGuide && t.planTitle && t.planContent && t.outputs['plan.md'].bytes > 0)
    assert.equal(t.pluginId, web && house ? 'example-web-prototype' : 'od-next-strategy')
    if (kind === 'automatic') {
      assert(t.selection === 'automatic_default' && t.automaticOutput && t.strategyDecision === 'active')
      assert.deepEqual(t.stages, ['discovery', 'plan', 'generate'])
      assert.equal(t.outputs['auto.txt'].sha256, hash('RIVER-GLASS-27\n'))
      continue
    }
    assert(t.outputs['proof.txt'].bytes > 0)
    if (web) {
      assert(t.selection === 'explicit_user' && t.initialSnapshot && t.requestedPlugin === 'example-web-prototype')
      assert.equal(t.initialSnapshot === t.appliedPluginSnapshotId, house)
      assert(t.audience && t.inPluginInput && !t.inMessage && !msg.includes(t.audience))
      markers.add(t.audience)
      for (const key of ['boundSnapshotUsed', 'inOutput', 'templateID', 'layout', 'templateToolEvidence']) {
        assert.equal(t[key], house)
      }
    } else {
      assert(t.skill === 'card-twitter' && t.skillFacts && !t.lineInPrompt)
      assert.equal(t.lineInTool, house)
      assert.equal(t.lineInOutput, house)
      assert.equal(t.exampleMissing, !house)
    }
    assert.deepEqual(t.resources.map(f => f.name), web ? expected.web : expected.skill)
    for (const file of t.resources) {
      const path = web ? 'plugins/_official/examples/web-prototype/' : 'skills/card-twitter/'
      let bytes = await read('design/' + path + file.name)
      if (!web && file.name === 'SKILL.md') {
        bytes = bytes.toString('utf8').replace(/^---\n[\s\S]*?\n---\n/, '')
      }
      assert.equal(file.sha256, hash(bytes))
      const present = house || (!web && file.name === 'SKILL.md')
      for (const key of ['present', 'stagedMatches', 'toolReturnedHash', 'proofMatches']) {
        assert.equal(file[key], present, [app, kind, file.name, key].join(' '))
      }
    }
  }
  console.log('✓', app, '插件、独立技能、两项 Plan 同轮对照和默认路由记录均符合实测')
}
assert.equal(markers.size, 4)
