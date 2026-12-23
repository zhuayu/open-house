import { execFileSync } from 'node:child_process'
import { resolve, delimiter } from 'node:path'
import { existsSync } from 'node:fs'
import { buildWebKernel } from '../src/web/build.mjs'

const root = resolve(import.meta.dirname, '..')
const cwd = resolve(root, 'design')
const env = {
  ...process.env,
  PATH: [resolve(root,'.local/node-v24.22.3-darwin-arm64/bin'), process.env.PATH].join(delimiter),
  COREPACK_ENABLE_NETWORK: '0',
  NEXT_TELEMETRY_DISABLED: '1',
  OD_WEB_OUTPUT_MODE: 'server',
  OD_WORKSPACE_ROOT: root,
}
function run(...args) {
  execFileSync('pnpm', args, {cwd, env, stdio:'inherit'})
}

if (!existsSync(resolve(cwd, 'apps/desktop/node_modules/electron/path.txt'))) {
  throw new Error('Desktop dependencies are missing. See README.md for the project prerequisites.')
}
await buildWebKernel()
run('run', 'bootstrap')
run('--filter','@open-design/desktop','build')
run('--filter','@open-design/web','build:sidecar')
run('--filter','@open-design/web','build')
await import('./build.mjs')
