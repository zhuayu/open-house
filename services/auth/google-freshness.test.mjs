import assert from 'node:assert/strict'
import { before, beforeEach, test } from 'node:test'
import { exportJWK, generateKeyPair } from 'jose'
import { downloadKeys } from './google.mjs'

const start = 2_000_000_000_000
const at = seconds => new Date(start + seconds * 1000).toUTCString()
let key

before(async () => {
  const { publicKey } = await generateKeyPair('RS256')
  key = { ...await exportJWK(publicKey), alg: 'RS256', kid: 'fixture', use: 'sig' }
})

beforeEach(t => {
  t.mock.timers.enable({ apis: ['Date'], now: start })
})

function response(headers = {}, keys = [key]) {
  return Response.json({ keys }, { headers: { 'cache-control': 'public, max-age=20', ...headers } })
}

test('downloads only from the fixed Google endpoint with redirects disabled and a timeout signal', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => response())
  const bundle = await downloadKeys()
  assert.equal(request.mock.callCount(), 1)
  const [url, options] = request.mock.calls[0].arguments
  assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs')
  assert.equal(options.redirect, 'error')
  assert.ok(options.signal instanceof AbortSignal)
  assert.equal(bundle.expiresAt, start + 20_000)
  assert.deepEqual(bundle.jwks.keys, [key])
})

for (const [source, headers, remaining] of [
  ['an older Date', { date: at(-12), age: '3' }, 8],
  ['Age plus request time', { date: at(-2), age: '11' }, 9],
  ['request time alone', {}, 20],
  ['an earlier Expires', { date: at(0), expires: at(6) }, 6],
  ['max-age despite a later Expires', { date: at(0), expires: at(60) }, 20],
]) {
  test(`limits the signing key lifetime by ${source}`, async t => {
    t.mock.method(globalThis, 'fetch', async () => {
      t.mock.timers.tick(1_500)
      return response(headers)
    })
    assert.equal((await downloadKeys()).expiresAt, start + remaining * 1000)
  })
}

test('rejects keys already expired by Date, Age plus request time, or Expires', async t => {
  let headers
  t.mock.method(globalThis, 'fetch', async () => {
    t.mock.timers.tick(1_000)
    return response(headers)
  })
  for (headers of [{ date: at(-25), age: '0' }, { age: '19' }, { expires: at(0) }]) {
    await assert.rejects(downloadKeys(), JSON.stringify(headers))
  }
})

test('rejects negative, fractional and ambiguous Age values', async t => {
  let age
  t.mock.method(globalThis, 'fetch', async () => response({ age }))
  for (age of ['-1', '0.5', '0, 19', '1e1']) {
    await assert.rejects(downloadKeys(), `Age ${age}`)
  }
})

test('rejects malformed, conflicting or non-reusable cache directives', async t => {
  let directive
  t.mock.method(globalThis, 'fetch', async () => response({ 'cache-control': directive }))
  for (directive of [
    'public', 'x-max-age=20', 'max-age=20s', 'max-age=1.5', 'max-age=20, max-age=0',
    'public, max-age=20, no-cache', 'No-Store, max-age=20',
  ]) {
    await assert.rejects(downloadKeys(), `Cache-Control ${directive}`)
  }
})

test('fails closed on a failed fetch, non-success response or malformed JSON', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline') })
  await assert.rejects(downloadKeys())
  request.mock.mockImplementation(async () => Response.json({ keys: [key] }, {
    status: 503, headers: { 'cache-control': 'max-age=20' },
  }))
  await assert.rejects(downloadKeys())
  request.mock.mockImplementation(async () => new Response('{', { headers: { 'cache-control': 'max-age=20' } }))
  await assert.rejects(downloadKeys())
})

test('rejects the entire set if any signing key is malformed or contains private fields', async t => {
  let keys
  t.mock.method(globalThis, 'fetch', async () => response({}, keys))
  const other = { ...key, kid: 'other' }
  for (keys of [[], [null], [key, null], [key, { ...other, n: '' }], [key, { ...other, d: 'invalid' }]]) {
    await assert.rejects(downloadKeys())
  }
})

test('an offline transfer preserves the deadline and failed refreshes never replace the last file', async t => {
  const {refreshPublicKeys} = await import('./deploy/refresh-public-keys.mjs')
  const {join} = await import('node:path')
  const {tmpdir} = await import('node:os')
  const {mkdtemp, readFile, readdir, rm} = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(),'house-public-cache-'))
  t.after(()=>rm(dir, {recursive:true,force:true}))
  const request = t.mock.method(globalThis,'fetch',async()=>response({age:'7'},[{...key, extra:'not exported'}]))
  assert.equal(await refreshPublicKeys(dir),start+13_000)
  const name = 'google-public-keys.json'
  const cache = JSON.parse(await readFile(join(dir,name),'utf8'))
  assert.deepEqual(cache, {expiresAt:start+13_000, jwks:{keys:[key]}})
  request.mock.mockImplementation(async()=>response({age:'25'}))
  await assert.rejects(refreshPublicKeys(dir))
  assert.deepEqual(await readdir(dir), [name])
  assert.deepEqual(JSON.parse(await readFile(join(dir,name),'utf8')),cache)
})
