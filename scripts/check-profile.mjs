// Check integration sources against the same module aliases as the bundles.
// Optionally verify the vendored type and runtime dependency graph.
import { createRequire } from 'node:module'
import { relative, resolve, sep } from 'node:path'
import { readFileSync, readdirSync } from 'node:fs'
const ts = createRequire(import.meta.url)('typescript')
const root = resolve('harness')
const raw = ts.readConfigFile(resolve(root,'tsconfig.base.json'),ts.sys.readFile)
if (raw.error) throw new Error(raw.error.messageText)
const {options,errors} = ts.convertCompilerOptionsFromJson(raw.config.compilerOptions,root)
const paths = Object.fromEntries(Object.entries(options.paths).map(([k,v])=>[k,v.map(s=>resolve(root,s))]))
paths['@open-design/contracts'] = [resolve('design/packages/contracts/src/index.ts')]
paths['*'] = [resolve('node_modules/*')]
const typeRoots = [resolve('node_modules/@types')]
const inputs = readdirSync('src',{recursive:true}).filter(f=>f.endsWith('.ts')).map(f=>resolve('src',f))
if(!inputs.length) throw new Error('No integration sources found')
const audit = process.argv.includes('--audit')
const entryPoints = audit ? [
  ...inputs, 'src/host.mjs', 'tests/feasibility.ts',
  // The desktop sources are compiled separately. The browser stub is an
  // esbuild alias, so TypeScript cannot discover it via normal resolution.
  ...JSON.parse(readFileSync('design/apps/desktop/tsconfig.harness.json', 'utf8'))
    .include.map(path => resolve('design/apps/desktop', path)),
  resolve(root, 'apps/web/src/node-module-stub.ts'),
] : inputs
const program = ts.createProgram(entryPoints, {
  ...options, composite:false, incremental:false, noEmit:true, paths, typeRoots,
  allowJs: audit, resolveJsonModule: true,
})
const diagnostics=[...errors,...program.getOptionsDiagnostics(),...program.getGlobalDiagnostics()]
for (const file of inputs) {
  const source = program.getSourceFile(file)
  if (!source) throw new Error('Unresolved integration source '+file)
  diagnostics.push(...program.getSyntacticDiagnostics(source),...program.getSemanticDiagnostics(source))
}
if (diagnostics.length) {
  console.error(ts.formatDiagnostics(diagnostics,{getCurrentDirectory:process.cwd,getCanonicalFileName:f=>f,getNewLine:()=>'\n'}))
  process.exitCode = 1
} else console.log('TypeScript OK · Open House adapters · '+inputs.map(f=>f.slice(process.cwd().length+sep.length)).join(', '))

if (audit) {
  const typescript = file => /\.[mc]?tsx?$/.test(file)
  const graph = new Set(program.getSourceFiles().map(file => resolve(file.fileName)))
  const reference = process.argv[process.argv.indexOf('--audit') + 1]
  let count = 0
  for (const file of readdirSync(root, { recursive: true })) {
    if (!typescript(file) || file.split(sep).some(part => ['dist', 'node_modules'].includes(part))) continue
    const source = resolve(root, file)
    if (!graph.has(source)) throw new Error('Unused Harness source: ' + relative(process.cwd(), source))
    if (reference && !readFileSync(source).equals(readFileSync(resolve(reference, file)))) {
      throw new Error('Harness source differs from reference: ' + file)
    }
    count++
  }
  if (!count) throw new Error('Harness source tree is missing')
  console.log('Harness TypeScript files in dependency graph: ' + count + (reference ? ' (all match reference)' : ''))
}
