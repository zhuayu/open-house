import {test} from 'node:test'
import assert from 'node:assert/strict'

// Tests run in an isolated Node worker. Use only a dummy key and never spawn an agent.
process.env.OPEN_HOUSE_DSH='1'
process.env.OPEN_HOUSE_DEEPSEEK_API_KEY='fixture-only'
const {spawnEnvForAgent}=await import('../design/apps/daemon/dist/runtimes/env.js')
const {deepseekHarnessAgentDef:def}=await import('../design/apps/daemon/dist/runtimes/defs/deepseek-harness.js')

test('embedded daemon keeps the key out of unselected CLI environments',()=>{
  assert.equal(process.env.OPEN_HOUSE_DEEPSEEK_API_KEY,undefined)
  const env = id=>spawnEnvForAgent(id,{HOME:process.cwd(),PATH:process.env.PATH},{},{})
  assert.equal(env('deepseek-harness').OPEN_HOUSE_DEEPSEEK_API_KEY,'fixture-only')
  assert.equal(env('claude').OPEN_HOUSE_DEEPSEEK_API_KEY,undefined)
  assert.equal(env('codex').OPEN_HOUSE_DEEPSEEK_API_KEY,undefined)
})
test('default and connection checks are offline, named DeepSeek models opt in to the online profile',()=>{
  const args = model => def.buildArgs('Reply with only: ok',[],[],{model})
  for(const model of [null,undefined,'default','local/template']) assert.ok(args(model).includes('--local-template'))
  assert.deepEqual(args('deepseek-official/deepseek-flash'),['--profile','open-design','--stdio'])
})
