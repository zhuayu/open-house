import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '../..')

// Cordis supports a Node loader when loader.internal is absent. bootClient
// always supplies the browser module system. Omit the fallback at build time
// so Next cannot follow its arbitrary import() paths or bundle Node services.
const clientLoader = {
  name: 'cordis-browser-loader',
  setup(builder) {
    builder.onLoad({ filter: /vendor[/\\]loader[/\\]src[/\\]config[/\\]tree\.ts$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8')
      const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest)
      function findBranch(node) {
        if (ts.isIfStatement(node) && node.expression.getText(tree) === 'this.ctx.loader.internal') return node
        return ts.forEachChild(node, findBranch)
      }
      const branch = findBranch(tree)
      if (!branch?.elseStatement) throw new Error('Cordis import branches changed. Review the browser loader.')
      const contents = source.slice(0, branch.thenStatement.end)
        + ' else { throw new Error("Missing Harness browser module system") }'
        + source.slice(branch.end)
      return { contents, loader: 'ts' }
    })
  },
}

export function buildWebKernel({ write = true } = {}) {
  const stub = resolve(import.meta.dirname, 'browser-only.ts')
  return build({
    absWorkingDir: root,
    entryPoints: ['src/web/kernel.ts'],
    outfile: 'design/apps/web/src/runtime/harness-web.mjs',
    write,
    metafile: true,
    tsconfig: 'harness/tsconfig.base.json',
    target: 'es2022',
    platform: 'browser',
    bundle: true,
    format: 'esm',
    plugins: [clientLoader],
    alias: {
      'node:module': resolve(root, 'harness/apps/web/src/node-module-stub.ts'),
      'node:url': stub,
    },
    define: {
      'process.versions.node': '"0.0.0"',
      'process.execArgv': '[]',
      'process.platform': '"browser"',
      'process.env.CORDIS_SHARED': 'undefined',
    },
  })
}

if (import.meta.main) await buildWebKernel()
