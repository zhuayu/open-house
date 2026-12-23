/** Native Harness tools for the active project. No subprocess or shell access. */
import { createHash } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { checkedPath, listTree, maxTextBytes, NonTextFile, readText, taskInput, textOutput as output } from './project-paths.ts'
import { registerDesignResources } from './resources.ts'

/** Share locks across agent processes, away from user files such as index.html.lock. */
async function save(root: string, file: string, signal: AbortSignal, body: string | ((before: string) => string)) {
  signal.throwIfAborted()
  if (file.startsWith('task-input:')) throw new Error('Task attachments are read-only.')
  const path = await checkedPath(root, file, typeof body === 'string' ? 'write' : 'read')
  const locks = join(process.env.DSH_HOME || import.meta.dirname, 'open-house-tool-locks')
  await mkdir(locks, { recursive: true, mode: 0o700 })
  const key = createHash('sha256').update(path.normalize('NFC').toLowerCase()).digest('hex')
  await withFileLock(join(locks, key), async () => {
    const before = typeof body === 'string' ? undefined : await readText(root, path, signal)
    const next = typeof body === 'string' ? body : body(before!)
    if (before !== undefined && await readText(root, path, signal) !== before) {
      throw new Error('The file changed during the edit. Read the new version and retry.')
    }
    await checkedPath(root, path, typeof body === 'string' ? 'write' : 'read')
    signal.throwIfAborted()
    await writeFileAtomic(path, next, { mode: 0o600, dirMode: 0o700 })
  }, { signal })
  return 'Saved ' + relative(root, path)
}

function replaceText(source: string, from: string, to: string, all = false) {
  if (!from || from === to || to.includes('\0')) throw new Error('Provide distinct text and a nonempty old_string.')
  const first = source.indexOf(from)
  if (first === -1) throw new Error('No exact match. Read the file again and include exact whitespace.')
  if (!all && source.indexOf(from, first + 1) !== -1) {
    throw new Error('Multiple matches. Include more context or explicitly set replace_all.')
  }
  let count = 1
  if (all) {
    for (let i = first + from.length; (i = source.indexOf(from, i)) >= 0; i += from.length) count++
  }
  if (Buffer.byteLength(source) + count * (Buffer.byteLength(to) - Buffer.byteLength(from)) > maxTextBytes) {
    throw new Error('Result exceeds the 2 MiB edit limit.')
  }
  // A function replacement keeps HTML, JS and template literals such as $& intact.
  return source.replaceAll(from, () => to)
}

async function search(root: string, query: string, signal: AbortSignal, file?: string, exact = false) {
  if (!query || query.length > 512 || /[\r\n]/.test(query)) throw new Error('Use a single line of 1–512 characters.')
  const entries = file ? [file] : await listTree(root, signal, 601)
  const needle = exact ? query : query.toLowerCase()
  const matches: string[] = []
  let budget = 32 * 1024 * 1024
  let truncated = entries.length > 600
  for (const entry of entries.slice(0, 600)) {
    if (entry.endsWith('/')) continue
    let source
    try { source = await readText(root, entry, signal) }
    catch (error) {
      if (!file && error instanceof NonTextFile) continue
      throw error
    }
    budget -= Buffer.byteLength(source)
    if (budget < 0) { truncated = true; break }
    let line = 0
    for (const row of source.split(/\r\n?|\n/)) {
      line++
      const at = (exact ? row : row.toLowerCase()).indexOf(needle)
      if (at < 0) continue
      const start = Math.max(0, at - 90)
      const end = at + needle.length + 130
      const snippet = (start ? '…' : '') + row.slice(start, end) + (end < row.length ? '…' : '')
      matches.push(`${entry}:${line}: ${snippet}`)
      if (matches.length === 80) { truncated = true; break }
    }
    if (matches.length === 80) break
  }
  if (truncated) matches.push('Search limit reached. Narrow the query or specify file_path.')
  return matches.join('\n') || 'No matches.'
}

/** Register tools scoped to the active project and the bundled read-only library. */
export function registerFiles(ctx: Context, root: string) {
  const file_path = { type: 'string', required: true, description: 'File path relative to the current project.' } as const
  ctx.tools.register(defineTool({
    name: 'list_files',
    description: 'List up to 600 visible files and directories in this project.',
    parameters: {},
    output,
    async execute(_, { signal }) {
      return (await listTree(root, signal)).join('\n')
    },
  }))
  ctx.tools.register(defineTool({
    name: 'read',
    description: 'Read a UTF-8 project file or a task-input: attachment by exact reference (up to 2 MiB). Use read_design_resource for bundled OpenDesign files.',
    parameters: { file_path },
    output,
    async execute(args, { signal }) {
      if (args.file_path.startsWith('task-input:')) {
        const input = await taskInput(args.file_path)
        return readText(input.root, input.path, signal)
      }
      return readText(root, args.file_path, signal)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'write',
    description: 'Create or replace a complete UTF-8 file inside this project. Read existing files before editing.',
    parameters: { file_path, content: { type: 'string', required: true, description: 'Full file contents.' } },
    output,
    async execute(args, { signal }) {
      return save(root, args.file_path, signal, args.content)
    },
  }))
  ctx.tools.register(defineTool({
    name: 'edit',
    description: 'Replace one exact, unique passage in a UTF-8 project file up to 2 MiB. Read first to preserve other changes.',
    parameters: {
      file_path,
      old_string: { type: 'string', required: true, description: 'Exact old text, including whitespace.' },
      new_string: { type: 'string', required: true, description: 'Literal replacement, empty to delete.' },
      replace_all: { type: 'boolean', description: 'Replace every non-overlapping match. Defaults to false.' },
    },
    output,
    async execute(args, { signal }) {
      return save(root, args.file_path, signal, before => replaceText(before, args.old_string, args.new_string, args.replace_all))
    },
  }))
  ctx.tools.register(defineTool({
    name: 'search_files',
    description: 'Find literal text with line numbers in UTF-8 project files up to 2 MiB each. Searches up to 600 entries, 32 MiB and 80 matching lines.',
    parameters: {
      query: { type: 'string', required: true, description: 'Literal substring on one line, up to 512 characters.' },
      file_path: { type: 'string', description: 'Optional project file to search instead of the whole project.' },
      case_sensitive: { type: 'boolean', description: 'Match exact case. Defaults to false.' },
    },
    output,
    async execute(args, { signal }) {
      return search(root, args.query, signal, args.file_path, args.case_sensitive)
    },
  }))
  registerDesignResources(ctx)
}
