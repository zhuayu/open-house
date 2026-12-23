import { build } from '../design/apps/daemon/node_modules/esbuild/lib/main.js'
import { resolve } from 'node:path'
import { buildProfile } from '../src/profile/build.mjs'

await build({
  entryPoints: {feasibility:'tests/feasibility.ts',host:'src/host.mjs',local:'src/local/index.ts'},
  tsconfig: 'harness/tsconfig.base.json',
  alias: {'@open-design/contracts': resolve('design/packages/contracts/src/index.ts')},
  platform: 'node', format: 'esm', target: 'node24',
  bundle: true, outdir: '.local', outExtension: {'.js': '.mjs'},
  logLevel: 'info',
})
await buildProfile()
