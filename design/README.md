# Open House 产品层

本目录基于 [OpenDesign](https://github.com/nexu-io/open-design) 0.27.4，保留 [Apache-2.0 许可](LICENSE)。启动、安装与备份请看[仓库首页](../README.md)。所有命令均从仓库根目录执行。

| 工作内容 | 代码或资源 |
| --- | --- |
| 页面、聊天、预览、设置 | [Web](apps/web/src/)、[共享组件](packages/components/) |
| Electron 窗口、登录、导出 | [桌面主进程](apps/desktop/src/main/) |
| 项目、消息、文件、Agent 协议 | [daemon](apps/daemon/src/)、[共享契约](packages/contracts/) |
| 设计内容 | [插件](plugins/)、[技能](skills/)、[设计系统](design-systems/)、[模板](design-templates/)、[工艺规范](craft/) |
| 扩展 | [浏览器剪藏](clipper/)、[Figma 插件](figma-plugin/) |

[集成架构](../docs/architecture.md)说明产品层如何使用 Harness。上游发布、安装包制作、部署工程及相关发布测试已移除。工作台的项目数据与用户偏好由本地服务管理。

扩展开发可查阅[技能协议](docs/skills-protocol.md)、[Agent 适配](docs/agent-adapters.md)和[提示词组合](docs/prompt-composition.md)。
