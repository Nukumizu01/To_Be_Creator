# M1 指标评测（`m1:collect`）

> 与 `eval/` 根目录的 20 条 golden set **分开**：M1 指标不进入旧 `pnpm eval --gate`，
> 也不替代 golden set 的契约 / 渲染门禁。

## 1. 5 条 M1 任务

`m1/cases/*.json`：

| id | 标题 | 形态 | 目标时长 | 覆盖重点 |
|---|---|---|---|---|
| `m1-01` | 光年不是时间，是距离 | numeric | 75s | hook / claim / evidence / contrast / example / payoff；stat + split + list |
| `m1-02` | 为什么一天不是二十四小时 | numeric | 80s | 恒星日 vs 太阳日；data-chart + stat + split |
| `m1-03` | 为什么越努力越焦虑 | abstract | 60s | 纯抽象；mechanism + contrast + example |
| `m1-04` | 为什么熟悉会带来喜欢 | abstract | 70s | 纯抽象；mechanism + contrast + example |
| `m1-05` | 三步判断一条信息是否可信 | abstract | 90s | process（M1 用 list-reveal 降级）+ title-card |

校验（`test/m1-cases.test.ts`）：

- 正好 5 条，`id` / 文件名一致；
- 全部 60–90s，9:16；
- 跨任务覆盖 **8 类 beat** 与 **6 个 M1 block**；
- 至少 1 条 numeric（evidence 带真实数字 + 来源 + 授权）、1 条 abstract（不带数字）；
- M1 不使用外部图片 / BGM；`assets.license` 必须写明；
- 不复用 20 条旧 golden 的标题 / 输入；
- 判据是任务自己的 `beats / requiredBlocks / acceptance` + M1 指标，不是旧 golden 的 `expect`。

## 2. 输入接口

采集器只认一个目录，四个文件缺一不可：

```
<run-dir>/
├─ spec.json            VideoSpec（parseSpec 必须通过）
├─ storyboard.json      storyboard@1 manifest（render.storyboard 产物）
├─ verify-stills.json   verify.stills 的 StillGateResult
└─ trace.jsonl          Director TraceEvent，一行一个 JSON
```

交叉校验（`src/m1/inputs.ts`）：

- storyboard 的镜头 id / fps / 画幅 / 总帧数必须与 Spec 一致；
- verify-stills 的 `specId` / `specRevision` / `manifestPropsHash` / 镜头数必须与 Spec + storyboard 一致；
- trace 只能包含一个 `runId`；
- 缺文件 → `M1_INPUT_MISSING`；结构不符 → `M1_INPUT_INVALID`；产物过期 → `M1_INPUT_STALE`；
- 空 / 坏 trace → `M1_TRACE_EMPTY` / `M1_TRACE_INVALID`。
- **任何一项失败都退出码 1，不补默认值、不造数据。**

## 3. 输出

```bash
pnpm --filter @video/eval m1:collect -- \
  --input=<run-dir> \
  --case=m1-01 \
  --out=<out-dir>
```

- `metrics.json`：所有指标 + 阈值 + 验收检查 + 输入 sha256；
- `report.md`：同一份指标的人读报告。

`--case` 省略时用目录名（目录名必须等于 `m1-NN`）。
`--gate` 时验收失败退出码 1；不带 `--gate` 只出报告，不阻塞。

## 4. 指标口径

| 指标 | 来源 | 定义 |
|---|---|---|
| 纯文字镜头 | verify.stills + Spec 复算 | `metrics.textOnlyShots`；Spec 侧复算必须一致 |
| 视觉锚点通过率 | storyboard | `anchorPct ≥6%` 的镜头 / 总镜头 |
| 复读率 | verify.stills | `duplicateShots / shotCount` |
| block 多样性 | storyboard | 任意 10 镜窗口内最少的 block 种类；另报 kinds / maxRun |
| 静帧门首次通过率 | trace | **第一次** `verify.stills` 的 `passShots / shotCount`；没有该事件为 n/a + 失败 |
| 修复轮数 | trace | `.patch` / `repair` 工具调用数 / 有 error 的镜头数；单镜最大 = 多次 verify 仍 error 的次数 |
| 工具调用 | trace | `tool != null` 的事件数；按实际时长折算 /60s |
| token / 成本 | trace | `cost.llmTokens` 汇总；`platformCost` 有则汇总；in/out 未分列为 null |
| 渲染耗时 | trace | `render.video` 的 `wallMs`；`render.storyboard` 另报 |

## 5. 阈值 / 基线

`m1/thresholds.json` 是 M1 唯一数字来源，当前全部标注 **M1 实测后校准**：

- 纯文字 0；锚点通过率 ≥98%；复读率 ≤3%；
- block 多样性 ≥3（红线 2）；
- 静帧门首轮 ≥80%（红线 60%）；
- 平均修复 ≤1.5（红线 2.5）；单镜 ≤2；
- 工具调用 ≤25/60s（红线 40）；
- token / 成本暂为 null（待实测）；
- 成片渲染 ≤4min（红线 8min，60–90s 片）。

**旧门禁不受影响**：`pnpm eval --gate --render=1` 仍然只跑 20 条 golden set；
M1 指标只有显式调用 `m1:collect --gate` 才会返回 1。

## 6. 测试

```bash
pnpm --filter @video/eval typecheck
pnpm --filter @video/eval test
```

覆盖：5 条任务 schema / 8 beat / 6 block / numeric+abstract、指标纯函数、
缺失输入与过期输入拒绝、trace 首轮口径、不读 `packages/spec/fixtures`。
