/** No disk access or login. Check only how the selected executable's env is built. */
import assert from 'node:assert/strict'
import test from 'node:test'
import {spawnEnvForAgent} from '../design/apps/daemon/dist/runtimes/env.js'

const isolated = { HOME:'/isolated', CODEX_HOME:'/isolated/.codex', OPEN_HOUSE_DSH:'1' }
const shared = {...isolated,OPEN_HOUSE_CLI_HOME:'/local-account',OPEN_HOUSE_LOCAL_MCP_IDS:'catalog'}
const env=(id,base=shared,config={})=>spawnEnvForAgent(id,base,config,{})
test('Claude and Codex reuse only their respective homes without copying credentials',()=>{
  assert.equal(env('claude').HOME,'/local-account')
  assert.equal(env('claude').CODEX_HOME,'/isolated/.codex')
  assert.equal(env('codex').CODEX_HOME,'/local-account/.codex')
  assert.equal(env('codex').HOME,'/isolated')
  for(const id of ['claude','codex','other','deepseek-harness']){
    const values=env(id)
    assert.equal(values.OPEN_HOUSE_CLI_HOME,undefined)
    assert.equal(values.OPEN_HOUSE_LOCAL_MCP_IDS,undefined)
    assert.equal(values.OPENAI_API_KEY,undefined)
    assert.equal(values.ANTHROPIC_API_KEY,undefined)
    if(!['claude','codex'].includes(id)){
      assert.equal(values.HOME,'/isolated')
      assert.equal(values.CODEX_HOME,'/isolated/.codex')
    }
  }
})
test('Custom paths, isolated instances, and standalone OpenDesign retain their own home policy',()=>{
  assert.equal(env('codex',shared,{CODEX_HOME:'/custom'}).CODEX_HOME,'/custom')
  const claude=env('claude',shared,{CLAUDE_CONFIG_DIR:'/custom'})
  assert.equal(claude.HOME,'/isolated')
  assert.equal(claude.CLAUDE_CONFIG_DIR,'/custom')
  for(const base of [isolated,{...shared,OPEN_HOUSE_DSH:undefined},{...shared,OPEN_HOUSE_CLI_HOME:'relative'}]){
    assert.equal(env('codex',base).CODEX_HOME,isolated.CODEX_HOME)
    assert.equal(env('claude',base).HOME,isolated.HOME)
  }
})
