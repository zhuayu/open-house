/** One-request profile transport shared by real models and the offline template. */
import { createInterface } from 'node:readline'
import { identityFrame, parseHostCommand, type ExecuteCommand } from '../../design/packages/dsh-runtime/src/protocol.ts'
import { version } from '../../harness/package.json'

export function writeFrame(frame: object) {
  process.stdout.write(JSON.stringify(frame) + '\n')
}

export async function serveProfile(
  execute: (command: ExecuteCommand, signal: AbortSignal) => Promise<void>,
  readySent = false,
) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
  const controller = new AbortController()
  let task: Promise<void> | undefined
  let requestId: string | undefined
  const cancelled = new Set<string>()
  const stop = () => controller.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    if (!readySent) writeFrame(identityFrame('ready', version))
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
