import { build } from 'esbuild'
import { copyFile, cp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = import.meta.dirname
const out = resolve(dir, '../../.local/auth-service')
await mkdir(out, { recursive: true })
await build({
  entryPoints: [resolve(dir, 'server.mjs')],
  outfile: resolve(out, 'server.mjs'),
  target: 'node24', platform: 'node', bundle: true, format: 'esm',
})
await cp(resolve(dir, 'public'), resolve(out, 'public'), { recursive: true })
await copyFile(fileURLToPath(new URL('../../LICENSE.md', import.meta.resolve('jose'))), resolve(out, 'jose.LICENSE.md'))
