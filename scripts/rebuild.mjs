import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve, delimiter } from 'node:path'
import { existsSync } from 'node:fs'
import { buildWebKernel } from '../src/web/build.mjs'
import { prepareShowcase } from './showcase.mjs'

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
// A legacy design/node_modules/.pnpm can survive a workspace upgrade.
// Distinct copies of Lexical break node identity even at the same version.
const webRequire = createRequire(resolve(cwd,'apps/web/package.json'))
const composerRequire = createRequire(webRequire.resolve('@lexical/react/LexicalComposer'))
if (webRequire.resolve('lexical') !== composerRequire.resolve('lexical')) {
  throw new Error('Duplicate Lexical modules. See the upgrade instructions in README.md before rebuilding.')
}
await prepareShowcase()
await buildWebKernel()
run('run', 'bootstrap')
run('--filter','@open-design/desktop','build')
run('--filter','@open-design/web','build:sidecar')
run('--filter','@open-design/web','build')
await import('./build.mjs')
