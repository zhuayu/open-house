# Harness 源码维护

遵循[仓库开发约定](../AGENTS.md)和[本目录说明](README.md)。这是按依赖图保留的上游源码子集。不要在此安装依赖或引入第二个应用工作区。

- 产品行为优先通过根目录的适配层调整。升级上游时，连同类型依赖、版本信息和许可一起核对，保持原有路径，并按需更新 tsconfig.base.json。
- 阅读[架构](docs/architecture.md)、[核心规范](docs/core-guidelines/README.md)与[防御性编程](docs/defensive-patterns/README.md)。涉及会话格式时保留既有数据，核对[版本规则](docs/session-format-status.md)和[持久化类型变更](docs/cookbook/reviewing-persistence-type-changes.md)。
- 执行根目录的来源核对、全量构建、测试和真实工作台验收。不要将本机账号、配置、运行日志或项目内容写入此目录。
