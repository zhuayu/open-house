import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'

export const token = () => randomBytes(32).toString('base64url')
export const valid = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(s)
const hash = s => createHash('sha256').update(s).digest('base64url')
const derive = promisify(scrypt)
const publicUser = ({id, name, email}) => ({id, name, ...(email && {email})})

export class Rejection extends Error {
  constructor(status, code) { super(code); this.status = status }
}
export function createAccounts(path, now = Date.now) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS identities (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      username TEXT UNIQUE, salt TEXT, digest BLOB,
      google_sub TEXT UNIQUE, email TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      key TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES identities(id), expiry INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS expire_sessions ON sessions(expiry);
  `)
  const flows = new Map()
  const codes = new Map()
  const dummy = token()
  let workers = 0
  function boundedPut(map, key, value) {
    if (map.size >= 4096) throw new Rejection(429, 'rate_limited')
    map.set(key, value)
  }
  function prune() {
    for (const map of [flows, codes]) {
      for (const [key, value] of map) if (value.expiry <= now()) map.delete(key)
    }
    db.prepare('DELETE FROM sessions WHERE expiry <= ?').run(now())
  }
  prune()
  const cleanup = setInterval(prune, 60000).unref()
  return {
    close() { clearInterval(cleanup); db.close() },
    nonce(browser) {
      const key = token()
      boundedPut(flows, key, { browser, expiry: now() + 600000 })
      return key
    },
    async authorize(route, body, browser, google) {
      const {nonce, challenge} = body
      if (!valid(nonce) || !valid(challenge)) throw new Rejection(400, 'invalid_request')
      const flow = flows.get(nonce)
      if (!flow || flow.used || flow.expiry <= now() || flow.browser !== browser) throw new Rejection(403, 'expired')
      flow.used = true
      try {
        let id
        if (route === 'google') {
          if (!google || !await google.available()) throw new Rejection(503, 'google_unavailable')
          let identity
          try { identity = await google.identity(body.credential, nonce) }
          catch { throw new Rejection(401, 'invalid_google') }
          if (flow.expiry <= now()) throw new Rejection(403, 'expired')
          // A verified Google subject never takes over a local login of the same name.
          const {sub, name, email} = identity
          id = db.prepare(`INSERT INTO identities(id, google_sub, name, email) VALUES (?, ?, ?, ?)
            ON CONFLICT(google_sub) DO UPDATE SET name=excluded.name, email=excluded.email RETURNING id`)
            .get(randomUUID(), sub, name, email).id
        } else {
          const {mode, username, password} = body
          if (!['register', 'login'].includes(mode) || typeof username !== 'string' ||
            !/^[A-Za-z0-9_-]{3,32}$/.test(username) || typeof password !== 'string' ||
            [...password].length < 12 || [...password].length > 128) throw new Rejection(400, 'invalid_request')
          const canonical = username.toLowerCase()
          const current = db.prepare('SELECT id,salt,digest FROM identities WHERE username=?').get(canonical)
          if (workers >= 2) throw new Rejection(429, 'rate_limited')
          const salt = mode === 'register' ? token() : current?.salt ?? dummy
          let digest
          workers++
          try {
            digest = await derive(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 })
          } finally { workers-- }
          if (mode === 'register') {
            id = randomUUID()
            const result = db.prepare(`INSERT INTO identities(id, name, username, salt, digest)
              VALUES(?,?,?,?,?) ON CONFLICT(username) DO NOTHING`).run(id, username, canonical, salt, digest)
            if (!result.changes) throw new Rejection(409, 'username_taken')
          } else {
            if (!current || !timingSafeEqual(digest, current.digest)) throw new Rejection(401, 'invalid_credentials')
            id = current.id
          }
        }
        flows.delete(nonce)
        const code = token()
        boundedPut(codes, hash(code), { id, challenge, expiry: now() + 60000 })
        return {code}
      } finally { flow.used = false }
    },
    exchange({code, verifier}) {
      if (!valid(code) || !valid(verifier)) throw new Rejection(400, 'invalid_request')
      const grant = codes.get(hash(code))
      if (!grant || grant.expiry <= now() || hash(verifier) !== grant.challenge) throw new Rejection(401, 'expired')
      codes.delete(hash(code))
      const user = db.prepare('SELECT id,name,email FROM identities WHERE id=?').get(grant.id)
      const value = token()
      const expiresAt = now() + 30 * 86400000
      db.prepare('INSERT INTO sessions(key,account,expiry) VALUES(?,?,?)').run(hash(value), grant.id, expiresAt)
      return {token: value, user: publicUser(user), expiresAt}
    },
    session(value, logout) {
      if (!valid(value)) throw new Rejection(401, 'expired')
      if (logout) {
        db.prepare('DELETE FROM sessions WHERE key=?').run(hash(value))
        return {ok:true}
      }
      const user = db.prepare(`SELECT id,name,email,expiry FROM identities JOIN sessions ON account=id
        WHERE key=? AND expiry>?`).get(hash(value), now())
      if (!user) throw new Rejection(401, 'expired')
      return {user:publicUser(user), expiresAt:user.expiry}
    },
  }
}
