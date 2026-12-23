// Prepare public material locally only. No SSH, deployment or service changes.
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { createGoogle } from '../google.mjs'
import { refreshPublicKeys, configDir } from './refresh-public-keys.mjs'

const clientId = process.env.OPEN_HOUSE_GOOGLE_CLIENT_ID
if (!createGoogle({clientId})) throw new Error('Expected a public Google Web client ID')
const base = resolve(import.meta.dirname,'../../../.local')
const bundle = join(base, 'auth-service')
const files = ['server.mjs','public/app.js','public/index.html','public/style.css','jose.LICENSE.md']
for (const name of files) {
  const data = await readFile(join(bundle,name))
  console.log(createHash('sha256').update(data).digest('hex'),name)
}
const expiresAt = await refreshPublicKeys()
const target = join(configDir,'google-public-keys.json')
const verifier = createGoogle({clientId,publicCache:target,load:async()=>{throw new Error('Cache only')}})
if (!await verifier.available()) throw new Error('Cannot use the prepared public key cache')
console.log('Local signing key cache verified. Expires',new Date(expiresAt).toISOString())
