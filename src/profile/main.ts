/** OpenDesign profile entry point for an embedded DeepSeek Harness. */
import { serveProfile, writeFrame } from '../runtime/stdio.ts'
import { identityFrame, modelsFrame } from '../../design/packages/dsh-runtime/src/protocol.ts'
import { version } from '../../harness/package.json'
import { catalog, execute } from './runtime.ts'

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
      await serveProfile(execute)
      break
    default:
      throw new Error('Unknown OpenDesign profile mode.')
  }
}
