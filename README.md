# openhouse

在一个项目里把需求做成可预览的页面，继续对话改稿，再导出交付。openhouse 用 [DeepSeek Harness](harness/README.md) 管理工作台挂载、桌面生命周期和 Agent 任务，沿用[工作台](design/README.md)的产品界面、项目、对话和设计资源。Electron 与浏览器使用同一个工作台。

**第一次体验可以不用模型账号。** 内置离线模板能做出第一份 HTML。要让 Agent 理解复杂需求、读取插件资源或修改已有代码，可以切换到 Codex、Claude Code、支持工具调用的本机模型或 DeepSeek 官方模型。

[快速开始](#快速开始) · [使用指南](docs/usage.md) · [开发与测试](docs/development.md) · [架构图](docs/architecture.md) · [让 Agent 操作工作台](docs/agents.md) · [给代码 Agent 的入口](AGENTS.md)

![openhouse 工作区，左侧为 Codex 对话和交付文件，右侧为月港书会的网页预览](docs/images/studio.png)

## 可以做什么

| 要完成的任务 | 从哪里开始 | 怎样检查结果 |
| --- | --- | --- |
| 做网页、移动端原型或数据看板 | 首页写需求，或从社区挑一个示例 | 在「设计文件」检查预览、代码和不同屏幕尺寸 |
| 制作演示稿、海报和动效 | 选类型、模板和设计体系，提供文案与尺寸 | 检查分页、配色和动态效果，按文件类型导出 |
| 给已有作品改稿 | 在同一项目继续对话，指明文件和要保留的内容 | 重新打开项目，核对会话、文件内容和预览 |
| 让 Agent 遵循指定流程 | 选插件或技能，填写参数，必要时指定示例文件 | 展开工具记录，再检查实际交付物。[练习含 Codex Plan](docs/usage.md#插件与技能) |
| 连接其他能力 | 在设置里选择本机 CLI、API 提供方、媒体服务或集成 | 分别验证发现、连接和实际生成。云端服务可能需要账号、网络或额度 |

桌面端可选择工作目录，并提供 PNG、长图、PDF、PPTX 等导出方式。可用选项取决于当前文件和运行环境。离线模板只生成 HTML。图片、视频生成和团队协作需要各自的服务条件。

## 快速开始

以下步骤按 **macOS Apple Silicon** 验证环境编写。准备 Git、Node.js **24.22.3**（含 npm）和 pnpm **10.33.2**。首次安装需要获取项目依赖和 Electron 等原生组件。其他平台的支持范围见[环境与依赖](docs/development.md#环境与依赖)。

### 1. 获取源码并构建

如果本机访问 GitHub Releases 需要代理，并已在终端配置 `HTTP_PROXY` 或 `HTTPS_PROXY`，请先在该终端执行 `export ELECTRON_GET_USE_PROXY=1`，让 Electron 安装器使用已有代理。可以直接访问的环境跳过这一步。

```sh
git clone https://github.com/zhuayu/open-house.git
cd open-house
node --version
pnpm --version
pnpm install --frozen-lockfile
npm run build
```

在仓库根目录安装一次即可。全量构建会一起准备 Web 和 Electron。请使用 pnpm 的默认依赖布局，允许工作区清单列出的构建脚本。

**从旧版升级**时，先结束正在执行的任务，运行 `npm stop` 并备份 `.local/runtime/` 和自选的项目目录。更新代码后在根目录重新执行上面的安装与构建命令。保留 `.local/`，不需要迁移已有项目数据库。

如果升级出现 `Duplicate Lexical modules` 或首页报 Lexical #290，检查旧版的 `design/node_modules/.pnpm` 是否仍在。停机后把 `design/node_modules` 及各工作区包的 `node_modules` 移到工作区之外备份，再从根目录安装和构建。两个依赖目录即使版本相同，也可能让编辑器加载两份 Lexical。

### 2. 选一个入口启动

| 用途 | 在仓库根目录执行 | 下一步 |
| --- | --- | --- |
| 桌面版 | `npm start` | 等待 Electron 窗口出现 |
| 浏览器版 | `npm run web` | 打开 [http://127.0.0.1:17573/](http://127.0.0.1:17573/) |
| 检查状态 | `npm run status` | 核对服务和端口 |
| 停止或切换入口 | `npm stop` | 等服务停止，再启动所需模式 |

两种入口共享项目和端口。下次使用直接启动即可。macOS 构建完成后也可以双击 [openhouse.command](openhouse.command)。

可选的 [openhouse 账号](docs/usage.md#openhouse-账号) 由独立服务处理。桌面和 Web 共用本机登录状态，离线创作无需登录。部署与测试见[登录服务说明](services/auth/README.md)。

**已经有另一份 openhouse 正在运行？** 多个工作副本默认使用同一个进程命名空间。请在新终端先按[第二份副本的启动方法](docs/agents.md#在第二份副本中验收)设置独立测试 ID，再执行启动、状态和停止命令。这样可以在 17574 端口验收，无需关闭日常窗口。

### 3. 用两句话验证改稿和恢复

在首页使用默认原型，确认模型是 **DeepSeek Harness → 本地模板 · 离线**。首次发送时可以复制这句话。

> 做一个蓝色的品牌网站，标题为北岸书屋，副标题为沿着海风读好书。

打开 `index.html` 看原稿。在同一会话中继续发送下面的修改。

> 标题改为海风书局，主色改为绿色。

打开 `index-2.html` 查看新版本。停止并重启后，点击左上角「展开侧栏」（若侧栏已显示可跳过），从「全部项目」重新打开项目。点击「设计文件」中的缩略图切换版本，确认两轮消息与两份文件都在。换用真实模型后，文件名和改稿方式由任务要求与 Agent 决定。

<details>
<summary>查看首页、输入框和工作目录入口</summary>

![openhouse 首页，中央是创作输入框，下方可选工作目录和项目类型](docs/images/home.png)

</details>

### 4. 接入真实模型

- **已有 Codex 或 Claude Code** → 在「设置 → 模型与提供商 → 本机 CLI」重新扫描，选择对应 CLI，确认模型与登录状态。先用合成需求测试创建和修改一个文件。
- **已有本机模型服务** → 在 DeepSeek Harness 的高级设置里填写回环地址和模型 ID。服务需要支持免密 Chat Completions，地址形如 `http://127.0.0.1:11434/v1`。
- **使用 DeepSeek 官方模型** → 由用户在启动环境中提供 `OPEN_HOUSE_DEEPSEEK_API_KEY`，重启并显式选择官方模型。切换端点、账号或服务时建议新建会话。

本机 CLI 可能把提示词和项目内容交给它配置的远程服务。测试前请确认数据范围和费用。只用离线模板时无须配置密钥。[完整设置、注意事项与故障排查](docs/usage.md#选择执行方式)

## 让 Agent 直接试用

完成构建后，从根目录执行以下示例。它会启动临时 Web 服务、创建示例项目、用内置模板改稿、读回预览和消息，最后清理临时实例。成功时输出一行 JSON。

```sh
node docs/examples/first-project.mjs
```

具备图形桌面和 Playwright Chromium 时，可执行 [`npm run test:workbench`](docs/agents.md#验证真实工作台) 检查浏览器与 Electron 跨端重开和导出。

想在重启后核对原项目，可以用 [Agent 使用手册](docs/agents.md#保留并重新打开示例)中的 `--keep` 和 `--reopen`。手册还给出了本地 API 请求顺序。修改代码的 Agent 从 [AGENTS.md](AGENTS.md) 开始。

## 项目结构与验证

| 入口 | Harness 负责 | 产品层负责 |
| --- | --- | --- |
| [Web](src/web/kernel.ts) | 加载客户端模块、挂载和卸载工作台 | Next.js 路由、React 界面和预览 |
| [桌面](design/apps/desktop/src/main/desktop-owner.ts) | 单实例、唤起、启动和关闭 | 窗口、原生桥、菜单和导出 |
| [Agent](src/agents/runtime.ts) | 作业调度、取消、停机清理，[内置模型循环](src/runtime/kernel.ts) | 项目、对话存储、插件与技能路由、Codex 和 Claude Code 原生协议 |

[架构与数据流](docs/architecture.md) 说明进程边界和一次对话的执行路径。[重构验收记录](docs/refactor-verification.md) 列出对比方法与验证范围。

- [开发指南](docs/development.md) 区分基础测试、临时实例测试、真实桌面验收与外部服务验证。快速检查可执行 `npm run typecheck` 和 `npm test`。
- 本地项目、会话和配置保存在 `.local/runtime/`。使用外部工作目录时也要备份该目录。请先停止应用再备份，避免清空 `.local/`。[备份和恢复](docs/usage.md#数据与备份)

## 上游与许可

本仓库为独立集成项目。OpenDesign 源码采用 [Apache-2.0](design/LICENSE)，DeepSeek Harness 源码采用 [MIT](harness/LICENSE)。查看[来源与修改说明](NOTICE.md)和 [Harness 第三方声明](harness/THIRD_PARTY_NOTICES.md)。文中截图来自本地桌面验收，使用合成项目。
