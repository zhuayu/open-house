import { Context } from '@deepseek-ai/cordis'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { resolve, join, dirname, delimiter } from 'node:path'
import { initializeProfile } from './profile/setup.mjs'

const root = resolve(import.meta.dirname, '..')
const source = join(root, 'design')
const testID = process.env.OPEN_HOUSE_TEST_ID
if (testID !== undefined && !/^[a-f0-9]{12}$/.test(testID)) throw new Error('Invalid test instance.')
const runtime = join(root, '.local', testID ? 'qa-'+testID : 'runtime')
const data = join(runtime, 'data')
const home = join(runtime, 'home')
const dsh = join(data, 'dsh')
const preferredNode = join(root, '.local/node-v24.22.3-darwin-arm64/bin/node')
const node = existsSync(preferredNode) ? preferredNode : process.execPath
const namespace = testID ? 'house-qa-'+testID : 'open-house'
const bundledCodexDir = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS'
const useLocalCli = !testID && process.env.OPEN_HOUSE_ISOLATE_CLI !== '1'

// Pin this application's credentials, browser sessions, CLI settings, and user projects
// to the project. Do not import another installation's .env or default agent homes.
const Workspace = {
  name: 'house-workspace',
  async apply(ctx) {
    for (const dir of [data, home, join(runtime, 'installation')]) {
      await mkdir(dir, {recursive:true,mode:0o700})
    }
    const defaults = {
      onboardingCompleted: true,
      telemetry: {metrics:false,content:false,artifactManifest:false},
      agentId:'deepseek-harness',
      agentModels:{'deepseek-harness':{model:'local/template'}},
    }
    try {
      await writeFile(join(data,'app-config.json'), JSON.stringify(defaults,null,2)+'\n', {mode:0o600,flag:'wx'})
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const env = Object.fromEntries(['TMPDIR','LANG','LC_ALL','USER','LOGNAME','SHELL','TERM','TZ']
      .filter(key=>process.env[key]).map(key=>[key,process.env[key]]))
    ctx.provide('houseWorkspace', {
      ...env, HOME:home, XDG_CONFIG_HOME:join(home,'.config'), XDG_CACHE_HOME:join(home,'.cache'),
      PATH:[dirname(node),join(root,'src/profile'),process.env.PATH,
        ...(process.platform==='darwin' && existsSync(join(bundledCodexDir,'codex')) ? [bundledCodexDir] : [])].join(delimiter),
      // Pass only a directory hint. The selected CLI owns its existing sign-in.
      ...(useLocalCli ? {OPEN_HOUSE_CLI_HOME:homedir()} : {}),
      COREPACK_HOME:process.env.COREPACK_HOME || join(homedir(),'.cache/node/corepack'),
      COREPACK_ENABLE_NETWORK:'0', NEXT_TELEMETRY_DISABLED:'1',
      OD_DATA_DIR:data, OD_INSTALLATION_DIR:join(runtime,'installation'),
      OD_AGENT_HOME:home, CODEX_HOME:join(home,'.codex'), AMR_HOME:join(home,'.amr'),
      OPEN_HOUSE_USER_DATA:join(runtime,'electron'),
      OD_HOST:'127.0.0.1', OD_BIND_HOST:'127.0.0.1', OD_UPDATE_ENABLED:'0',
      ...(testID ? { NODE_OPTIONS:'--import='+pathToFileURL(join(root,'tests','loopback-only.mjs')).href } : {}),
      OD_UPDATE_AUTO_DOWNLOAD:'0', OD_UPDATE_AUTO_CHECK:'0', OPEN_DESIGN_VELA_TELEMETRY:'0',
    })
  }
}

const HarnessProfile = {
  name: 'house-harness', inject: ['houseWorkspace'],
  async apply(ctx) {
    await initializeProfile(dsh)
    ctx.provide('houseAgentEnv', {
      ...ctx.houseWorkspace, DSH_HOME:dsh, DSH_BIN:join(root,'src/profile/dsh'),
      ...(start && !testID && process.env.OPEN_HOUSE_DEEPSEEK_API_KEY
        ? { OPEN_HOUSE_DEEPSEEK_API_KEY:process.env.OPEN_HOUSE_DEEPSEEK_API_KEY }
        : {}),
      ...(start && !testID && process.env.OPEN_HOUSE_LOCAL_BASE_URL && process.env.OPEN_HOUSE_LOCAL_MODEL
        ? { OPEN_HOUSE_LOCAL_BASE_URL:process.env.OPEN_HOUSE_LOCAL_BASE_URL,
            OPEN_HOUSE_LOCAL_MODEL:process.env.OPEN_HOUSE_LOCAL_MODEL }
        : {}),
      OPEN_HOUSE_DSH:'1', DSH_TELEMETRY_DISABLED:'1',
      ...(start && process.env.OPEN_HOUSE_LOCAL_MCP_IDS
        ? { OPEN_HOUSE_LOCAL_MCP_IDS:process.env.OPEN_HOUSE_LOCAL_MCP_IDS } : {}),
    })
  }
}

// OpenDesign owns the desktop authentication handshake, sidecar supervision and shutdown.
const Sidecars = {
  name: 'house-sidecars', inject: ['houseAgentEnv'],
  apply(ctx) {
    ctx.provide('houseRun', async (args) => {
      const child = spawn(node, ['tools/dev/bin/tools-dev.mjs', ...args,'--namespace',namespace,'--no-env-file'],
        {cwd:source, env:ctx.houseAgentEnv, stdio:'inherit'})
      return await new Promise((accept,reject)=>{
        child.once('error',reject)
        child.once('exit',(code)=>accept(code ?? 1))
      })
    })
  }
}

const [action='desktop', ...args] = process.argv.slice(2)
const start = action === 'web' || action === 'desktop'
if (!start && !['status','inspect','logs','stop','check'].includes(action)) {
  throw new Error('Use desktop, web, status, stop, inspect, logs or check.')
}
const ctx = new Context()
try {
  for (const plugin of [Workspace, HarnessProfile, Sidecars]) await ctx.plugin(plugin)
  const flags = ['--prod','--daemon-port',testID?'17457':'17456','--web-port',testID?'17574':'17573']
  process.exitCode = await ctx.houseRun(start ? ['start',action,...flags,...args] : [action,...args])
} finally {
  await ctx.fiber.dispose()
}
