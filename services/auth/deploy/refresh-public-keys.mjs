// Local output only. No OAuth credentials, remote shell or server configuration.
import { mkdir, rename, writeFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { downloadKeys } from '../google.mjs'
import {authenticated, checkEnvelope, checkpoint, fileType, maxBytes, validatePayload} from '../google-file.mjs'

export const configDir = resolve(import.meta.dirname, '../../../.local/open-house-auth')

// Candidate API for a trusted distribution host. The signer remains outside
// this repository. Never accept a caller-supplied key set, endpoint or TTL.
export async function prepareSignedKeys({sign, verifyKey, previous}) {
  const {issuedAt, expiresAt, jwks} = await downloadKeys({distribution:true})
  if (!Number.isSafeInteger(issuedAt) || issuedAt <= 0 || issuedAt > Date.now()) {
    throw new Error('Missing or future Google response date')
  }
  const keys = jwks.keys.map(({kid,kty,n,e,alg,use}) => ({kid,kty,n,e,alg,use}))
  if (previous) {
    const prior = authenticated(previous, verifyKey)
    if (issuedAt < prior.issuedAt) throw new Error('Older Google response')
    if (issuedAt === prior.issuedAt) {
      // Never sign a second payload with the same version, even if the HTTP
      // age calculation differs. A shorter new deadline requires review.
      if (expiresAt < prior.expiresAt || JSON.stringify(keys) !== JSON.stringify(prior.jwks.keys)) {
        throw new Error('Conflicting Google response')
      }
      checkEnvelope(previous, verifyKey, Date.now())
      return {bytes:Buffer.from(previous), issuedAt, expiresAt:prior.expiresAt}
    }
  }
  const data = Buffer.from(JSON.stringify({type:fileType,issuedAt,expiresAt,jwks:{keys}}))
  validatePayload(data)
  const payload = data.toString('base64url')
  // A 64-byte Ed25519 signature encodes to 86 base64url characters.
  if (JSON.stringify({payload,signature:'x'.repeat(86)}).length > maxBytes || expiresAt <= Date.now()) {
    throw new Error('Invalid Google signing request')
  }
  const signature = await sign(Buffer.from(data))
  const bytes = Buffer.from(JSON.stringify({
    payload, signature:Buffer.from(signature).toString('base64url'),
  }))
  checkEnvelope(bytes, verifyKey, Date.now())
  // Seed is for a verified, one-time enrollment only, never a periodic delivery.
  return {bytes, issuedAt, expiresAt, ...(!previous && {initialCheckpoint:checkpoint(bytes)})}
}

export async function refreshPublicKeys(directory = configDir) {
  const {jwks, expiresAt} = await downloadKeys()
  // Export only the fields needed by the verifier, with the original deadline.
  const keys = jwks.keys.map(({kid,kty,n,e,alg,use}) => ({kid,kty,n,e,alg,use}))
  await mkdir(directory, {recursive:true,mode:0o700})
  const target = join(directory,'google-public-keys.json')
  const temporary = target+'.'+randomUUID()+'.tmp'
  await writeFile(temporary, JSON.stringify({jwks:{keys},expiresAt}), {flag:'wx',mode:0o600})
  try {
    if (expiresAt <= Date.now()) throw new Error('Google public keys expired before export')
    await rename(temporary, target)
  } catch (error) {
    await unlink(temporary).catch(()=>{})
    throw error
  }
  return expiresAt
}

if (import.meta.main) {
  const deadline = await refreshPublicKeys()
  console.log('Local Google public signing key cache updated. Expires', new Date(deadline).toISOString())
}
