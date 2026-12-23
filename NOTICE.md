# openhouse 的来源与修改说明

openhouse 是独立的集成工程。仓库按需保留两个上游项目的源码、许可与第三方说明，便于从同一份检出构建和检查行为。下列版本来自随附源码清单。来源为源码快照，未对上游提交号作推断。

| 目录 | 上游和快照版本 | 许可与说明 |
| --- | --- | --- |
| [design/](design/) | [nexu-io/open-design](https://github.com/nexu-io/open-design) · [0.27.4](design/package.json) | [Apache License 2.0](design/LICENSE) · [上游介绍](design/README.md) |
| [harness/](harness/) | [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness) · [0.3.0-rc.4](harness/package.json) | [MIT](harness/LICENSE) · [第三方说明](harness/THIRD_PARTY_NOTICES.md) · [上游介绍](harness/README.md) |

上游文档中的官方应用、下载、账号、支持渠道与发布流程归各自项目所有。openhouse 的使用与构建以[根目录 README](README.md)为准。随附的插件、字体、示例、第三方库和素材可能有各自的许可或归属说明，例如 [dom-to-pptx](design/apps/desktop/vendor/dom-to-pptx/LICENSE)。以上上游许可分别适用于相应材料。

## 集成改动

- 根目录新增独立宿主、离线模板、模型与工具适配、桌面启动器、构建与验收脚本和使用文档。
- 交互式主页示例的三维字标来自 openhouse 的 SVG。构建时使用 Web 已锁定的 Three.js 依赖中的 [Google Draco](https://github.com/google/draco) 解码器预处理三维素材。预览直接加载模型数据。
- Harness 保留运行和类型依赖图中的 TypeScript，裁剪了上游应用、工程清单、路径映射和独立构建流程。浏览器构建排除仅用于 Node 的动态加载分支。客户端、桌面和任务控制器由根构建统一集成，相关的 openhouse profile 位于 [src/profile/](src/profile/)。
- OpenDesign 产品包已纳入根工作区，移除了上游独立部署、打包、发布及相关测试工程。功能改动，涉及应用数据目录、运行时、模型发现与选择、工作区路由、插件与技能资源、桌面与界面行为、国际化和回归测试。
- 源码快照不含本地安装目录、工作区数据、临时附件、个人验收记录或生成的应用程序。构建所需的压缩依赖保留在相应上游目录。

## 初次导入时修改或新增的 OpenDesign 文件

以下相对路径对应本仓库对所用 OpenDesign 快照的改动。后续变化可通过本仓库的 Git 历史追踪。

- [design/apps/daemon/src/agent-protocol/dsh-profile/session.ts](design/apps/daemon/src/agent-protocol/dsh-profile/session.ts)
- [design/apps/daemon/src/agent-protocol/dsh-profile/types.ts](design/apps/daemon/src/agent-protocol/dsh-profile/types.ts)
- [design/apps/daemon/src/app-config.ts](design/apps/daemon/src/app-config.ts)
- [design/apps/daemon/src/daemon-startup.ts](design/apps/daemon/src/daemon-startup.ts)
- [design/apps/daemon/src/design-systems/index.ts](design/apps/daemon/src/design-systems/index.ts)
- [design/apps/daemon/src/routes/design-systems.ts](design/apps/daemon/src/routes/design-systems.ts)
- [design/apps/daemon/src/routes/runs.ts](design/apps/daemon/src/routes/runs.ts)
- [design/apps/daemon/src/runtimes/auth.ts](design/apps/daemon/src/runtimes/auth.ts)
- [design/apps/daemon/src/runtimes/defs/deepseek-harness.ts](design/apps/daemon/src/runtimes/defs/deepseek-harness.ts)
- [design/apps/daemon/src/runtimes/env.ts](design/apps/daemon/src/runtimes/env.ts)
- [design/apps/daemon/src/server.ts](design/apps/daemon/src/server.ts)
- [design/apps/daemon/src/strategies/od-next/frozen-skill-package.ts](design/apps/daemon/src/strategies/od-next/frozen-skill-package.ts)
- [design/apps/daemon/tests/daemon-startup.test.ts](design/apps/daemon/tests/daemon-startup.test.ts)
- [design/apps/daemon/tests/design-systems/index.test.ts](design/apps/daemon/tests/design-systems/index.test.ts)
- [design/apps/daemon/tests/od-next-automatic-simple-server.test.ts](design/apps/daemon/tests/od-next-automatic-simple-server.test.ts)
- [design/apps/daemon/tests/routes/design-systems-team-mutation-guard.test.ts](design/apps/daemon/tests/routes/design-systems-team-mutation-guard.test.ts)
- [design/apps/daemon/tests/strategies/od-next/frozen-skill-package.test.ts](design/apps/daemon/tests/strategies/od-next/frozen-skill-package.test.ts)
- [design/apps/desktop/src/main/index.ts](design/apps/desktop/src/main/index.ts)
- [design/apps/web/src/App.tsx](design/apps/web/src/App.tsx)
- [design/apps/web/src/components/CommunityMark.tsx](design/apps/web/src/components/CommunityMark.tsx)
- [design/apps/web/src/components/DesignFilesPanel.tsx](design/apps/web/src/components/DesignFilesPanel.tsx)
- [design/apps/web/src/components/DesignSystemFlow.tsx](design/apps/web/src/components/DesignSystemFlow.tsx)
- [design/apps/web/src/components/EntryNavRail.tsx](design/apps/web/src/components/EntryNavRail.tsx)
- [design/apps/web/src/components/EntrySettingsMenu.tsx](design/apps/web/src/components/EntrySettingsMenu.tsx)
- [design/apps/web/src/components/EntryShell.tsx](design/apps/web/src/components/EntryShell.tsx)
- [design/apps/web/src/components/InlineModelSwitcher.tsx](design/apps/web/src/components/InlineModelSwitcher.tsx)
- [design/apps/web/src/components/SettingsDialog.tsx](design/apps/web/src/components/SettingsDialog.tsx)
- [design/apps/web/src/i18n/locales/ar.ts](design/apps/web/src/i18n/locales/ar.ts)
- [design/apps/web/src/i18n/locales/de.ts](design/apps/web/src/i18n/locales/de.ts)
- [design/apps/web/src/i18n/locales/en.ts](design/apps/web/src/i18n/locales/en.ts)
- [design/apps/web/src/i18n/locales/es-ES.ts](design/apps/web/src/i18n/locales/es-ES.ts)
- [design/apps/web/src/i18n/locales/fa.ts](design/apps/web/src/i18n/locales/fa.ts)
- [design/apps/web/src/i18n/locales/fr.ts](design/apps/web/src/i18n/locales/fr.ts)
- [design/apps/web/src/i18n/locales/hu.ts](design/apps/web/src/i18n/locales/hu.ts)
- [design/apps/web/src/i18n/locales/id.ts](design/apps/web/src/i18n/locales/id.ts)
- [design/apps/web/src/i18n/locales/it.ts](design/apps/web/src/i18n/locales/it.ts)
- [design/apps/web/src/i18n/locales/ja.ts](design/apps/web/src/i18n/locales/ja.ts)
- [design/apps/web/src/i18n/locales/ko.ts](design/apps/web/src/i18n/locales/ko.ts)
- [design/apps/web/src/i18n/locales/pl.ts](design/apps/web/src/i18n/locales/pl.ts)
- [design/apps/web/src/i18n/locales/pt-BR.ts](design/apps/web/src/i18n/locales/pt-BR.ts)
- [design/apps/web/src/i18n/locales/ru.ts](design/apps/web/src/i18n/locales/ru.ts)
- [design/apps/web/src/i18n/locales/th.ts](design/apps/web/src/i18n/locales/th.ts)
- [design/apps/web/src/i18n/locales/tr.ts](design/apps/web/src/i18n/locales/tr.ts)
- [design/apps/web/src/i18n/locales/uk.ts](design/apps/web/src/i18n/locales/uk.ts)
- [design/apps/web/src/i18n/locales/zh-CN.ts](design/apps/web/src/i18n/locales/zh-CN.ts)
- [design/apps/web/src/i18n/locales/zh-TW.ts](design/apps/web/src/i18n/locales/zh-TW.ts)
- [design/apps/web/src/i18n/types.ts](design/apps/web/src/i18n/types.ts)
- [design/apps/web/src/lib/community-links.ts](design/apps/web/src/lib/community-links.ts)
- [design/apps/web/src/providers/registry.ts](design/apps/web/src/providers/registry.ts)
- [design/apps/web/src/utils/visibleAgents.ts](design/apps/web/src/utils/visibleAgents.ts)
- [design/apps/web/tests/components/EntryNavRail.social-icons-only.test.tsx](design/apps/web/tests/components/EntryNavRail.social-icons-only.test.tsx)
- [design/apps/web/tests/components/EntrySettingsMenu.language.test.tsx](design/apps/web/tests/components/EntrySettingsMenu.language.test.tsx)
- [design/apps/web/tests/components/EntryShell.onboarding.test.tsx](design/apps/web/tests/components/EntryShell.onboarding.test.tsx)
- [design/apps/web/tests/components/InlineModelSwitcher.test.tsx](design/apps/web/tests/components/InlineModelSwitcher.test.tsx)
- [design/apps/web/tests/components/SettingsDialog.execution.test.tsx](design/apps/web/tests/components/SettingsDialog.execution.test.tsx)
- [design/apps/web/tests/components/WorkspaceTabsBar.test.tsx](design/apps/web/tests/components/WorkspaceTabsBar.test.tsx)
- [design/apps/web/tests/lib/community-links.test.ts](design/apps/web/tests/lib/community-links.test.ts)
- [design/apps/web/tests/providers/project-workspace-transport-scope.test.ts](design/apps/web/tests/providers/project-workspace-transport-scope.test.ts)
- [design/apps/web/tests/utils/visibleAgents.test.ts](design/apps/web/tests/utils/visibleAgents.test.ts)
- [design/packages/contracts/src/analytics/events/ui-click.ts](design/packages/contracts/src/analytics/events/ui-click.ts)
- [design/packages/contracts/src/analytics/events/workspace.ts](design/packages/contracts/src/analytics/events/workspace.ts)
- [design/packages/dsh-runtime/src/protocol.ts](design/packages/dsh-runtime/src/protocol.ts)
- [design/tools/dev/src/index.ts](design/tools/dev/src/index.ts)
