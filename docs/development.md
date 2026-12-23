# 构建、调试与验收

[返回首页](../README.md) · [日常使用](usage.md) · [架构与协议](architecture.md) · [Agent 接口示例](agents.md)

本文说明怎样从检出源码走到一次可复现的本机验证。命令从仓库根目录执行，采用 POSIX shell 语法。

## 环境与依赖

| 组件 | 建议或锁定版本 | 用途 |
| --- | --- | --- |
| Git、Node.js 与 npm | Node.js 24.22.3 | 根目录为 ESM，构建目标为 Node 24。此版本同时符合两个上游工作区的引擎约束 |
| pnpm | 10.33.2 | 负责 [design 工作区](../design/package.json) 和其中的原生构建。使用 `design/pnpm-lock.yaml` |
| npm 依赖 | [package-lock.json](../package-lock.json) | 根目录的 Zod 与 eventsource-parser。用 `npm ci` 保持可复现 |
| 前端与桌面 | Next.js 16.2.6、React 18.3.1、Electron 41.3.0 | Web、桌面主进程、预览与导出 |
| 数据与编译 | better-sqlite3、esbuild、TypeScript | SQLite 原生绑定、宿主打包、应用编译和类型检查 |
| [Harness 工作区](../harness/package.json) | 0.3.0-rc.4，独立开发使用 pnpm 11.28.5 | 根构建直接引用所需源码。仅在维护上游工作区自身时按其说明准备独立依赖 |

已验证的集成环境是 macOS Apple Silicon。建议在本机文件系统上检出，保留 Git 可执行位和符号链接。本项目使用 POSIX 启动脚本，Finder 启动器仅适用于 macOS。Linux 和 Windows 原生环境尚未完成同等验收，不能依据上游平台清单推断本仓库的支持情况。

## 首次构建

```sh
node --version
npm --version
npm ci
(
  cd design || exit 1
  pnpm --version && pnpm install --frozen-lockfile
)
npm run build
```

逐步执行，某一步报错先解决再继续。首次安装通常需要网络，以便下载锁文件依赖、Electron 和原生预编译件。使用 Corepack 时，请先确保 `design/` 中的 `pnpm --version` 返回 `10.33.2`。构建脚本会禁止 Corepack 临时联网。使用默认 pnpm 布局、完整开发依赖和仓库允许的安装脚本。无需另行克隆两个上游工程。

[全量构建](../scripts/rebuild.mjs) 分四步完成。

1. 检查 `design/apps/desktop/node_modules/electron/path.txt`。Web 和桌面共用此入口。
2. 在 `design/` 执行 [bootstrap](../design/scripts/postinstall.mjs)，展开压缩的 PPTX 依赖，检查 SQLite 绑定，编译共享包、daemon 和管理工具。
3. 编译桌面主进程、Web sidecar 与 Next.js 服务端构建。脚本设置 `OD_WEB_OUTPUT_MODE=server`。
4. [打包宿主](../scripts/build.mjs) 和 [Harness profile](../src/profile/build.mjs)。esbuild 使用 [Harness 路径表](../harness/tsconfig.base.json)，将选中的源码及依赖打入 `.local/`，并将 OpenDesign contracts 指向仓库中的 TypeScript 入口。

构建后启动 `npm start` 或 `npm run web`，再执行 `npm run status`。两种模式共用命名空间。同一工作副本要切换模式或重建前先等正在运行的任务结束，执行 `npm stop`。

### 哪些改动需要重建

| 改动 | 建议执行 | 检查点 |
| --- | --- | --- |
| 根目录说明、纯文档 | 核对相对路径和示例命令 | 新检出中链接仍然有效 |
| `src/host.mjs`、`src/local/`、`src/profile/`、被引用的 Harness 模块 | `npm run build:host`，重新启动 | `.local/host.mjs`、`.local/local.mjs`、`.local/dsh-work/bin/profile.mjs` |
| `design/apps/`、共享包、进程管理工具 | `npm run build`，重新启动 | 桌面与 Web 加载新构建，daemon 接口匹配 |
| 依赖清单或锁文件 | 先按所属工作区恢复依赖，再全量构建 | 不同工作区的包管理器和锁文件各自独立 |
| macOS Finder 启动器 | 在已具备 Xcode 命令行工具时执行 `npm run build:launcher` | 根目录生成 `Open House.app`，需与仓库和构建产物一起使用 |

macOS 的 [命令文件](../Open%20House.command) 和 [Finder 启动器](../src/macos/launcher.m) 可能无法继承终端里的版本管理器环境。使用 nvm 等工具时优先从选好 Node 版本的终端启动。若仓库已有 `.local/node-v24.22.3-darwin-arm64/bin/node`，宿主优先使用它。仓库不分发该二进制。

## 运行目录和端口

| 范围 | Web / daemon | 数据与日志 |
| --- | --- | --- |
| 日常应用 | `17573` / `17456` | `.local/runtime/` 和 `design/.tmp/tools-dev/open-house/logs/` |
| [临时测试实例](../tests/sandbox.mjs) | `17574` / `17457` | `.local/qa-<id>/` 和 `design/.tmp/tools-dev/house-qa-<id>/` |

两个检出目录的默认实例会共用进程命名空间。日常应用运行期间，请先按[第二份副本的操作步骤](agents.md#在第二份副本中验收)设置测试 ID，让启动、检查、停止与重开均指向独立实例。

- `data/app-config.json` 记录应用设置。宿主只在文件不存在时写入首次默认值。项目索引、会话和项目文件归属详见[数据目录约定](../design/AGENTS.md#daemon-data-directory-contract)。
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

构建完成后，下面这组命令不需要真实模型账号。逐条运行，保留失败命令和第一条有效错误。

```sh
npm run typecheck
npm test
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
| `typecheck` | 检查根 `src/` 下的 TypeScript 和宿主语法。各上游工作区有独立的类型检查 |
| `npm test` | 重建宿主，验证 Cordis 和 AgentLoop 最小流程、离线模板、文件边界、会话、CLI 环境和本机工具 |
| `test:provider-stub` | 验证 profile 协议和默认路由，使用模拟提供方 |
| `first-project.mjs`、`test:chat` | 在临时实例跑两轮真实离线模板。前者核验原稿和改稿预览，后者还回读固定消息样例 |
| `test:connected` | 回环模拟模型和 MCP 服务，覆盖工具调用、续聊、图片与 HTML 编辑 |
| `test:cli-project` | 使用合成的 Codex 和 Claude 协议样例验证会话续接，无法验证登录、额度或服务 |
| `test:automation` | 记忆、手动任务与真实定时器，可能需要等到下一个整分钟 |
| `test:media-offline` | 运行媒体相关的前后端测试样例，无在线出图 |

### 需要额外条件的验收

- **会写入运行实例**。先用专用工作副本和空数据目录启动常规服务，再按需执行 `npm run test:app`、`npm run test:flows`。这些脚本指向 17573，可能创建、修改、清理测试项目。桌面导出用 `npm run test:desktop`，需要真实 Electron 窗口。
- **需要上游对照目录**。`npm run test:inventory` 和 `npm run test:chat-audit` 要求仓库旁有对应版本的 `../open-design/`，并会写入本机 `acceptance/`。仅做普通构建和离线测试可以跳过。
- **需要已有验收素材**。`npm run test:visual` 读取本地截图重算对比报告。它不会启动应用或采集新截图。历史运行证据、会话原文及私人工作区截图不随源码分发。
- **需要真实用户环境**。只有在获准使用相应服务与数据后才验证在线模型、媒体、协作或外部 CLI。可按[使用指南](usage.md#插件与技能)分别验证显式插件、独立技能、默认自动路由、与 Plan 同轮调用。记录选中项、工具读取、实际文件和重开结果。声明服务限制时区分未配置、未运行与运行失败。

## 常见构建问题

| 症状 | 处理方式 |
| --- | --- |
| 找不到 `.local/host.mjs` | 确认位于根目录。首次启动先完成两处依赖安装并运行全量构建 |
| Corepack 报离线或 pnpm 版本不符 | 在 `design/` 先确认 pnpm 10.33.2 可执行，再从根目录构建 |
| npm 包已下载，但 Electron 的 `node install.js` 报 `ETIMEDOUT` | Electron 会从 GitHub Releases 另取平台二进制。如果终端已有可用的 `HTTP_PROXY` 或 `HTTPS_PROXY`，在根目录执行 `(cd design && ELECTRON_GET_USE_PROXY=1 pnpm install --frozen-lockfile)`。保留 TLS 和下载校验 |
| `Desktop dependencies are missing` | 检查 Electron 下载和安装脚本是否完成，确认 `path.txt` 指向可执行文件。不要手工伪造标记 |
| SQLite 原生模块无法加载 | 对齐 Node 版本和 CPU 架构，再在 `design/` 执行 `pnpm --filter @open-design/daemon rebuild better-sqlite3`。没有匹配的预编译件时需要本机编译工具链 |
| TypeScript 或 esbuild 导入失败 | 检查是否使用了扁平化依赖或跳过开发依赖。[类型检查脚本](../scripts/check-profile.mjs) 依赖锁定的 TypeScript 6.0.3 与 Node 类型 24.12.2 路径。更新锁文件时同步检查路径 |
| 收到 401、403、目录校验错误 | 检查实例、端口、工作副本和桌面鉴权状态。保留鉴权与目录核对，使用对应的 Web 实例或受支持的桌面入口 |
| 临时实例端口被占 | 等同组测试完成，再查看占用端口的进程和所属实例。不要停止其他工作区的服务 |
