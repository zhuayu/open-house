import assert from 'node:assert/strict'
import {before, test} from 'node:test'
import {generateKeyPairSync, sign, webcrypto} from 'node:crypto'
import fs from 'node:fs/promises'
import {chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Socket} from 'node:net'
import {spawnSync} from 'node:child_process'
import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import {createGoogle} from './google.mjs'
import {checkpoint, fileType} from './google-file.mjs'
import {configuredGoogle} from './server.mjs'
import {prepareSignedKeys} from './deploy/refresh-public-keys.mjs'

const start = 2_000_000_000_000
const clientId = 'file-fixture.apps.googleusercontent.com'
const signer = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')
const pin = signer.publicKey.export({format:'jwk'}).x
let first, second

async function synthetic(kid) {
  const {privateKey, publicKey} = await generateKeyPair('RS256')
  const jwk = {...await exportJWK(publicKey), kid, alg:'RS256', use:'sig'}
  const issue = (claims = {}, header = {}) => {
    const now = Math.floor(Date.now()/1000)
    return new SignJWT({
      iss:'https://accounts.google.com', aud:clientId, iat:now, exp:now+600, sub:'synthetic',
      nonce:'challenge', email:'synthetic@example.invalid', email_verified:true, ...claims,
    }).setProtectedHeader({alg:'RS256',kid,...header}).sign(privateKey)
  }
  return {jwk,issue}
}

before(async () => { first = await synthetic('first'); second = await synthetic('second') })

function envelope(overrides = {}, signing = signer) {
  const body = {
    type:fileType,issuedAt:start-2000,expiresAt:start+60_000,jwks:{keys:[first.jwk]},...overrides,
  }
  const bytes = Buffer.from(JSON.stringify(body))
  return Buffer.from(JSON.stringify({
    payload:bytes.toString('base64url'),
    signature:sign(null,bytes,signing.privateKey).toString('base64url'),
  }))
}

async function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now:start})
  const root = await realpath(await mkdtemp(join(tmpdir(),'keys-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const stateDir=join(root,'private'), publicDir=join(root,'public')
  for (const d of [stateDir,publicDir]) await mkdir(d,{mode:0o700})
  const publicCache = join(publicDir,'current'), statePath = join(stateDir,'checkpoint')
  const initial = envelope()
  const seed = checkpoint(initial)
  await writeFile(statePath,seed,{mode:0o600})
  async function publish(bytes) {
    await writeFile(publicCache+'.part',bytes,{mode:0o600,flag:'wx'})
    await rename(publicCache+'.part',publicCache)
  }
  await publish(initial)
  const unexpected = ()=>{throw new Error('Unexpected network call')}
  const calls = [t.mock.fn(unexpected), t.mock.method(globalThis,'fetch',unexpected),
    t.mock.method(Socket.prototype,'connect',unexpected)]
  t.after(()=>{for (const fn of calls) assert.equal(fn.mock.callCount(),0)})
  const options = {
    clientId,source:'file',publicCache,statePath,verifyKey:pin,ownerUid:process.getuid(),load:calls[0],
  }
  const restart = overrides=>createGoogle({...options,...overrides})
  return {g:restart(), restart, initial, seed, publish, stateDir, publicDir, publicCache, statePath}
}

test('file source is explicit, never takes over default or an unknown mode', () => {
  const env = {OPEN_HOUSE_GOOGLE_CLIENT_ID:clientId}
  assert.equal(configuredGoogle({OPEN_HOUSE_GOOGLE_KEY_SOURCE:'file'}), null)
  assert.equal(configuredGoogle({...env,OPEN_HOUSE_GOOGLE_KEY_SOURCE:'FILE'}), null)
  assert.equal(configuredGoogle({...env,OPEN_HOUSE_GOOGLE_KEY_SOURCE:'file'}).source,'file')
  assert.notEqual(configuredGoogle(env).source,'file')
})

test('signed exporter binds an official response date and original expiry, never a local TTL', async t => {
  t.mock.timers.enable({apis:['Date'],now:start})
  let headers = {'cache-control':'max-age=300',age:'40',date:new Date(start-30_000).toUTCString()}
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs')
    assert.equal(opts.redirect,'error')
    return Response.json({keys:[first.jwk]},{headers})
  })
  const prepare = (key=signer)=>prepareSignedKeys({
    sign:bytes=>sign(null,bytes,key.privateKey), verifyKey:pin,
  })
  const file = await prepare()
  assert.equal(file.issuedAt,start-30_000)
  assert.equal(file.expiresAt,start+260_000)
  assert.equal(file.initialCheckpoint,checkpoint(file.bytes))
  await assert.rejects(prepare(other))
  headers.date = new Date(start+30_000).toUTCString()
  await assert.rejects(prepare())
  delete headers.date
  await assert.rejects(prepare())
  headers = {'cache-control':'max-age=300',age:'300',date:new Date(start).toUTCString()}
  await assert.rejects(prepare())
})

test('every ID token check remains enforced, including explicit kid even for one key', async t => {
  const {g} = await fixture(t)
  const verify = value=>g.identity(value,'challenge')
  assert.equal((await verify(await first.issue())).sub,'synthetic')
  assert.equal((await verify(await first.issue({iss:'accounts.google.com'}))).sub,'synthetic')
  const now=start/1000
  for (const claims of [
    {iss:'wrong'}, {aud:'other'}, {aud:[clientId,'other']}, {azp:'other'}, {iat:now-620}, {iat:now+60}, {nbf:now+80},
    {exp:now}, {exp:now-1}, {iat:now+1}, {nbf:now+1}, {iat:now+0.2},
    {exp:now-60}, {exp:undefined}, {nonce:'mismatch'}, {email_verified:false}, {sub:''}, {email:''},
  ]) await assert.rejects(verify(await first.issue(claims)))
  for (const kid of [undefined,'','unknown']) await assert.rejects(verify(await first.issue({}, {kid})))
  await assert.rejects(verify(await second.issue({}, {kid:'first'})))
  await assert.rejects(verify(await new SignJWT({}).setProtectedHeader({alg:'HS256',kid:'first'})
    .sign(new Uint8Array(32))))
  assert.equal((await verify(await first.issue())).sub,'synthetic')
})

test('same signed bytes are idempotent, newer response with unchanged keys refreshes, old file cannot return', async t => {
  const {g,initial,publish,statePath,seed,restart} = await fixture(t)
  assert.ok(await g.available())
  await publish(initial)
  assert.ok(await g.available())
  assert.equal(await readFile(statePath,'utf8'),seed)
  const renewal=envelope({issuedAt:start-1000,expiresAt:start+120_000})
  await publish(renewal)
  assert.ok((await Promise.all(Array.from({length:16},()=>g.available()))).every(Boolean))
  assert.equal(await readFile(statePath,'utf8'),checkpoint(renewal))
  await publish(initial)
  assert.equal(await g.available(),false)
  assert.equal(await restart().available(),false)
  await publish(envelope({issuedAt:start-1000,expiresAt:start+300_000}))
  assert.equal(await restart().available(),false)
  await publish(renewal)
  assert.ok(await g.available())
  t.mock.timers.tick(61_000)
  assert.ok(await restart().available())
  t.mock.timers.tick(59_000)
  assert.equal(g.ready(),false)
  assert.equal(await g.available(),false)
})

test('atomic rotation between polls replaces removed kid and persists across verifier restarts', async t => {
  const {g,publicCache,restart} = await fixture(t)
  const a=await first.issue(), b=await second.issue()
  await g.identity(a,'challenge')
  await assert.rejects(g.identity(b,'challenge'))
  const next=envelope({issuedAt:start,jwks:{keys:[second.jwk]}})
  await writeFile(publicCache+'.next',next,{mode:0o600})
  await g.identity(a,'challenge')
  await rename(publicCache+'.next',publicCache)
  await g.identity(b,'challenge')
  await assert.rejects(g.identity(a,'challenge'))
  await restart().identity(b,'challenge')
})

test('independent Node processes retain the version floor and reject replay after rotation', async t => {
  const {publicCache,statePath,publish,initial}=await fixture(t)
  function coldStart(expected) {
    const moduleURL=new URL('./google.mjs',import.meta.url).href
    const code=`
      import {createGoogle} from ${JSON.stringify(moduleURL)}
      import {Socket} from 'node:net'
      Socket.prototype.connect = globalThis.fetch = () => process.exit(8)
      Date.now = () => ${start}
      const google=createGoogle(${JSON.stringify({
        clientId,source:'file',publicCache,statePath,verifyKey:pin,ownerUid:process.getuid(),
      })})
      if ((await google.available()) !== ${expected} || google.ready() !== ${expected}) process.exit(9)
    `
    const run=spawnSync(process.execPath,['--input-type=module','-e',code],{
      env:{}, stdio:'ignore', timeout:10_000,
    })
    assert.equal(run.status,0)
  }
  coldStart(true)
  const newer=envelope({issuedAt:start,jwks:{keys:[second.jwk]}})
  await publish(newer)
  coldStart(true)
  await publish(initial)
  coldStart(false)
  await publish(newer)
  coldStart(true)
})

test('failed updates immediately suppress authorization and cannot extend the last deadline', async t => {
  const {g,initial,publish,publicCache,statePath,seed,restart}=await fixture(t)
  await g.identity(await first.issue(),'challenge')
  await unlink(publicCache)
  assert.equal(await g.available(),false)
  const edited = JSON.parse(initial)
  edited.payload=JSON.parse(envelope({expiresAt:start+600_000})).payload
  for(const bad of [
    Buffer.from('{'),Buffer.alloc(131073),Buffer.from(JSON.stringify(edited)),
    Buffer.from(JSON.stringify({jwks:{keys:[first.jwk]},expiresAt:start+9999})),
    envelope({issuedAt:start},other),envelope({issuedAt:start,type:'other'}),
    envelope({issuedAt:start,expiresAt:start}),envelope({issuedAt:start+1000}),
    envelope({issuedAt:start-1}),envelope({issuedAt:start,expiresAt:start+86400001}),
    envelope({issuedAt:start,jwks:{keys:[first.jwk,first.jwk]}}),
    envelope({issuedAt:start,jwks:{keys:[{...first.jwk,d:'not-public'}]}}),
  ]) {
    await publish(bad)
    await assert.rejects(g.identity(await first.issue(),'challenge'))
    assert.equal(g.ready(),false)
    assert.equal(await readFile(statePath,'utf8'),seed)
    await publish(initial)
    assert.ok(await g.available())
  }
  for(const verifyKey of [undefined,'bad',other.publicKey.export({format:'jwk'}).x]) {
    assert.equal(await restart({verifyKey}).available(),false)
  }
  t.mock.timers.tick(60_000)
  await publish(initial)
  assert.equal(await g.available(),false)
  await publish(envelope({issuedAt:start+59_000,expiresAt:start+100_000}))
  assert.ok(await g.available())
})

test('insecure paths, ownership, hard links and symlinks fail closed', async t => {
  const {g,publicCache,statePath,publicDir,stateDir,restart} = await fixture(t)
  assert.ok(await g.available())
  assert.equal(await restart({ownerUid:process.getuid()+1}).available(),false)
  for(const [p,mode,good] of [[publicDir,0o777,0o700],[stateDir,0o755,0o700],
    [publicCache,0o666,0o644],[statePath,0o644,0o600]]) {
    await chmod(p,mode)
    assert.equal(await g.available(),false)
    await chmod(p,good)
    assert.ok(await g.available())
  }
  for(const p of [publicCache,statePath]){
    await link(p,p+'.link')
    assert.equal(await g.available(),false)
    await unlink(p+'.link')
    await rename(p,p+'.orig')
    await symlink(p+'.orig',p)
    assert.equal(await g.available(),false)
    await unlink(p)
    await rename(p+'.orig',p)
    assert.ok(await g.available())
  }
})

test('losing a checkpoint never silently re-enrolls, even after restart', async t => {
  const {g,restart,seed,statePath,publish,initial,stateDir} = await fixture(t)
  await publish(envelope({issuedAt:start}))
  assert.ok(await g.available())
  const saved=await readFile(statePath)
  await unlink(statePath)
  assert.equal(await restart().available(),false)
  assert.deepEqual(await readdir(stateDir),[])
  await writeFile(statePath,'{',{mode:0o600})
  assert.equal(await g.available(),false)
  await writeFile(statePath,seed)
  await publish(initial)
  assert.equal(await g.available(),false)
  await writeFile(statePath,saved)
  assert.equal(await restart().available(),false)
})

test('a backward clock or rotation during verification cannot authorize a stale identity', async t => {
  const {g, publish}=await fixture(t)
  assert.ok(await g.available())
  const now=t.mock.method(Date,'now',()=>start-1000)
  assert.equal(g.ready(),false)
  assert.equal(await g.available(),false)
  now.mock.restore()
  const token=await first.issue()
  const original=webcrypto.subtle.verify.bind(webcrypto.subtle)
  let rotated=false
  t.mock.method(webcrypto.subtle,'verify',async (...args)=>{
    const result=await original(...args)
    if(!rotated){
      rotated=true
      await publish(envelope({issuedAt:start,jwks:{keys:[second.jwk]}}))
    }
    return result
  })
  await assert.rejects(g.identity(token,'challenge'))
  assert.ok(rotated)
  await g.identity(await second.issue(),'challenge')
})

test('retired version cannot revive after restart and clock rollback; a newer set recovers', async t => {
  const {g,restart,statePath,publish}=await fixture(t)
  assert.ok(await g.available())
  t.mock.timers.tick(60_000)
  assert.equal(await g.available(),false)
  assert.equal(JSON.parse(await readFile(statePath,'utf8')).retired,true)
  const clock=t.mock.method(Date,'now',()=>start)
  assert.equal(await restart().available(),false)
  clock.mock.restore()
  await publish(envelope({issuedAt:start+59_000,expiresAt:start+180_000}))
  assert.ok(await restart().available())
})

test('a newer signed file missed during downtime retires even if its predecessor is still valid', async t => {
  const {g,restart,statePath,publish,initial}=await fixture(t)
  assert.ok(await g.available())
  const missed=envelope({issuedAt:start,expiresAt:start+5000})
  await publish(missed)
  t.mock.timers.tick(5000)
  const cold=restart()
  assert.equal(await cold.available(),false)
  await publish(initial)
  assert.equal(await cold.available(),false)
  assert.equal(await restart().available(),false)
  assert.ok(await readFile(statePath,'utf8')===checkpoint(missed,true))
  await publish(missed)
  const clock=t.mock.method(Date,'now',()=>start)
  assert.equal(await restart().available(),false)
  clock.mock.restore()
  await publish(envelope({issuedAt:start,expiresAt:start+90_000}))
  assert.equal(await restart().available(),false)
  await publish(envelope({issuedAt:start+1000,expiresAt:start+90_000}))
  assert.ok(await restart().available())
})

test('a future signed version does not raise the floor or prevent a valid rotation', async t => {
  const {g,restart,statePath,publish,seed}=await fixture(t)
  await publish(envelope({issuedAt:start+1000}))
  assert.equal(await g.available(),false)
  assert.equal(await restart().available(),false)
  assert.equal(await readFile(statePath,'utf8'),seed)
  await publish(envelope({issuedAt:start}))
  assert.ok(await g.available())
  assert.ok(await restart().available())
})

test('expiry during a public file read retires the checkpoint before returning', async t => {
  const {g,restart,publicDir,statePath,initial}=await fixture(t)
  assert.ok(await g.available())
  const resolve=fs.realpath
  t.mock.method(fs,'realpath',async (path,...args)=>{
    if(path===publicDir && Date.now()===start) t.mock.timers.tick(60_000)
    return resolve(path,...args)
  })
  assert.equal(await g.available(),false)
  assert.equal(Date.now(),start+60_000)
  assert.ok(await readFile(statePath,'utf8')===checkpoint(initial,true))
  t.mock.method(Date,'now',()=>start)
  assert.equal(await restart().available(),false)
})

function interceptDirectorySync(t,directory,beforeSync) {
  const open=fs.open
  return t.mock.method(fs,'open',async (path,...args)=>{
    const handle=await open(path,...args)
    if(path===directory) {
      const sync=handle.sync.bind(handle)
      handle.sync=async ()=>{await beforeSync(); return sync()}
    }
    return handle
  })
}

test('expiry during checkpoint directory sync persists retirement across restart', async t => {
  const {g,restart,publish,stateDir,statePath}=await fixture(t)
  assert.ok(await g.available())
  const next=envelope({issuedAt:start,expiresAt:start+5000})
  await publish(next)
  interceptDirectorySync(t,stateDir,async ()=>{
    if(Date.now()===start && await readFile(statePath,'utf8')===checkpoint(next)) t.mock.timers.tick(5000)
  })
  assert.equal(await g.available(),false)
  assert.equal(Date.now(),start+5000)
  assert.ok(await readFile(statePath,'utf8')===checkpoint(next,true))
  t.mock.method(Date,'now',()=>start)
  assert.equal(await restart().available(),false)
})

test('failed retirement directory sync is retried both warm and cold', async t => {
  const {g,restart,stateDir,statePath,initial,publish}=await fixture(t)
  assert.ok(await g.available())
  t.mock.timers.tick(60_000)
  let attempts=0
  const failure=interceptDirectorySync(t,stateDir,async ()=>{
    if(await readFile(statePath,'utf8')!==checkpoint(initial,true)) return
    attempts++
    throw new Error('simulated directory sync failure')
  })
  for(const verifier of [g,g,restart()]) {
    const before=attempts
    assert.equal(await verifier.available(),false)
    assert.ok(await readFile(statePath,'utf8')===checkpoint(initial,true))
    assert.ok(attempts>before)
  }
  failure.mock.restore()
  await publish(envelope({issuedAt:start+59_000,expiresAt:start+90_000}))
  assert.ok(await g.available())
})

test('a renamed but unsynced newer checkpoint blocks in-process rollback', async t => {
  const {g,publish,initial,stateDir,statePath,seed}=await fixture(t)
  assert.ok(await g.available())
  const update=envelope({issuedAt:start})
  await publish(update)
  const failure=interceptDirectorySync(t,stateDir,async ()=>{
    if(await readFile(statePath,'utf8')===checkpoint(update)) throw new Error('simulated directory sync failure')
  })
  assert.equal(await g.available(),false)
  assert.ok(await readFile(statePath,'utf8')===checkpoint(update))
  failure.mock.restore()
  // Simulate loss of the unsynced rename and replay of the old public file.
  await writeFile(statePath,seed)
  await publish(initial)
  assert.equal(await g.available(),false)
  assert.equal(g.ready(),false)
  await writeFile(statePath,checkpoint(update))
  await publish(update)
  assert.ok(await g.available())
})

test('a newer expired snapshot blocks warm rollback even if staging cannot be created', async t => {
  const {g,initial,publish,stateDir,statePath,seed}=await fixture(t)
  assert.ok(await g.available())
  await publish(envelope({issuedAt:start,expiresAt:start+5000}))
  t.mock.timers.tick(5000)
  const open=fs.open
  let denied=false
  const failure=t.mock.method(fs,'open',async (path,flags,...args)=>{
    if(path===statePath+'.pending' && flags==='wx') {
      denied=true
      throw Object.assign(new Error('simulated staging failure'),{code:'EACCES'})
    }
    return open(path,flags,...args)
  })
  assert.equal(await g.available(),false)
  assert.ok(denied)
  failure.mock.restore()
  assert.equal(await readFile(statePath,'utf8'),seed)
  assert.deepEqual(await readdir(stateDir),['checkpoint'])
  await publish(initial)
  assert.equal(await g.available(),false)
  assert.equal(g.ready(),false)
})

test('cold expiry records retirement before the first directory sync and retries on restart', async t => {
  const {restart,initial,stateDir,statePath}=await fixture(t)
  t.mock.timers.tick(60_000)
  const observed=[]
  interceptDirectorySync(t,stateDir,async ()=>{
    observed.push(await readFile(statePath,'utf8')===checkpoint(initial,true))
    if(observed.length===1) throw new Error('simulated directory sync failure')
  })
  assert.equal(await restart().available(),false)
  assert.deepEqual(observed,[true])
  assert.ok(await readFile(statePath,'utf8')===checkpoint(initial,true))
  t.mock.method(Date,'now',()=>start)
  assert.equal(await restart().available(),false)
  assert.deepEqual(observed,[true,true])
})

for(const change of ['checkpoint','pending']) {
  test(`a cached public file cannot mask a concurrent ${change} change`, async t => {
    const {g,publicDir,statePath}=await fixture(t)
    assert.ok(await g.available())
    const next=checkpoint(envelope({issuedAt:start}))
    const resolve=fs.realpath
    let reads=0
    t.mock.method(fs,'realpath',async (path,...args)=>{
      if(path===publicDir && ++reads===2) {
        const pending=statePath+'.pending'
        await writeFile(pending,next,{mode:0o600,flag:'wx'})
        if(change==='checkpoint') await rename(pending,statePath)
      }
      return resolve(path,...args)
    })
    const available=await g.available()
    assert.ok(reads>=2)
    assert.equal(await readFile(change==='pending'?statePath+'.pending':statePath,'utf8'),next)
    assert.equal(available,false)
    assert.equal(g.ready(),false)
  })
}

test('a delayed verifier cannot overwrite a newer rotation committed by a second verifier', async t => {
  const {g,restart,publish,statePath}=await fixture(t)
  assert.ok(await g.available())
  const slow=envelope({issuedAt:start-1000})
  const newer=envelope({issuedAt:start})
  await publish(slow)
  const open=fs.open
  let won
  t.mock.method(fs,'open',async (path,flags,...args)=>{
    if(path===statePath+'.pending' && flags==='wx' && won===undefined) {
      won=false
      await publish(newer)
      won=await restart().available()
    }
    return open(path,flags,...args)
  })
  assert.equal(await g.available(),false)
  assert.equal(won,true)
  assert.ok(await readFile(statePath,'utf8')===checkpoint(newer))
  await publish(slow)
  assert.equal(await restart().available(),false)
})

test('checkpoint tampering cannot lower a version or poison recovery, even on cold start', async t => {
  const {g,restart,statePath,seed}=await fixture(t)
  assert.ok(await g.available())
  for(const issuedAt of [start-4000,start+4000]){
    const tampered=JSON.parse(seed)
    tampered.signed.payload=JSON.parse(envelope({issuedAt})).payload
    await writeFile(statePath,JSON.stringify(tampered))
    const cold=restart()
    assert.equal(await cold.available(),false)
    assert.equal(await g.available(),false)
    await writeFile(statePath,seed)
    assert.ok(await cold.available())
    assert.ok(await g.available())
  }
})

test('a failed checkpoint rename leaves the higher floor for reconciliation and blocks replay', async t => {
  const {g,restart,publish,initial,stateDir,statePath,seed}=await fixture(t)
  assert.ok(await g.available())
  const update=envelope({issuedAt:start})
  await publish(update)
  const failing=t.mock.method(fs,'rename',async()=>{throw new Error('disk error')})
  assert.equal(await g.available(),false)
  assert.equal(g.ready(),false)
  assert.equal(await readFile(statePath,'utf8'),seed)
  assert.deepEqual(await readdir(stateDir),['checkpoint','checkpoint.pending'])
  failing.mock.restore()
  await publish(initial)
  assert.equal(await g.available(),false)
  assert.equal(await restart().available(),false)
  assert.equal(await readFile(statePath+'.pending','utf8'),checkpoint(update))
})

test('directory sync failure after rename cannot be bypassed by re-reading the checkpoint', async t => {
  const {g,restart,publish,stateDir,statePath}=await fixture(t)
  assert.ok(await g.available())
  const update=envelope({issuedAt:start})
  await publish(update)
  const realOpen=fs.open
  const failed=t.mock.method(fs,'open',async (path,...args)=>{
    if(path===stateDir) throw new Error('directory sync unavailable')
    return realOpen(path,...args)
  })
  assert.equal(await g.available(),false)
  assert.equal(await readFile(statePath,'utf8'),checkpoint(update))
  assert.equal(await g.available(),false)
  assert.equal(await restart().available(),false)
  failed.mock.restore()
  assert.ok(await g.available())
})

test('polling rechecks a deleted file and recovers a valid replacement without login traffic', async t => {
  const {g,initial,publish,publicCache}=await fixture(t)
  const poll=t.mock.method(globalThis,'setInterval',()=>({unref(){return this}}))
  const stop=g.startRefresh()
  t.after(stop)
  assert.ok(await g.available())
  const [tick,delay]=poll.mock.calls[0].arguments
  assert.equal(delay,15_000)
  await unlink(publicCache)
  await tick()
  assert.equal(g.ready(),false)
  await publish(initial)
  await tick()
  assert.ok(g.ready())
})

test('expiry during signature verification invalidates both tokens and key sets', async t => {
  const {g}=await fixture(t)
  const original=webcrypto.subtle.verify.bind(webcrypto.subtle)
  t.mock.method(webcrypto.subtle,'verify',async (...args)=>{
    const result=await original(...args)
    t.mock.timers.tick(2000)
    return result
  })
  await assert.rejects(g.identity(await first.issue({exp:start/1000+1}),'challenge'))
  assert.ok(g.ready())
  t.mock.timers.tick(57_000)
  await assert.rejects(g.identity(await first.issue(),'challenge'))
  assert.equal(g.ready(),false)
})
