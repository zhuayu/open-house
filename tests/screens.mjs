// Temporary loopback-only comparison origins with a disposable QA instance.
// Browser interaction and capture are done separately. This server never automates a browser.
import { createServer, request } from 'node:http'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, stat } from 'node:fs/promises'
import { join,resolve } from 'node:path'
import { once } from 'node:events'
import { sandbox,base } from './sandbox.mjs'
import { seedChat } from './chat-scenarios.mjs'
const root=resolve(import.meta.dirname,'..')
const ref=resolve(root,'design/.tmp/reference-web')
await stat(join(ref,'.next/BUILD_ID'))
const qa=await sandbox()
const key=randomUUID()
const fixture='house-visual-review'
const conversation=randomUUID()
const review=process.argv.includes('--review')
const out=review?'.local/continuation/web':'acceptance/web'
const servers=[]
let ended=false
const next=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','17604'],{
  cwd:ref,env:{PATH:process.env.PATH,HOME:join(qa.dir,'home'),NODE_OPTIONS:'--import='+new URL('./loopback-only.mjs',import.meta.url).href,
  NEXT_TELEMETRY_DISABLED:'1',OD_WEB_OUTPUT_MODE:'server'},stdio:['ignore','inherit','inherit']})
async function close() {
  if(ended)return
  ended=true
  for(const server of servers){server.closeAllConnections();server.close()}
  next.kill('SIGTERM')
  await qa.close()
  console.log('Temporary visual workspace removed.')
}
for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>void close())
async function send(path,body) {
  const response=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error'})
  if(!response.ok)throw Error(path+' '+response.status)
}
const paths={
  projects:'/drafts', directory:'/projects', gallery:'/design-systems', newdesign:'/design-systems/create',
  project:'/projects/'+fixture, history:'/projects/'+fixture+'/conversations/'+conversation,
  combined:'/projects/'+fixture+'/conversations/'+conversation+'/files/brief.md',
  appleDetail:'/design-systems/apple', brands:'/brands', legacyBrand:'/brands/apple',
  legacyPlugin:'/plugins/od-default', legacyTasks:'/tasks', demo:'/collab-demo',
  settings:'/settings', plugins:'/plugins', marketplace:'/marketplace', detail:'/marketplace/od-default',
  integrations:'/integrations', tasks:'/automations', onboarding:'/onboarding',studio:'/projects/'+fixture+'/files/preview.html',
  markdown:'/projects/'+fixture+'/files/brief.md',css:'/projects/'+fixture+'/files/design.css', home:'/', community:'/community',
}
const page=(res,html)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end('<!DOCTYPE html><meta charset="utf-8">'+html)}
async function listen(port,callback) {
  const server=createServer((req,res)=>{
    if(req.headers.host!=='127.0.0.1:'+port || !req.url.startsWith('/')||req.url.startsWith('//'))return res.writeHead(400).end()
    Promise.resolve(callback(req,res)).catch(()=>res.writeHead(502).end())
  })
  servers.push(server);server.listen(port,'127.0.0.1');await once(server,'listening')
}
try {
  await send('/api/projects',{id:fixture,name:'岸边读书会',conversationId:conversation,conversationMode:'chat',projectLocationId:'default',metadata:{kind:'prototype'}})
  const files={
    'preview.html':'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>岸边读书会</title><link rel="stylesheet" href="design.css"><body><header>SHORE · READING CLUB</header><main><small>第 01 期　 /　周六下午 3 点</small><h1>潮汐与书页</h1><p>在海边，读一本没有读完的书。</p></main></body></html>',
    'design.css':'body { background: #f4f1e8; color: #165c57; margin: 8%; font: 16px/1.6 system-ui }\nheader { letter-spacing: .15em; border-bottom: 1px solid; padding-bottom: 16px }\nmain { margin-top: 22% }\nh1 { font: 600 8vw/1.2 serif; margin: 16px 0 }',
    'brief.md':'# 岸边读书会\n\n一期在海边举行的共读活动。\n\n## 活动安排\n\n- 自由阅读\n- 章节分享\n- 交换书签\n\n**时间**　周六下午 3 点\n',
  }
  for(const [name,content] of Object.entries(files))await send('/api/projects/'+fixture+'/files',{name,content,overwrite:false})
  if (review) Object.assign(paths,await seedChat())
  await mkdir(out,{recursive:true})
  for (const [port,upstream] of [[17605,17604],[17606,17574]])await listen(port,async(req,res)=>{
    if(req.url==='/setup')return page(res,'<title>本机对照目录</title><h1>本机测试条件</h1><p>仅初始化此临时浏览器来源的中文偏好、展开导航、视频标签和邀请横幅状态。</p><button>使用相同偏好</button><p id="state"></p><nav>'+
      Object.entries(paths).map(([id,path])=>'<a href="'+path+'">'+id+'</a> ').join('')+
      `</nav><script>document.querySelector('button').onclick=()=>{
        for(const [k,v] of Object.entries({'od.entry.railOpen':'true','od.invitation-banner.dismissed:local':'1',
        'open-design:locale':'zh-CN','open-design:locale-source':'manual',
        'open-design:home-composer:chip':JSON.stringify({chipId:'video',pluginId:'od-media-generation',projectKind:'video'})}))localStorage.setItem(k,v)
        document.querySelector('#state').textContent='偏好已应用'
      }</script>`)
    if(req.method!=='GET'&&req.method!=='HEAD'){
      if(!review || req.headers.origin!=='http://127.0.0.1:'+port)return res.writeHead(405).end()
      const isTest=req.url==='/api/test/connection'&&req.method==='POST'
      const isPrefs=req.url==='/api/app-config'&&req.method==='PUT'
      if(!isTest&&!isPrefs)return res.writeHead(405).end()
      let raw=''
      for await (const chunk of req.setEncoding('utf8')) {raw+=chunk;if(raw.length>200000)return res.writeHead(413).end()}
      let body=JSON.parse(raw)
      if(isTest){
        if(body.mode!=='agent'||body.agentId!=='deepseek-harness'||!['default','local/template',undefined].includes(body.model))return res.writeHead(403).end()
        body={mode:'agent',agentId:'deepseek-harness',model:'local/template'}
      } else {
        // Only persist first-run presentation preferences in this disposable instance.
        const {config}=await (await fetch(base+req.url,{redirect:'error'})).json()
        body={...config,...Object.fromEntries(Object.entries(body).filter(([key,v])=>
          ['onboardingCompleted','locale','theme'].includes(key)&&['boolean','string'].includes(typeof v)))}
      }
      const reply=await fetch(base+req.url,{method:req.method,redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
      res.writeHead(reply.status,{'Content-Type':'application/json'}).end(await reply.text())
      return
    }
    const route=req.url.split('?')[0]
    const target=/^\/(?:api|artifacts|frames)\//.test(route)?17574:upstream
    const host='127.0.0.1:'+target
    const headers={host,'accept':req.headers.accept||'*/*','accept-language':'zh-CN'}
    if(req.headers.range) headers.range=req.headers.range
    const hop=request({host:'127.0.0.1',port:target,path:req.url,method:req.method,headers},response=>{
      const h={...response.headers,'cache-control':'no-store'}
      delete h['set-cookie']
      if(h.location && !/^\/(?!\/)/.test(h.location))return res.writeHead(403).end()
      h['content-security-policy']="default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self' blob: data:; form-action 'self'; object-src 'none'"
      res.writeHead(response.statusCode,h);response.pipe(res)
    })
    hop.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end()})
    res.on('close',()=>hop.destroy());hop.end()
  })
  await listen(17607,async(req,res)=>{
    if(req.url!=='/'+key)return res.writeHead(404).end()
    if(req.method==='GET')return page(res,`<title>配对归档</title><h1>将 Web 对照保存至 open-house/${out}</h1>
    <label>状态名<input id="pair"></label><label>原版 JPEG<textarea id="before"></textarea></label><label>复刻版 JPEG<textarea id="after"></textarea></label>
    <button>保存本机截图</button><p role="status"></p><script>document.querySelector('button').onclick=async()=>{
      const inputs=['pair','before','after'].map(id=>document.getElementById(id))
      const request=fetch(location.href,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(inputs.map(i=>i.value))})
      for(const i of inputs)i.value=''
      document.querySelector('[role=status]').textContent=await (await request).text()
    }</script>`)
    if(req.method!=='POST'||req.headers.origin!=='http://127.0.0.1:17607'||req.headers['content-type']!=='application/json')return res.writeHead(403).end()
    let text=''
    for await (const buf of req){text+=buf;if(text.length>6000000)throw Error()}
    const [name,...data]=JSON.parse(text)
    if(!/^[a-z-]{2,32}$/.test(name)||data.length!==2)throw Error()
    const bytes=data.map(i=>Buffer.from(i,'base64'))
    if(bytes.some(b=>b.readUInt16BE()!==0xffd8||b.readUInt16BE(b.length-2)!==0xffd9))throw Error()
    for(const [i,version] of ['reference','open-house'].entries())await writeFile(out+'/'+name+'-'+version+'.jpg',bytes[i],{flag:'wx'})
    res.end('已保存 '+name+' '+bytes.map(b=>b.length).join(' / '))
  })
  console.log('http://127.0.0.1:17605/setup','http://127.0.0.1:17606/setup','http://127.0.0.1:17607/'+key)
  setTimeout(()=>void close(),1800000).unref()
} catch(err) {await close();throw err}
