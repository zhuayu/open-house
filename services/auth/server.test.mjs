import assert from 'node:assert/strict'
import {test} from 'node:test'
import {once} from 'node:events'
import {createHash} from 'node:crypto'
import {mkdtemp, rm, readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {generateKeyPair, exportJWK, SignJWT} from 'jose'
import {createAuthServer} from './server.mjs'
import {token} from './accounts.mjs'
import {createGoogle} from './google.mjs'

const origin = 'https://api-pm.zakesi.com'
const challenge = verifier => createHash('sha256').update(verifier).digest('base64url')
async function fixture(t, opts={}) {
  const app = createAuthServer({database:':memory:', ...opts})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const base = 'http://127.0.0.1:'+app.address().port+'/open-house/auth/'
  const close = () => app.listening ? new Promise(resolve=>app.close(resolve)) : null
  t.after(close)
  let cookie = ''
  const call = async (path, body, status=200, extra={}) => {
    const headers = {'content-type':'application/json', origin, cookie, ...extra}
    const response = await fetch(base+path, {method:body?'POST':'GET',headers,body:body&&JSON.stringify(body)})
    assert.equal(response.status,status, path)
    assert.equal(response.headers.get('cache-control'),'no-store')
    if (response.headers.has('set-cookie')) {
      const value = response.headers.get('set-cookie')
      assert.match(value,/HttpOnly; SameSite=Strict; Secure/)
      cookie=value.split(';')[0]
    }
    return response.json()
  }
  return {call, close, base}
}

test('browser and app only share a one-use code; restart and revoke the session', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'house-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const database=join(dir,'test.sqlite')
  const {call,close}=await fixture(t,{database})
  const cfg=await call('config')
  assert.equal(cfg.googleClientId,null)
  const verifier = token()
  const registration={mode:'register', username:'Example-Test', password:token(), nonce:cfg.nonce, challenge:challenge(verifier)}
  const grant=await call('password',registration)
  assert.deepEqual(Object.keys(grant),['code'])
  await call('password',registration,403)
  await call('exchange',{...grant,verifier:token()},401)
  const session=await call('exchange',{...grant,verifier})
  await call('exchange',{...grant,verifier},401)
  assert.equal(session.user.name,registration.username)
  await close()
  const bytes=await readFile(database)
  for (const value of [session.token, grant.code, registration.password]) assert.ok(!bytes.includes(value))
  const next=await fixture(t,{database})
  const auth={authorization:'Bearer '+session.token}
  assert.deepEqual((await next.call('me',null,200,auth)).user,session.user)
  await next.call('logout',{},200,auth)
  await next.call('me',null,401,auth)
  const login={...registration,mode:'login',username:registration.username.toLowerCase(),nonce:(await next.call('config')).nonce}
  await next.call('password',{...login,password:token()},401)
  const second=await next.call('password',login)
  assert.deepEqual((await next.call('exchange',{...second,verifier})).user,session.user)
})

test('reject wrong origin, wrong browser, expired nonce, invalid input and replay', async t=>{
  let ms=Date.now()
  const {call,base}=await fixture(t,{now:()=>ms})
  const {nonce}=await call('config')
  const data={nonce,challenge:token(),username:'test',mode:'register',password:'short'}
  await call('password',data,403,{origin:'https://other.invalid'})
  await call('password',data,403,{cookie:'oh_flow='+token()})
  await call('password',data,400)
  await call('password',data,415,{'content-type':'text/plain'})
  await call('google',data,503)
  await call('me',null,401)
  await call('exchange',{},400)
  await call('config?not-logged=1',null,404)
  const page=await fetch(base)
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/)
  assert.equal(page.headers.get('referrer-policy'),'strict-origin')
  assert.equal(page.headers.get('cross-origin-opener-policy'),'same-origin-allow-popups')
  assert.match(page.headers.get('content-security-policy'),/script-src 'self' https:\/\/accounts\.google\.com\/gsi\/client;/)
  assert.match(await page.text(),/openhouse/)
  ms+=610000
  await call('password',data,403)
})

test('rate limits attempts per source and fails closed without trusted Google keys', async t=>{
  const google=createGoogle({clientId:'fixture.apps.googleusercontent.com',load:async()=>{throw new Error()}})
  const {call}=await fixture(t,{google})
  const cfg=await call('config')
  assert.equal(cfg.googleClientId,null)
  assert.deepEqual(await call('health'), {ok:true,googleConfigured:true,googleReady:false})
  for (let i=0; i<12; i++) await call('google',{nonce:cfg.nonce,challenge:token()},503)
  await call('google',{},429)
})

test('offline signed identity fixture verifies audience, issuer, expiry, nonce and subject',async t=>{
  const clientId='fixture.apps.googleusercontent.com'
  const {privateKey,publicKey}=await generateKeyPair('RS256')
  const jwk={...await exportJWK(publicKey),kid:'test',alg:'RS256'}
  const google=createGoogle({clientId,load:async()=>({expiresAt: Date.now()+100000,jwks:{keys:[jwk]}})})
  const {call}=await fixture(t,{google})
  const cfg=await call('config')
  assert.equal(cfg.googleClientId,clientId)
  assert.deepEqual(await call('health'), {ok:true,googleConfigured:true,googleReady:true})
  const claims={email:'example@example.invalid',email_verified:true,sub:'synthetic',nonce:cfg.nonce,
    aud:clientId,iss:'https://accounts.google.com',exp:Math.floor(Date.now()/1000)+90}
  const signed = overrides => new SignJWT({...claims,...overrides}).setIssuedAt()
    .setProtectedHeader({alg:'RS256',kid:'test'}).sign(privateKey)
  const verifier=token()
  const data={nonce:cfg.nonce,challenge:challenge(verifier)}
  for (const bad of [{aud:'another'},{iss:'wrong'},{exp:1},{nonce:'wrong'},{email_verified:false},{sub:''}]) {
    await call('google',{...data,credential:await signed(bad)},401)
  }
  const grant=await call('google',{...data,credential:await signed({})})
  const session=await call('exchange',{...grant,verifier})
  assert.equal(session.user.email,claims.email)
})
