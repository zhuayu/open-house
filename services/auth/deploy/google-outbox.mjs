// Private sender state. The delivery capability never receives a path, a
// checkpoint, a signing intent or access to the sender's lock.
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import {resolve} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {authenticated, maxBytes, readPrivate, replacePrivate, syncParent} from '../google-file.mjs'

const limit = maxBytes + 1024
export const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const payloadDigest = bytes => digest(Buffer.from(JSON.parse(bytes).payload,'base64url'))
const valid = ok => { if (!ok) throw new Error('Untrusted distribution state') }

// The checksum detects accidental damage to local metadata. Trust comes from
// the private directory, enrolled version floor and independently pinned key.
function encode(state) {
  return Buffer.from(JSON.stringify({state,checksum:digest(JSON.stringify(state))}))
}

export function initialOutbox(bytes, verifyKey) {
  const {issuedAt,expiresAt} = authenticated(bytes,verifyKey)
  const time = Date.now()
  valid(Number.isSafeInteger(time) && issuedAt <= time && time < expiresAt)
  return encode({time,signed:JSON.parse(bytes),intent:null,receipt:null})
}

function decode(record, verifyKey, now) {
  const {state} = JSON.parse(record)
  valid(encode(state).equals(record) && Object.keys(state).join(',') === 'time,signed,intent,receipt')
  const {time,signed,intent,receipt} = state
  const bytes = Buffer.from(JSON.stringify(signed))
  const {issuedAt,expiresAt} = authenticated(bytes,verifyKey)
  valid(Number.isSafeInteger(time) && issuedAt <= time && time <= now)
  if (intent !== null) {
    valid(receipt === null && Object.keys(intent).join(',') === 'issuedAt,sha256' &&
      Number.isSafeInteger(intent.issuedAt) && intent.issuedAt % 1000 === 0 &&
      issuedAt < intent.issuedAt && intent.issuedAt <= time && typeof intent.sha256 === 'string' &&
      /^[a-f0-9]{64}$/.test(intent.sha256))
  }
  if (receipt !== null) {
    valid(Object.keys(receipt).join(',') === 'requestId,issuedAt,expiresAt,sha256' &&
      typeof receipt.requestId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(receipt.requestId) &&
      receipt.issuedAt === issuedAt && receipt.expiresAt === expiresAt && receipt.sha256 === digest(bytes))
  }
  return {time,bytes,issuedAt,expiresAt,intent,receipt}
}

// Use SQLite's process-scoped file locking on a separate, permanently empty
// inode. No data or journal is written here. A process exit releases the lock
// without guessing whether a PID or timestamp is stale.
async function lock(path) {
  const name = path+'.lock'
  try { await fs.writeFile(name,'',{flag:'wx',mode:0o600}) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  async function identity() {
    const stat = await fs.lstat(name,{bigint:true})
    valid(stat.isFile() && stat.size === 0n && stat.nlink === 1n &&
      stat.uid === BigInt(process.getuid()) && (stat.mode & 0o7777n) === 0o600n)
    return stat.dev+':'+stat.ino
  }
  const original = await identity()
  // Never let SQLite recover an unrelated sidecar under the lock name.
  for (const suffix of ['-journal','-wal','-shm']) {
    try { await fs.lstat(name+suffix) }
    catch (error) { if (error.code === 'ENOENT') continue; throw error }
    throw new Error('Unexpected lock sidecar')
  }
  const db = new DatabaseSync(name)
  try {
    db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE')
    const check = async () => valid(await identity() === original)
    await check()
    return {check,close:()=>db.close()}
  } catch (error) { db.close(); throw error }
}

export async function openOutbox(path, verifyKey, now, previous) {
  valid(resolve(path) === path)
  const read = () => readPrivate(path,limit)
  // Check the directory and require an existing enrollment before any write.
  decode(await read(),verifyKey,now())
  const owner = await lock(path)
  try {
    let record = await read()
    let current = decode(record,verifyKey,now())
    valid(current.time >= previous.time)
    valid(current.issuedAt > previous.issuedAt || current.bytes.equals(previous.bytes))
    if (previous.intent) {
      const {issuedAt,sha256} = previous.intent
      if (current.issuedAt === issuedAt) valid(payloadDigest(current.bytes) === sha256)
      if (current.issuedAt < issuedAt) valid(current.intent && (current.intent.issuedAt > issuedAt ||
        (current.intent.issuedAt === issuedAt && current.intent.sha256 === sha256)))
    }
    async function confirm() {
      await owner.check()
      valid((await read()).equals(record))
      valid(now() >= current.time)
    }
    await syncParent(path)
    await confirm()
    return {
      get state() { return current },
      confirm,
      close:owner.close,
      async save(bytes,intent,receipt) {
        await confirm()
        const next = encode({time:now(),signed:JSON.parse(bytes),intent,receipt})
        const state = decode(next,verifyKey,now())
        await replacePrivate(path,record,next,limit)
        record = next
        current = state
        await syncParent(path)
        await confirm()
      },
    }
  } catch (error) { owner.close(); throw error }
}
