/** Shared confinement for project files and read-only OpenDesign collections. */
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const maxTextBytes = 2 * 1024 * 1024
export const textOutput = {
  schema: { type: 'string' },
  render: (_args: unknown, text: string) => [{ type: 'text' as const, text }],
} as const

function visible(part: string) {
  return part && !part.startsWith('.') && part.toLowerCase() !== 'node_modules' &&
    !part.includes('\\') && !/[\u0000-\u001f]/.test(part)
}

export async function checkedPath(root: string, input: string, mode: 'read' | 'directory' | 'write' = 'read') {
  const path = resolve(root, input)
  const key = relative(root, path)
  const parts = key.split(sep)
  if (!input.trim() || input.split(/[\\/]/).includes('..') || isAbsolute(key) || !parts.every(visible)) {
    throw new Error('Choose a visible file inside the selected directory.')
  }
  if (!(await lstat(root)).isDirectory()) throw new Error('Invalid root directory.')
  let current = root
  for (const [i, part] of parts.entries()) {
    current = join(current, part)
    const leaf = i === parts.length - 1
    if (mode === 'write' && !leaf) {
      try { await mkdir(current, { mode: 0o700 }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    }
    let info
    try { info = await lstat(current) }
    catch (error) {
      if (mode === 'write' && leaf && (error as NodeJS.ErrnoException).code === 'ENOENT') return path
      throw error
    }
    if (leaf && mode !== 'directory' ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()) {
      throw new Error('Expected an ordinary path with no links.')
    }
  }
  return path
}

export class NonTextFile extends Error {}

/** Resolve logical OD Next inputs against this run's immutable projection only.
 * No write, edit, glob or listing tool takes this route. */
export async function taskInput(reference: string) {
  const base = process.env.OD_TASK_INPUT_DIR
  const home = process.env.DSH_HOME
  const match = /^task-input:(attachments\/attachment-\d{3}\.[a-z0-9]+)$/.exec(reference)
  if (!base || !home || !match || !isAbsolute(base)) throw new Error('Invalid task attachment reference.')
  const projections = resolve(home, '..', 'od-next-run-inputs')
  const key = relative(projections, base)
  if (key.split(sep).length !== 2) throw new Error('Invalid task input directory.')
  const root = await checkedPath(projections, key, 'directory')
  if (root !== base || await realpath(root) !== root) throw new Error('Invalid task input location.')
  return {root,path:match[1]!}
}

/** Invalid bytes must never be silently decoded and saved by an edit. Preserve the UTF-8 BOM. */
export async function readText(root: string, input: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const path = await checkedPath(root, input)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(path) !== await realpath(root) + sep + relative(root, path)) {
      throw new Error('File changed or linked outside its directory.')
    }
    if (stat.size > maxTextBytes) throw new NonTextFile('File exceeds the 2 MiB read limit.')
    const bytes = await handle.readFile({ signal })
    if (bytes.length > maxTextBytes || bytes.includes(0)) throw new NonTextFile('Expected a UTF-8 text file.')
    try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }
    catch { throw new NonTextFile('Expected a UTF-8 text file.') }
  } finally { await handle.close() }
}

export async function listTree(root: string, signal: AbortSignal, limit = 600) {
  const paths: string[] = []
  async function visit(directory: string) {
    signal.throwIfAborted()
    if (!(await lstat(directory)).isDirectory()) throw new Error('Expected a directory without links.')
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (paths.length >= limit) break
      if (!visible(entry.name) || (!entry.isFile() && !entry.isDirectory())) continue
      const path = join(directory, entry.name)
      if (entry.isFile() && (await lstat(path)).nlink !== 1) continue
      paths.push(relative(root, path) + (entry.isDirectory() ? '/' : ''))
      if (entry.isDirectory()) await visit(path)
    }
  }
  await visit(root)
  return paths
}
