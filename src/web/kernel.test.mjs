// Exercise the same browser artifact consumed by Next and Electron. Import it
// from memory so tests never overwrite an active workbench's build products.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import ts from 'typescript'
import {
  installChatScrollExperiments, MSG_ENTER_ANIMATION_DISABLED_KEY, MSG_ENTER_DISABLED_ATTRIBUTE,
} from '../../design/apps/web/src/runtime/chat-scroll-experiments.ts'
import { buildWebKernel } from './build.mjs'

const { outputFiles, metafile } = await buildWebKernel({ write: false })
const bytes = Buffer.from(outputFiles[0].text + '\n//# sourceURL=open-house-harness-web.mjs\n')
const { bootWorkbench } = await import('data:text/javascript;base64,' + bytes.toString('base64'))

function workbench() {
  const events = []
  const container = {}
  const controller = new AbortController()
  function install(name) {
    events.push('start ' + name)
    return () => events.push('stop ' + name)
  }
  const hooks = {
    onActive: name => events.push(name),
    installChatScrollTakeover: () => install('scroll'),
    installChatScrollExperiments: () => install('experiments'),
    mount(target) {
      assert.equal(target, container)
      return install('workbench')
    },
  }
  return {
    hooks, events, controller,
    start: () => bootWorkbench(container, hooks, controller.signal),
  }
}

test('browser kernel links the Harness module system and renderer handoff without React or external imports', () => {
  const inputs = Object.keys(metafile.inputs)
  for (const source of ['web/src/boot-client.ts', 'web/src/mount.ts', 'modules/src/client/system.ts']) {
    assert.ok(inputs.includes('harness/packages/client/' + source), source)
  }
  assert.ok(!inputs.some(file => /\/(react|react-dom)\//.test(file)))
  for (const output of Object.values(metafile.outputs)) assert.deepEqual(output.imports, [])
})

test('the renderer contains neither the Node resolver nor arbitrary dynamic imports', () => {
  assert.ok(!('harness/vendor/loader/src/resolve.ts' in metafile.inputs))
  // Esbuild omits non-literal import expressions from the metafile, but Next
  // still tries to resolve them. Check the actual ESM consumed by Next.
  const tree = ts.createSourceFile('harness-web.mjs', outputFiles[0].text, ts.ScriptTarget.Latest)
  function check(node) {
    assert.notEqual(node.kind, ts.SyntaxKind.ImportKeyword, 'unexpected import() in browser kernel')
    ts.forEachChild(node, check)
  }
  check(tree)
})

test('client services activate before renderer mount and dispose in reverse order only once', async () => {
  const { events, start } = workbench()
  const dispose = await start()
  assert.deepEqual(events, [
    '@deepseek-ai/dsh-client-modules', 'start scroll', 'start experiments',
    '@open-house/chat-scroll', '@open-house/workspace', 'start workbench',
  ])
  await Promise.all([dispose(), dispose()])
  assert.deepEqual(events.slice(6), ['stop workbench', 'stop experiments', 'stop scroll'])
})

test('a cancelled React mount never acquires a listener or replaces the next client', async () => {
  const first = workbench()
  const pending = first.start()
  first.controller.abort()
  const second = workbench()
  const [_, dispose] = await Promise.all([assert.rejects(pending, { name: 'AbortError' }), second.start()])
  assert.deepEqual(first.events, [])
  assert.equal(second.events.at(-1), 'start workbench')
  await dispose()
})

test('a renderer failure propagates and releases both previously activated scroll hooks', async () => {
  const { hooks, events, start } = workbench()
  hooks.mount = () => { throw new Error('workspace cannot mount') }
  await assert.rejects(start(), /workspace cannot mount/)
  assert.deepEqual(events.slice(-2), ['stop experiments', 'stop scroll'])
})

test('the product chat animation setting reaches the DOM before first render and clears on teardown', async (t) => {
  const { JSDOM } = createRequire(new URL('../../design/apps/web/package.json', import.meta.url))('jsdom')
  const { window } = new JSDOM('', { url: 'https://workbench.invalid' })
  t.after(() => window.close())
  for (const name of ['document', 'localStorage']) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value: window[name] })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
  }
  const { hooks, controller } = workbench()
  hooks.installChatScrollExperiments = installChatScrollExperiments
  const { body, documentElement } = window.document
  for (const flag of ['1', '0']) {
    window.localStorage.setItem(MSG_ENTER_ANIMATION_DISABLED_KEY, flag)
    hooks.mount = (target) => {
      assert.equal(target, body)
      assert.equal(documentElement.hasAttribute(MSG_ENTER_DISABLED_ATTRIBUTE), flag === '1')
      return () => {}
    }
    const dispose = await bootWorkbench(body, hooks, controller.signal)
    await dispose()
    assert.ok(!documentElement.hasAttribute(MSG_ENTER_DISABLED_ATTRIBUTE))
  }
})
