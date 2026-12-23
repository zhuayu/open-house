// Only the public Web client ID is needed. No client secret or refresh token.
import { createLocalJWKSet, errors, importJWK, jwtVerify } from 'jose'
import fs from 'node:fs/promises'
import { createFileGoogle, maxBytes } from './google-file.mjs'

const jwksUri = 'https://www.googleapis.com/oauth2/v3/certs'
const issuers = ['https://accounts.google.com', 'accounts.google.com']
const cooldown = 30_000

// Respect both the apparent age and time spent fetching a cached response.
// An intermediary may return a previously cached response without an Age header.
function expiresAt(headers, started, received) {
  const directives = (headers.get('cache-control') || '').split(',').map(s => s.trim())
  const ages = directives.filter(d => /^max-age\b/i.test(d))
  const seconds = Number(ages[0]?.match(/^max-age\s*=\s*(\d+)$/i)?.[1])
  const age = headers.get('age') ?? '0'
  if (ages.length !== 1 || !Number.isSafeInteger(seconds) || seconds <= 0 ||
      directives.some(d => /^(?:no-store|no-cache)\b/i.test(d)) ||
      !/^\d+$/.test(age) || !Number.isSafeInteger(Number(age)) || received < started) {
    throw new Error('Google keys expired or uncacheable')
  }
  const date = headers.has('date') ? Date.parse(headers.get('date')) : received
  const limit = headers.has('expires') ? Date.parse(headers.get('expires')) : Infinity
  const lifetime = Math.min(86400, seconds) * 1000
  const deadline = Math.min(received + lifetime, date + lifetime, started + lifetime - Number(age)*1000, limit)
  if (!Number.isSafeInteger(deadline) || deadline <= received) throw new Error('Google keys expired')
  return deadline
}

export async function validateBundle(bundle, kid) {
  const keys = bundle?.jwks?.keys
  const ids = new Set()
  if (!Array.isArray(keys) || !keys.length || keys.length > 64) throw new Error('Invalid key set')
  for (const key of keys) {
    if (key?.kty !== 'RSA' || key.alg !== 'RS256' || (key.use !== undefined && key.use !== 'sig') ||
        typeof key.kid !== 'string' || !key.kid || ids.has(key.kid) ||
        ['d','p','q','dp','dq','qi','oth'].some(field => field in key) ||
        [key.n,key.e].some(value => typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value))) {
      throw new Error('Invalid signing key')
    }
    ids.add(key.kid)
    const imported = await importJWK(key, 'RS256')
    if (imported.type !== 'public' || !imported.usages.includes('verify')) throw new Error('Invalid signing key')
  }
  if (kid && !ids.has(kid)) throw new Error('Missing signing key')
  const now = Date.now()
  if (!Number.isSafeInteger(bundle.expiresAt) || bundle.expiresAt <= now ||
      bundle.expiresAt > now + 86_400_000) throw new Error('Google keys expired')
  return bundle
}

// Count decoded bytes before parsing on the distribution host. A compressed
// or chunked response cannot be bounded by Content-Length alone.
async function readDistributionKeys(response) {
  const reader = response.body.getReader()
  const data = Buffer.alloc(maxBytes)
  let size = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      if (value.byteLength > maxBytes - size) {
        await reader.cancel()
        throw new Error('Google key response too large')
      }
      data.set(value,size)
      size += value.byteLength
    }
  } finally { reader.releaseLock() }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,size)))
}

export class DistributionOffline extends Error {}

export async function downloadKeys({distribution = false} = {}) {
  const started = Date.now()
  let response
  try { response = await fetch(jwksUri, { redirect: 'error', signal: AbortSignal.timeout(5000) }) }
  catch (error) {
    if (distribution) throw new DistributionOffline('Google keys unavailable')
    throw error
  }
  if (response.status !== 200 || response.redirected) throw new Error('Google keys unavailable')
  const deadline = expiresAt(response.headers, started, Date.now())
  const jwks = distribution ? await readDistributionKeys(response) : await response.json()
  return validateBundle({ issuedAt: Date.parse(response.headers.get('date')), expiresAt: deadline, jwks })
}

async function verifyIdentity(clientId, credential, nonce, resolve, stillValid) {
  const { payload } = await jwtVerify(credential, resolve, {
    algorithms: ['RS256'], issuer: issuers, audience: clientId,
    requiredClaims: ['sub', 'email', 'exp', 'iat', 'nonce'], maxTokenAge: '10m', clockTolerance: 5,
  })
  if (!await stillValid(payload) || payload.nonce !== nonce || payload.email_verified !== true ||
      typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 255 ||
      typeof payload.email !== 'string' || !payload.email || payload.email.length > 320 ||
      (payload.azp !== undefined && payload.azp !== clientId)) throw new Error('Google identity rejected')
  return {
    sub: payload.sub,
    name: (typeof payload.name === 'string' && payload.name.trim() || payload.email).slice(0, 100),
    email: payload.email,
  }
}

export function createGoogle(options) {
  const { clientId, source = 'auto', load = downloadKeys, publicCache } = options
  if (!clientId) return null
  // An unrecognized explicit mode must never silently select network retrieval.
  if (source !== 'auto' && source !== 'file') return null
  if (!/^[\w-]{1,180}\.apps\.googleusercontent\.com$/.test(clientId)) {
    if (source === 'file') return null
    throw new Error('Expected a Google Web client ID')
  }
  if (source === 'file') return createFileGoogle(options, validateBundle, verifyIdentity)
  let active, pending, observedCache, nextTry = 0, nextRotation = 0
  const fresh = () => !!active && active.expiresAt > Date.now()

  async function replace(missingKid) {
    let cache
    if (publicCache) {
      try {
        cache = await fs.readFile(publicCache, 'utf8')
        // Re-reading an old cache must not undo a later online rotation.
        if (cache !== observedCache) {
          const bundle = await validateBundle(JSON.parse(cache), missingKid)
          activate(bundle)
          observedCache = cache
          return
        }
      } catch { /* An invalid or unavailable file must not block the official endpoint. */ }
    }
    // The token's key ID never influences the destination or the file path.
    const bundle = await validateBundle(await load())
    activate(bundle)
    if (cache !== undefined) observedCache = cache
  }

  function activate({jwks, expiresAt}) {
    const lead = Math.min(900_000, Math.floor((expiresAt - Date.now()) / 5))
    active = { resolve: createLocalJWKSet(jwks), expiresAt, refreshAt: expiresAt - lead }
  }

  async function refresh(missingKid) {
    if (pending) return pending
    const early = fresh()
    if (Date.now() < nextTry || (missingKid && Date.now() < nextRotation)) return false
    pending = replace(missingKid).then(() => true, () => {
      if (!early) nextTry = Date.now() + cooldown
      return false
    }).finally(() => {
      if (missingKid) nextRotation = Date.now() + cooldown
      pending = null
    })
    return pending
  }
  async function available() {
    if (fresh()) return true
    // When a speculative refresh failed across the expiry boundary, allow
    // one mandatory retry immediately. All concurrent callers share it.
    if (pending) await pending
    if (!fresh()) await refresh()
    return fresh()
  }
  function startRefresh() {
    let timer, stopped = false
    const tick = async () => {
      if (!fresh()) await available()
      else if (Date.now() >= active.refreshAt) await refresh()
      if (stopped) return
      // Wake at the refresh window even for a short-lived response. On a
      // failed early attempt, retry by expiry. Bound retries if a source
      // repeatedly returns a set with only milliseconds left to live.
      const now = Date.now()
      const due = !fresh() ? nextTry : active.refreshAt > now ? active.refreshAt : active.expiresAt
      timer = setTimeout(tick, Math.max(1000, Math.min(cooldown, due - now))).unref()
    }
    void tick()
    return () => { stopped = true; clearTimeout(timer) }
  }
  return {
    clientId, available, startRefresh, ready: fresh,
    async identity(credential, nonce) {
      if (!await available()) throw new Error('Google unavailable')
      let selected = active
      async function resolve(header, token) {
        try {
          return await selected.resolve(header, token)
        } catch (error) {
          if (!(error instanceof errors.JWKSNoMatchingKey) ||
            typeof header.kid !== 'string' || !header.kid) throw error
          // Another verification may already have replaced this set.
          if (selected === active && !await refresh(header.kid)) throw error
          selected = active
          return selected.resolve(header, token)
        }
      }
      return verifyIdentity(clientId, credential, nonce, resolve, () => selected.expiresAt > Date.now())
    },
  }
}
