# 构建、调试与验收

[返回首页](../README.md) · [日常使用](usage.md) · [架构与协议](architecture.md) · [Agent 接口示例](agents.md)

下列命令使用 POSIX shell，均从仓库根目录执行。**依赖只在根目录安装一次。** [pnpm 工作区](../pnpm-workspace.yaml) 包含 openhouse、工作台各应用、共享包、进程管理工具和端到端测试。Harness 源码通过构建入口直接引用。npm 在这里负责运行 [package.json](../package.json) 中的脚本。

## 环境与依赖

| 组件 | 建议或锁定版本 | 用途 |
| --- | --- | --- |
| Git、Node.js 与 npm | Node.js 24.22.3 | 检出源码，运行构建脚本、应用服务与测试。宿主构建目标为 Node 24 |
| pnpm | 10.33.2 | 按根目录 [pnpm-lock.yaml](../pnpm-lock.yaml) 安装整个工作区，包括原生依赖和开发工具 |
| 前端与桌面 | Next.js 16.2.6、React 18.3.1、Electron 41.3.0 | Web、桌面主进程、预览与导出 |
| 数据与编译 | better-sqlite3、esbuild、TypeScript | SQLite 原生绑定、宿主打包、应用编译和类型检查 |
| [Harness 源码](../harness/) | 版本见 [元数据](../harness/package.json) | 按 [路径映射](../harness/tsconfig.base.json) 和源码相对路径编译所需模块 |

本文以 macOS Apple Silicon 的本机开发环境为例。检出时保留 Git 可执行位和符号链接。Finder 启动器仅适用于 macOS。其他平台上的 Electron、原生模块和启动脚本需分别验证。

## 首次构建

```sh
node --version
npm --version
pnpm --version
pnpm install --frozen-lockfile
npm run build
```

先确认 `pnpm --version` 返回 `10.33.2`。首次安装通常需要下载锁文件依赖、Electron 和原生预编译件。使用默认 pnpm 布局、完整开发依赖和工作区允许的安装脚本。构建阶段禁用 Corepack 临时联网。两侧上游的独立发行流程已移出当前构建链，无需另行克隆、安装或启动上游应用。

[全量构建](../scripts/rebuild.mjs) 分四步完成。

1. 检查 `design/apps/desktop/node_modules/electron/path.txt`。Web 和桌面共用全量构建入口。随后 [构建 Web 内核](../src/web/build.mjs)，把 Harness 浏览器模块和挂载逻辑打包为 `design/apps/web/src/runtime/harness-web.mjs`。该文件由脚本生成，接口见 [类型声明](../design/apps/web/src/runtime/harness-web.d.mts)。
2. 在 `design/` 执行 [bootstrap](../design/scripts/postinstall.mjs)，展开压缩的 PPTX 依赖，检查 SQLite 绑定，编译共享包、daemon 和进程管理工具。
3. 桌面先按 [tsconfig.harness.json](../design/apps/desktop/tsconfig.harness.json) 将 Harness 桌面控制模块编译到 `design/apps/desktop/dist/harness/`，再编译 Electron 主进程等产品代码。随后编译 Web sidecar 与 Next.js 服务端应用，设置 `OD_WEB_OUTPUT_MODE=server`。
4. [打包宿主与 Agent 任务控制器](../scripts/build.mjs)、[离线模板](../src/local/index.ts) 和 [模型 profile](../src/profile/build.mjs)。离线与模型入口共用 [内核](../src/runtime/kernel.ts) 和 [标准输入输出协议处理](../src/runtime/stdio.ts)，产物位于 `.local/`。

### 启动和切换

首次启动选择 `npm start` 打开桌面版，或执行 `npm run web` 后访问 [本地 Web 版](http://127.0.0.1:17573)。用 `npm run status` 确认当前实例。两种模式共用默认命名空间、端口和项目数据。切换前等正在运行的任务结束，确认实例归属，再执行 `npm stop`。

例如，按以下步骤检查两端能否打开同一项目。先启动桌面版。

```sh
npm start
npm run status
```

选择 DeepSeek Harness 和本地模板，创建原型、发送一条修改并记下项目名称。等生成结束后切换到 Web。

```sh
npm stop
npm run web
npm run status
```

在浏览器打开同一项目，对照两轮消息、文件和预览。检查完成后执行 `npm stop`。这项检查使用当前实例的项目目录，数据会保留。需要临时数据时可改用[隔离示例](agents.md#默认运行一次)。

### 哪些改动需要重建

| 改动 | 建议执行 | 检查点 |
| --- | --- | --- |
| 根目录说明、纯文档 | 核对相对路径和示例命令 | 新检出中链接仍然有效 |
| 仅改 `src/host.mjs`、`src/agents/`、`src/local/`、`src/profile/` 或 `src/runtime/` | 已做过全量构建时可用 `npm run build:host`，再重启 | `.local/host.mjs`、`.local/agents.mjs`、`.local/local.mjs`、`.local/dsh-work/bin/profile.mjs` |
| `src/web/`、`design/apps/`、共享包、进程管理工具或跨端 Harness 模块 | `npm run build`，重新启动 | 浏览器内核、桌面控制器和 daemon 接口与源码一致 |
| 拉取了新的依赖清单与锁文件 | 根目录执行 `pnpm install --frozen-lockfile` 后全量构建 | 清单与根锁文件保持同步 |
| macOS Finder 启动器 | 在已具备 Xcode 命令行工具时执行 `npm run build:launcher` | 根目录生成 `openhouse.app`，需与仓库和构建产物一起使用 |

macOS 的 [命令文件](../openhouse.command) 和 [Finder 启动器](../src/macos/launcher.m) 可能无法继承终端里的版本管理器环境。使用 nvm 等工具时优先从选好 Node 版本的终端启动。若仓库已有 `.local/node-v24.22.3-darwin-arm64/bin/node`，宿主优先使用它。仓库不分发该二进制。

## 运行目录和端口

| 范围 | Web / daemon | 数据与日志 |
| --- | --- | --- |
| 日常应用 | `17573` / `17456` | `.local/runtime/` 和 `design/.tmp/tools-dev/open-house/logs/` |
| [临时测试实例](../tests/sandbox.mjs) | `17574` / `17457` | `.local/qa-<id>/` 和 `design/.tmp/tools-dev/house-qa-<id>/` |

两个检出目录的默认实例会共用进程命名空间。日常应用运行期间，请先按[第二份副本的操作步骤](agents.md#在第二份副本中验收)设置测试 ID，让启动、检查、停止与重开均指向独立实例。

- `data/app-config.json` 记录应用设置。宿主只在文件不存在时写入初始值，默认 Agent 为 `deepseek-harness`，模型为 `local/template`。项目索引与文件位置见 [daemon 路径解析](../design/apps/daemon/src/daemon-paths.ts)。
- `home/` 是应用独立的主目录，`electron/` 保存桌面浏览器状态，`data/dsh/` 存放内置 profile 和会话相关数据。导入外部目录的文件可能在仓库之外。
- `npm run status` 查看状态。定位问题也可读当前实例的日志。分享前去掉令牌、用户路径、私有项目名、对话和请求体。日常项目与构建结果共处 `.local/`，清理构建时请保留 `.local/runtime/`。
- 测试模式使用独立数据目录并给 Node 服务加载[回环限制](../tests/loopback-only.mjs)。限制作用于该进程内的 Node TCP 连接，不能替代操作系统沙箱。

### 启动参数和环境

[宿主](../src/host.mjs) 采用显式环境变量清单，并以 `--no-env-file` 调用 tools-dev。设置变量后需重启。请勿在仓库、命令历史、构建产物或测试日志中保存凭据。

| 变量 | 适用范围 |
| --- | --- |
| `OPEN_HOUSE_LOCAL_BASE_URL` 与 `OPEN_HOUSE_LOCAL_MODEL` | 同时设置，传入本机 Chat Completions 服务地址和真实模型 ID。地址只能为带端口的回环 HTTP 地址，路径须恰为 `/v1` |
| `OPEN_HOUSE_DEEPSEEK_API_KEY` | 由使用者在受控环境提供，仅用于显式选择的官方模型。离线模板不需要 |
| `OPEN_HOUSE_LOCAL_MCP_IDS` | 逗号分隔的已启用本机服务 ID，供 Harness 本机模型筛选只读工具 |
| `OPEN_HOUSE_ISOLATE_CLI=1` | 此次启动关闭对 Codex、Claude 既有登录目录的默认复用。仍需单独控制网络访问 |
| `OPEN_HOUSE_TEST_ID` | 由测试工具生成的 12 位小写十六进制标识。测试服务使用固定的另一组端口，需要串行运行 |

## 验证顺序

先做一次完整的 `npm run build`。部分测试直接导入 daemon 的 `dist/` 文件，改动 daemon 后也要重新构建。下面这组命令不需要真实模型账号。逐条运行，保留失败命令和第一条有效错误。

```sh
npm run typecheck
npm run audit:harness
pnpm -C design run typecheck
pnpm -C design run guard
pnpm -C design run i18n:check
npm test
pnpm --filter @open-design/desktop test tests/main/desktop-owner.test.ts tests/main/invite-deeplink-protocol-registration.test.ts tests/main/shutdown.test.ts
npm run test:provider-stub
node docs/examples/first-project.mjs
npm run test:chat
npm run test:connected
npm run test:cli-project
npm run test:automation
npm run test:media-offline
```

| 命令 | 检查内容与边界 |
| --- | --- |
| `typecheck` | 检查根 `src/` 下的 TypeScript 和宿主语法。桌面、Web 和 daemon 的编译检查包含在全量构建中 |
| `audit:harness` | 核对保留的 TypeScript 是否都属于运行或类型依赖。带参考源码路径时逐字节比较，详见 [Harness 维护说明](../harness/README.md) |
| `pnpm -C design run …` | 在产品层检查工作区类型、模块边界、资源清单和语言注册 |
| `npm test` | 重建宿主和 Agent 模块，检查 [Web 激活与卸载](../src/web/kernel.test.mjs)、[Harness 任务派发与取消](../src/agents/runtime.test.mjs)、AgentLoop、离线模板、文件边界、会话、CLI 环境和本机工具 |
| 桌面定向测试 | 检查 Harness 单实例、并发启动、邀请链接和退出清理。真实窗口与跨端恢复另按上文验证 |
| `test:provider-stub` | 验证 profile 协议和默认路由，使用模拟提供方 |
| `first-project.mjs`、`test:chat` | 在临时实例跑两轮真实离线模板。前者核验原稿和改稿预览，后者还回读固定消息样例 |
| `test:connected` | 回环模拟模型和 MCP 服务，覆盖工具调用、续聊、图片与 HTML 编辑 |
| `test:cli-project` | 使用合成的 Codex 和 Claude 协议样例验证会话续接，无法验证登录、额度或服务 |
| `test:automation` | 记忆、手动任务与真实定时器，可能需要等到下一个整分钟 |
| `test:media-offline` | 运行媒体相关的前后端测试样例，无在线出图 |

### 需要额外条件的验收

- **真实浏览器和桌面**。已具备 Playwright 对应的 Chromium 及图形桌面时，运行 [`npm run test:workbench`](agents.md#验证真实工作台)。它在隔离端口串行启动 Web 和桌面，核验真实工作台、跨端重开与导出。
- **品牌检查**。全量构建后单独运行 `npm run test:brand`。该命令也占用临时实例端口，请和工作台测试串行运行。它使用临时项目及内存登录服务，检查浏览器和 Electron 的页面标题、可见文字、提示和辅助标签，截图保存在 `acceptance/brand/`。外链内容、图片内嵌文字和个人项目需另行核对。
- **三维主页示例**。完整构建会运行 [模型预处理](../scripts/showcase.mjs)。只改模型时可从根目录单独执行 `node scripts/showcase.mjs`。它用已安装的 Three.js 解码内置模型，在示例的 `assets/geometry/models.js` 写入可重复生成的数据，不访问 CDN。预览保留原有沙箱限制。
- **账号服务**。见[登录服务与 Google 公钥刷新](../services/auth/README.md)。本机开发和构建不会上传登录服务或修改线上 OAuth 配置。
- **会写入运行实例**。先用专用工作副本和空数据目录启动常规服务，再按需执行 `npm run test:app`、`npm run test:flows`。这些脚本指向 17573，可能创建、修改、清理测试项目。桌面导出用 `npm run test:desktop`，需要真实 Electron 窗口。
- **需要上游对照目录**。`npm run test:inventory` 和 `npm run test:chat-audit` 要求仓库旁有对应版本的 `../open-design/`，并会写入本机 `acceptance/`。仅做普通构建和离线测试可以跳过。
- **需要已有验收素材**。`npm run test:visual` 读取本地截图重算对比报告。它不会启动应用或采集新截图。历史运行证据、会话原文及私人工作区截图不随源码分发。
- **需要真实用户环境**。只有在获准使用相应服务与数据后才验证在线模型、媒体、协作或外部 CLI。可按[使用指南](usage.md#插件与技能)分别验证显式插件、独立技能、默认自动路由、与 Plan 同轮调用。记录选中项、工具读取、实际文件和重开结果。声明服务限制时区分未配置、未运行与运行失败。

工作区中保留的 `design/packages/dsh-runtime` 用于外部 DSH 的连接组件，并提供宿主通信类型。它锁定的 0.1 系列依赖可能提示 peer 版本不匹配。内置模型直接使用 `harness/` 的 0.3.0-rc.4 源码。不要为了压制警告而放宽版本或批准全部安装脚本。

## 常见构建问题

| 症状 | 处理方式 |
| --- | --- |
| 找不到 `.local/host.mjs`、`.local/agents.mjs` 或 `harness-web.mjs` | 确认位于根目录。完成 `pnpm install --frozen-lockfile` 后执行 `npm run build`。仅运行 `build:host` 会跳过浏览器内核和桌面编译 |
| Corepack 报离线或 pnpm 版本不符 | 在根目录先确认 pnpm 10.33.2 可执行，再构建 |
| Electron 的 `node install.js` 报 `ETIMEDOUT` | Electron 会从 GitHub Releases 另取平台二进制。如果终端已有可用的 `HTTP_PROXY` 或 `HTTPS_PROXY`，在根目录执行 `ELECTRON_GET_USE_PROXY=1 pnpm install --frozen-lockfile`。保留 TLS 和下载校验 |
| `Desktop dependencies are missing` | 检查 Electron 下载和安装脚本是否完成，确认 `path.txt` 指向可执行文件。不要手工伪造标记 |
| SQLite 原生模块无法加载 | 对齐 Node 版本和 CPU 架构，再执行 `pnpm --filter @open-design/daemon rebuild better-sqlite3`。没有匹配的预编译件时需要本机编译工具链 |
| TypeScript 或 esbuild 导入失败 | 检查是否跳过开发依赖。根目录提供 [类型检查脚本](../scripts/check-profile.mjs) 使用的 TypeScript、Node 类型和构建工具。若缺失 Harness 源码，核对 [路径映射](../harness/tsconfig.base.json) 和对应的入口依赖 |
| Web 构建报告 `Cordis import branches changed` | 检查 [Web 打包脚本](../src/web/build.mjs) 与 Harness 中的加载器。浏览器构建只保留内部模块加载逻辑。上游分支结构变化后需同步更新识别条件并重跑客户端测试 |
| 收到 401、403、目录校验错误 | 检查实例、端口、工作副本和桌面鉴权状态。保留鉴权与目录核对，使用对应的 Web 实例或受支持的桌面入口 |
| 临时实例端口被占 | 等同组测试完成，再查看占用端口的进程和所属实例。不要停止其他工作区的服务 |
