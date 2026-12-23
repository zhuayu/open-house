// Local brand smoke test. Only a disposable workspace and loopback origins.
import './loopback-only.mjs'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { join, resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { sandbox, base } from './sandbox.mjs'
import { createAuthServer } from '../services/auth/server.mjs'
import { token } from '../services/auth/accounts.mjs'

const out = resolve('acceptance/brand')
await mkdir(out, {recursive:true})
const qa = await sandbox()
let browser
function visibleBrand() {
  const elements = [...document.querySelectorAll('[title],[aria-label],[alt]')].filter(el => el.getClientRects().length)
  const labels = elements.flatMap(el => [el.title,el.ariaLabel,el.alt])
  const text = [document.title, document.body.innerText, ...labels].join('\n')
  const old = text.split('\n').filter(line => /open\s?design\b|Open House\b/i.test(line))
  return {title:document.title,old:[...new Set(old)].slice(0,6).map(s=>s.slice(0,100)),
    length:document.body.innerText.length, home:!!document.querySelector('[data-testid=home-hero-input]'),
    account:document.querySelector('[data-testid=open-house-account-rail]')?.innerText?.includes('openhouse') ?? false}
}
const bad = []
async function inspect(expression) {
  const { stdout } = await qa.run('inspect','desktop','eval','--expr',expression,'--json')
  const result = JSON.parse(stdout)
  assert.equal(result.ok,true)
  return result.value
}
function check(name,status) {
  console.log(name,JSON.stringify(status))
  if (!status.title.includes('openhouse') || status.old.length || status.length < 10) bad.push(name)
}
try {
  browser = await chromium.launch()
  const ctx = await browser.newContext({locale:'zh-CN',viewport:{width:1380,height:878}})
  await ctx.route('**/*',r=>{
    const u=new URL(r.request().url())
    return u.origin===base || ['data:','blob:'].includes(u.protocol) ? r.continue():r.abort()
  })
  await ctx.addInitScript(()=>{if (window.top===window) localStorage.setItem('od.entry.railOpen','true')})
  const page=await ctx.newPage()
  page.on('pageerror',e=>bad.push(e.name))
  for (const [name,route] of Object.entries({
    home:'/',settings:'/settings',plugins:'/plugins',systems:'/design-systems',projects:'/drafts',community:'/community',welcome:'/onboarding',
  })) {
    await page.goto(base+route,{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>document.querySelectorAll('button').length>4, null, {timeout:10000})
    await page.evaluate(()=>document.fonts.ready)
    await delay(930)
    if(name==='systems') {
      const presets=page.locator('.ds-top-scope-chip').filter({hasText:'官方预设'})
      await presets.waitFor({timeout:15000})
      check('systems-mine',await page.evaluate(visibleBrand))
      await page.screenshot({path:join(out,'systems-mine.png')})
      await presets.click()
      await page.locator('[data-testid^="design-system-card-"]').first().waitFor({timeout:15000})
      await page.locator('[data-testid^="design-system-detail-"]').first().waitFor({timeout:15000})
    }
    if(name==='settings') await page.locator('.settings-rescan-btn:enabled').first().waitFor({timeout:10000})
    if(name==='plugins') await page.getByText('openhouse Landing',{exact:true}).first().waitFor({timeout:10000,state:'attached'})
    const status=await page.evaluate(visibleBrand)
    check(name,status)
    if(name==='home')assert.ok(status.home && status.account)
    await page.screenshot({path:join(out,name+'.png')})
    if(name==='settings') {
      for (const [section, label] of [['general','通用'],['privacy','隐私'],['about','关于']]) {
        await page.locator('.settings-nav-item').getByText(label,{exact:true}).click({timeout:4000})
        await delay(450)
        check(section,await page.evaluate(visibleBrand))
        await page.screenshot({path:join(out,section+'.png')})
      }
    }
  }
  const login=createAuthServer({database:':memory:'})
  try {
    login.listen(0,'127.0.0.1')
    await once(login,'listening')
    const url='http://127.0.0.1:'+login.address().port+'/open-house/auth/'
    await page.route(url+'**',r=>r.continue())
    await page.goto(url+'#'+new URLSearchParams({state:token(),challenge:token(),port:'12345'}))
    await page.locator('#username').waitFor({timeout:6000})
    check('login',await page.evaluate(visibleBrand))
    await page.screenshot({path:join(out,'login.png')})
  } finally {login.close()}
  // Match the opaque origin of the plugin detail iframe. Require a live
  // WebGL canvas, the new wordmark and the unchanged preview policy.
  const preview=await ctx.newPage()
  await preview.setViewportSize({width:1280,height:720})
  const previewPath='/api/plugins/example-open-design-homepage/preview'
  await preview.route(base+'/__brand',r=>r.fulfill({
    contentType:'text/html',
    body:'<style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>'+
      '<iframe sandbox="allow-scripts" src="'+previewPath+'"></iframe>'
  }))
  const errors=[]
  preview.on('pageerror',e=>errors.push(e.message.slice(0,100)))
  const loaded=preview.waitForResponse(base+previewPath)
  await preview.goto(base+'/__brand',{waitUntil:'domcontentloaded'})
  const response=await loaded
  assert.equal(response.status(),200)
  assert.match(response.headers()['content-security-policy'],/connect-src 'none'/)
  const frame=await (await preview.locator('iframe').elementHandle()).contentFrame()
  assert.ok(frame)
  await frame.waitForURL(base+previewPath,{waitUntil:'domcontentloaded'})
  await frame.waitForFunction(()=>document.querySelector('canvas')?.width>0 &&
    document.body.innerText.includes('openhouse'),null,{timeout:16000})
  await delay(4500)
  check('showcase',await frame.evaluate(visibleBrand))
  assert.deepEqual(errors,[])
  await preview.screenshot({path:join(out,'showcase.png')})
  await browser.close();browser=null
  await qa.run('stop')
  await qa.run('desktop')
  for (let i=0;i<45;i++) {
    if(await inspect("!!document.querySelector('[data-testid=home-hero-input]')"))break
    await delay(400)
  }
  await inspect("(()=>{document.querySelector('.workspace-tab__rail-toggle[aria-label=展开侧栏]')?.click(); return true})()")
  await delay(1100)
  const status=await inspect('('+visibleBrand.toString()+')()')
  check('desktop',status)
  assert.ok(status.home && status.account)
  await qa.run('inspect','desktop','screenshot','--path',join(out,'desktop.png'),'--json')
  await inspect("(()=>{document.querySelector('[data-testid=entry-settings-button]').click();return true})()")
  await delay(1050)
  const settings=await inspect('('+visibleBrand.toString()+')()')
  check('desktop-settings',settings)
  assert.ok(!settings.home || settings.length > status.length)
  await qa.run('inspect','desktop','screenshot','--path',join(out,'desktop-settings.png'),'--json')
  await inspect("(()=>{document.querySelector('.settings-nav-item:last-child').click(); return true})()")
  await delay(650)
  assert.ok(await inspect("!!document.querySelector('.settings-about-diagnostics')"))
  check('desktop-about',await inspect('('+visibleBrand.toString()+')()'))
  await qa.run('inspect','desktop','screenshot','--path',join(out,'desktop-about.png'),'--json')
  assert.deepEqual(bad,[])
} finally {
  await browser?.close()
  await qa.close()
}
