// Local receiver library. The trusted host fixes the directory, owner and
// verification pin at construction. The transport can supply only bytes.
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import {resolve, join} from 'node:path'
import {authenticated, checkEnvelope, maxBytes, trustedRead} from '../google-file.mjs'
import {validateBundle} from '../google.mjs'

function requireValid(ok) {
  if (!ok) throw new Error('Google key delivery rejected')
}

export function createReceiver({directory, verifyKey, ownerUid = 0}) {
  requireValid(resolve(directory) === directory && ownerUid === process.getuid())
  const target = join(directory, 'google-signed-keys.json')
  const staging = join(directory, '.google-signed-keys.pending')
  let lastTime = 0
  function now() {
    const time = Date.now()
    requireValid(Number.isSafeInteger(time) && time >= lastTime)
    return lastTime = time
  }

  // A missing or corrupt target has no authenticated version floor. Enrollment
  // and recovery are separate privileged operations, never network requests.
  async function readTarget() {
    const current = await trustedRead(target, ownerUid)
    requireValid(((await fs.lstat(target)).mode & 0o7777) === 0o644)
    return current
  }
  async function compare(bytes, issuedAt) {
    const current = await readTarget()
    const previous = authenticated(current, verifyKey)
    requireValid(previous.issuedAt <= now())
    if (bytes.equals(current)) return true
    requireValid(issuedAt > previous.issuedAt)
    return false
  }
  async function requireClearStage() {
    // A dangling link also blocks the next exclusive create. Only ENOENT
    // proves absence. Never follow or clear an unknown entry.
    try { await fs.lstat(staging) }
    catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    throw new Error('Google key staging occupied')
  }
  async function requireOwnStage(handle, mode) {
    // Keep the descriptor open so its inode cannot be recycled. A failed
    // rename alone does not prove the name still refers to our file.
    const own = await handle.stat({bigint:true})
    const entry = await fs.lstat(staging,{bigint:true})
    requireValid(entry.isFile() && entry.dev === own.dev && entry.ino === own.ino &&
      entry.nlink === 1n && entry.uid === BigInt(ownerUid) && (entry.mode & 0o7777n) === BigInt(mode))
  }
  async function releaseStage(handle, mode) {
    try {
      await requireOwnStage(handle, mode)
      await fs.unlink(staging)
    } finally { await handle.close() }
  }

  return async function receive(input) {
    requireValid(Buffer.isBuffer(input) && input.length > 0 && input.length <= maxBytes)
    const bytes = Buffer.from(input)
    const bundle = checkEnvelope(bytes, verifyKey, now())
    await validateBundle(bundle)
    const {issuedAt, expiresAt} = bundle
    const duplicate = await compare(bytes, issuedAt)
    if (duplicate) await requireClearStage()
    else {
      // One exclusive name serializes writers across processes. Never remove a
      // pre-existing staging file: a crash requires operator reconciliation.
      const handle = await fs.open(staging, 'wx', 0o600)
      let renamed = false, mode = 0o600
      try {
        await handle.writeFile(bytes)
        await requireOwnStage(handle, mode)
        await handle.chmod(0o644)
        mode = 0o644
        await handle.sync()
        requireValid((await trustedRead(staging, ownerUid)).equals(bytes))
        // Check again under exclusive ownership of the staging name.
        // Refuse to start a commit within the final second of the snapshot.
        requireValid(!await compare(bytes, issuedAt))
        await requireOwnStage(handle, mode)
        requireValid(expiresAt - now() > 1000)
        await fs.rename(staging, target)
        renamed = true
      } finally {
        if (renamed) await handle.close()
        else await releaseStage(handle, mode)
      }
    }
    // A lost acknowledgement or failed directory sync retries these steps
    // without reinstalling the same version or renewing its deadline.
    const dir = await fs.open(directory, 'r')
    try { await dir.sync() } finally { await dir.close() }
    // Serialize the final readback with writers, including for a duplicate.
    // The receipt describes this check, not future state after release.
    const lock = await fs.open(staging, 'wx', 0o600)
    let sha256
    try {
      const installed = await readTarget()
      requireValid(installed.equals(bytes))
      sha256 = createHash('sha256').update(installed).digest('hex')
    } finally { await releaseStage(lock, 0o600) }
    requireValid(now() < expiresAt)
    return {issuedAt, expiresAt, sha256}
  }
}
