# DeepSeek Harness 源码子集

本目录固定在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 源码快照 0.3.0-rc.4。Open House 的构建直接引用这里的 TypeScript 和 [模块路径](tsconfig.base.json)，从[仓库根目录](../README.md)统一安装依赖。上游完整发行版的 CLI、桌面产品、插件商店和独立工作区不随本目录分发。

| 用途 | 入口 |
| --- | --- |
| 宿主与插件生命周期 | [Cordis](vendor/cordis/src/)、[工作区宿主](../src/host.mjs) |
| 浏览器内核 | [bootClient](packages/client/web/src/boot-client.ts)、[模块注册](packages/client/modules/src/client/)、[工作台适配](../src/web/kernel.ts) |
| Electron 应用 | [实例锁](apps/desktop/src/single-instance.ts)、[启动与关闭](apps/desktop/src/backend-controller.ts)、[窗口适配](../design/apps/desktop/src/main/desktop-owner.ts) |
| 对话与任务 | [作业注册表](../src/agents/runtime.ts)、[AgentLoop 与会话工具](../src/runtime/kernel.ts)、[模型入口](../src/profile/main.ts) |

## 检查来源

在根目录运行以下命令。最后一行仅在本机已有相同版本的只读参考源码时使用。

```sh
npm run audit:harness
npm run build
npm test
npm run audit:harness -- ../deepseek-harness-master
```

检查包含类型依赖、桌面编译入口和 Web 构建别名。传入参考路径后还会逐字节比较 TypeScript 源文件。路径映射与根清单经过精简，产品适配代码在本目录之外。浏览器构建在内存中排除 Node 文件加载器的回退分支。

阅读[集成架构](../docs/architecture.md)、[上游架构背景](docs/architecture.zh.md)、[安全说明](SAFETY.zh.md)、[MIT 许可](LICENSE)及[第三方声明](THIRD_PARTY_NOTICES.md)。上游文档可能提及未随本项目分发的模块。
