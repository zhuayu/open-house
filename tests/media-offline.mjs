// Run the product's own media fixtures in a fresh profile with no inherited
// account environment. No dependency installation, remote model or live app.
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const root=resolve(import.meta.dirname,'..')
const suites = {
  daemon: [
    'media/openai-compatible-providers', 'media/models', 'media/image-generation-retry',
    'media/tasks-persistence', 'media/task-file-witness', 'media-generate-multi-image',
    'media-adapters', 'openai-chat-token-params',
  ].map(name=>'tests/'+name+'.test.ts'),
  web: [
    'providers/openai-compatible.test.ts', 'media/model-provider.test.ts',
    'media/execution-policy.test.ts', 'components/SettingsDialog.media.test.tsx',
    'components/preview-modal-image-export.test.tsx', 'components/file-viewer-image-export.test.tsx',
    'components/chat/image-retry.test.tsx', 'components/chat/image-strip-preview-actions.test.tsx',
    'components/chat/image-row-running.test.tsx', 'components/chat/image-fail-cell-two-states.test.tsx',
  ].map(name=>'tests/'+name),
}
const temp=await mkdtemp(join(root,'.local','media-check-'))
try {
  for (const [app,files] of Object.entries(suites)) {
    const cwd=join(root,'design','apps',app)
    const test=spawnSync(join(cwd,'node_modules','.bin','vitest'),[
      'run','--maxWorkers=2','--reporter=default',...files,
    ],{
      cwd,stdio:'inherit',
      env:{
        HOME:temp, TMPDIR:temp, XDG_CONFIG_HOME:temp, OD_DATA_DIR:join(temp,'data'),
        PATH:dirname(process.execPath)+':/usr/bin:/bin:/usr/sbin:/sbin',
        NODE_OPTIONS:'--import='+pathToFileURL(join(import.meta.dirname,'loopback-only.mjs')).href,
        NEXT_TELEMETRY_DISABLED:'1', COREPACK_ENABLE_NETWORK:'0', NO_COLOR:'1', CI:'1',
      }
    })
    if(test.error) throw test.error
    if(test.status!==0) process.exitCode=test.status ?? 1
  }
} finally {
  await rm(temp,{recursive:true,force:true})
}
