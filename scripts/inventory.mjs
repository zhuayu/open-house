// Run with node scripts/inventory.mjs. Only project source trees are scanned.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import ts from '../design/apps/web/node_modules/typescript/lib/typescript.js';

const workspace = resolve(import.meta.dirname, '..');
const routerFile = 'apps/web/src/router.ts';
const componentRoots = ['apps/web/src', 'apps/web/app', 'packages/components/src'];
const daemon = 'apps/daemon/src';
const switches = [
  ['素材库入口和 /library', 'apps/web/src/features/libraryUi.ts', 'LIBRARY_UI_VISIBLE'],
  ['工作区菜单中的新建终端', 'apps/web/src/components/workspace/tab-launcher.ts', 'ENABLE_TERMINAL_WORKSPACE_ENTRYPOINT'],
  ['工作区菜单中的新建空白页', 'apps/web/src/components/workspace/tab-launcher.ts', 'ENABLE_BLANK_PAGE_WORKSPACE_ENTRYPOINT'],
];
const read = (root, path) => readFileSync(join(root, path), 'utf8');
const sha = (root, path) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex');
const parse = (path, text) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
const line = node => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
const site = node => node.getSourceFile().fileName + ':' + line(node);

function* files(root, dir, ext) {
  for (const item of readdirSync(join(root, dir), { withFileTypes: true }).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    const path = dir + '/' + item.name;
    if (item.isDirectory() && !['node_modules', '__tests__', 'dist'].includes(item.name)) yield* files(root, path, ext);
    if (item.isFile() && item.name.endsWith(ext) && !/\.(test|spec|d)\.tsx?$/.test(item.name)) yield path;
  }
}
function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, child => visit(child, callback));
}
function record(map, id, node) {
  if (!map.has(id)) map.set(id, []);
  const list = map.get(id);
  if (!list.includes(site(node))) list.push(site(node));
}

function web(root, unresolved) {
  const source = parse(routerFile, read(root, routerFile));
  const paths = new Map();
  const entries = new Map();
  function collect(expr) {
    if (ts.isConditionalExpression(expr)) {
      collect(expr.whenTrue);
      collect(expr.whenFalse);
    } else if (ts.isStringLiteralLike(expr)) {
      record(paths, expr.text, expr);
    } else if (ts.isTemplateExpression(expr)) {
      let path = expr.head.text;
      for (const { expression, literal } of expr.templateSpans) {
        const param = { id: ':projectId', file: '*fileName', cid: ':conversationId' }[expression.getText()]
          ?? expression.getText().replace(/^encodeURIComponent\(route\.(\w+)\)$/, ':$1');
        if (!/^[:*]\w+$/.test(param)) return unresolved.push(site(expr));
        path += param + literal.text;
      }
      record(paths, path, expr);
    } else unresolved.push(site(expr));
  }
  for (const fn of source.statements.filter(ts.isFunctionDeclaration)) {
    if (fn.name?.text === 'buildPath') visit(fn.body, node => {
      if (ts.isReturnStatement(node) && node.expression) collect(node.expression);
    });
    if (fn.name?.text === 'parseRoute') visit(fn.body, node => {
      if (!ts.isBinaryExpression(node) || node.left.getText() !== 'parts[0]' || !ts.isStringLiteralLike(node.right)) return;
      entries.set('/' + node.right.text, node);
      // The legacy plugin detail URL shares the marketplace parser branch.
      const branch = node.parent;
      if (node.right.text === 'plugins' && ts.isBinaryExpression(branch) && branch.operatorToken.kind === ts.SyntaxKind.BarBarToken
          && branch.getText().includes('marketplace') && ts.isIfStatement(branch.parent)
          && branch.parent.thenStatement.getText().includes('marketplace-detail')) {
        record(paths, '/plugins/:pluginId', node);
      }
    });
  }
  for (const [path, node] of entries) if (!paths.has(path)) record(paths, path, node);
  const flags = {};
  for (const [label, file, key] of switches) {
    flags[key] = { label, location: file, value: null };
    visit(parse(file, read(root, file)), node => {
      if (ts.isVariableDeclaration(node) && node.name.getText() === key) {
        flags[key] = { label, location: site(node), value: node.initializer?.getText() ?? null };
      }
    });
  }
  const components = new Map();
  for (const dir of componentRoots) for (const path of files(root, dir, '.tsx')) {
    components.set(path, sha(root, path));
  }
  return { paths, flags, components, routerSha256: sha(root, routerFile) };
}

function field(object, key) {
  return object && ts.isObjectLiteralExpression(object)
    ? object.properties.find(p => ts.isPropertyAssignment(p) && p.name.getText() === key)?.initializer
    : undefined;
}
function strings(node, bindings) {
  if (!node) return [];
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isRegularExpressionLiteral(node)) {
    // The daemon's project file routes use two capture shapes for path segments.
    const anchored = node.getText().match(/^\/\^(.+)\$\/u?$/);
    if (!anchored) return [];
    const path = anchored[1].replaceAll('\\/', '/')
      .replace('/projects/([^/]+)', '/projects/:id')
      .replace('/versions/([^/]+)', '/versions/:versionId')
      .replace('/preview/([^/]+)', '/preview/:previewId')
      .replace('(.+)', '*fileName');
    return /^\/api\/[\w/.:*-]+$/.test(path) ? [path] : [];
  }
  if (ts.isIdentifier(node)) return bindings.get(node.text) ?? [];
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(n => strings(n, bindings));
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return strings(node.expression, bindings);
  if (ts.isTemplateExpression(node)) {
    let values = [node.head.text];
    for (const {expression, literal} of node.templateSpans) {
      const replacements = strings(expression, bindings);
      values = values.flatMap(prefix => replacements.map(x => prefix + x + literal.text));
    }
    return values;
  }
  return [];
}
function methods(expr, node, values) {
  if (ts.isPropertyAccessExpression(expr)) return [expr.name.text];
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isForOfStatement(p) && ts.isVariableDeclarationList(p.initializer)
        && p.initializer.declarations[0].name.getText() === expr.argumentExpression.getText()) {
      return strings(p.expression, values);
    }
  }
  return strings(expr.argumentExpression, values);
}
function backend(root, unresolved) {
  const api = new Map();
  const sources = [];
  const values = new Map();
  const bases = new Set();
  for (const dir of [daemon, 'packages/contracts/src', 'packages/diagnostics/src']) {
    for (const path of files(root, dir, '.ts')) {
      const text = read(root, path);
      const selected = dir === daemon && /\bapp\s*[.[]|\bmountJsonRoute\b/.test(text);
      if (!selected && !/const\s+[A-Z_]+\b/.test(text)) continue;
      if (!selected && !text.includes('/api/')) continue;
      const file = parse(path, text);
      if (selected) sources.push(file);
      visit(file, node => {
        if (ts.isVariableDeclaration(node) && /^[A-Z0-9_]+$/.test(node.name.getText())
            && node.initializer && ts.isStringLiteralLike(node.initializer) && node.initializer.text.startsWith('/api/')) {
          values.set(node.name.getText(), [node.initializer.text]);
        }
        if (ts.isCallExpression(node) && node.expression.getText() === 'registerTeamResourceShareRoutes') {
          for (const base of strings(field(node.arguments[1], 'basePath'), values)) bases.add(base);
        }
      });
    }
  }

  function add(node, verbs, paths) {
    if (!verbs.length || !paths.length) unresolved.push(site(node));
    for (const verb of verbs) for (const path of paths) {
      if (/^\/api(?:\/|$)/.test(path)) record(api, verb.toUpperCase() + ' ' + path, node);
    }
  }
  for (const file of sources) {
    const env = new Map(values);
    const adapters = new Map();
    const helpers = new Map();
    if (file.fileName.endsWith('/team-resource-share.ts')) env.set('basePath', [...bases]);
    visit(file, node => {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        const init = node.initializer;
        if (env.has('basePath') && node.name.getText() === 'root') env.set('root', strings(init, env));
        if (ts.isCallExpression(init) && init.expression.getText() === 'defineJsonRoute') adapters.set(node.name.getText(), init.arguments[0]);
      }
      if (!ts.isCallExpression(node)) return;
      const expr = node.expression;
      if (!(ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)) || expr.expression.getText() !== 'app') return;
      if (ts.isElementAccessExpression(expr) && expr.argumentExpression.getText() === 'spec.method' && file.fileName.endsWith('/http/adapter.ts')) return;
      const verbs = methods(expr, node, env);
      if (verbs.length && verbs.every(verb => !/^(get|post|put|patch|delete|head|all|options)$/i.test(verb))) return;
      const arg = node.arguments[0];
      // Read helper calls at their invocation sites instead of counting a placeholder.
      if (arg && ts.isIdentifier(arg) && !env.has(arg.text)) {
        for (let p = node.parent; p; p = p.parent) {
          if (ts.isArrowFunction(p) && p.parameters[0]?.name.getText() === arg.text && ts.isVariableDeclaration(p.parent)) {
            helpers.set(p.parent.name.getText(), verbs);
            return;
          }
        }
      }
      add(node, verbs, strings(arg, env));
    });
    if (helpers.size || adapters.size || file.text.includes('mountJsonRoute')) visit(file, node => {
      if (!ts.isCallExpression(node)) return;
      const name = node.expression.getText();
      if (helpers.has(name)) add(node, helpers.get(name), strings(node.arguments[0], env));
      if (name === 'mountJsonRoute') {
        const spec = adapters.get(node.arguments[1]?.getText());
        add(node, strings(field(spec, 'method'), env), strings(field(spec, 'path'), env));
      }
    });
  }
  return api;
}


function domain(id) {
  const path = id.replace(/^[A-Z]+ \/api/, '').replace(/^apps\/web\/src\/(?:components\/)?/, '');
  const rules = [
    [/brand|design-?system|designkit|designspec|design-?template|designsTab/i, '设计系统、品牌与设计模板'],
    [/community|marketplace|plugin|skill|remix|example/i, '社区、插件与技能'],
    [/library|asset-cache|stock|media|motion|hyperframes|video|audio|image|xai/i, '素材库与媒体'],
    [/routines?|automation|^\/tasks|ingestion/i, '自动化任务'],
    [/memory/i, '记忆'],
    [/collab|presence|workspace(?!\/)|^\/workspaces?|board|member|invite|team|comment|share|public-file/i, '工作区、协作与分享'],
    [/integration|mcp|connector|github|figma|deploy|import|handoff|social-share/i, '集成、导入与部署'],
    [/chat|composer|context|agent|conversation|assistant|provider|model|proxy|deepseek|\/run|tool|genui|prompt|question|critique|research|sessionmode|\/test/i, '对话、模型与工具'],
    [/file|editor|preview|artifact|deck|slide|pagecreator|upload|canvas|iframe|terminal|tab-|\/raw|powered|export\//i, '文件、编辑与预览'],
    [/project|draft|location|dir-exists|recent-dir|quickSwitch|^\/active/i, '项目与目录'],
    [/amr|auth|signin|signout|login|avatar|account|plan|credit|payment|quota|referral|invite/i, '账户与套餐'],
    [/setting|privacy|language|app-config|labs|diagnostic|analytics|metrics|attribution|observability|version|health|daemon|ready|system|whats-new|campaign/i, '设置、诊断与版本'],
  ];
  return rules.find(([re]) => re.test(path))?.[1] ?? '首页、应用框架与通用界面';
}
function inspect(root) {
  const unresolved = [];
  return { ...web(root, unresolved), api: backend(root, unresolved), unresolved };
}
const reference = inspect(resolve(workspace, '../open-design'));
const current = inspect(join(workspace, 'design'));
function compare(scope) {
  const before = reference[scope], after = current[scope];
  const entries = [...new Set([...before.keys(), ...after.keys()])].sort().map(key => {
    const upstream = before.get(key) ?? null;
    const local = after.get(key) ?? null;
    const status = upstream === null ? 'added' : local === null ? 'missing'
      : scope === 'components' && upstream !== local ? 'changed' : 'matched';
    const name = scope === 'api' ? { method: key.split(' ')[0], path: key.slice(key.indexOf(' ') + 1) } : { path: key };
    return { ...name, domain: domain(key), status, upstream, local };
  });
  const count = status => entries.filter(e => e.status === status).length;
  const totals = { upstream: before.size, local: after.size, missing: count('missing'), added: count('added'), changed: count('changed'), matched: count('matched') };
  if (scope === 'api') {
    for (const [label, source] of [['upstream', before], ['local', after]]) {
      const keys = [...source.keys()];
      totals[label + 'Paths'] = new Set(keys.map(key => key.slice(key.indexOf(' ') + 1))).size;
      totals[label + 'Methods'] = Object.fromEntries([...new Set(keys.map(key => key.split(' ')[0]))].sort()
        .map(method => [method, keys.filter(key => key.startsWith(method + ' ')).length]));
    }
  }
  return { totals, entries };
}
const titles = { paths: '前端路由模式', components: '前端 TSX 源文件', api: 'Daemon HTTP 方法与路径组合' };
const labels = { matched: '一致', missing: '缺失', added: '新增', changed: '内容变化' };
const scopes = Object.keys(titles);
const data = Object.fromEntries(scopes.map(scope => [scope, compare(scope)]));
const domains = [...new Set(scopes.flatMap(scope => data[scope].entries.map(e => e.domain)))].sort();
const notes = [
  '这是静态源码盘点，不能证明运行时行为等价。路由能否进入、服务是否启用、模型响应、权限、登录、第三方连接及界面像素都需要单独验证。',
  '路由取自 ' + routerFile + ' 的 buildPath 和 parseRoute。重复返回合并，兼容别名保留。/tasks 对应 /automations，/plugins/:pluginId 对应 /marketplace/:pluginId。原版 /brands 与 /brands/:brandId 跳转至设计系统，/collab-demo 为演示页面。关闭的入口仍会出现在静态清单。',
  '组件范围为 ' + componentRoots.join('、') + ' 下的 .tsx 文件，排除测试、构建及依赖目录，按相对路径去重并以 SHA-256 比较原始字节。包含页面和上下文等辅助文件，每个文件可能导出多个组件。未对其他脚本、样式、资源或桌面端代码作全量比较。',
  '接口取自 apps/daemon/src 下 .ts 文件的 app 方法注册，仅计 /api 路径。合并相同方法和路径，保留多个声明位置。ALL 原样计一项，OPTIONS 单列。未推断隐式 HEAD，未统计中间件、静态资源、WebSocket 或外部请求。',
  '解析了字符串常量、路径数组、已知循环、项目文件正则、局部代理函数、JSON 适配器和团队资源前缀。: 参数表示单段，* 参数表示多段文件路径或通配符，正则捕获组使用描述性名称。其他动态拼接、隐式挂载或其他对象名可能漏检。未解析数量仅指识别到但不能展开的表达式。',
  '一致指路由模式或方法与路径组合存在于两端，未比较处理函数行为。TSX 一致还要求字节相同。领域按路径或文件名归入首个匹配类别，每项只计一次。',
];
const report = {
  upstream: '../open-design', local: 'design', notes,
  router: { path: routerFile, upstream: reference.routerSha256, local: current.routerSha256, identical: reference.routerSha256 === current.routerSha256 },
  flags: { upstream: reference.flags, local: current.flags },
  unresolved: { upstream: reference.unresolved, local: current.unresolved },
  ...data,
};
const summary = Object.fromEntries(scopes.map(scope => [scope, data[scope].totals]));
const md = ['# OpenDesign 与 Open House 源码清单', '',
  '在 open-house 根目录运行 `node scripts/inventory.mjs` 可重新生成本文件和 `inventory.json`。上游路径相对于 `../open-design`，当前路径相对于 `design`。', '',
  '**本表只检查静态源码，不代表功能已通过运行验收。**', '',
  '| 范围 | 上游 | 当前 | 一致 | 缺失 | 新增 | 内容变化 |', '|---|---:|---:|---:|---:|---:|---:|'];
for (const scope of scopes) {
  const t = summary[scope];
  md.push(`| ${titles[scope]} | ${t.upstream} | ${t.local} | ${t.matched} | ${t.missing} | ${t.added} | ${scope === 'components' ? t.changed : '未检查'} |`);
}
md.push('', '路由源码的 SHA-256 ' + (report.router.identical ? '一致。' : '存在差异。'),
  `HTTP 路径独立计数为上游 ${summary.api.upstreamPaths} 条，当前 ${summary.api.localPaths} 条。`,
  `已识别但未展开的表达式为上游 ${reference.unresolved.length} 处，当前 ${current.unresolved.length} 处。`, '',
  '## 差异与重复声明', '');
function id(e) { return e.method ? e.method + ' ' + e.path : e.path; }
function code(text) { return '`' + String(text).replaceAll('|', '\\|') + '`'; }
const changes = scopes.flatMap(scope => data[scope].entries.filter(e => e.status !== 'matched').map(e => '- ' + labels[e.status] + ' ' + code(id(e))));
md.push(...(changes.length ? changes : ['两端路由、方法与路径组合及 TSX 文件清单一致，所列 TSX 文件字节相同。']));
for (const e of data.api.entries) {
  if (e.upstream?.length > 1 || e.local?.length > 1) md.push('- ' + code(id(e)) + ' 存在多处声明，已合并计数。');
}
for (const [side, sites] of Object.entries(report.unresolved)) {
  for (const location of sites) md.push('- 未展开 ' + side + ' ' + code(location));
}
md.push('', '## 原版默认入口开关', '', '| 入口 | 上游 | 当前 | 上游定义 | 当前定义 |', '|---|---|---|---|---|');
for (const [key, original] of Object.entries(reference.flags)) {
  const now = current.flags[key];
  md.push(`| ${original.label} | ${code(original.value)} | ${code(now.value)} | ${code(original.location)} | ${code(now.location)} |`);
}
md.push('', '这些开关仅说明指定入口的可见性。另有依账户类型、权限和部署配置显示的入口。', '', '## 统计口径与局限', '', ...notes.map(n => '- ' + n),
  '', '## 各领域数量', '', '每格按上游 / 当前排列。', '', '| 领域 | 路由 | TSX 文件 | 方法与路径 |', '|---|---:|---:|---:|');
for (const name of domains) {
  const counts = scopes.map(scope => {
    const items = data[scope].entries.filter(e => e.domain === name);
    return ['upstream','local'].map(side => items.filter(e => e[side] !== null).length).join(' / ');
  });
  md.push('| ' + name + ' | ' + counts.join(' | ') + ' |');
}
for (const scope of scopes) {
  md.push('', '## ' + titles[scope], '');
  if (scope === 'components') md.push('每个文件的两端 SHA-256 详见 `inventory.json`。', '');
  for (const name of domains) {
    const rows = data[scope].entries.filter(e => e.domain === name);
    if (!rows.length) continue;
    md.push('### ' + name, '', scope === 'components' ? '| 路径 | 状态 |' : '| 路径 | 状态 | 上游定义 | 当前定义 |',
      scope === 'components' ? '|---|---|' : '|---|---|---|---|');
    for (const e of rows) {
      const refs = items => items?.map(code).join('<br>') || '—';
      md.push(`| ${code(id(e))} | ${labels[e.status]} |` + (scope === 'components' ? '' : ` ${refs(e.upstream)} | ${refs(e.local)} |`));
    }
    md.push('');
  }
}
const out = join(workspace, 'acceptance');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'inventory.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(join(out, 'inventory.md'), md.join('\n'));
console.log(JSON.stringify({ ...summary, routerIdentical: report.router.identical, unresolved: report.unresolved }, null, 2));

