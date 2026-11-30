# ISSUE：infra 需要的跨目录改动

按 AGENTS.md 铁律 5，跨目录改动先登记在这里，改完保持可见。

## 已由基础设施 Agent 执行（一行，必须）

1. `pnpm-workspace.yaml` 增加 `- "infra"`。
   原因：`infra/` 是独立包（`@video/infra`），不加进 workspace 则
   `pnpm install` 不链接、`pnpm -r typecheck` 不覆盖它。只加一行，不动其他条目。

## 需要别人决定 / 后续补充

2. **根 `README.md` 的 §2 目录树**未更新（避免和别人冲突）。infra 的说明在
   `infra/README.md`，需要根 README 负责人合并时把 `infra/` 一行补进去。
3. **根 `package.json`** 未加 `db:*` 快捷脚本。现在用
   `pnpm --filter @video/infra db:up`，是否上提到根脚本由整合方决定。
4. **数据库选型**：本机/CI 目前用 `node:sqlite`（零依赖，Node ≥22.5 内置）。
   设计文档 §16 要求大陆 AliCloud Postgres / 海外 Supabase。见 `infra/README.md`
   「Postgres 迁移路径」：SQL 与事务写法已按 Postgres 语义约束（唯一键 + 原子 UPDATE
   + CHECK），但 **未接 PG 驱动、未跑 PG 测试**，不声称已验证。
