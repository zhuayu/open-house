// Offline verifier only. No downloader, URL from a token, or unsigned cache.
import {createPublicKey, verify} from 'node:crypto'
import {constants as flags} from 'node:fs'
import fs, {lstat, open} from 'node:fs/promises'
import {dirname} from 'node:path'
import {createLocalJWKSet} from 'jose'

export const fileType = 'open-house/google-oidc-jwks/v1'
export const maxBytes = 128 * 1024
const stateMode = 0o600

function check(ok) {
  if (!ok) throw new Error('Untrusted Google key file')
}

function decode(value, size) {
  check(typeof value === 'string')
  const bytes = Buffer.from(value, 'base64url')
  check(bytes.toString('base64url') === value && (!size || bytes.length === size))
  return bytes
}

function parse(bytes) {
  const value = JSON.parse(bytes.toString('utf8'))
  // The producer emits compact JSON. Reject duplicate fields and ambiguous encodings.
  check(Buffer.from(JSON.stringify(value)).equals(bytes))
  return value
}

function publicKey(pin) {
  decode(pin, 32)
  return createPublicKey({key:{kty:'OKP', crv:'Ed25519', x:pin}, format:'jwk'})
}

// Version comparisons may use an expired signed envelope. Only checkEnvelope
// can authorize a snapshot for installation or login.
export function authenticated(bytes, pin) {
  check(bytes.length <= maxBytes)
  const outer = parse(bytes)
  check(Object.keys(outer).join(',') === 'payload,signature')
  const payload = decode(outer.payload)
  check(verify(null, payload, publicKey(pin), decode(outer.signature, 64)))
  return validatePayload(payload)
}

export function validatePayload(payload) {
  const value = parse(payload)
  const {type, issuedAt, expiresAt, jwks} = value
  check(type === fileType && Object.keys(value).length === 4)
  check(Number.isSafeInteger(issuedAt) && issuedAt > 0 && issuedAt % 1000 === 0)
  check(Number.isSafeInteger(expiresAt) && issuedAt < expiresAt && expiresAt - issuedAt <= 86_400_000)
  check(Object.keys(jwks).length === 1 && Array.isArray(jwks.keys) && jwks.keys.length > 0 && jwks.keys.length <= 64)
  const ids = new Set()
  for (const key of jwks.keys) {
    check(Object.keys(key).every(k => ['kid','kty','alg','use','n','e'].includes(k)))
    check(key.kty === 'RSA' && key.alg === 'RS256' && (key.use === undefined || key.use === 'sig'))
    check(typeof key.kid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(key.kid))
    check(!ids.has(key.kid))
    ids.add(key.kid)
    const modulus = decode(key.n)
    check(modulus.length >= 256 && modulus.length <= 1024 && modulus[0] >= 128 && key.e === 'AQAB')
  }
  return value
}

export function checkEnvelope(bytes, pin, now) {
  const value = authenticated(bytes, pin)
  check(value.issuedAt <= now && now < value.expiresAt)
  return value
}

// Keep a signed copy, not an independently editable timestamp. An expired
// checkpoint is evidence of a version only, never a source of signing keys.
export function checkpoint(bytes, retired = false) {
  return JSON.stringify({retired, signed:parse(bytes)})
}

// Production uses fixed Linux paths. The public file is installed by root;
// the single service process owns only the private high-water mark.
export async function trustedRead(path, uid, state = false, limit = maxBytes + 64) {
  const dir = dirname(path)
  check(await fs.realpath(dir) === dir)
  for (let p = dir; ; p = dirname(p)) {
    const s = await lstat(p)
    check(s.isDirectory() && (s.uid === 0 || s.uid === uid))
    if (p === dir) check(s.uid === uid && (!state || (s.mode & 0o7777) === 0o700))
    check(!(s.mode & 0o022) || (p !== dir && s.uid === 0 && (s.mode & 0o1000)))
    if (dirname(p) === p) break
  }
  const size = state ? limit : maxBytes
  function valid(s) {
    const mode = s.mode & 0o7777
    return s.isFile() && s.uid === uid && s.nlink === 1 && s.size > 0 && s.size <= size &&
      (state ? mode === stateMode : [0o600, 0o640, 0o644, 0o400, 0o440, 0o444].includes(mode))
  }
  check(flags.O_NOFOLLOW && flags.O_NONBLOCK && valid(await lstat(path)))
  const handle = await open(path, flags.O_RDONLY | flags.O_NOFOLLOW | flags.O_NONBLOCK)
  try {
    const s = await handle.stat()
    check(valid(s))
    const bytes = Buffer.alloc(s.size + 1)
    const {bytesRead} = await handle.read(bytes, 0, bytes.length, 0)
    const after = await lstat(path)
    check(bytesRead === s.size && valid(after) && s.ino === after.ino && s.dev === after.dev &&
      s.ctimeMs === after.ctimeMs && s.size === after.size)
    return bytes.subarray(0, bytesRead)
  } finally { await handle.close() }
}

export async function syncParent(path) {
  const dir = await fs.open(dirname(path), 'r')
  try { await dir.sync() } finally { await dir.close() }
}

// No implicit enrollment or stale-lock cleanup. A writer checks the prior
// record again under the exclusive name, including across process restarts.
export async function readPrivate(path, limit) {
  const bytes = await trustedRead(path, process.getuid(), true, limit)
  try { await fs.lstat(path+'.pending') }
  catch (error) {
    if (error.code === 'ENOENT') return bytes
    throw error
  }
  throw new Error('Private state update in progress')
}

export async function replacePrivate(path, previous, record, limit) {
  const tmp = path+'.pending'
  const read = name => trustedRead(name, process.getuid(), true, limit)
  check((await read(path)).equals(previous))
  const file = await fs.open(tmp, 'wx', stateMode)
  try {
    await file.writeFile(record)
    await file.sync()
    const own = await file.stat({bigint:true})
    const entry = await fs.lstat(tmp,{bigint:true})
    check(entry.ino === own.ino && entry.dev === own.dev && (await read(tmp)).equals(record))
    check((await read(path)).equals(previous))
    // Even a definite rename failure may leave the *only* evidence of a
    // higher version or retirement here. A normal retry must not erase it.
    await fs.rename(tmp, path)
  } finally { await file.close() }
  // The caller must remember the new floor even if this directory sync fails.
}

export function createFileGoogle({clientId, publicCache, statePath, ownerUid = 0, verifyKey}, validate, verifyIdentity) {
  let active, pending, floor, lastTime = 0
  function currentTime() {
    const now = Date.now()
    check(Number.isSafeInteger(now) && now >= lastTime)
    return lastTime = now
  }
  function ready() {
    try { return !!active && currentTime() < active.expiresAt }
    catch { return false }
  }
  async function reload() {
    let record = await readPrivate(statePath)
    const state = parse(record)
    check(Object.keys(state).length === 2 && typeof state.retired === 'boolean')
    const prior = Buffer.from(JSON.stringify(state.signed))
    const mark = authenticated(prior, verifyKey)
    check(mark.issuedAt <= currentTime())
    if (floor) check(mark.issuedAt > floor.issuedAt || (mark.issuedAt === floor.issuedAt &&
      prior.equals(floor.bytes) && (!floor.retired || state.retired)))
    floor = {issuedAt:mark.issuedAt, expiresAt:mark.expiresAt, bytes:prior, retired:state.retired}

    async function commit(bytes, bundle, retired) {
      const next = Buffer.from(checkpoint(bytes,retired))
      floor = {issuedAt:bundle.issuedAt, expiresAt:bundle.expiresAt, bytes, retired}
      await replacePrivate(statePath,record,next)
      record = next
      await syncParent(statePath)
      check((await readPrivate(statePath)).equals(record))
    }
    async function retireIfExpired() {
      if (!floor.retired && currentTime() >= floor.expiresAt) await commit(floor.bytes,floor,true)
    }

    // A previous attempt may have renamed either a live or a retired record
    // but failed its directory sync. Even a rejected retired read must retry.
    if (!state.retired && currentTime() >= mark.expiresAt) await retireIfExpired()
    else if (state.retired) await syncParent(statePath)
    try {
      const bytes = await trustedRead(publicCache, ownerUid)
      const bundle = authenticated(bytes,verifyKey)
      const now = currentTime()
      check(bundle.issuedAt <= now)
      // A rotation missed during downtime still sets a version floor. Never
      // pass an expired snapshot to the key resolver, even on first sight.
      if (bundle.issuedAt > mark.issuedAt) await commit(bytes,bundle,now >= bundle.expiresAt)
      check(!floor.retired && bytes.equals(floor.bytes) && currentTime() < bundle.expiresAt)
      const same = active?.bytes.equals(bytes)
      if (!same) {
        await validate(bundle)
        if (bytes.equals(prior)) await syncParent(statePath)
      }
      check((await trustedRead(publicCache,ownerUid)).equals(bytes))
      check((await readPrivate(statePath)).equals(record))
      check(currentTime() < bundle.expiresAt)
      return same ? active : {resolve:createLocalJWKSet(bundle.jwks), expiresAt:bundle.expiresAt, bytes}
    } finally {
      // The public read, validation or a directory sync may cross the deadline.
      await retireIfExpired()
    }
  }
  function available() {
    if (pending) return pending
    // Return promptly on stalled I/O. Keep the writer serialized until it drains.
    let timer, timedOut = false
    const limit = new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true
        active = undefined
        resolve(false)
      }, 1500)
    })
    const work = reload().catch(() => undefined).then(next => {
      active = timedOut ? undefined : next
      return ready()
    }).finally(() => { clearTimeout(timer); pending = undefined })
    return pending = Promise.race([work, limit])
  }
  function startRefresh() {
    void available()
    const timer = setInterval(available, 15_000).unref()
    return () => clearInterval(timer)
  }
  async function identity(credential, nonce) {
    if (!await available() || !ready()) throw new Error('Google unavailable')
    const selected = active
    return verifyIdentity(clientId, credential, nonce, (header, token) => {
      check(typeof header.kid === 'string' && header.kid.length)
      return selected.resolve(header, token)
    }, async payload => {
      // Do not count a read started before signature verification as the final check.
      if (pending && !await pending) return false
      if (!await available() || active !== selected || !ready()) return false
      const seconds = Math.floor(currentTime()/1000)
      return payload.aud === clientId && Number.isSafeInteger(payload.exp) &&
        Number.isSafeInteger(payload.iat) && payload.iat <= seconds &&
        seconds - payload.iat <= 600 && payload.exp > seconds &&
        (payload.nbf === undefined || payload.nbf <= seconds)
    })
  }
  return {clientId, source:'file', available, ready, startRefresh, identity}
}
