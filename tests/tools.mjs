/** Run from the repository root with node --test tests/tools.mjs. No provider or credentials are required. */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from '../design/apps/daemon/node_modules/esbuild/lib/main.js'

const root = resolve(import.meta.dirname, '..')
const scratch = join(root, '.local', 'tool-check-' + randomUUID())
const bundle = join(scratch, 'bin', 'fixture.mjs')
after(() => rm(scratch, { recursive: true, force: true }))

// Match the actual profile bundle's layout, without writing to the live profile.
await build({
  absWorkingDir: root, tsconfig: 'harness/tsconfig.base.json',
  stdin: {
    resolveDir: root, loader: 'ts',
    contents: `
      import { Context } from '@deepseek-ai/cordis'
      import SessionData from '@deepseek-ai/dsh-session-data-persisted'
      import SessionProjection from '@deepseek-ai/dsh-session-projection'
      import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
      import ToolRuntime from '@deepseek-ai/dsh-tools'
      import * as NativeRegistry from '@deepseek-ai/dsh-tool-registry-native'
      import { registerFiles } from './src/profile/files.ts'
      import { registerDesignResources } from './src/profile/resources.ts'

      export async function create(project, syntheticLibrary) {
        const ctx = new Context()
        for (const plugin of [SessionData, SessionProjection, SystemPrompt, ToolRuntime, NativeRegistry]) await ctx.plugin(plugin)
        if (syntheticLibrary) registerDesignResources(ctx, syntheticLibrary)
        else registerFiles(ctx, project)
        return ctx
      }`,
  },
  platform: 'node', format: 'esm', target: 'node24', bundle: true, outfile: bundle,
})
await copyFile(join(root, 'harness/packages/llm/llm/package.json'), join(scratch, 'package.json'))
const { create } = await import(pathToFileURL(bundle).href)

async function harness(t, syntheticLibrary) {
  const project = await mkdtemp(join(scratch, 'project-'))
  const ctx = await create(project, syntheticLibrary)
  t.after(() => ctx.fiber.dispose())
  async function run(name, args = {}, denied = false) {
    const { results } = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: randomUUID(), name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
    })
    const { result } = results[0]
    assert.equal(result.isError, denied, name + ' ' + JSON.stringify(result.content).slice(0, 200))
    return denied ? result.content[0].text : result.value
  }
  return { project, ctx, run }
}

test('real Harness prompt schemas expose all tools and run literal, unique UTF-8 edits', async t => {
  const { project, ctx, run } = await harness(t)
  const names = (await ctx.systemPrompt.assemble()).tools.map(tool => tool.name)
  assert.deepEqual(names.sort(), ['edit', 'list_files', 'read', 'read_design_resource', 'search_design_resources', 'search_files', 'write'])
  const file_path = 'site/首页.html'
  const content = '\uFEFF<header>书屋</header>\r\n正文 · 正文\r\n'
  await run('write', { file_path, content })
  assert.equal(await run('read', { file_path }), content)
  const edit = (old_string, new_string, denied = false) => run('edit', { file_path, old_string, new_string }, denied)
  await edit('正文', '错', true)
  await edit('缺少文本', '错', true)
  await edit('', '错', true)
  assert.equal(await readFile(join(project, file_path), 'utf8'), content)
  await edit('书屋', '书屋 $& $1')
  await run('edit', { file_path, old_string: '正文', new_string: '段落', replace_all: true })
  await edit(' · 段落', '')
  assert.equal(await run('read', { file_path }), '\uFEFF<header>书屋 $& $1</header>\r\n段落\r\n')
  assert.deepEqual(await readdir(join(project, 'site')), ['首页.html'])
})

test('concurrent exact edits preserve unrelated changes and cannot multiply a stale match', async t => {
  const { run } = await harness(t)
  const file_path = 'site.txt'
  await run('write', { file_path, content: 'morning evening' })
  await Promise.all(['morning', 'evening'].map(old_string =>
    run('edit', { file_path, old_string, new_string: old_string.toUpperCase() })))
  assert.equal(await run('read', { file_path }), 'MORNING EVENING')
  await run('edit', { file_path, old_string: 'morning', new_string: 'already replaced' }, true)
})

test('literal project search returns bounded line previews and skips non-text and hidden files', async t => {
  const { project, run } = await harness(t)
  const file_path = 'site/index.js'
  await run('write', { file_path, content: 'Tea\n新店: TEA.*\r\nTea.*\n' })
  await writeFile(join(project, '.env'), 'Tea.* SECRET')
  await writeFile(join(project, 'image.bin'), 'Tea.*\0SECRET')
  await writeFile(join(project, 'large.txt'), 'Tea.*'.repeat(430000))
  await writeFile(join(project, 'invalid.txt'), Buffer.from([0xc0, 0xff, 0x45]))
  await run('read', { file_path: 'large.txt' }, true)
  await run('edit', { file_path: 'invalid.txt', old_string: 'E', new_string: 'xx' }, true)
  assert.equal(await run('search_files', { query: 'tea.*' }), 'site/index.js:2: 新店: TEA.*\nsite/index.js:3: Tea.*')
  assert.equal(await run('search_files', { query: 'Tea.*', file_path, case_sensitive: true }), 'site/index.js:3: Tea.*')
  await run('search_files', { query: '' }, true)
  await run('write', { file_path: 'many.txt', content: 'line\n'.repeat(120) })
  const lines = (await run('search_files', { query: 'line' })).split('\n')
  assert.equal(lines.length, 81)
  assert.match(lines.at(-1), /limit/)
})

test('read, search, write and edit refuse escaping paths, linked leaves and linked parent directories', async t => {
  const { run, project } = await harness(t)
  const outside = await mkdtemp(join(scratch, 'external-'))
  const target = join(outside, 'private.txt')
  await writeFile(target, 'outside')
  await symlink(target, join(project, 'linked.txt'))
  await link(target, join(project, 'hard.txt'))
  await symlink(outside, join(project, 'redirect'))
  await mkdir(join(project, 'node_modules'))
  for (const file_path of [target, '../private.txt', 'linked.txt', 'hard.txt', 'redirect/private.txt',
    '.hidden', 'node_modules/file.txt', 'path\\private.txt']) {
    await run('read', { file_path }, true)
    await run('search_files', { file_path, query: 'outside' }, true)
    await run('edit', { file_path, old_string: 'outside', new_string: 'unsafe' }, true)
    await run('write', { file_path, content: 'unsafe' }, true)
  }
  assert.equal(await run('list_files'), '')
  assert.equal(await run('search_files', { query: 'outside' }), 'No matches.')
  assert.equal(await readFile(target, 'utf8'), 'outside')
})

test('catalog browses bundled metadata, multilingual references and example sources without changing the project', async t => {
  const { run, project } = await harness(t)
  const search = async args => JSON.parse(await run('search_design_resources', args))
  const read = async args => JSON.parse(await run('read_design_resource', args))
  const first = await search({})
  assert.ok(first.total >= 400)
  assert.equal(first.next_offset, 30)
  const next = await search({ offset: first.next_offset })
  assert.notEqual(next.items[0].id, first.items[0].id)
  for (const [kind, id, query, example, words] of [
    ['design-systems', 'apple', 'Apple', 'tokens.css', /--/],
    ['design-templates', 'dashboard', '后台', 'example.html', /<html/],
    ['skills', 'animate', '界面动效', 'SKILL.md', /animate/],
  ]) {
    assert.ok((await search({ kind, query })).items.some(item => item.id === id), kind)
    const metadata = await read({ kind, id })
    assert.ok(metadata.files.includes(example))
    assert.match((await read({ kind, id, file_path: example })).content, words)
  }
  await run('read_design_resource', { kind: '../apps', id: 'web' }, true)
  await run('read_design_resource', { kind: 'skills', id: '..' }, true)
  await run('read_design_resource', { kind: 'design-systems', id: 'apple', file_path: '../arc/DESIGN.md' }, true)
  assert.deepEqual(await readdir(project), [])
})

test('library paging keeps Unicode intact and rejects escaped or symlinked resources', async t => {
  const library = await mkdtemp(join(scratch, 'library-'))
  const directory = join(library, 'skills/reader')
  await mkdir(directory, { recursive: true })
  const text = 'X'.repeat(23999) + '🌟 END'
  await writeFile(join(directory, 'SKILL.md'), text)
  await symlink(join(directory, 'SKILL.md'), join(directory, 'extra.md'))
  await symlink(directory, join(library, 'skills/alias'))
  const { run } = await harness(t, library)
  const args = { kind: 'skills', id: 'reader' }
  const first = JSON.parse(await run('read_design_resource', args))
  const second = JSON.parse(await run('read_design_resource', { ...args, offset: first.next_offset }))
  assert.equal(first.content + second.content, text)
  assert.equal(second.next_offset, null)
  assert.deepEqual(first.files, ['SKILL.md'])
  await run('read_design_resource', { ...args, id: 'alias' }, true)
  await run('read_design_resource', { ...args, file_path: 'extra.md' }, true)
  await run('read_design_resource', { ...args, offset: -1 }, true)
  const { items } = JSON.parse(await run('search_design_resources', { kind: 'skills' }))
  assert.deepEqual(items.map(item => item.id), ['reader'])
})
