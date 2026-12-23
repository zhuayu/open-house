// Build a clean copy of the upstream Web app. All writes go to the ignored target directory.
import { cp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
const root = resolve(import.meta.dirname, '..')
const dest = resolve(root, 'design/.tmp/reference-web')
if (existsSync(dest)) throw Error('Reference build directory already exists. Move the previous one aside to rebuild.')
await mkdir(resolve(root,'design/.tmp'),{recursive:true})
await cp(resolve(root,'../open-design/apps/web'),dest,{recursive:true,verbatimSymlinks:true,
  filter:src=>!['node_modules','.next','dist'].includes(src.split('/').at(-1))})
await cp(resolve(root,'design/apps/web/node_modules'),resolve(dest,'node_modules'),{recursive:true,verbatimSymlinks:true})
execFileSync(process.execPath,['node_modules/next/dist/bin/next','build'],{cwd:dest,stdio:'inherit',
  env:{PATH:process.env.PATH,HOME:process.env.HOME,NEXT_TELEMETRY_DISABLED:'1',COREPACK_ENABLE_NETWORK:'0',OD_WEB_OUTPUT_MODE:'server'}})
