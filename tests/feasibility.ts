import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import { createArtifactParser } from '../design/apps/web/src/artifacts/parser'

// Only the provider is deterministic. Use real Harness lifecycle and OpenDesign streaming parser.
class TemplateAdapter extends LlmAdapter {
  async *stream(options) {
    const title = options.messages.at(-1).content[0].text
    const source = await readFile('design/design-templates/aster-atelier/example.html', 'utf8')
    const html = source.replaceAll('Aster Atelier', title)
    const text = '<artifact identifier="studio" type="text/html" title="Studio">\n' + html + '\n</artifact>'
    yield {type:'block-start',index:0,blockType:'text'}
    for (let i=0;i<text.length;i+=47) yield {type:'text-delta',index:0,text:text.slice(i,i+47)}
    yield {type:'block-end',index:0,block:{type:'text',text}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
}

async function open(root) {
  const ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, {root})
  const db = await ctx.storage.backend.get('json').kv.open({name:'studio',version:1,tables:['projects'],hasGlobal:false})
  return { ctx, db }
}

test('Harness AgentLoop → OpenDesign artifact stream → project preview after restart', {timeout:15000}, async t => {
  const root = await mkdtemp('.local/proof-')
  const {ctx, db} = await open(root)
  try {
    for (const plugin of [LlmRuntime, SessionStore, PersistedSessionDataService, SessionProjectionRegistry,
        SystemPrompt, ToolRuntime, NativeToolRegistry, AgentRegistry, AgentLoop]) await ctx.plugin(plugin, {})
    ctx.llm.registerAdapter(['local'], new TemplateAdapter())
    const agent = await ctx.agentLoop.create('studio', {provider:'local',model:'template'})
    const parser = createArtifactParser()
    const events = []
    ctx.on('agent/assistant-stream', ({frame}) => {
      if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') events.push(...parser.feed(frame.chunk.text))
    })
    await agent.followup(createUserMessage({content:[{type:'text',text:'Open House Studio'}],source:{kind:'user'}}))
    await agent.whenIdle()
    const log = agent.session.snapshotEvents()
    const end = log.findLast(e=>e.type==='turn/end')
    assert.equal(end?.data.reason.kind,'completed',JSON.stringify(end))
    assert.ok(log.some(e=>e.type==='assistant/message'))
    assert.ok(events.filter(e=>e.type==='artifact:chunk').length > 1)
    const file = events.find(e=>e.type==='artifact:end')
    assert.equal(file.identifier,'studio')
    await writeFile(join(root,'index.html'),file.fullContent)
    await db.putRecord('projects','studio',{path:'index.html',events:log})
    t.diagnostic(`${events.length} artifact events, ${log.length} session events, preview ${root}/index.html`)
  } finally {
    await ctx.fiber.dispose()
  }
  const restarted = await open(root)
  try {
    const stored = (await restarted.db.loadAll()).tables.projects.studio
    const html = await readFile(join(root,stored.path),'utf8')
    assert.match(html,/<title>Open House Studio/)
    assert.ok(stored.events.some(e=>e.type==='user/message'))
  } finally {
    await restarted.ctx.fiber.dispose()
  }
})
