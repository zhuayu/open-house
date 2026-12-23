import assert from 'node:assert/strict'
import {before, test} from 'node:test'
import {createHash, generateKeyPairSync, sign} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import fs from 'node:fs/promises'
import {Socket} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import {createGoogle} from './google.mjs'
import {prepareSignedKeys} from './deploy/refresh-public-keys.mjs'
import {initialOutbox} from './deploy/google-outbox.mjs'
import {createDistributor} from './deploy/distribute-public-keys.mjs'
import {createReceiver} from './deploy/receive-public-keys.mjs'

const epoch = 2_000_000_000_000
const clientId = 'isolated.apps.googleusercontent.com'
const signer = generateKeyPairSync('ed25519')
const verifyKey = signer.publicKey.export({format:'jwk'}).x
let a, b
async function synthetic(kid) {
  const {privateKey,publicKey} = await generateKeyPair('RS256')
  return {
    jwk:{...await exportJWK(publicKey),kid,use:'sig',alg:'RS256'},
    issue:()=>new SignJWT({nonce:'fixture',email:'account@example.invalid',email_verified:true,sub:'test'})
      .setProtectedHeader({alg:'RS256',kid}).setAudience(clientId).setIssuer('https://accounts.google.com')
      .setIssuedAt().setExpirationTime('5m').sign(privateKey),
  }
}
before(async()=>{a=await synthetic('a'); b=await synthetic('b')})

async function fixture(t, lifetime=120) {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:epoch})
  const tick=ms=>t.mock.timers.tick(ms)
  const root=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'oh-distribution-')))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const directory=join(root,'receive')
  const privateDir=join(root,'private')
  await fs.mkdir(directory,{mode:0o700})
  await fs.mkdir(privateDir,{mode:0o700})
  const publicCache=join(directory,'google-signed-keys.json')
  const statePath=join(privateDir,'google-key-version.json')
  const ownerUid=process.getuid()
  const faults={}
  const source={at:epoch-1000,key:a,lifetime}
  const calls={fetch:0,sign:0,send:0,ack:0}
  const sockets=t.mock.method(Socket.prototype,'connect',()=>{throw Error('Network blocked')})
  const endpoint=t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.fetch++
    if(faults.offline) throw Error('simulated outage')
    if(faults.large){
      const text=JSON.stringify({keys:[source.key.jwk],extra:'x'.repeat(131072)})
      return new Response(new ReadableStream({
        start(c){
          c.enqueue(Buffer.from(text.slice(0,65536)))
          c.enqueue(Buffer.from(text.slice(65536)))
          c.close()
        },
      }),{headers:{date:new Date(source.at).toUTCString(),'cache-control':'max-age=120'}})
    }
    const {at,key,lifetime}=source
    return Response.json({keys:[key.jwk]},{
      headers:{date:new Date(at).toUTCString(),'cache-control':'public, max-age='+lifetime+', must-revalidate'},
    })
  })
  t.after(()=>{
    assert.equal(sockets.mock.callCount(),0)
    for (const {arguments:[url,options]} of endpoint.mock.calls) {
      assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs')
      assert.equal(options.redirect,'error')
      assert.ok(options.signal instanceof AbortSignal)
    }
  })
  const signing=async payload=>{
    calls.sign++
    if(faults.sign) throw Error('private diagnostic should never be reported')
    return sign(null,payload,signer.privateKey)
  }
  // Separate, one-time enrollment. The channel has no checkpoint operation.
  const seed=await prepareSignedKeys({sign:signing,verifyKey})
  const outboxPath=join(root,'sender','latest')
  await fs.mkdir(join(root,'sender'),{mode:0o700})
  await fs.writeFile(outboxPath,initialOutbox(seed.bytes,verifyKey),{flag:'wx',mode:0o600})
  await fs.writeFile(publicCache,seed.bytes,{mode:0o644})
  await fs.chmod(publicCache,0o644)
  await fs.writeFile(statePath,seed.initialCheckpoint,{mode:0o600})
  const receive=createReceiver({directory,verifyKey,ownerUid})
  const sent=[]
  // Fake authenticated transport: a fixed peer and only one bytes-in operation.
  const deliver=async (bytes,{requestId,signal})=>{
    calls.send++
    sent.push(Buffer.from(bytes))
    if(faults.wrongPeer || faults.link) throw Error('channel unavailable')
    if(faults.tamper) bytes[12]^=1
    signal.throwIfAborted()
    const ack=await receive(bytes)
    if(faults.lost) throw Error('lost reply')
    if(faults.badReceipt) return {...ack,requestId,sha256:'bad'}
    calls.ack++
    return {...ack,requestId}
  }
  const factory=(options={})=>createDistributor({
    sign:signing,verifyKey,initialBytes:seed.bytes,deliver,...options,
  })
  const run=factory()
  const single=async (use=run)=>{
    let info
    await use({rounds:1,wait:tick,report:r=>{ info=r }})
    return info
  }
  const auth=()=>createGoogle({clientId,source:'file',verifyKey,publicCache,statePath,ownerUid})
  const verify=async (key,g=auth())=>g.identity(await key.issue(),'fixture')
  const installed=()=>fs.readFile(publicCache)
  const journal=async()=>JSON.parse(await fs.readFile(outboxPath)).state
  return {directory,journal,source,faults,calls,seed,run,single,factory,auth,verify,installed,tick,sent,receive,deliver,statePath,outboxPath}
}

test('a restarted distributor can retry a supplied unconfirmed original while offline',async t=>{
  const {single,source,faults,sent,factory,calls}=await fixture(t)
  source.at=epoch
  faults.link=true
  assert.equal((await single()).acknowledged,false)
  faults.link=false
  faults.offline=true
  const result=await single(factory({initialBytes:sent[0]}))
  assert.equal(result.acknowledged,true)
  assert.deepEqual(result.errors,['source-or-signer'])
  assert.deepEqual(sent[1],sent[0])
  assert.equal(calls.sign,2)
})

// The child receives only synthetic inputs over stdin. Exit before any catch,
// finally, report or subsequent run can save the bytes for it.
function crashAt({directory,outboxPath,seed},stage) {
  const moduleURL=new URL('./deploy/distribute-public-keys.mjs',import.meta.url).href
  const receiverURL=new URL('./deploy/receive-public-keys.mjs',import.meta.url).href
  const code=`
    import {createDistributor} from ${JSON.stringify(moduleURL)}
    import {createReceiver} from ${JSON.stringify(receiverURL)}
    import {createPrivateKey,sign} from 'node:crypto'
    import {readFileSync} from 'node:fs'
    import fs from 'node:fs/promises'
    import {Socket} from 'node:net'
    Socket.prototype.connect=()=>process.exit(80)
    const {directory,stage,outboxPath,initial,verifyKey,key,jwk,epoch}=JSON.parse(readFileSync(0))
    Date.now=()=>epoch
    globalThis.fetch=async()=>Response.json({keys:[jwk]},{
      headers:{date:new Date(epoch).toUTCString(),'cache-control':'max-age=120'},
    })
    if(stage==='locked')globalThis.fetch=()=>process.exit(80)
    const receive=createReceiver({directory,verifyKey,ownerUid:process.getuid()})
    const run=createDistributor({
      outboxPath,verifyKey,initialBytes:Buffer.from(initial,'base64'),
      sign(payload){
        if(stage==='intent')process.exit(84)
        const result=sign(null,payload,createPrivateKey({format:'jwk',key}))
        if(stage==='sign')process.exit(81)
        if(stage==='returned'){
          const open=fs.open
          fs.open=async (path,...args)=>{
            if(path===outboxPath+'.pending')process.exit(89)
            return open(path,...args)
          }
        }
        return result
      },
      async deliver(bytes,{requestId}){
        if(stage==='deliver')process.exit(82)
        const ack=await receive(bytes)
        if(stage==='installed')process.exit(85)
        const open=fs.open
        fs.open=async (path,...args)=>{
          if(stage==='receipt' && path===outboxPath+'.pending')process.exit(86)
          return open(path,...args)
        }
        return {...ack,requestId}
      },
    })
    await run({rounds:1,wait(){},report(r){
      if(stage==='locked' && r.errors.join()==='outbox')process.exit(88)
      process.exit(r.acknowledged?87:83)
    }})
  `
  const result=spawnSync(process.execPath,['--input-type=module','-e',code],{
    env:{},timeout:10_000, input:JSON.stringify({
      directory,stage,epoch,outboxPath,verifyKey,initial:seed.bytes.toString('base64'),
      jwk:b.jwk,key:signer.privateKey.export({format:'jwk'}),
    }),
  })
  assert.equal(result.status,{intent:84,sign:81,deliver:82,installed:85,receipt:86,confirmed:87,locked:88,returned:89}[stage])
}

test('a durable intent alone never authorizes delivery or a second signature on restart',async t=>{
  const f=await fixture(t)
  crashAt(f,'intent')
  const {single,factory,outboxPath,journal,calls,source,faults}=f
  const {intent}=await journal()
  assert.equal(intent.issuedAt,epoch)
  assert.match(intent.sha256,/^[a-f0-9]{64}$/)
  source.at=epoch
  source.key=b
  for(const offline of [true,false]){
    faults.offline=offline
    assert.ok((await single(factory({outboxPath}))).errors.includes('outbox'))
    assert.deepEqual((await journal()).intent,intent)
  }
  assert.equal(calls.sign,1)
  assert.equal(calls.send,0)
})

for(const stage of ['installed','receipt','confirmed']){
  test('process exit at '+stage+' only suppresses re-delivery after durable confirmation',async t=>{
    const f=await fixture(t)
    const {single,factory,outboxPath,journal,calls,faults,installed,sent}=f
    crashAt(f,stage)
    const record=await journal()
    const original=Buffer.from(JSON.stringify(record.signed))
    assert.deepEqual(await installed(),original)
    const confirmed=stage==='confirmed'
    assert.equal(!!record.receipt,confirmed)
    faults.offline=true
    const report=await single(factory({outboxPath}))
    assert.equal(report.acknowledged,!confirmed)
    assert.equal(report.confirmedUntil,epoch+120_000)
    assert.ok(report.persisted && !report.signed && !report.fetched)
    assert.deepEqual(sent,confirmed?[]:[original])
    assert.equal(calls.sign,1)
    assert.ok((await journal()).receipt)
  })
}

for(const stage of ['sign','returned']){
  test('crash at '+stage+' before saving the original prevents signing a conflict',async t=>{
    const f=await fixture(t)
    const {outboxPath,source,calls,single,factory,installed,seed}=f
    crashAt(f,stage)
    source.at=epoch // same version, different key
    const event=await single(factory({outboxPath}))
    assert.equal(calls.sign,1) // enrollment only
    assert.equal(calls.send,0)
    assert.equal(event.acknowledged,false)
    assert.ok(event.errors.includes('outbox'))
    assert.deepEqual(await installed(),seed.bytes)
    const unfinished=await f.journal()
    assert.deepEqual(unfinished.signed,JSON.parse(seed.bytes))
    assert.equal(unfinished.intent.issuedAt,epoch)
    assert.equal(unfinished.receipt,null)
    f.tick(1000)
    source.at=epoch+1000
    const next=await single(factory({outboxPath}))
    assert.ok(next.acknowledged && next.persisted && next.signed && next.fetched)
    assert.equal((await f.journal()).receipt.issuedAt,source.at)
  })
}

test('crash entering delivery preserves the exact signed original for offline restart',async t=>{
  const f=await fixture(t)
  const {outboxPath,faults,seed,factory,single,calls,installed,sent,auth,verify,statePath}=f
  const g=auth()
  await verify(a,g)
  crashAt(f,'deliver')
  const {signed,intent,receipt}=await f.journal()
  assert.equal(intent,null)
  assert.equal(receipt,null)
  const original=Buffer.from(JSON.stringify(signed))
  assert.notDeepEqual(original,seed.bytes)
  assert.deepEqual(await installed(),seed.bytes)
  faults.offline=true
  const event=await single(factory({outboxPath}))
  assert.equal(event.acknowledged,true)
  assert.equal(calls.sign,1)
  assert.deepEqual(sent,[original])
  assert.deepEqual(await installed(),original)
  assert.equal(await fs.readFile(statePath,'utf8'),seed.initialCheckpoint)
  await verify(b,g)
  await assert.rejects(verify(a,g))
})

test('finite automatic run rotates keys, survives a source outage and recovers after expiry',async t=>{
  const {source,faults,run,verify,auth,tick,calls}=await fixture(t,30)
  const g=auth()
  await verify(a,g)
  source.at=epoch
  const events=[]
  await run({
    rounds:20,wait:tick,
    async report(event){
      events.push(event)
      if(events.length===1){
        assert.equal(event.acknowledged,true)
        assert.equal(event.nextDelayMs,6000)
        faults.offline=true
      }
      if(Date.now()>=epoch+30_000 && faults.offline){
        assert.ok(event.errors.includes('expired'))
        await assert.rejects(verify(a,g))
        assert.equal(g.ready(),false)
        faults.offline=false
        source.at=Math.floor(Date.now()/1000)*1000
        source.key=b
        source.lifetime=3600
      }else if(source.key===b){
        assert.ok(event.acknowledged)
        await verify(b,g)
        await assert.rejects(verify(a,g))
      }
    },
  })
  assert.ok(events.some(e=>e.errors.includes('expired')))
  assert.equal(events.at(-1).failures,0)
  assert.equal(events.length,20)
  assert.equal(calls.fetch,21) // enrollment plus one fixed-origin request per round
  assert.equal(calls.sign,3)
})

test('24 simulated hours: bounded cadence and recovery from channel failure without a process restart',async t=>{
  const {run,tick,source,faults,auth,verify}=await fixture(t,7200)
  const g=auth()
  let failed=0, recovered=0, rounds=0
  function plan(){
    const elapsed=Date.now()-epoch
    source.at=Math.floor(Date.now()/1000)*1000
    source.key=elapsed<12*3600_000?a:b
    faults.link=elapsed>=3*3600_000 && elapsed<3*3600_000+120_000
  }
  plan()
  await run({rounds:160,wait:ms=>{tick(ms);plan()},async report(r){
    rounds++
    assert.ok(r.nextDelayMs>=1000 && r.nextDelayMs<=600_000)
    if(faults.link)failed++
    else if(failed && r.acknowledged)recovered++
    assert.ok(await g.available())
    if(rounds%12===0)await verify(source.key,g)
  }})
  assert.ok(failed>0 && recovered>0 && Date.now()-epoch>=24*3600_000)
  await verify(b,g)
  await assert.rejects(verify(a,g))
})

test('lost acknowledgement retries exact bytes offline; no stale replay or invented receipt',async t=>{
  const {single,source,faults,sent,tick,installed,calls,auth}=await fixture(t,100)
  source.at=epoch
  faults.lost=true
  const first=await single()
  assert.equal(first.confirmedUntil,null)
  assert.equal(first.nextDelayMs,5000)
  assert.deepEqual(await installed(),sent[0])
  faults.lost=false
  faults.offline=true
  faults.badReceipt=true
  tick(5000)
  const second=await single()
  assert.equal(second.acknowledged,false)
  assert.equal(second.nextDelayMs,10000)
  faults.badReceipt=false
  tick(10000)
  const retry=await single()
  assert.equal(retry.acknowledged,true)
  assert.deepEqual(retry.errors,['source-or-signer'])
  assert.equal(retry.confirmedUntil,first.expiresAt)
  assert.ok(sent.every(s=>s.equals(sent[0])))
  assert.equal(calls.sign,2)
  tick(85_000)
  assert.ok((await single()).errors.includes('expired'))
  assert.equal(calls.send,3)
  assert.equal(await auth().available(),false)
})

test('wrong peer, tamper, failed signing and issuer rollback never replace the accepted snapshot',async t=>{
  const {single,source,faults,installed,seed,calls,statePath,receive,tick}=await fixture(t)
  source.at=epoch
  for(const fault of ['sign','wrongPeer','tamper']){
    faults[fault]=true
    const result=await single()
    assert.equal(result.acknowledged,false)
    assert.ok(!JSON.stringify(result).includes('private diagnostic'))
    assert.deepEqual(await installed(),seed.bytes)
    faults[fault]=false
  }
  const success=await single()
  assert.ok(success.acknowledged)
  assert.equal(calls.sign,3)
  const accepted=await installed()
  assert.equal(await fs.readFile(statePath,'utf8'),seed.initialCheckpoint)
  tick(1000)
  source.lifetime=600
  const unchanged=await single()
  assert.equal(unchanged.expiresAt,success.expiresAt)
  assert.equal(unchanged.renewed,false)
  source.key=b
  assert.ok((await single()).errors.includes('source-or-signer'))
  source.at-=1000
  assert.ok((await single()).errors.includes('source-or-signer'))
  assert.equal(calls.sign,3)
  await assert.rejects(receive(seed.bytes))
  assert.deepEqual(await installed(),accepted)
})

test('retry a newer version in place of a failed one; reject a late or older delivery',async t=>{
  const {single,source,faults,installed,receive,tick,sent,verify}=await fixture(t)
  source.at=epoch
  faults.link=true
  await single()
  tick(5000)
  faults.link=false
  source.key=b
  source.at=Date.now()
  assert.ok((await single()).acknowledged)
  await assert.rejects(receive(sent[0]))
  assert.deepEqual(await installed(),sent[1])
  await verify(b)
})

test('overlap and unbounded runs are refused; hung delivery times out and retries',async t=>{
  const {source,factory,single,deliver,tick}=await fixture(t)
  source.at=epoch
  const started=Promise.withResolvers()
  let first=true
  const run=factory({deliver:(bytes,context)=>{
    if(!first)return deliver(bytes,context)
    first=false
    started.resolve()
    return new Promise((_,reject)=>context.signal.addEventListener('abort',()=>reject(Error('aborted'))))
  }})
  await assert.rejects(run({rounds:Infinity,wait:()=>{},report:()=>{}}))
  const attempt=single(run)
  await started.promise
  await assert.rejects(single(run))
  tick(5000)
  assert.deepEqual((await attempt).errors,['delivery-or-receipt'])
  assert.ok((await single(run)).acknowledged)
})

test('a three-second enrollment window prioritizes an unconfirmed rotation before a new fetch',async t=>{
  const {single,source,calls,faults,verify,tick,sent}=await fixture(t,4)
  source.at=epoch
  source.key=b
  source.lifetime=3600
  faults.link=true
  const initial=await single()
  assert.equal(initial.nextDelayMs,1000)
  tick(initial.nextDelayMs)
  faults.link=false
  faults.offline=true
  const attempts=calls.fetch
  const result=await single()
  assert.equal(calls.fetch,attempts)
  assert.deepEqual(sent[0],sent[1])
  assert.ok(result.acknowledged)
  assert.ok(Date.now()<epoch+3000)
  await verify(b)
})

test('an old receipt cannot confirm even an identical re-delivery',async t=>{
  const {single,factory,deliver}=await fixture(t)
  let reply
  const run=factory({deliver:async (bytes,context)=>reply??=await deliver(bytes,context)})
  assert.ok((await single(run)).acknowledged)
  const replay=await single(run)
  assert.equal(replay.acknowledged,false)
  assert.deepEqual(replay.errors,['delivery-or-receipt'])
})

test('repeated urgent delivery failure must not suppress a newer source after the old deadline',async t=>{
  const {single,source,faults,calls,verify,tick}=await fixture(t,4)
  source.at=epoch
  source.lifetime=3600
  faults.link=true
  const initial=await single()
  tick(initial.nextDelayMs)
  const urgent=await single()
  assert.equal(urgent.acknowledged,false)
  assert.equal(calls.fetch,2)
  tick(3000)
  source.at=Date.now()
  source.key=b
  faults.link=false
  assert.ok((await single()).acknowledged)
  assert.equal(calls.fetch,3)
  await verify(b)
  await assert.rejects(verify(a))
})

for (const stage of ['sign','deliver']) {
  test('an adapter that ignores cancellation cannot accumulate '+stage+' operations', async t=>{
    const {factory,source,single,tick,deliver}=await fixture(t)
    const started=Promise.withResolvers(), gate=Promise.withResolvers()
    source.at=epoch
    let calls=0
    const run=factory({[stage]:async (bytes,context)=>{
      calls++
      started.resolve()
      await gate.promise
      return stage==='sign'?sign(null,bytes,signer.privateKey):deliver(bytes,context)
    }})
    const pending=single(run)
    await started.promise
    tick(10_000)
    assert.equal((await pending).acknowledged,false)
    for(let n=0;n<3;n++) assert.equal((await single(run)).acknowledged,false)
    assert.equal(calls,1)
    gate.resolve()
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok((await single(run)).acknowledged)
    assert.equal(calls,2)
  })
}

test('out-of-policy signing requests, stale responses and backward time are rejected',async t=>{
  const {source,calls,installed,seed,single,faults}=await fixture(t)
  source.at=epoch
  faults.large=true
  assert.equal((await single()).acknowledged,false)
  faults.large=false
  source.key={jwk:{...a.jwk,kid:'unsupported/format'}}
  assert.equal((await single()).acknowledged,false)
  source.key=a
  source.lifetime=0
  assert.equal((await single()).acknowledged,false)
  source.lifetime=600
  source.at=epoch+60_000
  assert.equal((await single()).acknowledged,false)
  assert.equal(calls.sign,1)
  assert.equal(calls.send,0)
  t.mock.method(Date,'now',()=>epoch-1)
  await assert.rejects(single(),/clock/)
  assert.deepEqual(await installed(),seed.bytes)
})

test('intent, verified original and receipt are distinct durable boundaries, separate from service load',async t=>{
  const {source,seed,deliver,single,factory,outboxPath,journal,auth,verify,statePath}=await fixture(t)
  const g=auth()
  await verify(a,g)
  source.at=epoch
  source.key=b
  let request
  const run=factory({
    outboxPath,
    async sign(payload){
      const state=await journal()
      assert.equal(state.intent.issuedAt,epoch)
      assert.equal(state.intent.sha256,createHash('sha256').update(payload).digest('hex'))
      assert.equal(state.receipt,null)
      assert.deepEqual(state.signed,JSON.parse(seed.bytes))
      return sign(null,payload,signer.privateKey)
    },
    async deliver(bytes,context){
      const state=await journal()
      assert.deepEqual(state.signed,JSON.parse(bytes))
      assert.equal(state.intent,null)
      assert.equal(state.receipt,null)
      request=context.requestId
      return deliver(bytes,context)
    },
  })
  const result=await single(run)
  assert.ok(result.fetched && result.signed && result.persisted && result.acknowledged)
  assert.deepEqual(result.errors,[])
  assert.equal((await journal()).receipt.requestId,request)
  assert.equal((await fs.stat(outboxPath)).mode & 0o7777,0o600)
  assert.equal(await fs.readFile(statePath,'utf8'),seed.initialCheckpoint)
  // ready() can still describe the previous key set.
  assert.ok(g.ready())
  await fs.chmod(statePath,0o644)
  await assert.rejects(verify(b,g))
  assert.equal(g.ready(),false)
  await fs.chmod(statePath,0o600)
  await verify(b,g)
  assert.deepEqual(JSON.parse(await fs.readFile(statePath)).signed,(await journal()).signed)
  await assert.rejects(verify(a,g))
})

test('wrong, stale and late receipts leave a restartable unconfirmed original',async t=>{
  const {source,single,factory,outboxPath,journal,faults,deliver,sent,tick}=await fixture(t)
  source.at=epoch
  let first
  for(const field of ['requestId','issuedAt','expiresAt','sha256','replay','late']){
    const event=await single(factory({outboxPath,async deliver(bytes,context){
      const ack=await deliver(bytes,context)
      first??=ack
      if(field==='replay') return first
      if(field==='late'){tick(5000);return ack}
      return {...ack,[field]:null}
    }}))
    assert.equal(event.acknowledged,false)
    assert.ok(event.errors.includes('delivery-or-receipt'))
    assert.equal((await journal()).receipt,null)
    faults.offline=true
  }
  const retry=await single(factory({outboxPath}))
  assert.ok(retry.acknowledged)
  assert.notEqual((await journal()).receipt.requestId,first.requestId)
  assert.ok(sent.every(bytes=>bytes.equals(sent[0])))
})

for(const phase of ['intent','original','confirmation']) {
  for(const target of ['file','directory']) {
    test('failed '+target+' sync of '+phase+' never reports success or crosses the failed boundary',async t=>{
      const f=await fixture(t)
      const {source,single,factory,outboxPath,calls,journal,faults}=f
      source.at=epoch
      const index=['intent','original','confirmation'].indexOf(phase)
      const open=fs.open
      let writes=0, failed=false
      const fault=t.mock.method(fs,'open',async(path,flags,...args)=>{
        const handle=await open(path,flags,...args)
        if(path===outboxPath+'.pending' && flags==='wx') writes++
        if(writes===index+1 && path===(target==='file'?outboxPath+'.pending':dirname(outboxPath))) {
          handle.sync=async()=>{failed=true; throw Error('private sync failure')}
        }
        return handle
      })
      const event=await single(factory({outboxPath}))
      assert.ok(failed)
      assert.equal(event.acknowledged,false)
      assert.equal(event.confirmedUntil,null)
      assert.ok(event.errors.includes('outbox'))
      assert.ok(!JSON.stringify(event).includes('private sync failure'))
      assert.equal(calls.sign,index===0?1:2)
      assert.equal(calls.send,index===2?1:0)
      fault.mock.restore()
      faults.offline=true
      const retry=await single(factory({outboxPath}))
      if(target==='file'){
        assert.ok(retry.errors.includes('outbox'))
        assert.equal(retry.acknowledged,false)
        assert.ok((await fs.stat(outboxPath+'.pending')).size>0)
        assert.equal((await journal()).receipt,null)
      }else if(phase==='original'){
        assert.ok(retry.acknowledged)
        assert.equal(calls.send,1)
      }else if(phase==='intent'){
        assert.equal(calls.send,0)
        assert.equal((await journal()).intent.issuedAt,epoch)
      }else{
        // The verified receipt was renamed. A later successful directory
        // sync establishes durability, without inventing a fresh receipt.
        assert.equal(retry.acknowledged,false)
        assert.equal(retry.confirmedUntil,epoch+120_000)
        assert.equal(calls.send,1)
      }
    })
  }
}

test('invalid private state, unsafe paths and occupied names cannot bootstrap or send',async t=>{
  const {source,single,factory,outboxPath,calls}=await fixture(t)
  source.at=epoch
  const original=await fs.readFile(outboxPath)
  async function reject(){
    const event=await single(factory({outboxPath}))
    assert.deepEqual(event.errors,['outbox'])
    assert.equal(event.acknowledged,false)
    assert.equal(calls.fetch,1)
    assert.equal(calls.sign,1)
    assert.equal(calls.send,0)
  }
  await fs.unlink(outboxPath)
  await reject()
  await fs.writeFile(outboxPath,'{',{mode:0o600,flag:'wx'})
  await reject()
  const altered=JSON.parse(original)
  altered.state.time--
  await fs.writeFile(outboxPath,JSON.stringify(altered))
  await reject()
  await fs.writeFile(outboxPath,original)
  await fs.chmod(outboxPath,0o644)
  await reject()
  await fs.chmod(outboxPath,0o600)
  await fs.chmod(dirname(outboxPath),0o750)
  await reject()
  await fs.chmod(dirname(outboxPath),0o700)
  const link=outboxPath+'.backup'
  await fs.link(outboxPath,link)
  await reject()
  await fs.unlink(outboxPath)
  await fs.symlink(link,outboxPath)
  await reject()
  await fs.unlink(outboxPath)
  await fs.rename(link,outboxPath)
  for(const suffix of ['.pending','.lock-wal','.lock-journal','.lock-shm']){
    await fs.symlink('dangling',outboxPath+suffix)
    await reject()
    assert.equal(await fs.readlink(outboxPath+suffix),'dangling')
    await fs.unlink(outboxPath+suffix)
  }
  await fs.chmod(outboxPath+'.lock',0o644)
  await reject()
  assert.deepEqual(await fs.readFile(outboxPath),original)
})

test('a clock behind the last durable observation cannot revive an expired unconfirmed delivery',async t=>{
  const {single,factory,outboxPath,source,calls,faults,tick,journal}=await fixture(t)
  source.at=epoch
  faults.link=true
  await single(factory({outboxPath}))
  faults.offline=true
  faults.link=false
  tick(120_000)
  assert.ok((await single(factory({outboxPath}))).errors.includes('expired'))
  assert.equal((await journal()).time,epoch+120_000)
  const clock=t.mock.method(Date,'now',()=>epoch+10_000)
  const restart=await single(factory({outboxPath}))
  assert.deepEqual(restart.errors,['outbox'])
  assert.equal(calls.send,1)
  clock.mock.restore()
  source.at=Date.now()
  source.key=b
  faults.offline=false
  assert.ok((await single(factory({outboxPath}))).acknowledged)
})

test('a changed journal during an outage, or an invalid source, prevents even an offline replay',async t=>{
  const {single,factory,outboxPath,calls,source}=await fixture(t)
  source.key=b // conflicting response for the enrolled version
  const invalid=await single(factory({outboxPath}))
  assert.deepEqual(invalid.errors,['source-or-signer'])
  assert.equal(calls.send,0)
  source.key=a
  t.mock.method(globalThis,'fetch',async()=>{
    await fs.writeFile(outboxPath,'corrupt')
    throw Error('offline')
  })
  const broken=await single(factory({outboxPath}))
  assert.ok(broken.errors.includes('outbox'))
  assert.equal(calls.send,0)
  assert.equal(await fs.readFile(outboxPath,'utf8'),'corrupt')
})

test('two distributors and a draining signer cannot race the durable state',async t=>{
  const f=await fixture(t)
  const {single,factory,outboxPath,source,calls,tick,journal}=f
  source.at=epoch
  const entered=Promise.withResolvers(),resume=Promise.withResolvers()
  const run=factory({outboxPath,async sign(payload){
    entered.resolve()
    await resume.promise
    return sign(null,payload,signer.privateKey)
  }})
  const work=single(run)
  await entered.promise
  try {
    crashAt(f,'locked')
    assert.deepEqual((await single(factory({outboxPath}))).errors,['outbox'])
    tick(10_000)
    assert.equal((await work).acknowledged,false)
    assert.deepEqual((await single(factory({outboxPath}))).errors,['outbox'])
    assert.equal(calls.fetch,2)
    assert.equal(calls.send,0)
  } finally { resume.resolve() }
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal((await journal()).intent.issuedAt,epoch)
  source.at=Date.now()
  assert.ok((await single(factory({outboxPath}))).acknowledged)
})

test('repeated one-round restarts with an expired enrollment still fetch a newer version',async t=>{
  const {single,factory,outboxPath,source,calls,tick,faults}=await fixture(t,4)
  source.at=epoch
  source.lifetime=3600
  faults.link=true
  const restart=()=>single(factory({outboxPath}))
  await restart()
  tick(5000)
  for(let i=0;i<3;i++) {
    source.at=Date.now()
    const event=await restart()
    assert.ok(event.fetched && event.persisted)
    assert.equal(event.issuedAt,source.at)
    tick(1000)
  }
  assert.equal(calls.fetch,5)
  faults.link=false
  faults.offline=true
  assert.ok((await restart()).acknowledged)
})

test('expiry while syncing a valid receipt preserves only historical confirmation',async t=>{
  const {single,factory,outboxPath,source,journal,tick,calls}=await fixture(t)
  source.at=epoch
  const open=fs.open
  t.mock.method(fs,'open',async(path,...args)=>{
    const handle=await open(path,...args)
    if(path===dirname(outboxPath) && Date.now()===epoch && (await journal()).receipt){
      const sync=handle.sync.bind(handle)
      handle.sync=async()=>{await sync();tick(120_000)}
    }
    return handle
  })
  const event=await single(factory({outboxPath}))
  assert.equal(event.acknowledged,false)
  assert.equal(event.confirmedUntil,event.checked)
  assert.ok(event.errors.includes('expired'))
  assert.equal((await journal()).time,event.checked)
  t.mock.method(Date,'now',()=>epoch+10_000)
  assert.deepEqual((await single(factory({outboxPath}))).errors,['outbox'])
  assert.equal(calls.send,1)
})

test('a valid but older journal cannot lower a known signed or pending version',async t=>{
  const f=await fixture(t)
  const {outboxPath,source,factory,single,calls,sent}=f
  const original=await fs.readFile(outboxPath)
  source.at=epoch
  const run=factory({outboxPath})
  assert.ok((await single(run)).acknowledged)
  await fs.writeFile(outboxPath,original)
  for(const retry of [run,factory({outboxPath,initialBytes:sent[0]})]){
    assert.deepEqual((await single(retry)).errors,['outbox'])
  }
  assert.equal(calls.sign,2)
  assert.equal(calls.send,1)
  const uncertain=factory({outboxPath,sign(){throw Error('unavailable')}})
  assert.equal((await single(uncertain)).acknowledged,false)
  await fs.writeFile(outboxPath,original)
  assert.deepEqual((await single(uncertain)).errors,['outbox'])
  assert.equal(calls.send,1)
})
