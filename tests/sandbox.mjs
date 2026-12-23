import {randomBytes} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join,resolve} from 'node:path'
import {rm} from 'node:fs/promises'
import assert from 'node:assert/strict'
const exec=promisify(execFile)
const root=resolve(import.meta.dirname,'..')
export const base='http://127.0.0.1:17574'
export async function sandbox({mcpIds=''}={}) {
  const id=randomBytes(6).toString('hex')
  const dir=join(root,'.local','qa-'+id)
  const run=(...args)=>exec(process.execPath,['.local/host.mjs',...args],{cwd:root,timeout:120000,env:{
    PATH:process.env.PATH,HOME:process.env.HOME,TMPDIR:process.env.TMPDIR,LANG:'en_US.UTF-8',OPEN_HOUSE_TEST_ID:id,
    OPEN_HOUSE_LOCAL_MCP_IDS:mcpIds,
  }})
  const close=async()=>{
    await run('stop')
    await rm(dir,{recursive:true,force:true})
    await rm(join(root,'design/.tmp/tools-dev','house-qa-'+id),{recursive:true,force:true})
  }
  try {
    await run('web')
    const status=await (await fetch(base+'/api/daemon/status',{redirect:'error'})).json()
    assert.equal(status.dataDir,join(dir,'data'))
    return {dir,id,close,run}
  } catch(err) { await close(); throw err }
}
