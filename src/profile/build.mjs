import { build } from '../../design/apps/daemon/node_modules/esbuild/lib/main.js'
import { resolve } from 'node:path'
import { copyFile, mkdir } from 'node:fs/promises'

const root = resolve(import.meta.dirname, '../..')

/** Bundle the embedded Cordis profile from the vendored Harness TypeScript sources. */
export async function buildProfile() {
  // The provider reads ../package.json relative to the built module for
  // its User-Agent. Preserve that layout without changing Harness code.
  const directory = resolve(root, '.local/dsh-work')
  await mkdir(directory, { recursive: true })
  await copyFile(resolve(root, 'harness/packages/llm/llm/package.json'), resolve(directory, 'package.json'))
  return build({
    absWorkingDir: root,
    entryPoints: ['src/profile/main.ts'],
    outfile: '.local/dsh-work/bin/profile.mjs',
    tsconfig: 'harness/tsconfig.base.json',
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    // OpenDesign's pnpm tree already provides Harness's semver version.
    nodePaths: [resolve(root, 'design/node_modules/.pnpm/node_modules')],
    logLevel: 'warning',
  })
}

if (import.meta.main) await buildProfile()
