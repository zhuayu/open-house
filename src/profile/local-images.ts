/** Explicit, per-turn image inputs for the loopback model. Bytes stay in memory. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, extname, isAbsolute, resolve, win32 } from 'node:path'
import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { checkedPath, taskInput } from './project-paths.ts'

const maxBytes = 1024 * 1024
const maxPixels = 16 * 1024 * 1024
const invalid = () => new Error('请选择当前项目中不超过 1 MiB 的有效 PNG、JPEG 或 WebP 静态图片。')

function format(path: string, bytes: Buffer) {
  const extension = extname(path).toLowerCase()
  if (extension === '.png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (['.jpg', '.jpeg'].includes(extension) && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpeg'
  if (extension === '.webp' && bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp'
  throw invalid()
}

async function read(root: string, relative: string, signal: AbortSignal) {
  if (isAbsolute(relative) || win32.isAbsolute(relative) || relative.includes('\\') ||
    relative.split('/').some(segment => !segment || segment.startsWith('.'))) throw invalid()
  const path = await checkedPath(root, relative)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > maxBytes) throw invalid()
    const verify = async () => {
      signal.throwIfAborted()
      const current = await lstat(path)
      if (!current.isFile() || current.nlink !== 1 || current.dev !== before.dev || current.ino !== before.ino ||
        current.size !== before.size || current.ctimeMs !== before.ctimeMs ||
        (await realpath(path)).normalize('NFC') !== path.normalize('NFC')) throw invalid()
    }
    await verify()
    // Bound the read even if the file grows while open.
    const bytes = Buffer.alloc(before.size)
    let offset = 0
    while (offset < bytes.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset)
      if (!bytesRead) throw invalid()
      offset += bytesRead
    }
    await verify()
    return bytes
  } finally { await handle.close() }
}

export async function selectedImages(root: string, paths: string[], signal: AbortSignal) {
  const blocks: ImageBlock[] = []
  const urls = new Map<string, string>()
  if (paths.length > 4) throw new Error('每轮最多选择 4 张图片。')
  if (!paths.length) return { blocks, urls }
  // Keep the native decoder outside the esbuild bundle. Use the dependency
  // already installed by OpenDesign, lazily and only for a selected image.
  const directory = resolve(import.meta.dirname, basename(import.meta.dirname) === 'bin' ? '../../..' : '../..')
  const sharp: typeof import('sharp').default = createRequire(import.meta.url)(
    resolve(directory, 'design/node_modules/.pnpm/node_modules/sharp'))
  for (const path of paths) {
    signal.throwIfAborted()
    try {
      const input = path.startsWith('task-input:') ? await taskInput(path) : {root,path}
      const bytes = await read(input.root, input.path, signal)
      const expected = format(path, bytes)
      const image = sharp(bytes, { failOn: 'warning', limitInputPixels: maxPixels })
      const meta = await image.metadata()
      if (meta.format !== expected || (meta.pages ?? 1) !== 1) throw invalid()
      // Header inspection alone would admit truncated files.
      await image.stats()
      signal.throwIfAborted()
      const attachmentId = AttachmentId('sha256:' + createHash('sha256').update(bytes).digest('hex'))
      const mediaType = `image/${expected}` as const
      blocks.push({ type: 'image', attachment: {
        attachmentId, mediaType, bytes: bytes.length, width: meta.width, height: meta.height, name: basename(path),
      } })
      urls.set(attachmentId, 'data:' + mediaType + ';base64,' + bytes.toString('base64'))
    } catch {
      signal.throwIfAborted()
      throw invalid()
    }
  }
  return { blocks, urls }
}
