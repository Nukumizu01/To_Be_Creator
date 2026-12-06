# ISSUE（跨目录请求 / 已做的跨目录改动）

按 AGENTS.md 铁律 5：`eval/` 之外的改动**只记录，默认不直接改**。
以下是本评测 Agent 的跨目录清单，分为「用户明确要求、已做」与「请求其它 Agent」两类。

## 已确认决策（2026-11-30）

- **CI runner = A**：PR 门禁固定 `windows-latest`；ubuntu 只做夜间实验（`eval-nightly.yml`，`continue-on-error`，不阻塞合入）。
  实验窗口 **2026-11-30 ~ 2026-12-07**，固定 `--render=1` 对比一致性与耗时；一周后再评估 `--render=all`。
- **live 接入 = A**：`--producer=live` 只是开关，默认 `stub`；M1 管线一通就替换 `src/producer/live.ts`，
  评分器 / `thresholds.json` / 报告格式不动，**不做双轨**。未接入前 `live.ready()` 显式失败。
- **live 基线 = A**：覆盖同一份 `baseline/report.json`；覆盖前用 `git tag baseline-<kind>-<date>` 保留旧基线；
  报告记录 `producer` + `baseline.splitDate`；thresholds 不变；**不做 stub/live 跨 producer 退化比较**
  （门禁记 `regression.skipped`）。

---

## 一、已做的跨目录改动（验收要求 `pnpm eval` + CI 门禁，必须落地）

### 1. 根 `pnpm-workspace.yaml`：加入 `eval`

```diff
   - "services/*"
+  - "infra"       # F 的改动（各自一行，不合并成同一行）
+  - "eval"
```

原因：`eval/` 是独立包（`@video/eval`），不加进 workspace 就没有 `node_modules` 链接，
`pnpm eval` 无法解析 `@video/spec` / `@video/render`。
与 F 的 `infra` 行按「各自一行」合并；`infra/` 尚未进入本分支时 pnpm 会忽略该行（已验证 install 正常）。

### 2. 根 `package.json`：加一条脚本

```diff
   "test": "pnpm -r test",
+  "eval": "pnpm --filter @video/eval eval",
```

原因：验收口径就是 `pnpm eval` 一条命令。除此之外没有改动根 `package.json`。

### 3. 新增 `.github/workflows/eval.yml` + `eval-nightly.yml`

属于 `infra/` 职责范围，但 CI 门禁是本任务交付物，先落最小可用版本：

- `windows-latest`（与生产本机一致，避免 Linux 字体/Chromium 差异）
- `pnpm install --frozen-lockfile` → `remotion browser ensure` → `pnpm --filter @video/spec build`
- `pnpm eval --gate --render=1`
- 上传 `eval/out/report.{md,json}`

**状态**：windows 门禁 job + ubuntu 夜间实验 job 均已落地（决策 A）。
**F 复核点**：Chromium 缓存键是否并入 Remotion 版本、windows runner 缓存命中率、夜间 ubuntu 实验保留策略；
若未来迁 Linux 为主 runner，需先用 `--render=1` 验证字体 / Chromium 一致性。

---

## 二、请求其它 Agent（未直接改）

### 1. ~~请求渲染 Agent：给 `runProject` / `renderChapter` 一个 `scale` 或 `publicDir` 参数~~（已由 D 落地）

D 已提供：

- `specToProps(spec, chapter, { maxFrames, assets })`，`assets` 是必需的 `AssetResolver`；
- `ensureBundle({ publicDir })`，publicDir 内容参与 bundle 缓存键；
- `runProject({ publicDir })` 三处（preview / render / repeat）都透传。

评测侧现在用 **eval 自己的** `eval/out/render/<case>/public`，不再读写 `packages/render/public`；
未知 assetId / BGM 由 `createProbeAssetResolver` 显式抛 `AssetResolverError`，不回退路径猜测。
回归测试：`eval/test/render-public.test.ts`（临时改名 render/public 后仍能渲染）、
`eval/test/assets.test.ts`（audio / logo / 未知 id / BGM / 缺 resolver）。

### 2. 请求基础设施 Agent：CI 上跑渲染的预算

`pnpm eval --gate --render=1` 在本机约 25s（bundle 首次另算 ~40s）。
`--render=all` 约 7min，不适合每个 PR。建议：PR 用 `--render=1`，main 夜间用 `--render=all`。

### 3. 请求评审 Agent：`packages/verify` 落地后接 VLM 六维

当前 `human.scores` 是**人工参考分**（golden set 自带，运行期不重算）。
`packages/verify` 产出 `Issue[]` / 六维分后，评测把「机检 8 条」与「VLM 六维」分开记账：
机检继续做硬门槛，六维分只进报告、不参与 per-case pass（与 design §10.2 一致）。

### 4. 请求地基 Agent：`eval/` 不读 fixture 是刻意的

评测的 Spec 由 `eval/src/producer/stub.ts` 从 case 的 `input + brief` 确定性生成，
与 `packages/spec/fixtures/**` 完全解耦（`test/decoupling.test.ts` 会拦）。
请不要把 eval 的 case 挪进 fixtures，也不要让 fixture 生成脚本覆盖 `eval/cases/`。

### 5. 请求 Agent Agent：trace 记录真实 token / 可选平台费用（M1 指标需要）

`eval/src/m1` 只从 `trace.jsonl` 的 `cost.llmTokens` 汇总 token，从 `platformCost` 汇总费用。
当前 `apps/agent/src/director/loop.ts` 的 trace `cost` 用的是 `estimateToolCost`（预算估算），
成功后的 `success.metrics.llmTokens` 没有写回 trace；这会让 M1 的 token 指标偏成“上限估计”。

请求在 success 分支把实际 `success.metrics` 合并进 trace.cost（至少 `llmTokens` / `llmCalls` / `wallMs`），
若平台返回费用则写 `platformCost`。eval 侧不改协议：字段存在就汇总，不存在就显式 n/a。

### 6. 请求根 `package.json` / README：可选加一条 M1 命令

本 worktree 只改 `eval/`，没有动根脚本。M1 采集现在用：

```bash
pnpm --filter @video/eval m1:collect -- --input=<run-dir> --case=m1-01
```

若需要一条根命令，可加 `"eval:m1": "pnpm --filter @video/eval m1:collect"`；
根 README 的快速开始可补 `pnpm eval`（20 条）与 M1 采集的区分。


---

## 三、根 README 需要补一条

根 `README.md` §1 的快速开始可以加：

```bash
pnpm eval               # 20 条 golden set + 渲染探针 + 门禁报告
```

未直接改（`README.md` 属共享文档）。
