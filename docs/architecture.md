# Open House 架构

[返回 README](../README.md) · [DeepSeek Harness 架构原文](../harness/docs/architecture.zh.md) · [OpenDesign 的 Agent 协议](../design/apps/daemon/src/agent-protocol/README.md)

Open House 用 DeepSeek Harness 的 Cordis 组装启动环境，用 OpenDesign 的 Web、Electron 和本地守护进程管理项目。选择 **DeepSeek Harness** 时，模型调用、工具执行和会话事件由 Harness 的 `AgentLoop` 驱动。选择 **Codex** 或 **Claude Code** 时，同一个守护进程调用对应 CLI，由 CLI 自己管理模型、工具与登录状态。

这一区分直接影响调试。例如，所有 Agent 都看不到项目文件时，先查守护进程的项目路径。只有内置 Harness 读不到文件时，再查它的文件工具和路径检查。

## 进程与职责

```mermaid
flowchart TB
    Host["Open House 启动器 · Cordis"] --> Dev["OpenDesign tools-dev"]
    Dev -->|启动与管理| Daemon["本地 daemon · Express"]
    Dev --> Web["Next.js Web"]
    Dev -->|桌面模式| Shell["Electron"]
    Shell -->|加载| Web
    Browser["浏览器"] --> Web
    Web <-->|HTTP / SSE| Daemon
    Daemon --> DB[("SQLite")]
    Daemon <-->|项目与预览| Files["工作区文件"]
    Daemon -->|profile JSONL| DSH["内置 Harness · AgentLoop"]
    Daemon -->|默认 JSON-RPC| Codex["Codex app-server"]
    Daemon -->|stream-json| Claude["Claude Code"]
    Daemon -->|项目 BYOK| OC["OpenCode"]
    OC --> API["用户配置的 API 服务"]
    DSH --> Template["离线模板"]
    DSH --> Local["本机兼容模型"]
    DSH --> DeepSeek["DeepSeek API"]
```

图中列出主要路径。其他本地 Agent 由 [运行时注册表](../design/apps/daemon/src/runtimes/registry.ts) 管理。Web 的 API 代理、桌面端与后台服务之间的通信分别见 [Web 服务](../design/apps/web/sidecar/server.ts) 和 [Electron 主进程](../design/apps/desktop/src/main/index.ts)。

### 启动与关闭

根目录的 [npm 脚本](../package.json) 启动已构建的宿主。[宿主源码](../src/host.mjs) 按顺序将三个插件挂载到同一个 Cordis `Context`，每一步都从上一步取得依赖。

| Cordis 插件 | 提供的服务 | 职责 |
| --- | --- | --- |
| `house-workspace` | `houseWorkspace` | 创建运行目录，筛选环境变量，设置本机监听地址。仅在配置文件缺失时写入默认 Agent 和离线模型 |
| `house-harness` | `houseAgentEnv` | [初始化内置 profile 标记](../src/profile/setup.mjs)，设置 `DSH_HOME`、`DSH_BIN` 和 `OPEN_HOUSE_DSH`，按启动参数传递模型配置 |
| `house-sidecars` | `houseRun` | 在 `design/` 中调用 [tools-dev](../design/tools/dev/src/index.ts)，指定实例命名空间，关闭自动加载环境文件 |

`npm run web` 启动守护进程和 Web。`npm start` 在这两个服务之上启动 Electron。常规实例的 Web 和 daemon 分别监听 `127.0.0.1:17573` 和 `127.0.0.1:17456`。宿主命令完成后释放自己的 Cordis 上下文，已启动的服务仍由 tools-dev 管理。用 `npm run status` 确认状态，用 `npm stop` 停止服务。修改宿主传入的模型配置后需停止再启动，刷新浏览器只会重载页面。

[宿主构建脚本](../scripts/build.mjs) 与 [profile 构建脚本](../src/profile/build.mjs) 使用 `harness/tsconfig.base.json` 将仓库内 Harness 源码打包成 Node 24 模块。内置 profile 直接用 TypeScript 注册所需插件。运行 Open House 无需另启 Harness 自带的 Web 应用。

## 从一条消息到项目文件

以在原型项目中选用本地 Agent 为例，页面、守护进程和 Agent 各自持有不同的标识。

```mermaid
sequenceDiagram
    participant UI as 项目页面
    participant D as 守护进程
    participant A as 选定的 Agent
    participant F as 项目工作区
    UI->>D: POST /api/runs
    D->>D: 校验项目和会话，解析插件、技能和附件
    D-->>UI: 返回 run ID
    UI->>D: GET /api/runs/{id}/events
    D->>A: 传入工作目录、提示和可用的会话标识
    loop 本轮执行期间
        A-->>D: 文本、工具调用或工具结果
        D-->>UI: SSE 事件
        opt Agent 需要读写文件
            A->>F: 调用各自的文件工具
        end
    end
    A-->>D: 最终状态
    D-->>UI: 完成、失败或取消
    UI->>D: 重新读取文件列表和预览
    D->>F: 读取实际文件
    D-->>UI: 文件内容
```

这是各方的逻辑关系。事件订阅和子进程启动可并行进行。具体请求由 [运行路由](../design/apps/daemon/src/routes/runs.ts) 接收，[守护进程](../design/apps/daemon/src/server.ts) 决定如何启动 Agent 并转换事件。

- **项目 ID** 确定工作区。**对话 ID** 区分同一项目下的多段聊天。
- **运行 ID** 标识一次后台执行。页面用它订阅事件，或发送 `POST /api/runs/:id/cancel`。OD Next 可以分阶段推进任务，排查时还要查看[任务协调逻辑](../design/apps/daemon/src/strategies/od-next/coordinator.ts)。
- **Agent 会话 ID** 由具体运行时使用。例如 Codex 的 thread ID 可以让下一轮接续已有线程。重新打开页面看到聊天记录，只说明应用能恢复消息。验证模型上下文还需检查下一轮的恢复事件。

[项目对话](../design/apps/web/src/components/ProjectView.tsx) 的自备密钥模式（BYOK）使用 [byok-opencode 运行时](../design/apps/daemon/src/runtimes/defs/byok-opencode.ts)。页面检查协议和本机 OpenCode 可用性，将本次提供方配置和历史交给守护进程。OpenCode 向配置的服务请求模型并执行项目工具。此项目路径当前不支持 Bedrock。验收时应确认模型调用、文件写入与预览三项都成功。

## DeepSeek Harness 的执行路径

### 选择模型

[运行时定义](../design/apps/daemon/src/runtimes/defs/deepseek-harness.ts) 用 `--version`、`--profile open-design --probe` 和 `--profile open-design --models` 探测版本、协议和模型目录。这些操作可离线完成。模型出现在列表中只能证明本地发现成功。

| 内置 Harness 的选择 | 由谁执行 | 实际能力与前提 |
| --- | --- | --- |
| 未指定、`default`、`local/template` | [离线适配器](../src/local/index.ts) | 启动参数追加 `--local-template`。[分发脚本](../src/profile/dsh) 清除 DeepSeek 密钥变量，进入确定性的模板流程。通过 `render_template` 工具生成 HTML，保留草稿和修订号 |
| `local-openai/<模型 ID>` | [本机 Chat Completions 适配器](../src/profile/local-openai.ts) | 可在 [Agent 设置](../design/apps/daemon/src/app-config.ts) 保存服务地址和模型后重新扫描，也可在启动时同时设置 `OPEN_HOUSE_LOCAL_BASE_URL` 和 `OPEN_HOUSE_LOCAL_MODEL`。地址限带端口的 HTTP 回环地址，路径为 `/v1`。服务须允许免密调用，工具与视觉能力取决于模型 |
| `deepseek-official/<模型 ID>` | [Harness 模型运行时](../src/profile/runtime.ts) | 显式选择目录中的 DeepSeek 模型后才会走官方服务。需要 `OPEN_HOUSE_DEEPSEEK_API_KEY`，未配置时报 `MISSING_CREDENTIAL` |

离线模板也会经过 Harness 的会话、工具和 AgentLoop。它可以验证离线编辑与状态恢复。要验证真实推理，需要选择具体模型并检查返回内容。模型服务报错时不会自动改用离线模板。

### 一次执行的协议

[daemon 端](../design/apps/daemon/src/agent-protocol/dsh-profile/session.ts) 与 [profile 入口](../src/profile/main.ts) 使用 [v1 JSONL 协议](../design/packages/dsh-runtime/src/protocol.ts)，每行一个 JSON 对象。这里的 `type` 和 `request_id` 属于该协议，调试时应与 Codex 的 JSON-RPC 消息分开解析。

1. daemon 在项目工作目录启动 `dsh --profile open-design --stdio`。子进程发送 `ready`，daemon 发送包含 `cwd`、提示、模型及可选 `resume_session_id` 的 `execute`。
2. 模型运行时校验工作目录和路由，为这次执行创建 Cordis 上下文。它注册 LLM 适配器、会话存储、系统提示、工具、Agent 注册表和 [AgentLoop](../harness/packages/core/agent-loop/)，创建或恢复 Agent。
3. `session` 帧报告会话 ID 和恢复标志。Harness 的 `agent/assistant-stream` 与 `session/event` 事件按需转换为 `text`、`thinking`、`tool_call`、`tool_result` 和 `usage` 帧。daemon 再把事件传给前端。
4. 每个 profile 子进程处理一次 `execute`。同一请求的 `cancel` 可触发中止。正常结束时，运行时保存状态、释放资源并发送 `result`。再次发送消息时会启动新的子进程，使用会话 ID 接续上下文。

### 工具与输入边界

- [项目文件工具](../src/profile/files.ts) 提供 `list_files`、`search_files`、`read`、`write` 与 `edit`。[路径检查](../src/profile/project-paths.ts) 限定可见的普通项目文件，拒绝越界路径、隐藏目录和符号链接。`task-input:` 引用只读。内置模型没有通用 Shell 工具。
- [资源工具](../src/profile/resources.ts) 可检索并读取仓库随附的设计系统、设计模板和技能。项目中隐藏的 `.od-skills` 目录受上述路径检查限制，所以 Codex 能直接读到的文件，内置模型未必能通过项目 `read` 工具读取。
- [本轮图片](../src/profile/local-images.ts) 和 [本机 MCP](../src/profile/local-mcp.ts) 仅接入显式选定的本机模型。MCP 服务需要在应用中启用并由 `OPEN_HOUSE_LOCAL_MCP_IDS` 选中。适配器最多接入 8 个免密回环 HTTP 服务，使用 `/mcp` 上的 JSON-RPC，筛选声明只读且未标为破坏性或开放世界的工具。服务自身是否遵守声明仍需使用者确认。

## Codex、Claude Code 与插件

[子进程环境](../design/apps/daemon/src/runtimes/env.ts) 按 Agent 分配。常规非沙箱运行可让 Codex 和 Claude Code 查找现有登录目录，CLI 自行处理认证。宿主启动前设置 `OPEN_HOUSE_ISOLATE_CLI=1` 可关闭这项默认复用。用户显式配置的 CLI 目录仍可能生效。内置模式跳过守护进程对 Codex 配置文件的自动规范化。外部 CLI 的工具、授权策略和数据发送范围仍由各自的配置决定。

| 选中 Agent | 传输与恢复 |
| --- | --- |
| [Codex](../design/apps/daemon/src/runtimes/defs/codex.ts) | 默认启动 `codex app-server`，通过 [JSON-RPC 会话](../design/apps/daemon/src/agent-protocol/codex-app-server/session.ts) 执行 `thread/start` 或 `thread/resume`，再发 `turn/start`。兼容路径支持 `exec --json` 和 `exec resume` |
| [Claude Code](../design/apps/daemon/src/runtimes/defs/claude.ts) | 使用 `stream-json` 读取运行事件，创建时可指定 `--session-id`，续聊时传 `--resume` |

### 同一轮中谁负责加载什么

| 机制 | 负责方 | 示例与判断依据 |
| --- | --- | --- |
| Cordis 插件 | 宿主或 Harness | 向对应的 `Context` 注册服务，作用域随该上下文释放 |
| OpenDesign 场景插件 | daemon | 对显式选择的 [Web 原型插件](../design/plugins/_official/examples/web-prototype/)，核对实际使用的插件快照、`audience` 参数、`assets/template.html` 和 `references/layouts.md` |
| OpenDesign 独立技能 | daemon 的 OD Next 策略 | 例如 [card-twitter](../design/skills/card-twitter/)，任务开始时冻结 `SKILL.md` 和可用的附属文件，使同一任务各阶段使用相同内容 |
| Codex 自有插件或技能 | Codex CLI | 例如在已启用 Plan 的环境中，提示里的 `$plan:plan` 由 Codex 解析。需检查相应工具记录、技能说明读取和计划输出 |

Open House 在两处处理容易丢失的资源。第一，[运行路由](../design/apps/daemon/src/routes/runs.ts) 区分用户主动选择的 `example-web-prototype` 和自动带入的默认快照。显式选择保留插件参数及其资源，符合 OD Next 条件的自动默认项目仍可走 `od-next-strategy`。第二，[技能快照](../design/apps/daemon/src/strategies/od-next/frozen-skill-package.ts) 优先收集明确引用的文件，剩余文件数和字节预算足够时，再收录目录技能同级的 `example.md`。这解释了为何部分技能即使在目录中可见，也可能没有附带示例。

**验收时按三个层次取证。** 先确认页面选中了目标插件或技能，再核对该次运行的快照和已准备的资源，最后查看 Agent 是否实际读取文件，并检查产物是否使用了仅存在于资源或插件参数中的内容。与 Plan 同轮时分别检查设计产物和计划文件。只看“运行成功”无法判定每个扩展都被调用。

## 恢复、隔离与排查

| 现象 | 优先检查 |
| --- | --- |
| 重开项目后没有对话或产物 | [SQLite 数据模型](../design/apps/daemon/src/db.ts) 中的项目、对话、消息关系，以及工作区的实际文件。目录归属和导入外部文件夹的例外见 [daemon 数据目录约定](../design/AGENTS.md#daemon-data-directory-contract) |
| 消息可见，但下一轮没有延续上下文 | 对照运行时、会话 ID、工作目录和恢复标志。内置模型以文件锁串行访问会话，原子保存路由、会话头和事件。切换提供方，或更换本机模型、服务地址时应新建会话，避免把原历史送给另一个服务 |
| 能列出 Agent，但发消息失败 | 区分发现、启动、认证、模型响应和工具结果。优先核对运行时返回的错误码，勿将密钥、请求体或完整私有对话写入日志 |
| 只有自动化环境找不到已登录的 CLI | [宿主测试模式](../src/host.mjs) 使用独立命名空间、运行目录和端口，默认不复用个人 CLI 目录，也不传入常规实例的模型密钥或本机模型地址 |

### 修改后如何选择验证范围

| 修改点 | 可读的测试用例 | 能证明什么 |
| --- | --- | --- |
| Harness 生命周期和离线创作 | [最小可行性](../tests/feasibility.ts)、[离线模板](../tests/local.mjs) | 使用确定性输入检查 AgentLoop、流式解析、文件与会话恢复 |
| 模型和环境变量分发 | [模型路由](../tests/routing.mjs)、[CLI 目录](../tests/cli-home.mjs) | 默认离线、指定模型的启动参数、不同 Agent 间的环境隔离 |
| 文件与本机扩展 | [工具范围](../tests/tools.mjs)、[本机模型](../src/profile/tests/local-openai.test.mjs)、[MCP 路由](../tests/mcp-routing.mjs) | 受控条件下的路径检查、协议兼容与工具筛选 |

这些测试能定位实现层面的回归。验证某个真实账号或模型时，还应在获准的环境中以无敏感内容完成新建、修改、重开、续聊，并同时核对会话事件与文件内容。
