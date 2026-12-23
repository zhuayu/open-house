import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { before, beforeEach, test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { errors, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { createGoogle, downloadKeys } from './google.mjs'

const clientId = 'fixture.apps.googleusercontent.com'
const nonce = 'fixture-nonce'
let first, second

async function signingKey(kid) {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwk = { ...await exportJWK(publicKey), alg: 'RS256', kid }
  return {
    jwk,
    sign(keyId = kid) {
      return new SignJWT({ sub: 'fixture', email: 'fixture@example.invalid', email_verified: true, nonce })
        .setProtectedHeader({ alg: 'RS256', kid: keyId })
        .setIssuer('https://accounts.google.com').setAudience(clientId)
        .setIssuedAt().setExpirationTime('5m').sign(privateKey)
    },
  }
}

function bundle(key, ttl = 90_000) {
  return { jwks: { keys: [key.jwk] }, expiresAt: Date.now() + ttl }
}

before(async () => {
  first = await signingKey('first')
  second = await signingKey('second')
})
beforeEach(t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 2_000_000_000_000 })
})

test('concurrent verifications share one early refresh and use the rotated key', async () => {
  let calls = 0
  const google = createGoogle({ clientId, load: async () => {
    if (++calls === 1) return bundle(first)
    await setImmediate()
    return bundle(second)
  } })
  const previous = await first.sign()
  assert.equal((await google.identity(previous, nonce)).sub, 'fixture')
  const current = await second.sign()
  const results = await Promise.all(Array.from({ length: 8 }, () => google.identity(current, nonce)))
  assert.ok(results.every(result => result.sub === 'fixture'))
  await assert.rejects(google.identity(previous, nonce), errors.JWKSNoMatchingKey)
  assert.equal(calls, 2)
})

test('an updated trusted cache works offline and an unchanged cache falls back to the loader', async t => {
  const publicCache = Symbol('in-memory cache')
  let cache = bundle(first)
  const read = t.mock.method(fs, 'readFile', async path => {
    assert.equal(path, publicCache)
    return JSON.stringify(cache)
  })
  const load = t.mock.fn(async () => bundle(first))
  const google = createGoogle({ clientId, publicCache, load })
  assert.equal(await google.available(), true)
  cache = bundle(second)
  assert.equal((await google.identity(await second.sign(), nonce)).sub, 'fixture')
  assert.equal(load.mock.callCount(), 0)
  t.mock.timers.tick(30_000)
  assert.equal((await google.identity(await first.sign(), nonce)).sub, 'fixture')
  assert.equal(read.mock.callCount(), 3)
  assert.equal(load.mock.callCount(), 1)
})

test('an unchanged cache cannot restore keys superseded by the trusted loader', async t => {
  const cached = JSON.stringify(bundle(first))
  t.mock.method(fs, 'readFile', async () => cached)
  const load = t.mock.fn(async () => bundle(second))
  const google = createGoogle({ clientId, publicCache: Symbol('in-memory cache'), load })
  const previous = await first.sign()
  assert.equal((await google.identity(previous, nonce)).sub, 'fixture')
  assert.equal((await google.identity(await second.sign(), nonce)).sub, 'fixture')
  t.mock.timers.tick(30_000)
  await assert.rejects(google.identity(previous, nonce), errors.JWKSNoMatchingKey)
  assert.equal(load.mock.callCount(), 2)
})

test('only an unknown key ID triggers refresh and repeated misses share a cooldown', async t => {
  const load = t.mock.fn(async () => bundle(first))
  const google = createGoogle({ clientId, load })
  await assert.rejects(google.identity(await first.sign(), 'other-nonce'), /identity rejected/)
  await assert.rejects(google.identity(await second.sign('first'), nonce), errors.JWSSignatureVerificationFailed)
  assert.equal(load.mock.callCount(), 1)
  const current = await second.sign()
  await assert.rejects(google.identity(current, nonce), errors.JWKSNoMatchingKey)
  t.mock.timers.tick(29_999)
  await assert.rejects(google.identity(await second.sign('other'), nonce), errors.JWKSNoMatchingKey)
  assert.equal(load.mock.callCount(), 2)
  t.mock.timers.tick(1)
  await assert.rejects(google.identity(current, nonce), errors.JWKSNoMatchingKey)
  assert.equal(load.mock.callCount(), 3)
})

test('a failed early refresh keeps the old set only until expiry and never extends its lifetime', async t => {
  let calls = 0
  const google = createGoogle({ clientId, load: async () => {
    calls++
    if (calls === 1) return bundle(first, 2_000)
    if (calls === 2) throw new Error('offline')
    if (calls === 3) return bundle(first, 0)
    return bundle(second)
  } })
  const previous = await first.sign()
  const current = await second.sign()
  assert.equal(await google.available(), true)
  await assert.rejects(google.identity(current, nonce), errors.JWKSNoMatchingKey)
  await assert.rejects(google.identity(current, nonce), errors.JWKSNoMatchingKey)
  assert.equal((await google.identity(previous, nonce)).sub, 'fixture')
  assert.equal(calls, 2)
  t.mock.timers.tick(2_000)
  await assert.rejects(google.identity(previous, nonce), /Google unavailable/)
  assert.equal(await google.available(), false)
  assert.equal(calls, 3)
  t.mock.timers.tick(30_000)
  assert.equal((await google.identity(current, nonce)).sub, 'fixture')
  assert.equal(calls, 4)
})

test('the fixed Google endpoint respects cache age and rejects expired or missing TTLs', async t => {
  let age = '17'
  const request = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs')
    assert.equal(init.redirect, 'error')
    return Response.json(bundle(first).jwks, { headers: age === null ? {} : { age, 'cache-control': 'public, max-age=20' } })
  })
  assert.equal((await downloadKeys()).expiresAt, Date.now() + 3_000)
  age = '20'
  await assert.rejects(downloadKeys(), /expired/)
  age = null
  await assert.rejects(downloadKeys(), /expired/)
  assert.equal(request.mock.callCount(), 3)
})

test('a corrupt file cannot suppress a refresh from Google', async t => {
  const cached = bundle(first)
  cached.jwks.keys.push(null)
  t.mock.method(fs, 'readFile', async () => JSON.stringify(cached))
  const load = t.mock.fn(async () => bundle(second))
  const google = createGoogle({clientId, publicCache:Symbol('in-memory cache'),load})
  assert.equal((await google.identity(await second.sign(),nonce)).sub,'fixture')
  assert.equal(load.mock.callCount(),1)
})

test('a speculative failure across expiry does not block a mandatory refresh', async t => {
  const blocked = Promise.withResolvers()
  const began = Promise.withResolvers()
  let calls = 0
  const google = createGoogle({clientId,load:async () => {
    if (++calls === 1) return bundle(first, 10_000)
    if (calls === 2) { began.resolve(); return blocked.promise }
    return bundle(second)
  }})
  assert.equal(await google.available(),true)
  const attempt = assert.rejects(google.identity(await second.sign(),nonce),errors.JWKSNoMatchingKey)
  await began.promise
  t.mock.timers.tick(10_000)
  assert.equal(google.ready(),false)
  const group = Promise.all(Array.from({length:6}, () => google.available()))
  blocked.reject(new Error('outage'))
  await attempt
  assert.ok((await group).every(Boolean))
  assert.equal(calls,3)
  assert.equal((await google.identity(await second.sign(),nonce)).sub,'fixture')
})

test('a ten-second lifetime is refreshed before expiry even without a login', async t => {
  const load = t.mock.fn(async () => bundle(load.mock.callCount() ? second : first, 10_000))
  const google = createGoogle({clientId,load})
  t.after(google.startRefresh())
  await setImmediate()
  t.mock.timers.tick(7_999)
  await setImmediate()
  assert.equal(load.mock.callCount(),1)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(load.mock.callCount(),2)
  t.mock.timers.tick(2_000)
  assert.ok(google.ready())
  assert.equal((await google.identity(await second.sign(),nonce)).sub,'fixture')
  assert.equal(load.mock.callCount(),2)
})

test('retry timing accounts for time spent waiting for a network failure', async t => {
  const load=t.mock.fn(async () => {
    if (load.mock.callCount()) return bundle(second)
    t.mock.timers.tick(5000)
    throw new Error('offline')
  })
  const google=createGoogle({clientId,load})
  t.after(google.startRefresh())
  await setImmediate()
  t.mock.timers.tick(29_999)
  await setImmediate()
  assert.equal(google.ready(),false)
  t.mock.timers.tick(1)
  await setImmediate()
  assert.equal(google.ready(),true)
  assert.equal(load.mock.callCount(),2)
})

test('a key expiring during verification cannot authorize a session',async t => {
  const google=createGoogle({clientId,load:async()=>bundle(first,1000)})
  const verify=crypto.subtle.verify.bind(crypto.subtle)
  const request=t.mock.method(crypto.subtle,'verify',async (...args)=>{
    const valid=await verify(...args)
    assert.equal(valid,true)
    t.mock.timers.tick(1000)
    return valid
  })
  await assert.rejects(google.identity(await first.sign(),nonce),/identity rejected/)
  assert.equal(request.mock.callCount(),1)
  assert.equal(google.ready(),false)
})

test('background refresh preloads new keys without login requests and stops on shutdown',async t => {
  const load = t.mock.fn(async () => bundle(load.mock.callCount() === 0 ? first : second,150_000))
  const google = createGoogle({clientId,load})
  const stop = google.startRefresh()
  t.after(stop)
  await setImmediate()
  assert.equal(google.ready(),true)
  t.mock.timers.tick(90_000)
  await setImmediate()
  assert.equal(load.mock.callCount(),1)
  t.mock.timers.tick(30_000)
  await setImmediate()
  assert.equal(load.mock.callCount(),2)
  assert.equal((await google.identity(await second.sign(),nonce)).sub,'fixture')
  assert.equal(load.mock.callCount(),2)
  stop()
  t.mock.timers.tick(180_000)
  await setImmediate()
  assert.equal(google.ready(),false)
  assert.equal(load.mock.callCount(),2)
})

test('outage at expiry rejects even a valid token, then recovers from a renewed cache without restart', async t => {
  let cache = bundle(first,150_000)
  t.mock.method(fs,'readFile',async () => JSON.stringify(cache))
  const load = t.mock.fn(async () => { throw new Error('offline') })
  const google = createGoogle({clientId,publicCache:Symbol('cache'),load})
  const stop = google.startRefresh()
  t.after(stop)
  await setImmediate()
  const initial = await first.sign()
  t.mock.timers.tick(120_000)
  await setImmediate()
  assert.equal(load.mock.callCount(),1)
  assert.equal((await google.identity(initial,nonce)).sub,'fixture')
  t.mock.timers.tick(30_000)
  await setImmediate()
  assert.equal(google.ready(),false)
  await assert.rejects(google.identity(initial,nonce), /Google unavailable/)
  assert.equal(load.mock.callCount(),2)
  cache = bundle(second,150_000)
  t.mock.timers.tick(30_000)
  await setImmediate()
  assert.equal(google.ready(),true)
  assert.equal((await google.identity(await second.sign(),nonce)).sub,'fixture')
  assert.equal(load.mock.callCount(),2)
})

test('a day of key renewals survives transient failures and recovers after a prolonged outage', async t => {
  const start=Date.now()
  const minute=60_000
  let calls=0
  const google=createGoogle({clientId,load:async()=>{
    calls++
    const elapsed=(Date.now()-start)/minute
    if ((elapsed>=48 && elapsed<54) || (elapsed>=200 && elapsed<280)) throw new Error('offline')
    // A new response is good for at most one hour.
    return bundle(elapsed<280 ? first : second,60*minute)
  }})
  const stop=google.startRefresh()
  t.after(stop)
  await setImmediate()
  let outage=0
  for (let i=1;i<=24*120;i++) {
    t.mock.timers.tick(30_000)
    await setImmediate()
    const elapsed=i/2
    if (!google.ready()) {
      outage++
      assert.ok(elapsed>=200 && elapsed<280)
      if (outage===1) await assert.rejects(google.identity(await first.sign(),nonce),/Google unavailable/)
    } else if (i%120===0 || elapsed===280) {
      const key=elapsed<280?first:second
      assert.equal((await google.identity(await key.sign(),nonce)).sub,'fixture')
    }
  }
  assert.ok(outage>0)
  assert.ok(calls<220)
  assert.equal(google.ready(),true)
})
