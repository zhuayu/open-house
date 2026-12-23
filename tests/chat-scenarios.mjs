/** Isolated conversation cases for comparing the two actual Web clients.
 * Live cases use local/template. Other cases persist fixed sample events via
 * the native project conversation API so timing and message IDs are identical.
 */
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {base,sandbox} from './sandbox.mjs'
async function api(path,body,method=body?'POST':'GET'){
  assert.ok(path.startsWith('/api/'))
  const reply=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(45000),
    headers:body?{'Content-Type':'application/json'}:{}, body:body?JSON.stringify(body):undefined})
  assert.ok(reply.ok,path+' '+reply.status)
  return reply.headers.get('content-type')?.includes('application/json')?reply.json():reply.text()
}
export async function seedChat(){
  const projectId='house-chat-review'
  const project='/api/projects/'+projectId
  const conversationId=randomUUID()
  const route=id=>'/projects/'+projectId+'/conversations/'+id+'/files/index-2.html'
  const {project:created}=await api('/api/projects',{id:projectId,name:'海风书局',conversationId,conversationMode:'chat',projectLocationId:'default',metadata:{kind:'prototype'}})
  assert.ok(created.id===projectId&&!created.workspaceId&&!created.metadata?.baseDir)
  for(const message of ['做一个蓝色的品牌网站，标题为北岸书屋，副标题为沿着海风读好书。','标题改为海风书局，主色改为绿色。']){
    const {runId}=await api('/api/runs',{projectId,conversationId,message,model:'local/template',agentId:'deepseek-harness',
      assistantMessageId:randomUUID(),userMessageId:randomUUID(),clientRequestId:randomUUID()})
    const events=await api('/api/runs/'+runId+'/events')
    assert.match(events,/render_template/)
    assert.equal((await api('/api/runs/'+runId)).status,'succeeded')
  }
  const {messages}=await api(project+'/conversations/'+conversationId+'/messages')
  assert.deepEqual(messages.map(m=>m.role),['user','assistant','user','assistant'])
  assert.ok(messages[3].content.includes('index-2.html'))
  assert.ok(messages[3].events.some(evt=>evt.kind==='tool_result'))
  console.log('✓ 两轮 Harness 实际运行，四条消息、工具事件和第二版文件名已回读')
  const paths={turns:route(conversationId)}
  const answer=(content,events=[])=>({role:'assistant',content,runStatus:'succeeded',events:[...events,{kind:'text',text:content}]})
  const user=content=>({role:'user',content})
  async function scenario(key,title,rows){
    const {conversation}=await api(project+'/conversations',{title,sessionMode:'chat'})
    const address=project+'/conversations/'+conversation.id+'/messages'
    for (const [index,row] of rows.entries()) {
      const id=randomUUID()
      const startedAt=Date.now()-90000+index*20000
      const meta=row.role==='assistant'?{agentId:'deepseek-harness',startedAt,endedAt:startedAt+12000}:{}
      await api(address+'/'+id,{id,createOnly:true,...meta,...row},'PUT')
    }
    const restored=(await api(address)).messages
    assert.equal(restored.length,rows.length)
    for (const [i,row] of rows.entries()){
      assert.equal(restored[i].role,row.role)
      assert.equal(restored[i].content,row.content)
      if(row.events)assert.deepEqual(restored[i].events.map(e=>e.kind),row.events.map(e=>e.kind))
    }
    paths[key]=route(conversation.id)
    console.log('✓ 固定样例回读',title,restored.length)
  }
  await scenario('rich','页面调整记录',[
    user('保留书店原来的标题，调整页面留白。读书会的时间放在首屏，手机上也要清楚。'),
    answer('已更新 **首页布局**，并保留「海风书局」的标题。\n\n- 桌面端增加了标题和活动信息之间的留白。\n- 手机端改为单列，时间显示在报名按钮上方。\n\n可以在 `index-2.html` 中查看修改。',[
      {kind:'thinking',text:'检查现有首页的排版和移动端样式。'},
      {kind:'tool_use',id:'read-1',name:'read',input:{file_path:'index.html'}},
      {kind:'tool_result',toolUseId:'read-1',content:'<h1>海风书局</h1>',isError:false},
      {kind:'tool_use',id:'write-2',name:'write',input:{file_path:'index-2.html'}},
      {kind:'tool_result',toolUseId:'write-2',content:'Saved index-2.html',isError:false},
    ])
  ])
  await scenario('code','样式讨论',[
    user('主色和标题用什么样式？给我一段可以直接使用的 CSS。'),
    answer('## 标题和主色\n\n用深绿色搭配暖白色背景。标题随窗口宽度变化，最小字号为 **32 px**。\n\n```css\nh1 {\n  color: #165c57;\n  font-size: clamp(32px, 6vw, 72px);\n  line-height: 1.15;\n}\n```\n\n正文保留 `16px`，窄屏也能清楚阅读。')
  ])
  await scenario('form','需求确认',[
    user('设计一张本周末读书会的邀请函。'),
    answer('先确认两项活动信息。\n<question-form id="book-club" title="读书会邀请函">\n'+JSON.stringify({questions:[
      {id:'theme',label:'本次共读的书名',type:'text',required:true},
      {id:'location',label:'活动地点',type:'text',required:true}
    ]})+'\n</question-form>')
  ])
  await scenario('table','版式对比',[
    user('对比两种版式，整理成表格。'),
    answer('### 版式选择\n\n| 版式 | 适合内容 | 移动端 |\n| --- | --- | --- |\n| 单栏图文 | 活动邀请 | 保留顺序 |\n| 左文右图 | 新书介绍 | 文字优先 |\n\n> 本周的重点是邀请读者参加活动。\n\n建议使用 **单栏图文**，把时间、地点和报名按钮放在一起。')
  ])
  return paths
}
if(import.meta.main){
  const qa=await sandbox()
  try{await seedChat()}finally{await qa.close()}
}
