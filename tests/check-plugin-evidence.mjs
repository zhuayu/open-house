// Local replay only. No app, CLI, credentials or remote connections needed.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
const sharp=createRequire(import.meta.url)('../design/node_modules/.pnpm/node_modules/sharp')
const dir=new URL('../acceptance/codex-plugins/',import.meta.url)
async function read(name){
  assert.match(name,/^[a-z0-9.-]+$/)
  return readFile(new URL(name,dir))
}
const hash=b=>createHash('sha256').update(b).digest('hex')
const evidence=JSON.parse(await read('evidence.json'))
assert.equal(evidence.cliInstalledOffline.length,8)
assert(evidence.cliInstalledOffline.every(p=>p.enabled&&p.installed))
assert(evidence.rpcFilteredInventory.skills.some(s=>s.pluginId==='plan@openai-bundled'&&s.enabled))
const [attempt,native]=evidence.nativeTrials
assert(attempt.events.some(e=>e.briefGuide&&e.ok))
assert.equal(attempt.sha256,undefined)
assert(native.events.some(e=>e.inputs?.includes('skill')))
assert(native.events.some(e=>e.briefGuide&&e.ok))
assert(native.events.some(e=>e.type==='fileChange'&&e.localBrief&&e.status==='completed'))
assert.equal(native.status,'completed')
assert(native.events.some(e=>e.newBrief&&e.modeSwitch))
assert.equal(native.sha256,hash(await read('native-plan.md')))
console.log('✓ Codex 原生 Plan 技能输入、指南读取、写入和首轮未落盘记录')
assert.equal(new Set(evidence.projects.map(t=>t.runId)).size,8)
assert.equal(evidence.projects.length,8)
assert.equal(new Set(evidence.projects.map(p=>p.project)).size,8)
assert.equal(new Set(evidence.projects.flatMap(p=>Object.keys(p.reopened.files))).size,10)
for(const app of ['original','house']){
  for(const kind of ['card','web','skill','bridge']){
    const t=evidence.projects.find(p=>p.case===kind&&p.app===app)
    const entry=t.runs[0], r=entry.run??entry
    assert.equal(r.agentId,'codex')
    assert.equal(r.status,'succeeded')
    assert.equal(r.exitCode,0)
    assert.equal(t.runId,r.id)
    const check=t.reopened
    assert.notEqual(t.daemonPid,check.daemonPid)
    assert(check.projectIdMatches&&check.userMatched&&check.assistantRunMatched&&check.messages===2)
    for(const [file,sha] of Object.entries(check.files))assert.equal(hash(await read(file)),sha)
    if(kind==='bridge'){
      assert(t.prompt.includes('$plan:plan')&&t.containsTitle)
      assert(entry.briefIntro&&!entry.batchFooter)
      assert(entry.guideResult.toolOK&&entry.guideResult.correctHeading&&entry.guideResult.containsFirstParagraph)
      assert.equal(entry.guideResult.length,4602)
      assert(entry.tools.some(x=>x.nativeGuide&&x.ok))
      const brief=await read(app+'-bridge-plan.md')
      assert.equal(t.sha256,hash(brief))
      assert.equal(t.bytes,brief.length)
      assert([/Finch Lantern/,/20[- ]minutes?\b/,/six guests/i,/moonlight/i,/## Open questions/].every(pattern=>pattern.test(brief.toString())))
      console.log('✓',app,'聊天点名原生技能，已读指南和写入简报')
      continue
    }
    assert.equal(t.plugins,478)
    assert.equal(t.skills,169)
    const proof=(await read(app+'-'+kind+'-proof.txt')).toString()
    const hashes=t.pairedShellEvidence.filter(e=>e.success).flatMap(e=>e.hashes)
    const signals=t.pairedShellEvidence.filter(e=>e.success).flatMap(e=>e.matchedInToolResult)
    assert(entry.tools.some(x=>x.tool==='Bash'&&x.paired&&x.readsSkill&&!x.error))
    if(kind==='skill'){
      const s=t.stagedBody
      assert.equal(t.skillApplied,'card-twitter')
      assert.equal(r.pluginId,'od-next-strategy')
      const body=(await readFile(new URL('../design/skills/card-twitter/SKILL.md',import.meta.url),'utf8')).split('\n---\n').slice(1).join('\n---\n')
      assert.equal(hash(body),s.sha256)
      assert(signals.includes('1600px')&&signals.includes('Insight'))
      assert(hashes.includes(s.sha256)&&proof.includes(s.sha256)&&s.bodyIdentical&&s.proofMatches)
      assert(s.sourceHasExample&&!s.examplePresent&&proof.includes('example.md'))
      assert(['1600','900','Insight','Data','Quote'].every(x=>proof.includes(x)))
      console.log('△',app,'独立技能正文已使用，未随附 example.md')
      continue
    }
    assert(t.sourceKind==='bundled'&&t.projectPinned&&t.runPinned&&check.snapshotVerified)
    assert.equal(r.pluginId,t.plugin)
    assert.equal(t.conversationDatabaseSnapshot,t.snapshot)
    assert.equal(t.snapshot,r.appliedPluginSnapshotId)
    assert.deepEqual(entry.pipeline.filter(([name])=>name==='pipeline_stage_completed').map(([,stage])=>stage),['plan','generate','critique'])
    assert.equal(t.assets.length,kind==='web'?3:2)
    for(const file of t.assets){
      assert(file.matchingStagedFiles.length&&file.hashInAgentFile)
      assert(hashes.includes(file.sha256)&&proof.includes(file.sha256))
      assert(['card-twitter','web-prototype'].includes(t.folder))
      assert(['SKILL.md','example.html','assets/template.html','references/layouts.md'].includes(file.name))
      const shipped=await readFile(new URL('../design/plugins/_official/examples/'+t.folder+'/'+file.name,import.meta.url))
      assert.equal(hash(shipped),file.sha256)
    }
    if(kind==='web'){
      assert(t.canonHasMarker&&t.audienceInSnapshot&&t.markerInOutput&&!t.prompt.includes(t.marker))
      assert(proof.includes(t.marker)&&signals.includes('OD web-prototype seed')&&signals.includes('Layout 1'))
      assert(proof.includes('Template main id: content')&&proof.includes('Layout 1 — Hero, centered'))
    }else{
      assert(t.output['index.html'].preview&&signals.includes('1600px')&&signals.includes('Insight'))
      const html=(await read(app+'-card-index.html')).toString()
      for(const x of ['1600px','900px','Mira Reef','FINCH PRESS','harbor.'])assert(html.includes(x))
    }
    console.log('✓',app,kind,'快照、执行证据、资源校验、输出和重启回读')
  }
}
assert.notEqual(evidence.projects.find(t=>t.case==='web'&&t.app==='house').marker,evidence.projects.find(t=>t.case==='web'&&t.app==='original').marker)
for(const [name,expectedChanges] of Object.entries({card:202,web:202,skill:125048,result:204590})){
 const images=await Promise.all(['original','house'].map(async app=>{
  const file=app+'-'+name+'.jpg'
  const bytes=await read(file)
  assert.equal(hash(bytes),evidence.screenshots[file])
  const {info,data}=await sharp(bytes).toColourspace('srgb').removeAlpha().raw().toBuffer({resolveWithObject:true})
  assert.deepEqual([info.width,info.height,info.channels],[1280,720,3])
  return data
 }))
 let changes=0
 const [a,b]=images
 for(let i=0;i<a.length;i+=3)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2])changes++
 assert.equal(changes,expectedChanges)
 console.log(name,changes,'像素不同，整屏一致率', (100*(1-changes/(1280*720))).toFixed(4)+'%')
}
