// Explicit, opt-in integration check. Google serves the actual JS and button.
// All openhouse requests go to a disposable, in-memory server on loopback.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright'
import { token } from './accounts.mjs'
import { createGoogle } from './google.mjs'
import { createAuthServer } from './server.mjs'

const clientId = process.env.OPEN_HOUSE_GOOGLE_CLIENT_ID
const google = createGoogle({ clientId })
assert.ok(google, 'Set the public Web client ID first')
assert.ok(await google.available(), 'Could not retrieve the Google public signing keys')
const origin = 'https://api-pm.zakesi.com'
const service = createAuthServer({database: ':memory:', google})
let browser, stage = "initialization"
const observed = new Map()
const errors = new Set()
try {
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const base = 'http://127.0.0.1:' + service.address().port
  const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy
  const proxy = proxyUrl && new URL(proxyUrl)
  browser = await chromium.launch({
    ...(proxy && !proxy.username && !proxy.password ? {proxy:{server:proxy.origin, bypass:'127.0.0.1'}} : {}),
  })
  const context = await browser.newContext({locale:'zh-CN', viewport:{width:1000,height:780}})
  const page = await context.newPage()
  page.on('response', response => {
    const {origin, pathname} = new URL(response.url())
    if (origin === 'https://accounts.google.com') observed.set(pathname,response.status())
  })
  page.on('console', m => {
    if (/origin is not allowed|invalid client|client ID was not found/i.test(m.text())) errors.add('client or origin')
    if (/Content Security Policy/i.test(m.text())) errors.add('CSP')
  })
  await context.route('**/*',async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin && url.pathname.startsWith('/open-house/auth/') && req.method() === 'GET') {
      const response = await route.fetch({url:base+url.pathname, maxRedirects:0})
      return route.fulfill({response})
    }
    if (url.origin === 'https://accounts.google.com' &&
        (url.pathname.startsWith('/gsi/') || (req.isNavigationRequest() && req.method()==='GET'))) {
      return route.continue()
    }
    if (['www.gstatic.com','fonts.gstatic.com','ssl.gstatic.com'].includes(url.hostname) &&
        url.protocol==='https:' && req.method()==='GET') return route.continue()
    return route.abort()
  })
  // No signed-in profile, no account interaction, and no live daemon callback.
  const state = new URLSearchParams({state:token(), challenge:token(), port:'65535'})
  await page.goto(origin+'/open-house/auth/#'+state, {waitUntil:'domcontentloaded'})
  await page.locator('#username').waitFor({timeout:12000})
  stage = "button"
  const button = page.frameLocator('#google-button iframe').getByRole('button')
  await button.waitFor({state:'visible', timeout:20000})
  assert.equal(observed.get('/gsi/client'),200)
  assert.equal(observed.get('/gsi/button'),200)
  assert.equal(new URL(page.url()).hash, '')
  assert.equal(await page.locator('#google-choice').isVisible(),false)
  await page.waitForFunction(() => {
    const box = document.querySelector('#google-button')?.getBoundingClientRect()
    return box && box.height >= 36 && box.height <= 52 && box.width >= 300
  }, null, { timeout: 6000 })
  // Wait for the Google widget to finish attaching its interactive iframe.
  await button.evaluate(async el => { await el.ownerDocument.fonts.ready })
  await page.waitForTimeout(1200)
  if (process.env.OPEN_HOUSE_GOOGLE_CHECK_SCREENSHOT) {
    await page.screenshot({path:process.env.OPEN_HOUSE_GOOGLE_CHECK_SCREENSHOT})
  }
  assert.deepEqual([...errors], [])
  stage = 'popup opening'
  const [popup] = await Promise.all([
    context.waitForEvent('page', {timeout:15000}),
    button.click({timeout:6000}),
  ])
  stage = 'Google navigation'
  await popup.waitForURL(u => u.origin==='https://accounts.google.com', {waitUntil:'commit', timeout:15000})
  await popup.waitForLoadState('domcontentloaded',{timeout:10000})
  stage = 'identifier field'
  await popup.locator('#identifierId, input[type=email]').first().waitFor({state:'visible', timeout:7000})
  assert.equal(new URL(popup.url()).origin, 'https://accounts.google.com')
  if (process.env.OPEN_HOUSE_GOOGLE_POPUP_SCREENSHOT) {
    await popup.screenshot({path:process.env.OPEN_HOUSE_GOOGLE_POPUP_SCREENSHOT})
  }
  console.log('Google account identifier field visible in a fresh, signed-out browser.')
  console.log('Public Google signing keys, GIS client and visible Google button OK. No sign-in performed.')
} catch (e) {
  console.error('Google check failed:', stage, e.name, [...observed], [...errors])
  process.exitCode = 1
} finally {
  await browser?.close()
  service.close()
}
