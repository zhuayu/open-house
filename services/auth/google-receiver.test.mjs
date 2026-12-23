import assert from 'node:assert/strict'
import {createHash, generateKeyPairSync, sign} from 'node:crypto'
import fs from 'node:fs/promises'
import {Socket} from 'node:net'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {test} from 'node:test'
import {fileType} from './google-file.mjs'
import {createReceiver} from './deploy/receive-public-keys.mjs'

const now = 2_000_000_000_000
const name = 'google-signed-keys.json'
const signer = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')
const verifyKey = signer.publicKey.export({format:'jwk'}).x
const key = {
  ...generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({format:'jwk'}),
  kid:'synthetic', alg:'RS256', use:'sig',
}

// Sign fixtures independently of the exporter, including deliberately invalid bundles.
function envelope(overrides = {}, signing = signer) {
  const payload = Buffer.from(JSON.stringify({
    type:fileType, issuedAt:now, expiresAt:now+60_000, jwks:{keys:[key]}, ...overrides,
  }))
  return Buffer.from(JSON.stringify({
    payload:payload.toString('base64url'),
    signature:sign(null,payload,signing.privateKey).toString('base64url'),
  }))
}

async function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now})
  const unexpected = () => { throw new Error('Unexpected network call') }
  const fetch = t.mock.method(globalThis,'fetch',unexpected)
  const connect = t.mock.method(Socket.prototype,'connect',unexpected)
  t.after(() => {
    assert.equal(fetch.mock.callCount(),0)
    assert.equal(connect.mock.callCount(),0)
  })
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(),'receiver-')))
  t.after(() => fs.rm(root,{recursive:true,force:true}))
  const directory = join(root,'public')
  await fs.mkdir(directory,{mode:0o700})
  const path = join(directory,name)
  const initial = envelope({issuedAt:now-3000,expiresAt:now+1000})
  await fs.writeFile(path,initial,{flag:'wx'})
  await fs.chmod(path,0o644)
  const restart = options => createReceiver({directory,verifyKey,ownerUid:process.getuid(),...options})
  async function installed(bytes) {
    assert.deepEqual(await fs.readdir(directory),[name])
    assert.deepEqual(await fs.readFile(path),bytes)
  }
  return {directory,path,initial,update:envelope(),receive:restart(),restart,installed}
}

test('receiver atomically replaces the enrolled file and acknowledges exactly the installed bytes', async t => {
  const {directory,path,initial,update,receive,restart,installed} = await fixture(t)
  const reader = await fs.open(path,'r')
  t.after(() => reader.close())
  const rename = fs.rename
  const commits = t.mock.method(fs,'rename',async (from,to) => {
    assert.equal(dirname(from),directory)
    assert.equal(to,path)
    assert.deepEqual(await fs.readFile(from),update)
    assert.deepEqual(await fs.readFile(path),initial)
    return rename(from,to)
  })
  const digest = createHash('sha256').update(update).digest('hex')
  for (const deliver of [receive,receive,bytes => restart()(bytes)]) {
    const receipt = await deliver(Buffer.from(update))
    assert.equal(receipt.issuedAt,now)
    assert.equal(receipt.expiresAt,now+60_000)
    assert.equal(receipt.sha256,digest)
    await installed(update)
  }
  assert.equal(commits.mock.callCount(),1)
  assert.deepEqual(await reader.readFile(),initial)
  const current = await fs.lstat(path)
  assert.ok(current.isFile())
  assert.equal(current.uid,process.getuid())
  assert.equal(current.nlink,1)
  assert.equal(current.mode & 0o7777,0o644)
})

test('restart rejects rollback and same-version conflicts, then recovers after expiry with a newer version', async t => {
  const {initial,update,receive,restart,installed} = await fixture(t)
  await receive(update)
  for (const conflict of [initial,envelope({expiresAt:now+70_000}),
    envelope({jwks:{keys:[{...key,kid:'changed'}]}})]) {
    await assert.rejects(restart()(conflict))
    await installed(update)
  }
  t.mock.timers.tick(60_000)
  await assert.rejects(restart()(update))
  await installed(update)
  const next = envelope({issuedAt:now+60_000,expiresAt:now+120_000})
  await restart()(next)
  await installed(next)
})

test('invalid deliveries never replace the trusted file or block a subsequent valid delivery', async t => {
  const {receive,initial,update,installed} = await fixture(t)
  for (const bad of [
    Buffer.from('{'),Buffer.alloc(131073),Buffer.concat([update,Buffer.from('\n')]),
    envelope({},other),envelope({issuedAt:now+1000}),envelope({issuedAt:now-1000,expiresAt:now}),
    envelope({jwks:{keys:[key,key]}}),envelope({jwks:{keys:[{...key,alg:'HS256'}]}}),
    envelope({jwks:{keys:[{...key,d:'private'}]}}),
  ]) {
    await assert.rejects(receive(bad))
    await installed(initial)
  }
  await receive(update)
  await installed(update)
})

test('missing, damaged or wrongly signed enrollment cannot be initialized by delivery', async t => {
  const {path,directory,update,restart,installed} = await fixture(t)
  await fs.unlink(path)
  await assert.rejects(restart()(update))
  assert.deepEqual(await fs.readdir(directory),[])
  for (const broken of [
    Buffer.from('{'),envelope({issuedAt:now-1000},other),
    envelope({issuedAt:now-1000,jwks:{keys:[key,key]}}),
    envelope({issuedAt:now-1000,jwks:{keys:[{...key,alg:'HS256'}]}}),
  ]) {
    await fs.writeFile(path,broken)
    await fs.chmod(path,0o644)
    await assert.rejects(restart()(update))
    await installed(broken)
  }
})

test('receiver rejects writable paths, wrong owner, directory aliases and linked files', async t => {
  const {directory,path,initial,update,restart,installed} = await fixture(t)
  const reject = options => assert.rejects(async () => restart(options)(update))
  await reject({ownerUid:process.getuid()+1})
  await fs.symlink(directory,directory+'.alias')
  await reject({directory:directory+'.alias'})
  await reject({directory:directory+'.alias/../public'})
  await fs.chmod(path,0o600)
  await reject()
  assert.equal((await fs.stat(path)).mode & 0o7777,0o600)
  await fs.chmod(path,0o644)
  for (const [target,mode] of [[directory,0o700],[path,0o644]]) {
    await fs.chmod(target,mode | 0o022)
    await reject()
    await fs.chmod(target,mode)
  }
  const backup = join(dirname(directory),'original')
  await fs.link(path,backup)
  await reject()
  await installed(initial)
  assert.equal((await fs.lstat(path)).nlink,2)
  await fs.unlink(path)
  await fs.symlink(backup,path)
  await reject()
  assert.ok((await fs.lstat(path)).isSymbolicLink())
  await installed(initial)
})

test('competing delivery cannot use a version decision made before the exclusive stage', async t=>{
  const {receive,restart,installed}=await fixture(t)
  const newer=envelope(), older=envelope({issuedAt:now-1000})
  const open=fs.open
  let paused=false
  const blocked=Promise.withResolvers(),resume=Promise.withResolvers()
  t.mock.method(fs,'open',async (file,flags,...args)=>{
    if(flags==='wx' && !paused){
      paused=true
      blocked.resolve()
      await resume.promise
    }
    return open(file,flags,...args)
  })
  const late=receive(older)
  await blocked.promise
  try{await restart()(newer)}finally{resume.resolve()}
  await assert.rejects(late)
  await installed(newer)
})

test('a competing writer cannot commit between final readback and receipt validation', async t => {
  const {path,initial,update,restart,installed} = await fixture(t)
  const stat = fs.lstat
  for (const bytes of [initial,envelope({issuedAt:now-1000})]) {
    let reads = 0, contested = false
    const end = bytes === initial ? 2 : 3
    const pause = t.mock.method(fs,'lstat',async (file,...args) => {
      const entry = await stat(file,...args)
      // readTarget checks permissions after reading the installed bytes.
      if (file === path && ++reads === end) {
        contested = true
        await assert.rejects(restart()(update),{code:'EEXIST'})
      }
      return entry
    })
    const receipt = await restart()(bytes)
    pause.mock.restore()
    assert.equal(contested,true)
    assert.equal(receipt.sha256,createHash('sha256').update(bytes).digest('hex'))
    await installed(bytes)
  }
  await restart()(update)
  await installed(update)
})

test('a newer commit before exclusive readback invalidates the pending duplicate receipt', async t => {
  const {initial,update,receive,restart,installed} = await fixture(t)
  const open = fs.open
  let contested = false
  t.mock.method(fs,'open',async (file,flags,...args) => {
    if (flags === 'wx' && !contested) {
      contested = true
      await restart()(update)
    }
    return open(file,flags,...args)
  })
  await assert.rejects(receive(initial))
  await installed(update)
})

test('a substituted readback lock blocks the receipt and survives cleanup', async t => {
  const {directory,initial,receive} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  const open = fs.open
  t.mock.method(fs,'open',async (file,flags,...args) => {
    const handle = await open(file,flags,...args)
    if (file === staging && flags === 'wx') {
      await fs.unlink(staging)
      await fs.writeFile(staging,'other',{flag:'wx',mode:0o600})
    }
    return handle
  })
  await assert.rejects(receive(initial))
  assert.equal(await fs.readFile(staging,'utf8'),'other')
})

test('a reordered envelope or nearly expired update is rejected before committing',async t=>{
  const {receive,initial,update,installed}=await fixture(t)
  const {payload,signature}=JSON.parse(update)
  await assert.rejects(receive(Buffer.from(JSON.stringify({signature,payload}))))
  await assert.rejects(receive(envelope({expiresAt:now+999})))
  await installed(initial)
})

test('if a commit crosses expiry, withhold the receipt and recover only with a newer snapshot',async t=>{
  const {receive,initial,update,installed}=await fixture(t)
  const rename=fs.rename
  const late=t.mock.method(fs,'rename',async (from,to)=>{
    await rename(from,to)
    t.mock.timers.tick(61_000)
  })
  await assert.rejects(receive(update))
  late.mock.restore()
  await installed(update)
  await assert.rejects(receive(initial))
  const fresh=envelope({issuedAt:now+61_000,expiresAt:now+110_000})
  await receive(fresh)
  await installed(fresh)
})

test('an existing staging file blocks both a new version and a duplicate receipt after restart', async t => {
  const {directory,path,initial,update,restart,installed} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  await fs.writeFile(staging,'partial',{mode:0o600,flag:'wx'})
  await assert.rejects(restart()(update))
  await assert.rejects(restart()(initial))
  assert.equal(await fs.readFile(staging,'utf8'),'partial')
  assert.deepEqual(await fs.readFile(path),initial)
  // Simulate a separate operator reconciling this fixture after shutdown.
  await fs.unlink(staging)
  await restart()(initial)
  await restart()(update)
  await installed(update)
})

test('dangling links, linked files and uncertain staging checks cannot yield a receipt', async t => {
  const {directory,path,initial,update,restart} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  const other = join(dirname(directory),'other')
  async function refuseBoth() {
    for (const bytes of [initial,update]) await assert.rejects(restart()(bytes))
    assert.deepEqual(await fs.readFile(path),initial)
  }
  await fs.symlink(other,staging)
  await refuseBoth()
  assert.equal(await fs.readlink(staging),other)
  await fs.unlink(staging)
  await fs.writeFile(other,'untouched',{flag:'wx',mode:0o600})
  await fs.link(other,staging)
  await refuseBoth()
  assert.equal((await fs.lstat(other)).nlink,2)
  assert.equal((await fs.lstat(other)).mode & 0o7777,0o600)
  assert.equal(await fs.readFile(other,'utf8'),'untouched')
  await fs.unlink(staging)
  const stat = fs.lstat
  t.mock.method(fs,'lstat',async (file,...args) => {
    if (file === staging) throw Object.assign(new Error('denied'),{code:'EACCES'})
    return stat(file,...args)
  })
  await assert.rejects(restart()(initial),{code:'EACCES'})
})

test('staging appearing during directory sync blocks an otherwise valid duplicate receipt', async t => {
  const {directory,path,initial,receive} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  const open = fs.open
  t.mock.method(fs,'open',async (file,...args) => {
    const handle = await open(file,...args)
    if (file === directory) {
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await fs.writeFile(staging,'busy',{flag:'wx',mode:0o600})
        await sync()
      }
    }
    return handle
  })
  await assert.rejects(receive(initial))
  assert.equal(await fs.readFile(staging,'utf8'),'busy')
  assert.deepEqual(await fs.readFile(path),initial)
})

test('a substituted or permission-changed stage is neither published nor removed', async t => {
  const {directory,path,initial,update,restart} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  const open = fs.open
  for (const substitute of [false,true]) {
    const fault = t.mock.method(fs,'open',async (file,...args) => {
      const handle = await open(file,...args)
      if (file === staging) {
        const sync = handle.sync.bind(handle)
        handle.sync = async () => {
          await sync()
          if (substitute) {
            await fs.unlink(staging)
            await fs.writeFile(staging,update,{flag:'wx'})
          }
          await fs.chmod(staging,substitute ? 0o644 : 0o600)
        }
      }
      return handle
    })
    await assert.rejects(restart()(update))
    fault.mock.restore()
    assert.deepEqual(await fs.readFile(path),initial)
    assert.deepEqual(await fs.readFile(staging),update)
    assert.equal((await fs.lstat(staging)).mode & 0o7777,substitute ? 0o644 : 0o600)
    await fs.unlink(staging)
  }
})

test('ambiguous rename failure never unlinks a different writer’s stage', async t => {
  const {directory,path,update,receive,restart} = await fixture(t)
  const staging = join(directory,'.google-signed-keys.pending')
  const rename = fs.rename
  t.mock.method(fs,'rename',async (from,to) => {
    await rename(from,to)
    await fs.writeFile(staging,'next',{flag:'wx'})
    await fs.chmod(staging,0o644)
    throw new Error('rename outcome unknown')
  })
  await assert.rejects(receive(update))
  assert.deepEqual(await fs.readFile(path),update)
  await assert.rejects(restart()(update))
  assert.equal(await fs.readFile(staging,'utf8'),'next')
})

test('staging sync failure or expiry during sync prevents publication and cleans up', async t => {
  const {receive,initial,update,installed} = await fixture(t)
  const open = fs.open
  let attempts = 0
  const fault = t.mock.method(fs,'open',async (path,flags,...args) => {
    const file = await open(path,flags,...args)
    if (flags === 'wx') {
      const sync = file.sync.bind(file)
      file.sync = async () => {
        if (++attempts === 1) throw new Error('staging sync failed')
        await sync()
        t.mock.timers.tick(60_000)
      }
    }
    return file
  })
  for (let i = 1; i <= 2; i++) {
    await assert.rejects(receive(update))
    assert.equal(attempts,i)
    await installed(initial)
  }
  fault.mock.restore()
  const fresh = envelope({issuedAt:now+60_000,expiresAt:now+120_000})
  await receive(fresh)
  await installed(fresh)
})

test('rename failure preserves the known good version, removes staging and permits retry', async t => {
  const {receive,initial,update,installed} = await fixture(t)
  const fail = t.mock.method(fs,'rename',async () => { throw new Error('rename failed') })
  await assert.rejects(receive(update))
  assert.equal(fail.mock.callCount(),1)
  await installed(initial)
  fail.mock.restore()
  await receive(update)
  await installed(update)
})

test('a lost directory sync after rename must be retried before acknowledging even after restart', async t => {
  const {directory,receive,initial,update,restart,installed} = await fixture(t)
  const open = fs.open
  let failures = 0
  const fault = t.mock.method(fs,'open',async (path,...args) => {
    const file = await open(path,...args)
    if (path === directory) file.sync = async () => {
      failures++
      throw new Error('directory sync failed')
    }
    return file
  })
  for (const deliver of [receive,receive,bytes => restart()(bytes)]) {
    await assert.rejects(deliver(update))
    await installed(update)
  }
  assert.equal(failures,3)
  fault.mock.restore()
  await assert.rejects(restart()(initial))
  await restart()(update)
  await installed(update)
})
