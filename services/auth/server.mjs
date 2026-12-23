import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createAccounts, Rejection, token, valid} from './accounts.mjs'
import {createGoogle} from './google.mjs'

const base = '/open-house/auth/'
const domain = 'https://api-pm.zakesi.com'
const policy = [
  "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'none'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  // Allow the GIS button stylesheet without allowing arbitrary style blocks.
  "style-src 'self' https://accounts.google.com/gsi/style 'sha256-88QphsXJQwxKP9xXR175ZSMzpaq6Swzj9u3QQ+G2Wig='",
  "style-src-attr 'unsafe-inline'",
  "connect-src 'self' https://accounts.google.com/gsi/",
  "frame-src https://accounts.google.com/gsi/", "img-src 'self' data:",
].join('; ')

async function parseBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) throw new Rejection(415, 'invalid_request')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    if ((size += chunk.length) > 16384) throw new Rejection(413, 'invalid_request')
    chunks.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch { /* reject non-JSON */ }
  throw new Rejection(400, 'invalid_request')
}

export function createAuthServer({database, google, origin = domain, now = Date.now}) {
  const assets = new Map(['index.html', 'style.css', 'app.js'].map(file =>
    [file, readFileSync(join(import.meta.dirname,'public',file))]))
  const accounts = createAccounts(database, now)
  const buckets = new Map()
  const cleanup = setInterval(() => {
    for (const [key, bucket] of buckets) if (bucket.until <= now()) buckets.delete(key)
  }, 60000).unref()
  function limit(key, max, ms) {
    const old = buckets.get(key)
    if (old && old.until > now()) {
      if (++old.count > max) throw new Rejection(429, 'rate_limited')
    } else {
      if (buckets.size >= 20000) throw new Rejection(429, 'rate_limited')
      buckets.set(key,{count:1, until:now()+ms})
    }
  }
  const app = createServer({requestTimeout:15000,headersTimeout:10000}, async (req, res) => {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',policy)
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups')
    res.setHeader('X-Frame-Options','DENY')
    // GIS validates the referring HTTPS origin on its button iframe.
    // Never send the path or a referrer to the HTTP loopback callback.
    res.setHeader('Referrer-Policy','strict-origin')
    const send = (body,status=200) => {
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(body))
    }
    try {
      const route = req.url.startsWith(base) ? req.url.slice(base.length) : null
      const method = req.method
      if (route === null || route.includes('?')) throw new Rejection(404,'not_found')
      if (req.headers.origin && req.headers.origin !== origin) throw new Rejection(403,'invalid_request')
      const file = route || 'index.html'
      if (assets.has(file) && ['GET','HEAD'].includes(method)) {
        const type = file === 'app.js' ? 'text/javascript' : file === 'style.css' ? 'text/css' : 'text/html'
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
        return res.end(assets.get(file))
      }
      if (route === 'health' && method === 'GET') {
        return send({ok:true, googleConfigured:!!google, googleReady:google?.ready() ?? false})
      }
      const ip = req.headers['x-real-ip'] || req.socket.remoteAddress
      limit(ip, 180, 60000)
      const cookie = req.headers.cookie?.match(/(?:^|;\s*)oh_flow=([\w-]{43})(?:;|$)/)?.[1]
      if (route === 'config' && method === 'GET') {
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new Rejection(403,'invalid_request')
        limit('config:'+ip,30,60000)
        const browser = cookie || token()
        const nonce = accounts.nonce(browser)
        const secure = origin.startsWith('https://') ? '; Secure' : ''
        res.setHeader('Set-Cookie', 'oh_flow='+browser+'; Max-Age=900; Path='+base+'; HttpOnly; SameSite=Strict'+secure)
        // A pending file read must not hold up username login.
        const ready = google?.source === 'file' ? google.ready() : await google?.available()
        return send({nonce,googleClientId:ready ? google.clientId : null})
      }
      if (method === 'POST' && (route === 'password' || route === 'google')) {
        if (req.headers.origin !== origin || !valid(cookie)) throw new Rejection(403,'invalid_request')
        limit('login:'+ip,12,60000)
        const body = await parseBody(req)
        if (route === 'password' && typeof body.username === 'string') {
          limit('password:'+body.username.toLowerCase().slice(0,32),12,600000)
          if (body.mode === 'register') limit('register:'+ip,5,3600000)
        }
        return send(await accounts.authorize(route,body,cookie,google))
      }
      if (route === 'exchange' && method === 'POST') {
        return send(accounts.exchange(await parseBody(req)))
      }
      if ((route === 'me' && method === 'GET') || (route === 'logout' && method === 'POST')) {
        const value = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]
        return send(accounts.session(value, route === 'logout'))
      }
      throw new Rejection(404,'not_found')
    } catch (err) {
      if (err instanceof Rejection) send({error:err.message},err.status)
      else send({error:'service_error'},500)
    }
  })
  let stopRefresh
  app.once('listening', () => { stopRefresh = google?.startRefresh() })
  app.once('close', () => { stopRefresh?.(); clearInterval(cleanup); accounts.close() })
  return app
}

export function configuredGoogle(env) {
  const source = env.OPEN_HOUSE_GOOGLE_KEY_SOURCE
  return createGoogle({
    clientId:env.OPEN_HOUSE_GOOGLE_CLIENT_ID, source,
    publicCache:source === 'file' ? '/etc/open-house-auth/google-signed-keys.json'
      : '/etc/open-house-auth/google-public-keys.json',
    verifyKey:env.OPEN_HOUSE_GOOGLE_FILE_VERIFY_KEY,
    statePath:'/var/lib/open-house-auth/google-key-version.json',
  })
}

if (import.meta.main) {
  process.umask(0o077)
  const root = '/var/lib/open-house-auth'
  const google = configuredGoogle(process.env)
  const server = createAuthServer({database:join(root,'accounts.sqlite'), google})
  server.listen(18491, '127.0.0.1')
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>server.close())
}
