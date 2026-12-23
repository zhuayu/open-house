# 让 Agent 操作 Open House

[返回首页](../README.md) · [代码 Agent 入口](../AGENTS.md) · [桌面操作指南](usage.md) · [运行架构](architecture.md)

本页给需要生成项目、验收交付物或写本地客户端的 Agent。工作台可以通过桌面界面操作，也可以通过本机 Web 服务创建临时示例。若任务要求验证桌面行为，请直接使用真实窗口，另行记录界面结果。

## 直接交给 Agent 的任务

以下提示可用于已经构建的工作副本。

> 先读 AGENTS.md 和 docs/agents.md。确认当前目录是 Open House，运行默认的 first-project 示例。用离线模板生成两版书店首页，核对对话、两份预览与清理结果。保留现有项目、模型配置和 CLI 登录状态。只报告实际验证过的项目。如失败，给出失败步骤、可复现命令和脱敏错误。

### 验证真实工作台

已完成构建，且机器具备可用的 Playwright Chromium 和图形桌面时，可以执行以下命令。脚本会实际打开 Electron 窗口。

```sh
npm run test:workbench
```

[验收脚本](../tests/workbench.mjs)创建独立 Web 实例，用示例接口生成和修改项目，在浏览器选回初稿。它会等服务端确认标签已经保存，再关闭 Web 实例，通过 Electron 的最近项目入口打开同一会话。它还核对两份预览、四条消息、浏览器与桌面的 Harness 激活记录，以及 PNG、PDF 和 PPTX 导出。退出后清理临时实例和数据。

测试使用本地模板，不验证在线账号。端口 17574 和 17457 由临时实例独占，与下方示例和其他隔离测试串行执行。若缺少浏览器，先报告缺项和来源，再按用户授权处理。

### 默认运行一次

确认已按 [README](../README.md#快速开始) 完成全量构建，端口 17574 和 17457 空闲。无需启动日常应用。

```sh
node docs/examples/first-project.mjs
```

[示例源码](examples/first-project.mjs) 使用内置 Node 模块和仓库的 [sandbox](../tests/sandbox.mjs)。程序启动临时 Web 与 daemon，在本地发起两轮模板任务，重新读取消息和 HTML，最后停止服务并删除本次实例。退出码为 0 时标准输出为一行 JSON。

```json
{"ok":true,"agentId":"deepseek-harness","model":"local/template","messages":4,"files":["index.html","index-2.html"],"kept":false}
```

成功表示两个任务都返回成功状态、事件中出现模板工具、消息顺序与内容正确、两份预览的标题和主色符合要求且副标题得以保留。它没有重启用户的应用，也没有测试第三方模型、真实桌面渲染或付费服务。异常中断后检查是否仍存在本次临时实例，勿清空整个 `.local/`。

### 在第二份副本中验收

如果日常应用仍在运行，请从另一份已构建的源码目录打开独立终端。先跑完上面的默认示例，再在该终端执行一次下列命令。单独启动日常应用的用户可跳过这一步。

```sh
export OPEN_HOUSE_TEST_ID=$(node -p 'require("node:crypto").randomBytes(6).toString("hex")')
echo "$OPEN_HOUSE_TEST_ID"
```

保留这个 12 位小写十六进制 ID。该终端中的 `npm start`、`npm run web`、`npm run status`、`npm stop` 和下方的两个示例命令将使用同一测试实例。Web 地址为 [http://127.0.0.1:17574/](http://127.0.0.1:17574/)，daemon 使用 17457，数据位于 `.local/qa-<ID>/`。更换终端时重新导出**原 ID**。先停止本实例再关闭终端。未设置 ID 时，停止命令会指向默认实例。

该模式适合离线验收，默认不复用个人 CLI 登录目录。它和默认示例、其他临时测试共用端口，请串行运行。测试 ID 对应的项目会保留到清理该测试目录为止。

### 保留并重新打开示例

明确需要保留示例时，先用 `npm run status` 确认当前实例状态。若尚未启动，运行 `npm run web`。已有桌面会话时先确认能否切换模式，避免打断其他任务。然后执行下列命令。

```sh
node docs/examples/first-project.mjs --keep
```

脚本校验数据目录和内置 Agent 路径，每次新建一个带随机后缀的「北岸书屋」项目。成功时会输出 `projectId`、`conversationId` 与第二版的 `url`，并将 `kept` 设为 `true`。保留模式失败后可能留下部分成果，可按输出的 ID 核对。不要为了排错直接删除已有项目。

记录这两个 ID，在同一终端重启已确认归属的示例实例。将下方的 `PROJECT_ID` 和 `CONVERSATION_ID` 替换为上一步的值。

```sh
npm stop
npm run web
node docs/examples/first-project.mjs --reopen PROJECT_ID CONVERSATION_ID
```

`--reopen` 仅通过 GET 请求检查原来的示例，成功时输出 `reopened: true`。它要求示例保留原来的四条消息。若继续改稿过，请在页面中按实际历史核对。打开输出的链接，或在首页展开左上角侧栏，从「全部项目」选择同一个书屋项目。在「设计文件」中点击缩略图，切换 `index.html` 与 `index-2.html` 比较蓝色的「北岸书屋」和绿色的「海风书局」。要验证跨端恢复，可在停止 Web 后运行 `npm start`，从桌面端再打开同一项目。

## 编写本机客户端

下面的接口针对当前仓库的 Web 版本。使用相同的本机来源，常规地址为 `http://127.0.0.1:17573`。将它们视为随版本演进的内部接口。遇到鉴权、实例归属或目录错误时停止写入，改用合法的入口。无需在代码里复制桌面会话、浏览器 Cookie 或 CLI 认证文件。

| 顺序 | 方法与相对路径 | 客户端要做的事 |
| --- | --- | --- |
| 1 | `GET /api/daemon/status` | 将 `dataDir` 的真实路径与预期工作副本比较。只记录是否匹配 |
| 2 | `GET /api/agents` | 在 `agents` 中找 `deepseek-harness`，检查 `available`、`path` 和 `models[].id` |
| 3 | `POST /api/projects` | 提交唯一 `id`、名称、初始 `conversationId`、`projectLocationId: "default"`、`conversationMode: "chat"` 与 `metadata.kind: "prototype"` |
| 4 | `POST /api/runs` | 发送下面的请求体，保存返回的 `runId`。同一会话的下一轮复用项目和会话 ID |
| 5 | `GET /api/runs/{runId}/events` | 按 SSE 持续读取文本、工具事件和结束状态。示例任务很短，脚本等待流结束再检查 |
| 6 | `GET /api/runs/{runId}` | 查看 `status`。如果网络中断，先核对原任务，避免重复创建或重复计费 |
| 7 | `GET /api/projects/{id}/conversations/{conversationId}/messages` | 检查角色顺序、消息和工具结果。长对话按实际界面核对 |
| 8 | `GET /api/projects/{id}/preview-url?file=index.html` | 校验返回的 `url` 属于本机同一项目的预览路径，再请求并检查内容 |

使用 JSON 请求体和 `Content-Type: application/json`。在 JS 中为新一轮生成三个新的 ID。重复检查既有任务时保留它的运行 ID。用户取消任务时可向 `/api/runs/{runId}/cancel` 发送 POST，再查询终态。

```js
import { randomUUID } from 'node:crypto'

// projectId 和 conversationId 来自上面的项目创建步骤。
const body = {
  projectId, conversationId,
  agentId: 'deepseek-harness',
  model: 'local/template',
  message: '做一个蓝色的品牌网站，标题为北岸书屋。',
  clientRequestId: randomUUID(),
  userMessageId: randomUUID(),
  assistantMessageId: randomUUID(),
}
```

可运行的完整调用见 [first-project.mjs](examples/first-project.mjs)。检查服务端实现可从[运行路由](../design/apps/daemon/src/routes/runs.ts)开始。扩展为长任务时请增量处理 SSE、处理取消和超时，并保留查询终态所需的 ID。只允许访问用户选定的工作区。

## 验收插件与真实 Agent

需要确认 CLI 和扩展在真实环境可用时，先明确获准的服务、合成输入和授权范围。按[界面操作步骤](usage.md#插件与技能)新建独立项目。建议分开记录以下结果。

| 用例 | 证据 |
| --- | --- |
| 默认原型 | 未显式选插件，记录默认路由及产出 |
| 显式网页原型 | 输入框标签、实际 `audience`、`assets/template.html` 和 `references/layouts.md` 的读取，以及产出的页面 |
| 独立分享卡技能 | [技能示例](../design/skills/card-twitter/example.md) 的读取记录和卡片结果 |
| 上述任一用例加 `$plan:plan` | 已有 Codex Plan 能力可用，核对设计与计划两份结果。缺少 Plan 时单列限制 |
| 重开与续聊 | 关闭后从项目列表进入，复查历史、文件和预览，再验证一条依赖上文的改稿 |

向用户交付时说明采用的入口、Agent 和模型、是否真正访问外部服务、检查了哪些文件、清理或保留了哪些项目、哪些条件仍然缺失。报告中省略凭据、私人路径和未授权的工作区内容。
