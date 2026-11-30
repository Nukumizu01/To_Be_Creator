# @video/infra — 基础设施

数据库迁移、积分账本、鉴权、存储适配、任务 trace。**计费是最高风险区，幂等与事务优先。**

> 依据：`docs/design-v1.0.md` §15（计费）、§16（双线部署）、§2.1（硬件基线）。
> 表清单与并发行为见本文末尾「验收结果」。

---

## 1. 快速开始

```bash
pnpm install                                   # 根目录；infra 已加入 pnpm-workspace
pnpm --filter @video/infra typecheck
pnpm --filter @video/infra test                # 64 个测试，含 4 进程 × 25 并发扣费

pnpm --filter @video/infra db:up               # 迁移（默认 .data/vibe.db）
pnpm --filter @video/infra db:status
pnpm --filter @video/infra db:down             # 回退一步；--steps N / --all
pnpm --filter @video/infra db:reset            # 删库 + 重新迁移
```

环境变量：

| 变量 | 用途 | 默认 |
|---|---|---|
| `VIBE_DB` | SQLite 文件路径 | `.data/vibe.db` |
| `VIBE_SESSION_SECRET` | 会话 HMAC 密钥（≥16 字符） | 缺失时用临时密钥（重启失效） |
| `STORAGE_DRIVER` | `local` / `r2` / `oss` | `local` |
| `STORAGE_LOCAL_ROOT` | local 存储根目录 | `.data/storage` |

`.data/` 已在 `infra/.gitignore` 忽略。

---

## 2. 目录

```
infra/
├─ migrations/
│  ├─ 0001_init.up.sql        # 7 张业务表 + 索引 + CHECK
│  ├─ 0001_init.down.sql      # 完全对称的 down
│  └─ 0002_usage_provider_cost.up.sql / .down.sql   # provider_cost_micro_usd
├─ src/
│  ├─ db/
│  │  ├─ open.ts              # node:sqlite 连接 + PRAGMA（WAL/busy_timeout/foreign_keys）
│  │  ├─ tx.ts                # BEGIN IMMEDIATE / SAVEPOINT / BUSY 重试
│  │  ├─ migrate.ts           # up/down/status + checksum 防篡改
│  │  └─ repos/{users,specs,jobs}.ts
│  ├─ credits/
│  │  ├─ units.ts             # 整数微积分：解析/格式化/代价换算
│  │  ├─ ledger.ts            # chargeOnce / canAfford / refund / grant / platform 重试
│  │  └─ agent-ledger.ts      # apps/agent Ledger 适配器（callId 透传）
│  ├─ assets/
│  │  ├─ store.ts             # putAsset / resolveAsset / assetPath（内容寻址）
│  │  └─ render.ts            # 给 packages/render 的 {src,file?} 解析器
│  ├─ auth/
│  │  ├─ identifiers.ts       # 邮箱/手机号归一化
│  │  ├─ passwords.ts         # scrypt
│  │  ├─ otp.ts               # 验证码 + MockCodeSender
│  │  ├─ session.ts           # HMAC 会话 token
│  │  └─ service.ts           # 注册/登录门面
│  ├─ storage/
│  │  ├─ types.ts             # StorageAdapter 统一接口 + key 规则
│  │  ├─ local.ts             # 本地磁盘（原子写）
│  │  ├─ sigv4.ts             # AWS SigV4 签名 + 预签名 URL
│  │  ├─ s3.ts                # R2 / OSS 共用 S3 兼容实现
│  │  └─ factory.ts           # createStorage / storageFromEnv
│  ├─ trace/
│  │  ├─ tracer.ts            # 节点耗时、token、积分、帧数累计
│  │  ├─ store.ts             # 落 jobs.trace_json + 形状校验
│  │  └─ compute.ts           # compute_events（TTS/对齐/渲染用量）
│  ├─ cli/db.ts               # 迁移 CLI
│  └─ index.ts
└─ test/                      # node:test + tsx
```

---

## 3. 数据模型（表结构清单）

金额列全部是 **整数微积分**，且列级 `CHECK (typeof(col) = 'integer' ...)`：写入浮点直接失败。
时间戳全部是 **epoch 毫秒整数**。

### users
`id, email, phone, password_hash, display_name, status, created_at, updated_at`
- `email` / `phone` 各有 partial UNIQUE 索引；至少一个非空
- 注册时与 `credits` 行 **同事务** 创建

### credits（每用户一行，账本唯一写者）
`user_id PK, balance_micro, trial_micro, trial_cap_micro, trial_project_id, version, updated_at`
- `balance_micro >= 0`、`trial_micro >= 0`、`trial_micro <= trial_cap_micro`
- 扣减只走 `UPDATE ... WHERE balance_micro >= ?`，并发下不可能为负

### specs（不可变 revision）
`id, user_id, project_id, version, schema_version, content_hash, json, created_at`
- `UNIQUE(project_id, version)`；只追加，无 update 入口
- 并发追加撞版本时重试 5 次

### chapters
`id, spec_id, project_id, idx, title, duration_samples, start_frame, duration_frames, audio_key, words_json, created_at`
- `UNIQUE(spec_id, idx)`；随 spec 级联删除

### jobs（一条任务一条 trace）
`id, user_id, project_id, spec_id, parent_job_id, kind, status, attempt, dedupe_key, error_code, error_message, input_json, output_json, trace_json, created_at, updated_at, started_at, finished_at`
- `dedupe_key` partial UNIQUE：worker 重试/前端重复点击只产生一个 job
- 状态机单向：`queued → running → succeeded | failed`，`queued|running → canceled`

### usage_events（计费唯一真相，只追加）
`id, call_id UNIQUE, user_id, project_id, job_id, node, model, reason, tokens_in, tokens_out, credits_micro, paid_micro, trial_micro, balance_after_micro, trial_after_micro, platform_cost_micro, provider_cost_micro_usd, created_at`
- `reason ∈ llm | platform | refund | grant`
- `provider_cost_micro_usd`：供应商成本（整数微美元，1 USD = 1_000_000），只做内部核算，不参与扣费
- 恒等式：`credits_micro =`（llm: `-(paid+trial)`；platform: `0`；refund/grant: `paid+trial`）
- `platform` 行强制 `credits_micro = 0 AND platform_cost_micro > 0`
- `llm` 行强制 `platform_cost_micro = 0`

### compute_events（TTS/对齐/渲染用量，不计费）
`id, user_id, project_id, job_id, kind, node, gpu_ms, frames, duration_ms, meta_json, created_at`
- `render` 行强制 `frames > 0`（渲染帧数必须可回放）

### _migrations（runner 私有）
`name PK, checksum, applied_at`

---

## 4. 积分账本

单位规则（`credits/units.ts`，唯一转换点）：

| 入参 | 含义 | 例子 |
|---|---|---|
| `string` | 积分十进制，≤4 位小数 | `"1.2345"` → 12345 微积分 |
| `number` | **微积分整数** | `12345` → 12345 微积分 |
| 浮点 `number` | 直接抛错 | `0.1` ❌ |

`costFromTokens({in,out}, {microPer1kIn, microPer1kOut})` 用整数单价 + 向上取整，结果仍是整数微积分。

### chargeOnce(callId, tokens, cost, ctx)

```ts
const callId = `sha256:${sha256(threadId + node + round + inputHash)}`;
const event = ledger.chargeOnce(callId, { in, out }, costFromTokens({ in, out }, price), {
  userId, node: "script", model, jobId, projectId,
});
// event.status = "charged" | "duplicate"
```

一次调用内做三件事（同一个 `BEGIN IMMEDIATE` 事务）：
1. 先 `INSERT usage_events(call_id ...)` 占住幂等键（`UNIQUE` 兜底）；
2. `UPDATE credits SET balance = balance - ? WHERE balance >= ?` 原子扣减，`changes !== 1` 即回滚；
3. 提交。任何一步失败整事务回滚，不存在"扣了没记 / 记了没扣"。

- 重复 callId：直接返回历史事件，`duplicate=true`、本次扣费 0
- 重复 callId 但参数不同：仍不重复扣，额外返回 `mismatch=true`（用于告警调用方 callId 生成 bug）
- 余额不足：抛 `InsufficientCreditsError`，**不产生 usage_event**

### canAfford(userId, estimated, { projectId })

只读预检：`付费余额 + 本项目可用试用券 >= estimated`。没有 `projectId` 时试用券不可用（防止券被跨项目花掉）。

### 试用封顶券（grant）

```ts
ledger.grant(userId, "0.6", { kind: "trial" });   // 默认 callId = trial:<userId>，天然幂等
```
- 一个用户只能发一次（`trial_cap_micro > 0` 后再发直接拒绝）
- 首次消费时绑定 `projectId`，之后只能在该项目用
- 券不够时自动回落付费余额；两桶都在同一条事件里对账
- **不引入负余额**：券是"可用余额"，不是欠条

### refund

```ts
ledger.refund(callId, { node: "refund" });
```
- 退款事件 callId 派生为 `refund:<原callId>` → 同一笔只能退一次
- 按原扣费的两个桶分别退回（付费回余额、券回券桶，且不超封顶）

### 系统重试

```ts
ledger.recordPlatformRetry({
  callId, userId, tokens, platformCost: "0.42", node, model, jobId,
});
```
- `reason=platform`、`credits_micro=0`、`platform_cost_micro>0`
- 不动余额；同一 callId 幂等；与已存在的 `llm` callId 冲突时抛 `IdempotencyConflictError`

---

## 4.5 素材（assets）与 Agent Ledger 适配器

### 素材：内容寻址 + 复用存储

```ts
const assets = new AssetStore(storageFromEnv());

const assetId = await assets.putAsset(bytes, "audio", { filename: "voice.wav" });
// → "sha256:<64 hex>"；同一份字节永远同一个 id

await assets.resolveAsset(assetId);
// → { key, contentType, size, localPath? }   // localPath 仅 local
assets.assetPath(assetId);                    // 纯函数：存储键
await assets.getBytes(assetId);               // 读回原始字节
```

布局：`assets/sha256/<前2位>/<hash>` + 同名 `.meta.json`。哈希复用 `storage/hash.ts`，
读写复用 `StorageAdapter`；不新增第二套存储或哈希实现。

给 render（D 线）的解析器：

```ts
const resolve = createRenderAssetResolver(assets, { expiresIn: 3600 });
await resolve.resolveAsset(assetId);   // 也可直接 resolve(assetId)
// local: { src: "file:///...", file: "D:\\...\\<hash>" }
// R2/OSS: { src: "<预签名 URL>" }
```

决策 A：local 的 `src` 是**预览定位符**（`file://`），不要直接当 Remotion `staticFile`；
`file` 是给 ffmpeg 的绝对路径。预览侧映射到 `public/` 由 D 负责（infra 不写 render 目录）。
`packages/render` 一行不改；接线与差异见 `infra/ISSUE.md` §5。

### Agent Ledger 适配器

```ts
const ledger = createAgentLedger({
  ledger: new Ledger(db),
  userId,
  threadId,
  createInsufficientCreditsError: (callId, required, balance) =>
    new InsufficientCreditsError(callId, required, balance), // apps/agent 的类
});
// 直接塞进 AgentDeps.ledger / createAgent({ ledger })
```

- callId 原样透传（`llm_<sha256>`），不重写
- `threadId → project_id`；试用券按 thread 绑定
- `credits`（4 位小数 number）在边界一次性换成整数微积分
- `platformCostUsd → provider_cost_micro_usd`
- `platformCostMicroPerUsd` 默认取 `PLACEHOLDER_RATE`（1 USD = 100 积分，占位值）：
  只影响 `platform_cost_micro` 内部核算，**不影响**用户余额 / `credits_micro`；
  原始供应商成本始终以整数微美元保存在 `provider_cost_micro_usd`，trace 也保留该原始值
- 对齐细节与接线点见 `infra/ISSUE.md` §6

---

## 5. 鉴权（最小实现）

```ts
const auth = new AuthService({ db, sessionSecret: process.env.VIBE_SESSION_SECRET });

const challenge = await auth.startVerification("Alice@Example.com");  // 邮箱或手机号自动识别
const { token, user, isNewUser } = await auth.completeVerification(
  challenge.challengeId,
  challenge.previewCode!,        // 仅 mock 通道返回
);

auth.authenticate(token);        // API 中间件：token -> user（含 disabled 校验）
auth.setPassword(user.id, "至少8位");
auth.loginWithPassword("alice@example.com", "至少8位");
```

- 验证码：6 位、5 分钟有效、30s 重发限制、5 次错误作废、验证成功即消费（防重放）
- 只存 `sha256(标识 + code + salt)`，不存明文；`challengeId` 与标识解耦
- 通道抽象 `CodeSender`，默认 `MockCodeSender`；接短信/邮件只替换这一处
- 会话：`vs1.<base64url(payload)>.<hmac>`，默认 7 天；无状态（注销靠 `users.status=disabled`）
- 密码：scrypt（N=16384,r=8,p=1），参数写在哈希串里，便于将来升级

未做（v1 范围外）：找回密码、多设备管理、OAuth、验证码风控。

---

## 6. 存储适配

```ts
const storage = storageFromEnv();
await storage.put("projects/p1/final.mp4", bytes, { contentType: "video/mp4" });
await storage.get(key);
await storage.head(key);          // 不存在返回 null
await storage.list({ prefix, limit, cursor });
await storage.delete(key);        // 不存在返回 false
await storage.signedUrl(key, { method: "PUT", expiresIn: 900, contentType: "image/png" });
```

| 实现 | 说明 |
|---|---|
| `local` | 原子写（tmp + rename），etag = sha256，`signedUrl` 返回 `file://`（仅本机） |
| `r2` | S3 兼容 + SigV4，`region=auto`，endpoint `https://<account>.r2.cloudflarestorage.com` |
| `oss` | S3 兼容 + SigV4，endpoint `https://oss-<region>.aliyuncs.com` |

三个实现共享同一份 key 规则（`assertValidKey`）：拒绝绝对路径、`..`、反斜杠、空段、控制字符。
R2/OSS 走同一份 `S3CompatibleStorage`，差异只有 endpoint/region/凭据 —— 对应 §16「只换存储与凭据」。

---

## 7. trace

```ts
const tracer = new Tracer({ jobId, userId, projectId, specId, specVersion });
tracer.span("script", () => callLlm());           // 自动记耗时（支持 async：spanAsync）
tracer.addUsage(usageEvent);                       // 从账本返回的事件喂进来
tracer.addCompute({ kind: "render", frames: 1800, gpuMs: 4000 });
tracer.setRepairRounds(1);
tracer.setIssues(2);
const trace = tracer.finish("succeeded");
new TraceStore(jobs).save(trace);                  // 唯一写者：该 job 的 runner
```

`TaskTrace` 包含：`jobId / specId / specVersion / status / durationMs`、按节点聚合的
`totalDurationMs + tokensIn/Out + creditsMicro + platformCostMicro + providerCostMicroUsd + frames + gpuMs`、
`totals`、`repairRounds`、`issues`、`error`。同名节点（重试/循环）自动聚合 `count`。
`providerCostMicroUsd` 是供应商原始成本（整数微美元），不按 `PLACEHOLDER_RATE` 折算。
落库位置：`jobs.trace_json`（一条任务一条，不另建表）。

---

## 8. Postgres 迁移路径（未验证，别当成已完成）

设计 §16 要求大陆 AliCloud Postgres / 海外 Supabase，本地与 CI 目前用 `node:sqlite`。
账本 SQL 是按 Postgres 语义写的，迁移时需要替换的点：

1. 方言：`INTEGER` 时间戳改 `BIGINT`；`TEXT` 保留；`PRAGMA` 改连接池配置；
2. 事务：`BEGIN IMMEDIATE` → `BEGIN` + `SELECT ... FOR UPDATE`（或保留原子
   `UPDATE ... WHERE balance >= ?`，它本身在 PG 下也是安全的）；
3. `ON CONFLICT` 已在 SQLite 侧使用标准语法，PG 兼容；
4. `typeof()` 约束改成 `CHECK (col = floor(col))` 或 `NUMERIC` + 标度；
5. 驱动替换 `openDatabase()`，`withTransaction` 需要改成 async 版本。

**当前状态：只有 SQLite 经过测试。** 未接 PG 驱动、未跑 PG 测试，不声称已验证。

---

## 9. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `typescript` | dev | 类型即契约 |
| `tsx` | dev | 直接跑 `.ts` 测试与 CLI，避免额外构建步骤 |
| `@types/node` | dev | `node:sqlite` / `node:crypto` / `node:test` 的类型 |

**运行时零依赖**：数据库用 Node 22 内置 `node:sqlite`；签名用 `node:crypto`；
HTTP 用内置 `fetch`；测试用 `node:test`。没有 bcrypt / AWS SDK / ORM / 迁移框架。
`node:sqlite` 在 Node 22 仍标记 experimental，启动时会打印一次 ExperimentalWarning；
API（`DatabaseSync`）在 22.x 稳定，升级 Node 时需复跑本包测试。

---

## 10. 验收结果

环境：Windows / Node v22.18.0 / SQLite（WAL）。

| 验收项 | 结果 | 证据 |
|---|---|---|
| 100 并发扣费（4 进程 × 25） | 余额 6000 微积分，扣满 **60 次**、**40 次余额不足**；最终余额 **0**；60 条事件、0 重复 eventId | `test/ledger-concurrency.test.ts` |
| 100 并发同一 callId | **1 次成功 + 99 次 duplicate**；1 条事件；余额只减 1 次 | 同上 |
| 同一 callId 调 5 次 | 1 次 charged + 4 次 duplicate；1 条 usage_event；只扣 1 次 | `test/ledger.test.ts` |
| 余额 0 时 canAfford | `false`；charge 抛 `InsufficientCreditsError`；usage_events 0 条；余额仍 0 | 同上 |
| 迁移 up/down 反复 | 0001+0002 共 3 轮 up→down→up 全绿；CLI 实测 `up → status → down → up` | `test/migrate.test.ts` |
| 无浮点余额 | `balance_micro` / `credits_micro` / `provider_cost_micro_usd` 等列 `typeof = 'integer'`；写 `1.5` 直接 CHECK 失败 | `test/migrate.test.ts` |
| 无负余额 | 列级 `balance_micro >= 0`；绕过账本直接减到负数被 CHECK 拦下 | 同上 |
| 系统重试 | credits=0、platformCost>0、余额不变、幂等 | `test/ledger.test.ts` |
| 存储三实现 | local 全链路；S3 兼容实现走真实 HTTP mock（PUT/GET/HEAD/LIST/DELETE + 签名头）；SigV4 通过 AWS 官方向量 | `test/storage.test.ts` |
| asset 回路 | `putAsset → resolveAsset → getBytes`；local 返回 `{src,file}`、R2 只返回 `{src}`；同字节重复上传只占一份 | `test/assets.test.ts` |
| Agent Ledger | callId 原样透传、4 位小数精确换算、duplicate 不重扣、platform 不扣费、余额不足抛 agent 形状错误 | `test/agent-ledger.test.ts` |
| PLACEHOLDER_RATE | 只改 `platform_cost_micro`；余额/`credits_micro` 不变；`provider_cost_micro_usd` 保留原始值 | 同上 |
| trace | 节点耗时/token/积分/帧数落 `jobs.trace_json` 并可读回 | `test/trace.test.ts` |

全部测试：`pnpm --filter @video/infra test` → **64 pass / 0 fail**。

---

## 11. 已知限制 / 未完成

1. **Postgres 未接**（见 §8）：当前只有 SQLite 经过测试。
2. **R2/OSS 未对真实桶联调**：签名算法由 AWS 官方测试向量锁死但未用真实凭据跑过；
   未实现 multipart / 断点续传（v1 单次 PUT 够用）。
3. **local.signedUrl 是 `file://`**，不是网络链接；前端直传只在 R2/OSS 下成立。
4. **会话不可即时撤销**：无状态 token，只能禁用账号或换密钥。若需要"踢下线"，需加 session 表。
5. **验证码存在进程内存**：多实例部署必须换成 Redis/DB（接口 `CodeSender` 之外还需 challenge store）。
6. **trace 的 `creditsMicro` 是有符号变化量**（llm 为负），和 `usage_events` 口径一致；
   UI 展示"消耗"时取相反数。
7. `node:sqlite` 仍属 experimental；升级 Node 大版本需复跑全量测试。
8. **平台成本汇率是 PLACEHOLDER_RATE**：`PLACEHOLDER_RATE = 1 USD = 100 积分`（可配
   `platformCostMicroPerUsd`）。只影响 `platform_cost_micro` 的内部核算，**不影响**用户余额 /
   `credits_micro`；原始供应商成本另存 `provider_cost_micro_usd`（整数微美元），trace 保留原始值，
   M1 实测后校准。
9. **local 的 render `src` 是 `file://` URL**：Remotion 预览若只接受 public 相对路径，
   需要 D 侧把 `resolved.key` 映射到自己的 `public/`（infra 不写 render 目录）。见 ISSUE §5。

跨目录改动（仅一行 `pnpm-workspace.yaml`）登记在 `infra/ISSUE.md`。
