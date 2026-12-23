/** OpenDesign profile entry point for an embedded DeepSeek Harness. */
import { createInterface } from 'node:readline'
import { identityFrame, modelsFrame, parseHostCommand } from '../../design/packages/dsh-runtime/src/protocol.ts'
import { version } from '../../harness/package.json'
import { catalog, execute, writeFrame } from './runtime.ts'

async function serve() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const controller = new AbortController()
  let task: Promise<void> | undefined
  let requestId: string | undefined
  const cancelled = new Set<string>()
  const stop = () => controller.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    writeFrame(identityFrame('ready', version))
    for await (const line of lines) {
      if (!line.trim()) continue
      let command
      try {
        command = parseHostCommand(JSON.parse(line))
      } catch {
        writeFrame({ v: 1, type: 'protocol_error', code: 'DSH_PROFILE_INVALID_COMMAND', message: 'Invalid OpenDesign request.' })
        break
      }
      if (command.type === 'cancel') {
        if (requestId === command.request_id) stop()
        else if (!task) cancelled.add(command.request_id)
        continue
      }
      if (task) {
        writeFrame({ v: 1, type: 'protocol_error', code: 'DSH_PROFILE_BUSY', message: 'Expected one execute request.' })
        continue
      }
      requestId = command.request_id
      if (cancelled.has(requestId)) stop()
      task = execute(command, controller.signal).finally(() => lines.close())
    }
    await task
  } finally {
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    lines.close()
    process.stdin.destroy()
  }
}

const args = process.argv.slice(2)
if (args.length === 1 && args[0] === '--version') {
  console.log(version)
} else if (args.length !== 3 || args[0] !== '--profile' || args[1] !== 'open-design') {
  throw new Error('Expected dsh --profile open-design --probe | --models | --stdio')
} else {
  switch (args[2]) {
    case '--probe':
      writeFrame(identityFrame('probe', version))
      break
    case '--models':
      writeFrame(modelsFrame([...catalog, { provider: 'local', provider_name: 'Open House', id: 'template', name: '本地模板 · 离线' }]))
      break
    case '--stdio':
      await serve()
      break
    default:
      throw new Error('Unknown OpenDesign profile mode.')
  }
}
