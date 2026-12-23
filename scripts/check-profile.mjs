// Narrow check for the integration code. Harness packages have their own project
// configurations (including different compiler flags for Cordis and Schemastery).
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { readdirSync } from 'node:fs'
const ts = createRequire(import.meta.url)('../design/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript')
const root = resolve('harness')
const raw = ts.readConfigFile(resolve(root,'tsconfig.base.json'),ts.sys.readFile)
if (raw.error) throw new Error(raw.error.messageText)
const {options,errors} = ts.convertCompilerOptionsFromJson(raw.config.compilerOptions,root)
const paths = Object.fromEntries(Object.entries(options.paths).map(([k,v])=>[k,v.map(s=>resolve(root,s))]))
paths['@open-design/contracts'] = [resolve('design/packages/contracts/src/index.ts')]
paths['*'] = [resolve('node_modules/*'),resolve('design/node_modules/.pnpm/node_modules/*')]
const typeRoots = [resolve('design/node_modules/.pnpm/@types+node@24.12.2/node_modules/@types')]
const inputs = readdirSync('src',{recursive:true}).filter(f=>f.endsWith('.ts')).map(f=>resolve('src',f))
if(!inputs.length) throw new Error('No integration sources found')
const program = ts.createProgram(inputs,{...options,composite:false,incremental:false,noEmit:true,paths,typeRoots})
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
