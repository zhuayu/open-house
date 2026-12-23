// Compare source inputs and summarize an isolated run of the existing web tests.
// Running without --test never starts processes other than the local diff utility.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

const project = resolve(import.meta.dirname, '..');
const original = resolve(project, '../open-design');
const design = resolve(project, 'design');
const logFile = join(project, '.local/continuation/chat-tests.log');
const filters = [
  'tests/components/chat/', 'tests/components/chat-', 'tests/components/AssistantMessage',
  'tests/components/assistant-message', 'tests/components/ChatComposer', 'tests/components/ChatPane',
  'tests/components/Composer', 'tests/components/QuestionForm', 'tests/components/ToolCard',
  'tests/components/SessionModeToggle', 'tests/components/ProjectView.', 'tests/components/FileWorkspace.',
  'tests/components/HomeView.composer', 'tests/runtime/chat', 'tests/runtime/markdown',
  'tests/artifacts/chat-protocol', 'tests/artifacts/markdown', 'tests/artifacts/question-form',
  'tests/observability/chat-', 'tests/providers/daemon-sse', 'tests/providers/sse.test',
  'tests/hooks/useEventStream', 'tests/state/message-stream', 'tests/state/load-conversation-transcript',
  'tests/styles/chat', 'tests/styles/project-chat', 'tests/styles/markdown', 'tests/styles/composer',
  'tests/composer-', 'tests/helpers/chat-mirror',
];
const excluded = 'tests/components/chat/turn-boundary-spacing.test.tsx';
if (process.argv.includes('--test')) {
  const cwd = join(design, 'apps/web');
  mkdirSync(dirname(logFile), { recursive: true });
  const fd = openSync(logFile, 'w');
  try {
    const run = spawnSync(join(cwd, 'node_modules/.bin/vitest'), [
      'run', '--no-cache', '--reporter=default', '--maxWorkers=2', '--exclude=' + excluded, ...filters,
    ], {
      cwd, stdio: ['ignore', fd, fd],
      env: { PATH: process.env.PATH, HOME: cwd, LANG: 'en_US.UTF-8', CI: '1',
        NODE_OPTIONS: '--import=' + new URL('../tests/loopback-only.mjs', import.meta.url).href },
    });
    if (run.error) throw run.error;
    if (run.status !== 0) process.exitCode = run.status || 1;
  } finally { closeSync(fd); }
}

const read = (dir, path) => readFileSync(join(dir, path), 'utf8');
const hash = data => createHash('sha256').update(data).digest('hex');
const areas = [
  'apps/web/app', 'apps/web/src', 'apps/web/public', 'packages/components/src',
  'apps/daemon/src', 'apps/desktop/src', 'packages/agui-adapter/src',
  'packages/contracts/src', 'packages/dsh-runtime/src',
];
const ignored = new Set(['.git', '.next', '.tmp', 'node_modules', 'coverage', 'dist', 'out', '.cache', '.turbo']);
function scan(root) {
  const result = new Map();
  function walk(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir ? dir + '/' + entry.name : entry.name;
      if (entry.isDirectory() && !ignored.has(entry.name)) walk(path);
      if (!entry.isFile()) continue;
      const testPath = path.replace(/^apps\/web\//, '');
      const isTest = path.startsWith('apps/web/tests/') && /\.test\.tsx?$/.test(path)
        && filters.some(filter => testPath.toLowerCase().includes(filter.toLowerCase())) && testPath !== excluded;
      if (!isTest && !path.endsWith('.css') && !areas.some(prefix => path.startsWith(prefix + '/'))) continue;
      const data = readFileSync(join(root, path));
      result.set(path, { bytes: data.length, sha256: hash(data) });
    }
  }
  walk('');
  return result;
}

const before = scan(original), after = scan(design);
const files = [...new Set([...before.keys(), ...after.keys()])].sort().map(path => {
  const upstream = before.get(path) ?? null;
  const current = after.get(path) ?? null;
  const status = !upstream ? 'added' : !current ? 'missing' : upstream.sha256 === current.sha256 ? 'equal' : 'changed';
  const row = { path, status, upstream, current };
  if (status === 'changed') {
    const diff = spawnSync('diff', ['-U0', join(original, path), join(design, path)], {
      encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    });
    if (diff.status !== 1) throw diff.error ?? Error('diff failed for ' + path);
    // Record hunk locations, never the contents of fixtures or configuration.
    row.hunks = [...diff.stdout.matchAll(/^@@ -(\d+(?:,\d+)?) \+(\d+(?:,\d+)?) @@/gm)]
      .map(([, old, local]) => ({ old, local }));
  }
  return row;
});

const isTest = path => path.startsWith('apps/web/tests/');
const source = files.filter(f => !isTest(f.path));
const styles = source.filter(f => f.path.endsWith('.css'));
const webFiles = source.filter(f => /^(?:apps\/web\/|packages\/components\/)/.test(f.path));
const differences = source.filter(f => f.status !== 'equal');
const counts = rows => ({
  original: rows.filter(f => f.upstream).length, current: rows.filter(f => f.current).length,
  equal: rows.filter(f => f.status === 'equal').length, changed: rows.filter(f => f.status === 'changed').length,
  added: rows.filter(f => f.status === 'added').length, missing: rows.filter(f => f.status === 'missing').length,
});
const groups = [
  ['全部 CSS，含设计资源与示例', styles],
  ['Web 界面和共用组件 CSS', webFiles.filter(f => f.path.endsWith('.css'))],
  ['聊天主样式、聊天子组件和执行记录 CSS', styles.filter(f => /\/components\/chat\/|\/styles\/chat\.css$/.test(f.path))],
  ['前端页面、共用组件与公开资源', webFiles],
  ['前端 TSX 文件', webFiles.filter(f => f.path.endsWith('.tsx'))],
  ['聊天视图、消息、工具卡和问卷', /^apps\/web\/src\/components\/(?:chat\/.*|(?:ChatPane|AssistantMessage|ToolCard|QuestionForm|OdCard|NextStepActions|GenUIInbox|GenUISurfaceRenderer|Icon))\.tsx?$/],
  ['输入框、提及、模型和会话选择', /^apps\/web\/src\/components\/(?:composer\/.*|ChatComposer|Composer[^/]+|composer-[^/]+|InlineModelSwitcher|SessionModeToggle|agentModelSelection|modelOptions|BoardComposerPopover)\.tsx?$/],
  ['工作区、侧栏对话、项目与文件查看', /^apps\/web\/src\/(?:App|components\/(?:ProjectView|FileWorkspace|FileViewer|WorkspaceTabsBar|workspace\/.*))\.tsx?$/],
  ['Markdown、代码高亮与作品解析', /^apps\/web\/src\/(?:artifacts\/.+|runtime\/(?:markdown|shiki)|components\/(?:markdown-scroll-sync|chat\/ThinkingMarkdown))\.tsx?$/],
  ['聊天事件、轮次、工具和滚动逻辑', /^apps\/web\/src\/(?:runtime\/(?:chat\/.*|chat-[^/]+|tool-events|tool-renderers|file-ops|todos|resume|run-progress)|observability\/chat-[^/]+)\.tsx?$/],
  ['前端流式传输、项目事件与历史读取', /^apps\/web\/src\/(?:providers\/(?:daemon|sse|project-events)|state\/(?:load-conversation-transcript|read-message-stream)|hooks\/useEventStream)\.tsx?$/],
  ['后端聊天路由、会话、存储与运行事件', /^apps\/daemon\/src\/(?:routes\/(?:chat|project\/(?:conversations|chat-artifacts))|http\/message-stream|storage\/message-event-payload-heal|chat-artifacts\/.+|runtimes\/(?:chat-[^/]+|.*-stream|.*-events|run-event-payload-budget))\.ts$/],
  ['DSH 的协议帧解析与流处理', /^apps\/daemon\/src\/agent-protocol\/dsh-profile\/(?:frames|stream)\.ts$/],
  ['DSH 的会话、命令与模型适配', /^(?:apps\/daemon\/src\/(?:agent-protocol\/dsh-profile\/(?:session|types)|runtimes\/defs\/deepseek-harness)|packages\/dsh-runtime\/src\/protocol)\.ts$/],
  ['本次筛选的上游测试源码', files.filter(f => isTest(f.path))],
].map(([title, pattern]) => {
  const members = Array.isArray(pattern) ? pattern : source.filter(f => pattern.test(f.path));
  return { title, ...counts(members), paths: members.map(f => f.path) };
});

const i18n = /^apps\/web\/src\/i18n\/(?:types|locales\/[^/]+)\.ts$/;
const onlyTwoCopyKeys = differences.filter(f => {
  if (f.status !== 'changed' || !i18n.test(f.path)) return false;
  const current = read(design, f.path);
  const rest = current.replace(/^ +['"](?:settings\.harnessLocalHint|dsFlow\.revisionBaseChanged)['"]:.*\n/gm, '');
  return rest === read(original, f.path) && current.split('\n').length - rest.split('\n').length === 2;
});
const cssImports = root => read(root, 'apps/web/app/layout.tsx').split('\n').filter(line => /^import .*\.css['"]/.test(line));
const sameStyleOrder = JSON.stringify(cssImports(original)) === JSON.stringify(cssImports(design));
const sameTheme = /^const themeInitScript = (.*)$/m.exec(read(original, 'apps/web/app/layout.tsx'))?.[1]
  === /^const themeInitScript = (.*)$/m.exec(read(design, 'apps/web/app/layout.tsx'))?.[1];

const notes = {
  'apps/web/app/layout.tsx': '首次访问设置简体中文、侧栏展开、邀请横幅和视频标签。首页输入框的初始选择会受影响。',
  'apps/web/src/components/SettingsDialog.tsx': 'Harness 高级设置新增本机 OpenAI 兼容地址、模型 ID 和提示。',
  'apps/web/src/components/DesignFilesPanel.tsx': '设计文件区的轮播提示使用与当前宿主匹配的社区文案与链接。',
  'apps/web/src/components/EntryNavRail.tsx': '侧栏社区入口按宿主选择图标、提示、目标和点击事件。',
  'apps/web/src/components/EntrySettingsMenu.tsx': '设置菜单随社区入口切换图标和标签，只为 Discord 启用在线人数读取。',
  'apps/web/src/lib/community-links.ts': '通过原生宿主桥接区分浏览器与桌面。浏览器仍显示 Discord，桌面简繁中文显示飞书。',
  'apps/web/src/components/CommunityMark.tsx': '新增桌面飞书图标，Discord 沿用原版 Icon。',
  'packages/contracts/src/analytics/events/ui-click.ts': '增加加入飞书的菜单点击类型。',
  'packages/contracts/src/analytics/events/workspace.ts': '增加飞书的侧栏点击类型。',
  'apps/web/src/components/DesignSystemFlow.tsx': '过期修订提示冲突并保留本地草稿。',
  'apps/web/src/providers/registry.ts': '设计体系修订接口识别 HTTP 409，不涉及聊天 SSE 解码。',
  'apps/daemon/src/design-systems/index.ts': '串行保存与修订，拒绝基于过期正文或附件的覆盖。',
  'apps/daemon/src/routes/design-systems.ts': '过期修订返回冲突错误。',
  'apps/daemon/src/app-config.ts': '允许保存受限回环地址和模型 ID。',
  'apps/daemon/src/server.ts': '向嵌入式会话传入本地 MCP 配置、项目选择的附件和本轮附件快照引用。禁用对现有 Codex 配置的自动改写。',
  'apps/daemon/src/runtimes/auth.ts': '为嵌入式 Harness 提供本机模式和缺少凭据时的错误提示。',
  'apps/daemon/src/runtimes/env.ts': '按代理隔离 Harness 环境变量。仅向 Claude 和 Codex 各自提供现有登录目录，保留自定义路径与隔离模式。',
  'apps/daemon/src/runtimes/defs/deepseek-harness.ts': '嵌入模式识别 Harness 0.3.0-rc.4，默认和本地模板选择走离线入口。',
  'apps/daemon/src/agent-protocol/dsh-profile/session.ts': '对本机兼容模型增加显式允许的回环 MCP 和图片引用校验，每轮最多四张。',
  'apps/daemon/src/agent-protocol/dsh-profile/types.ts': '运行命令类型新增可选本地图片引用。',
  'packages/dsh-runtime/src/protocol.ts': '校验本地图片的模型来源、引用列表和数量，传入运行命令。',
  'apps/desktop/src/main/index.ts': '桌面实例按环境切换本机应用名称、用户数据及会话目录。',
};


function runFrameHash(root) {
  const text = read(root, 'apps/daemon/src/agent-protocol/dsh-profile/session.ts');
  const offset = text.indexOf('  const handleRunFrame =');
  return offset < 0 ? null : hash(text.slice(offset));
}
const originalDispatch = runFrameHash(original), currentDispatch = runFrameHash(design);
const dispatchMatches = !!originalDispatch && originalDispatch === currentDispatch;

const log = existsSync(logFile) ? stripVTControlCharacters(readFileSync(logFile, 'utf8')) : '';
const summary = log.match(/^\s*Tests\s+(.+\(\d+\))\s*$/m)?.[1] ?? null;
const fileSummary = log.match(/^\s*Test Files\s+(.+\(\d+\))\s*$/m)?.[1] ?? null;
const testRows = [...log.matchAll(/^\s*([✓❯↓×]) (tests\/\S+\.test\.tsx?) \((\d+) tests?([^\)]*)\)/gm)].map(([,mark,path,n,suffix]) => {
  const failed = Number(suffix.match(/(\d+) failed/)?.[1] ?? 0);
  const skipped = Number(suffix.match(/(\d+) skipped/)?.[1] ?? 0);
  const todo = Number(suffix.match(/(\d+) todo/)?.[1] ?? 0);
  return { path, mark, total: Number(n), passed: Number(n) - failed - skipped - todo, failed, skipped, todo };
});
const byTest = new Map(testRows.map(row => [row.path, row]));
const selected = files.filter(f => isTest(f.path)).map(f => f.path.slice('apps/web/'.length));
const absent = selected.filter(f => !byTest.has(f));
const additional = testRows.filter(row => !selected.includes(row.path));
const testGroups = new Map();
const testRules = [
  [/^tests\/components\/chat\//, '聊天子组件、执行记录与视觉规则'],
  [/^tests\/components\/(?:ChatPane|chat-)/, '主会话面板、滚动、重连与错误处理'],
  [/^tests\/components\/(?:AssistantMessage|assistant-message|ToolCard)/, '助手消息、作品和工具卡片'],
  [/^tests\/components\/QuestionForm/, '交互式问卷'],
  [/^tests\/components\/(?:ChatComposer|Composer|composer|SessionModeToggle|HomeView)|^tests\/composer-/, '输入区、菜单与会话模式'],
  [/^tests\/components\/(?:ProjectView|FileWorkspace)/, '项目、会话恢复与文件工作区'],
  [/^tests\/runtime\/chat/, '轮次构建、执行状态与滚动计算'],
  [/^tests\/(?:runtime\/markdown|artifacts)/, 'Markdown、作品和问卷协议'],
  [/^tests\/(?:hooks|providers|state)/, 'SSE、重连和历史消息流'],
  [/^tests\/observability/, '对话健康、相关性与滚动监测'],
  [/^tests\/(?:styles|helpers)/, '样式和选择器检查'],
];
for (const row of testRows) {
  const category = testRules.find(([re]) => re.test(row.path))?.[1] ?? '其他';
  if (!testGroups.has(category)) testGroups.set(category, { files: 0, passed: 0, failed: 0, skipped: 0, todo: 0 });
  const group = testGroups.get(category);
  group.files++;
  for (const key of ['passed','failed','skipped','todo']) group[key] += row[key];
}
const allGroups = [...testGroups].sort(([a],[b]) => a.localeCompare(b, 'zh-CN'));
const totals = Object.fromEntries(['files','passed','failed','skipped','todo'].map(key =>
  [key, allGroups.reduce((sum, [, stats]) => sum + stats[key], 0)]));
const parsed = summary && fileSummary && Number(fileSummary.match(/\((\d+)\)/)?.[1]) === totals.files
  && Number(summary.match(/\((\d+)\)/)?.[1]) === totals.passed + totals.failed + totals.skipped + totals.todo
  && Number(summary.match(/(\d+) passed/)?.[1] ?? 0) === totals.passed;
const full = parsed && absent.length === 0 && additional.length === 0;
const report = {
  roots: { upstream: '../open-design', current: 'design' }, areas, ignored: [...ignored],
  groups, sameStyleOrder, sameTheme, dispatch: { originalDispatch, currentDispatch, dispatchMatches },
  changes: differences.map(row => ({ path: row.path, review: onlyTwoCopyKeys.includes(row)
    ? '只增加 settings.harnessLocalHint 与 dsFlow.revisionBaseChanged' : notes[row.path] ?? '需复核' })),
  tests: { filters, excluded, summary, fileSummary, totals, complete: !!full, absent, additional,
    logSha256: log ? hash(readFileSync(logFile)) : null, groups: Object.fromEntries(allGroups), casesByFile: testRows },
  files,
};

const link = path => '[' + path + '](../design/' + path + ')';
const code = text => '`' + text + '`';
const tableCount = row => [row.original, row.current, row.equal, row.changed, row.added, row.missing].join(' | ');
const unchanged = rows => rows.length && rows.every(row => row.status === 'equal');
const core = groups.slice(5,13);
const lines = [
  '# 对话功能与样式核验', '',
  unchanged(styles)
    ? `**与原版逐字节一致的 CSS 共 ${styles.length} 份**，其中 ${groups[1].equal} 份属于 Web 和共用组件，${groups[2].equal} 份直接位于聊天目录或聊天主样式。`
    : 'CSS 存在差异，详见下表及变更明细。',
  core.every(g => g.equal === g.original && g.equal === g.current && g.equal > 0)
    ? '抽取的消息渲染、输入框、问卷、Markdown、工作区、会话事件及流式解析文件均与上游一致。'
    : '对话相关分组存在差异，需要逐项复核。',
  full
    ? `本机 Vitest 实际执行 ${totals.files} 份测试文件，${totals.passed} 项通过、${totals.failed} 项失败、${totals.skipped} 项跳过、${totals.todo} 项待实现。`
    : '本机测试日志尚未完整匹配筛选清单，暂不认定整组通过。',
  '', '上述结果验证了指定源码及本地测试行为。字体栅格化、光标、动画帧与真实模型输出仍会影响画面。此报告不把代码相同或模拟测试通过视为逐像素验收。',
  '', '[文件路径、SHA-256、差异行号及逐个测试文件结果](chat-audit.json) · [本机运行日志](../.local/continuation/chat-tests.log) · [功能验收矩阵](coverage.md)',
  '', '## 源码和样式', '',
  '上游为 `../open-design`，当前为 `design`。对两边相对路径的并集按原始字节计算 SHA-256。统计组有交集，不应相加。CSS 遍历整个产品源码树，包含设计体系、模板和插件，不计依赖、构建产物、临时目录和符号链接。公开资源含字体及图标文件。',
  '', '| 核验组 | 上游 | 当前 | 相同 | 改动 | 新增 | 缺失 |', '|---|---:|---:|---:|---:|---:|---:|',
  ...groups.map(g => `| ${g.title} | ${tableCount(g)} |`), '',
  `页面布局入口的 CSS 导入顺序${sameStyleOrder ? '相同' : '有差异'}，首次绘制的主题脚本${sameTheme ? '相同' : '有差异'}。完整导入链见 [index.css](../design/apps/web/src/index.css)，对话主样式见 [chat.css](../design/apps/web/src/styles/chat.css)，工具和执行记录样式见 [record.module.css](../design/apps/web/src/components/chat/primitives/record.module.css)。`,
  '', '### 对话关键文件', '',
  '| 功能 | 文件 | 核验结果 |', '|---|---|---|',
];
const landmarks = [
  ['项目与工作区', 'apps/web/src/components/ProjectView.tsx'],
  ['主对话框', 'apps/web/src/components/ChatPane.tsx'],
  ['侧栏会话', 'apps/web/src/components/workspace/SideChatTab.tsx'],
  ['富文本输入', 'apps/web/src/components/composer/LexicalComposerInput.tsx'],
  ['输入框与发送', 'apps/web/src/components/ChatComposer.tsx'],
  ['助手消息', 'apps/web/src/components/AssistantMessage.tsx'],
  ['流式轮次组织', 'apps/web/src/runtime/chat/build-turn-blocks.ts'],
  ['执行记录与思考', 'apps/web/src/components/chat/ExecutionShell.tsx'],
  ['思考段 Markdown', 'apps/web/src/components/chat/ThinkingMarkdown.tsx'],
  ['工具执行行', 'apps/web/src/components/chat/primitives/ToolRow.tsx'],
  ['交互问卷', 'apps/web/src/components/QuestionForm.tsx'],
  ['已排队消息', 'apps/web/src/components/chat/QueuedSendStack.tsx'],
  ['Markdown 内容', 'apps/web/src/runtime/markdown.tsx'],
  ['SSE 接收', 'apps/web/src/providers/sse.ts'],
  ['代理会话流', 'apps/web/src/providers/daemon.ts'],
  ['会话恢复', 'apps/web/src/state/load-conversation-transcript.ts'],
  ['错误与状态处理', 'apps/web/src/runtime/chat-events.ts'],
  ['服务端对话与代理', 'apps/daemon/src/routes/chat.ts'],
  ['运行记录', 'apps/daemon/src/runtimes/chat-run-records.ts'],
  ['协议解析', 'apps/daemon/src/agent-protocol/dsh-profile/frames.ts'],
];
for (const [title,path] of landmarks) {
  const row = source.find(f => f.path === path);
  lines.push(`| ${title} | ${link(path)} | ${row?.status === 'equal' ? '字节一致' : '需复核'} |`);
}

lines.push('', '## 变更如何影响聊天', '',
  '下表覆盖核验目录内的所有差异。位置为当前文件中的修改块起始行。比较范围为 Web 的 app、src、public，共用组件、桌面和 daemon 的 src，以及 contracts、agui-adapter 和 dsh-runtime 的 src。工程独立增加的 Harness 适配层单独说明。',
  '', '| 文件 | 起始行 | 改动说明 |', '|---|---|---|');
for (const row of differences) {
  if (onlyTwoCopyKeys.includes(row)) continue;
  lines.push(`| ${row.current ? link(row.path) : code(row.path)} | ${row.hunks?.map(h => h.local.split(',')[0]).join('、') || (row.status === 'added' ? '新增' : '缺失')} | ${notes[row.path] ?? '需人工复核'} |`);
}
if (onlyTwoCopyKeys.length) lines.push(`| ` + code('apps/web/src/i18n/types.ts') + ' 和 ' + code('apps/web/src/i18n/locales/*.ts')
  + ` | ${onlyTwoCopyKeys.length} 份 | 仅增加 ` + code('settings.harnessLocalHint') + ' 与 ' + code('dsFlow.revisionBaseChanged')
  + '。移除两行后逐字节相同，原有聊天文案保留。 |');
lines.push('', '### Harness 与消息事件', '',
  `[会话处理器](../design/apps/daemon/src/agent-protocol/dsh-profile/session.ts)从 ` + code('handleRunFrame') + ` 声明到文件末尾与上游${dispatchMatches ? '逐字节一致' : '存在差异'}。该段负责核对会话、转发思考与文本增量、按调用 ID 配对工具及结果、记录用量并结束运行。`,
  '',
  'Open House 在 [运行适配器](../src/profile/runtime.ts) 和 [本地模板入口](../src/local/index.ts) 中提供模型侧事件。真实 Harness 的 AgentLoop 负责会话和工具执行，默认本地模板只生成指定类型的 HTML。官方模型与本机兼容模型在此处的证据来自模拟响应，未验证实际模型质量。不同模型的思考内容、工具调用、输出与耗时可能不同。',
  '', '## 已运行的上游交互和样式测试', '',
  '使用现有测试套件、两个 worker、隔离环境变量和[本地网络限制](../tests/loopback-only.mjs)。每份测试文件只归到一个分组。表内为日志统计，包含按上游条件跳过的用例。', '',
  '| 分组 | 文件 | 通过 | 失败 | 跳过 | 待实现 |', '|---|---:|---:|---:|---:|---:|',
  ...allGroups.map(([name,g]) => `| ${name} | ${g.files} | ${g.passed} | ${g.failed} | ${g.skipped} | ${g.todo} |`), '');


const samples = [
  ['排版层级', 'components/chat/typography-baseline.test.ts', '聊天基线 13px / 500 / 1.5，助手正文与用户气泡各自的行高'],
  ['不同容器的聊天样式', 'components/chat/chat-skin-parity.test.ts', '项目页与设计体系内的选择器覆盖和优先级'],
  ['输入与快捷键', 'components/composer/LexicalComposerInput.test.tsx', '普通回车、编辑与提及，中文输入法合成态见下方限制'],
  ['输入区布局', 'components/ChatComposer.slash-popover-layout.test.tsx', '斜杠菜单位置与布局'],
  ['上下文选择', 'components/ChatComposer.context-pickers.test.tsx', '输入区的上下文选择菜单'],
  ['引用和发送', 'components/chat/composer-quote-send.test.tsx', '引用内容随消息提交'],
  ['附件', 'components/chat/staged-attachment-tray.test.tsx', '待发送附件区展示和操作'],
  ['排队消息', 'components/chat/queued-edit-dequeue.test.tsx', '编辑排队消息与移出队列'],
  ['停止与插队', 'components/chat/w117-queue-steer-interrupt.test.tsx', '运行中队列的中断与引导'],
  ['流式消息', 'components/ChatPane.streaming.test.tsx', '流式生成期间的消息显示'],
  ['Markdown', 'runtime/markdown.test.tsx', '表格、链接、图片、代码复制、色块和不安全地址过滤'],
  ['思考与记录', 'components/chat/thinking-follow.test.tsx', '思考内容的跟随滚动'],
  ['工具反馈', 'components/chat/w98-tool-failure-reason.test.tsx', '失败的工具行与错误原因'],
  ['作品卡片', 'components/AssistantMessage.artifact-refs.test.tsx', '作品引用与消息展示'],
  ['交互问卷', 'components/AssistantMessage.question-form-resubmit.test.tsx', '已提交问卷的再次提交'],
  ['自动滚动', 'components/chat-scroll-following.test.tsx', '跟随新内容和滚动状态'],
  ['旧消息重放', 'components/chat/history-replay-not-restreamed.test.tsx', '历史轮次与实时流区别处理'],
  ['分支对话', 'components/ProjectView.fork-folded-turn.test.tsx', '折叠轮次上的分支操作'],
  ['错误与重试', 'components/ChatPane.retry-gating.test.tsx', '重试入口的可用条件'],
  ['连接中断', 'providers/daemon-sse-reconnect.test.ts', '模拟 SSE 断开后的重连'],
  ['会话隔离', 'components/ProjectView.run-isolation.test.tsx', '运行与会话之间的状态隔离'],
  ['恢复工作区', 'components/ProjectView.reattach-restore.test.tsx', '重新接入运行与恢复状态'],
  ['侧栏链接', 'components/FileWorkspace.sideChatLinkRouting.test.tsx', '侧栏聊天与文件跳转'],
  ['对话状态示例', 'components/chat/mirror-gallery.test.tsx', '组件样例能渲染，未进行真实浏览器几何测量'],
];
lines.push('### 可定位的代表用例', '',
  '通过数按整份测试文件统计，检查内容概括其中的代表性断言。', '',
  '| 功能 | 检查内容 | 用例 | 通过 / 总数 |', '|---|---|---|---:|');
for (const [name,path,detail] of samples) {
  const row = byTest.get('tests/' + path);
  lines.push(`| ${name} | ${detail} | [${path.split('/').at(-1)}](../design/apps/web/tests/${path}) | ${row ? row.passed + ' / ' + row.total : '未找到结果'} |`);
}
lines.push('', '### 跳过与限制', '');
for (const test of testRows.filter(t => t.skipped > 0 || t.failed > 0 || t.todo > 0)) {
  const why = test.path.endsWith('/FileWorkspace.test.tsx') ? '上游关闭了新建空白页入口。'
    : test.path.endsWith('/LexicalComposerInput.test.tsx') ? 'jsdom 无法完整驱动输入法合成事件，中文拼音合成期间的回车行为需真实输入法验证。'
    : '详见对应测试文件。';
  lines.push(`- ${link('apps/web/' + test.path)} 跳过 ${test.skipped} 项，失败 ${test.failed} 项，待实现 ${test.todo} 项。${why}`);
}
lines.push(`- 单独排除 ${link('apps/web/' + excluded)}。它会自行启动本机 Chrome 并写入临时配置目录，本轮没有运行该几何测量。`);
if (/useLayoutEffect does nothing on the server|not wrapped in act|not configured to support act/.test(log))
  lines.push('- 日志含 React 服务端渲染布局副作用和测试更新时序提示。组件单测不能验证浏览器的最终绘制时序。');
if (/Not implemented: navigation to another Document/.test(log))
  lines.push('- jsdom 对跨文档导航给出未实现提示，未通过这组测试访问外部链接。');
if (!full) lines.push(`- 日志与文件清单尚未对齐。清单中未得到结果的文件有 ${absent.length} 份，额外结果有 ${additional.length} 份。`);
lines.push('', '## 在本机复核', '',
  '从工程根目录运行 `node scripts/chat-audit.mjs` 会重新读取源码与现有测试日志，并更新报告和 JSON。使用 `node scripts/chat-audit.mjs --test` 会先运行同一批 Vitest，覆盖专用日志。脚本依赖本机已有的 Node、diff 和 Web 项目依赖，不执行安装。', '');
mkdirSync(join(project, 'acceptance'), { recursive: true });
writeFileSync(join(project, 'acceptance/chat-audit.md'), lines.join('\n'));
writeFileSync(join(project, 'acceptance/chat-audit.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ css: counts(styles), changedSources: differences.length, sameStyleOrder,
  sameTheme, dispatchMatches, testLogComplete: !!full, fileSummary, summary, totals,
  absent: absent.length, additional: additional.length }, null, 2));

