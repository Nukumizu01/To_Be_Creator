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

---

## 5. 与 D（packages/render）的 AssetResolver 对齐

**infra 已提供实现，`packages/render` 不需要改。** 入口：

```ts
import { AssetStore, createRenderAssetResolver } from "@video/infra";
import { storageFromEnv } from "@video/infra";

const assets = new AssetStore(storageFromEnv());
const resolve = createRenderAssetResolver(assets, { expiresIn: 3600 });

const audio = await resolve.resolveAsset(chapter.measurement.asset.id); // {src, file?}
const logo  = await resolve.resolveAsset(spec.theme.logo.assetId);      // 只用 .src
const bgm   = spec.audio.bgm ? await resolve.resolveAsset(spec.audio.bgm.assetId) : null;
const props = specToProps(spec, chapter, { audio, bgm, logo });
```

返回形状（决策 A）：

| 驱动 | 返回 | 说明 |
|---|---|---|
| local | `{ src: "file:///.../assets/sha256/xx/<hash>", file: "<绝对路径>" }` | `file` 给 ffmpeg；`src` 只是预览定位符 |
| R2 / OSS | `{ src: "<预签名 URL>" }` | 默认 1 小时；无 `file` |

D 侧职责（不在 infra 改）：

1. **local 的 `src` 是 `file://`，不要直接当 Remotion `staticFile` 用**。D 负责把
   `assetId`/`key` 映射到自己的 `public/`（`AssetStore.assetPath(assetId)` 是纯函数，
   可直接用于复制/软链），预览再用 `staticFile`。
2. `mix.ts` 在 `file` 缺失时用 `path.join(publicDir, src)`；R2/OSS 的 `src` 是 http(s)，
   ffmpeg 可直接读 URL，需要 D 改成“有 `file` 用 file，否则直接用 `src`”。

`assetId` 校验与文件缺失分别抛 `InvalidAssetIdError` / `AssetNotFoundError`。

---

## 6. 与 Agent（apps/agent）的 Ledger 对齐

**infra 已提供适配器，`apps/agent` 不需要改。** 入口：

```ts
import { createAgentLedger, Ledger } from "@video/infra";
import { InsufficientCreditsError } from "./ledger/ledger.js";

const ledger = createAgentLedger({
  ledger: new Ledger(db),
  userId,
  threadId,
  // 关键：用 apps/agent 自己的类，保证 instanceof 成立
  createInsufficientCreditsError: (callId, required, balance) =>
    new InsufficientCreditsError(callId, required, balance),
});
// 注入：createAgent({ ..., ledger }) / AgentDeps.ledger
```

语义对齐：

| Agent 侧 | infra 侧 |
|---|---|
| `callId`（`llm_<sha256>`） | 原样作为 `usage_events.call_id`，不重写/不截断 |
| `threadId` | `usage_events.project_id`；试用券按 thread 绑定 |
| `credits`（4 位小数 number） | 边界一次换算成整数微积分；超过 4 位小数直接抛错 |
| `platformCostUsd` | `provider_cost_micro_usd`（1 USD = 1_000_000，整数） |
| `reason: "platform"` | 走 `recordPlatformRetry`：`credits=0`、余额不变、platformCost>0 |
| `getBalance()` | 付费余额 + 本 thread 可用试用券 |
| `chargeOnce` duplicate | 返回第一次事件，`charged=false`、`duplicate=true`，不重扣 |

注意：

1. 默认的 `AgentInsufficientCreditsError` 与 agent 的类同名但不是同一个类；
   **接线时必须传 `createInsufficientCreditsError`**。
2. 平台成本（积分口径）默认取 `PLACEHOLDER_RATE`（1 USD = 100 积分，占位值，可配
   `platformCostMicroPerUsd`）。它只影响 `platform_cost_micro` 的内部核算，**不影响**
   用户余额 / `credits_micro`；供应商原始成本始终是整数微美元
   （`provider_cost_micro_usd`，1 USD = 1_000_000），trace 也保留该原始值，M1 实测后校准。
3. 适配器不处理 `refund` / `grant`（运维动作，走 `Ledger.refund/grant`）。
4. `threadId` 必须与构造参数一致，否则余额会算错（适配器直接报错）。

---

## 7. 合流说明

- `feat/f-infra` 已 merge `main`（render/tts/agent 前半段），冲突只在 `pnpm-lock.yaml`：
  取 main 版本后 `pnpm install` 重新生成，`pnpm-workspace.yaml` 只保留 `- "infra"` 一行。
- 根 `README.md` / 根 `package.json` 脚本仍归 A；infra 没有改。
