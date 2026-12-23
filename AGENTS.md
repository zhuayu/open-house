# Open House · 给代码 Agent 的入口

先确定任务属于**使用工作台**还是**修改仓库**。用户要创作或验证一个项目时，读 [Agent 操作手册](docs/agents.md)。用户要维护代码时，再按下列顺序定位。

## 最少需要读什么

1. [README](README.md) 说明用户可以做什么、怎样启动和验证两轮改稿。
2. [架构图](docs/architecture.md) 区分宿主、工作台、内置 Harness、外部 CLI 和自备密钥模式。[开发指南](docs/development.md) 列出运行目录和测试副作用。
3. 改 `design/` 前读 [design/AGENTS.md](design/AGENTS.md) 和目标子目录适用的说明。改 `harness/` 前读 [harness/AGENTS.md](harness/AGENTS.md)、[安全说明](harness/SAFETY.zh.md) 和 [Harness 架构](harness/docs/architecture.zh.md)。仓库只有根目录一个 pnpm 工作区。Harness 使用按需保留的源码，更新前后用 `npm run audit:harness` 核对可达性。

## 按问题进入源码

| 问题 | 先检查 | 验证 |
| --- | --- | --- |
| 启动、环境、数据目录 | [宿主](src/host.mjs)、[启动工具](design/tools/dev/src/index.ts) | 全量构建、状态、临时示例 |
| 浏览器启动、桌面单实例 | [客户端内核](src/web/kernel.ts)、[桌面生命周期](design/apps/desktop/src/main/desktop-owner.ts) | 全量构建、双端实际运行、核对挂载和退出 |
| Agent 运行与取消 | [作业注册表](src/agents/runtime.ts)、[工作台执行服务](design/apps/daemon/src/runtimes/runs.ts) | `npm test`、`npm run test:cli-project`、恢复与并发检查 |
| 首页、Agent 选择、对话、文件预览 | [Web 组件](design/apps/web/src/components/)、[可见 Agent](design/apps/web/src/utils/visibleAgents.ts) | 对应组件测试、实际界面、重启后回读 |
| 默认原型和显式插件冲突 | [运行路由](design/apps/daemon/src/routes/runs.ts)、[技能快照](design/apps/daemon/src/strategies/od-next/frozen-skill-package.ts) | 自动默认与显式选择各验证一次，检查参数、资源读取和文件 |
| 离线模板与模型工具 | [模板](src/local/)、[profile](src/profile/)、[运行时](design/apps/daemon/src/runtimes/defs/deepseek-harness.ts) | `npm test`、`npm run test:provider-stub`、`npm run test:connected` |
| Codex、Claude 的会话和认证目录 | [CLI 环境](design/apps/daemon/src/runtimes/env.ts)、[协议适配](design/apps/daemon/src/agent-protocol/) | `npm run test:cli-project` 验证协议。真实账号的结论需要单独实测 |

## 工作步骤

- 先看 `git status --short`。保留已有修改，优先改所属模块的源码。根目录集成层在 `src/` 和 `scripts/`。生成文件、运行时目录和个人设置保持在 Git 之外。
- 初次构建的前提是 Node 24.22.3、npm、pnpm 10.33.2。确认具有安装条件和授权后按 [README](README.md#快速开始) 在根目录执行一次 `pnpm install --frozen-lockfile` 安装工作区依赖。普通开发可以直接打包仓库内的 Harness 源码。
- 从根目录执行下列检查。首次或改动 Web、桌面、产品依赖后先执行 `npm run build`。首次构建后，仅改 Agent 与宿主可执行 `npm run build:host`。运行临时实例示例需要已完成全量构建。

```sh
npm run typecheck
npm test
node docs/examples/first-project.mjs
```

- 临时实例共用端口 17574 和 17457，按顺序执行。日常实例使用 17573 和 17456，多个工作副本也可能冲突。先确认运行实例归属，只清理本任务创建的资源。
- 工作区、附件和外部 Agent 可能包含私有内容。优先使用离线合成任务。使用在线服务、现有授权、外部目录或改动持久配置前核对用户允许的范围。不要把密钥、会话、日志和个人路径带入代码、截图或报告。
- 汇报变更、命令、实际产物、清理结果与限制。模拟协议、真实模型、实际桌面操作的结论分开。界面改动使用相同窗口大小、语言和输入状态检查截图。

## 关键约束

首次启动默认 `deepseek-harness` 与 `local/template`，保留用户已有配置。Codex 和 Claude 使用自己的运行时。工作台插件、独立技能、Codex 插件、Cordis 插件处在不同层级。保留未显式选择插件时的默认路由。涉及文件工具的改动需回归路径越界、符号链接、取消与会话恢复。
