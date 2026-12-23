// Exercise the real sign-in page, daemon callback listener and session store
// without contacting a production host or reading an existing login.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright'
import {createOpenHouseAuth} from '../../design/apps/daemon/dist/services/open-house-auth.js'
import {createAuthServer} from './server.mjs'
import {token} from './accounts.mjs'

const dir = await mkdtemp(join(tmpdir(), 'house-browser-'))
const service = createAuthServer({database:':memory:'})
const origin = 'https://api-pm.zakesi.com'
let daemon, browser
try {
  await mkdir(join(dir, 'data'))
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  const local = 'http://127.0.0.1:' + service.address().port
  function loopback(url) {
    const target = new URL(url)
    assert.equal(target.origin, origin)
    assert.ok(target.pathname.startsWith('/open-house/auth/'))
    return local + target.pathname
  }
  const init = () => createOpenHouseAuth(join(dir, 'data'), {
    request: (url, options) => fetch(loopback(url), options),
  })
  daemon = init()
  browser = await chromium.launch()
  const context = await browser.newContext({locale:'zh-CN'})
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.hostname === '127.0.0.1' && url.pathname === '/open-house/callback') {
      assert.equal(route.request().headers().referer, undefined)
      return route.continue()
    }
    if (url.origin !== origin) return route.abort()
    const response = await route.fetch({
      url:loopback(url), headers:await route.request().allHeaders(), maxRedirects:0,
    })
    await route.fulfill({response})
  })
  const account = 'HouseExample'
  const sample = token()
  let id
  for (const register of [true,false]) {
    const page = await context.newPage()
    const {url} = await daemon.login()
    await page.goto(url)
    if (register) await page.locator('#switch').click()
    await page.locator('#username').fill(account)
    assert.equal(new URL(page.url()).hash,'')
    await page.locator('#password').fill(sample)
    if (register) await page.locator('#confirm').fill(sample)
    await page.locator('#submit').click()
    await page.getByText('openhouse 登录成功',{exact:false}).waitFor({timeout:12000})
    await page.close()
    const before = await daemon.status()
    assert.equal(before.user?.name, account)
    id ??= before.user.id
    assert.equal(before.user.id,id)
    daemon.close()
    daemon = init()
    const after = await daemon.status()
    assert.equal(after.user?.id,id)
    await daemon.logout(after.revision)
    assert.equal((await daemon.status()).user, null)
  }
  console.log('Browser registration, sign-in, loopback exchange, recovery and logout passed')
} finally {
  daemon?.close()
  await browser?.close()
  service.close()
  await rm(dir,{ recursive:true, force:true })
}
