import {test} from 'node:test'
import assert from 'node:assert/strict'
import {localHarnessMcpServers as select,localHarnessImages as images} from '../design/apps/daemon/dist/agent-protocol/dsh-profile/session.js'
import {parseHostCommand} from '../design/packages/dsh-runtime/src/protocol.ts'
const model='local-openai/vision'
const item={ id:'catalog', transport:'http', url:'http://127.0.0.1:8888/mcp', enabled:true, authMode:'none', label:'Local' }
test('Local MCP requires explicit approval and a local model. Only ID and URL cross the profile boundary',()=>{
  for (const m of [undefined,'deepseek/api','local/template','default']) assert.deepEqual(select([item],m,'catalog'),[])
  for (const ids of [undefined,'','*','catalog2']) assert.deepEqual(select([item],model,ids),[])
  assert.deepEqual(select([item,item],model,' catalog, second '),[{id:item.id,url:item.url}])
  const list=Array.from({length:9},(_,i)=>({...item,id:'tool'+i,url:'http://[::1]:8800/mcp'}))
  assert.equal(select(list,model,list.map(s=>s.id).join(',')).length,8)
})
test('Skip disabled, authenticated, executable, malformed or nonlocal services',()=>{
  const denied=[{enabled:false},{transport:'stdio'},{transport:'sse'},{authMode:'oauth'},{authMode:undefined},
    {headers:{'X-Client':'test'}},{env:{}},{args:[]},{command:'program'},{id:'bad id'},
    ...['https://localhost:8000/mcp','http://127.0.0.1:0/mcp','http://[::1]:65536/mcp','http://127.0.0.1:83/mcp?a=b',
        'http://127.0.0.1:90/path','http://192.0.2.1:99/mcp','http://127.0.0.1@localhost:87/mcp'].map(url=>({url}))]
  for(const overrides of denied) assert.deepEqual(select([{...item,...overrides}],model,'catalog,bad id'),[])
})
test('Only explicit local project image selections are eligible for vision input',()=>{
  const names=['a.jpg','assets/logo.PNG','a.jpg','../a.jpg','./x.png','/foo.jpeg','C:/x.jpg','file.txt','.hidden/a.webp','a.svg','a.JPG.exe']
  assert.deepEqual(images(names,model),['a.jpg','assets/logo.PNG'])
  assert.deepEqual(images(names,'deepseek/model'),[])
  const command={v:1,type:'execute',request_id:'one',cwd:'/project',prompt:'read',mcp_servers:[],local_images:['a.jpg'],model:{provider:'local-openai',id:'vision'}}
  assert.deepEqual(parseHostCommand(command).local_images,['a.jpg'])
  assert.throws(()=>parseHostCommand({...command,model:{provider:'other',id:'vision'}}))
  assert.throws(()=>parseHostCommand({...command,local_images:Array(5).fill('a.jpg')}))
})
