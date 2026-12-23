import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign} from 'node:crypto'
import {once} from 'node:events'
import fs, {chmod, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {exportJWK, generateKeyPair, SignJWT} from 'jose'
import {prepareSignedKeys} from './deploy/refresh-public-keys.mjs'
import {token} from './accounts.mjs'
import {createGoogle} from './google.mjs'
import {createAuthServer} from './server.mjs'

const clientId = 'file-source-test.apps.googleusercontent.com'

async function localClient(t, google) {
  const origin = 'http://127.0.0.1'
  const server = createAuthServer({database:':memory:', origin, google})
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const base = origin + ':' + server.address().port + '/open-house/auth/'
  let cookie = ''
  return async (path, {body, session, status = 200} = {}) => {
    const headers = {origin, cookie, 'content-type':'application/json'}
    if (session) headers.authorization = 'Bearer ' + session
    const response = await fetch(base + path, {
      headers, method:body ? 'POST' : 'GET', body:JSON.stringify(body),
      redirect:'error', signal:AbortSignal.timeout(5000),
    })
    assert.equal(response.status, status, path)
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0]
    return response.json()
  }
}

test('missing file disables Google without outbound requests or disrupting password sessions', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'house-file-login-')))
  t.after(() => rm(dir, {recursive:true, force:true}))
  await chmod(dir, 0o700)
  const load = t.mock.fn(async () => { throw new Error('Unexpected network fallback') })
  const google = createGoogle({
    clientId, source:'file', publicCache:join(dir, 'missing.json'),
    statePath:join(dir, 'state'), ownerUid:process.getuid?.(), load,
  })
  const call = await localClient(t, google)
  const unavailable = {ok:true, googleConfigured:true, googleReady:false}
  assert.deepEqual(await call('health'), unavailable)
  const config = await call('config')
  assert.equal(config.googleClientId, null)
  const rejected = await call('google', {body:{nonce:config.nonce, challenge:token()}, status:503})
  assert.equal(rejected.error, 'google_unavailable')

  const username = token().slice(0, 20)
  const password = token()
  let user
  for (const mode of ['register', 'login']) {
    const {nonce, googleClientId} = await call('config')
    assert.equal(googleClientId, null)
    const verifier = token()
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const {code} = await call('password', {body:{mode, username, password, nonce, challenge}})
    const result = await call('exchange', {body:{code, verifier}})
    user ??= result.user
    assert.equal(result.user.name, username)
    assert.deepEqual(result.user, user)
    const session = result.token
    assert.deepEqual((await call('me', {session})).user, user)
    assert.deepEqual(await call('logout', {body:{}, session}), {ok:true})
    await call('me', {session, status:401})
  }
  assert.deepEqual(await call('health'), unavailable)
  assert.equal(load.mock.callCount(), 0)
})

test('config responds while file refresh is still pending', async t => {
  const refresh = Promise.withResolvers()
  const call = await localClient(t, {
    clientId, source:'file', ready:() => false, available:() => refresh.promise,
    startRefresh:() => () => refresh.resolve(false),
  })
  const config = await call('config')
  assert.equal(config.googleClientId, null)
  assert.match(config.nonce, /^[\w-]{43}$/)
})

test('a stalled Google read releases the same browser nonce for username registration', async t => {
  const gate = Promise.withResolvers()
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'house-stalled-')))
  t.after(()=>rm(directory,{recursive:true,force:true}))
  const original = fs.realpath
  const waiting = t.mock.method(fs,'realpath',async path=>{
    if(path===directory) return gate.promise
    return original(path)
  })
  const google = createGoogle({
    clientId, source:'file', publicCache:join(directory,'missing-keys'),
    statePath:join(directory,'missing-state'), ownerUid:process.getuid?.(),
  })
  try {
    const call=await localClient(t,google)
    const {nonce}=await call('config')
    const challenge=token()
    await call('google',{body:{nonce,challenge},status:503})
    assert.equal(google.ready(),false)
    const {code}=await call('password',{body:{
      nonce, challenge, mode:'register', username:'stalled-test', password:token(),
    }})
    assert.equal(typeof code,'string')
    assert.equal(waiting.mock.callCount(),1)
  } finally { gate.resolve(directory) }
})

test('isolated signed export, file intake, browser nonce, exchange and logout', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(),'house-file-flow-')))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const distributor=generateKeyPairSync('ed25519')
  const verifyKey=distributor.publicKey.export({format:'jwk'}).x
  const {publicKey,privateKey}=await generateKeyPair('RS256')
  const jwk={...await exportJWK(publicKey),kid:'example',alg:'RS256',use:'sig'}
  const original=globalThis.fetch
  let exporting=true, outbound=0
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if(exporting && url==='https://www.googleapis.com/oauth2/v3/certs'){
      return Response.json({keys:[jwk]},{headers:{date:new Date().toUTCString(),'cache-control':'max-age=600'}})
    }
    if(new URL(url).hostname!=='127.0.0.1'){outbound++;throw new Error('Unexpected network call')}
    return original(url,options)
  })
  const {bytes,initialCheckpoint}=await prepareSignedKeys({
    sign:data=>sign(null,data,distributor.privateKey),verifyKey,
  })
  exporting=false
  const publicCache=join(root,'keys'), statePath=join(root,'version')
  await writeFile(publicCache,bytes,{mode:0o644})
  await writeFile(statePath,initialCheckpoint,{mode:0o600})
  const google=createGoogle({clientId,source:'file',publicCache,statePath,verifyKey,ownerUid:process.getuid()})
  assert.ok(await google.available())
  const call=await localClient(t,google)
  const {nonce,googleClientId}=await call('config')
  assert.equal(googleClientId,clientId)
  assert.equal((await call('health')).googleReady,true)
  const verifier=token()
  const challenge=createHash('sha256').update(verifier).digest('base64url')
  const issue=kid=>new SignJWT({nonce,email:'example@example.invalid',email_verified:true,sub:'fixture'})
    .setProtectedHeader({alg:'RS256',kid}).setAudience(clientId).setIssuer('https://accounts.google.com')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey)
  const rejected=await call('google',{body:{nonce,challenge,credential:await issue('unknown')},status:401})
  assert.equal(rejected.error,'invalid_google')
  const body={nonce,challenge,credential:await issue('example')}
  const {code}=await call('google',{body})
  await call('google',{body,status:403})
  const session=(await call('exchange',{body:{code,verifier}})).token
  assert.equal((await call('me',{session})).user.email,'example@example.invalid')
  await call('logout',{body:{},session})
  await call('me',{session,status:401})
  assert.equal(outbound,0)
})
