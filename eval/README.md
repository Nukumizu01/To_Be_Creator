# @video/eval —— 评测与 CI 门禁

> ⚠️ **当前 producer = `offline-stub`（离线确定性 stub，不调 LLM / TTS）。**
> 报告里的通过率、耗时、一致性只证明**契约 / 渲染链 / 门禁本身**，**不代表模型质量**。
> live producer 未接入前，**不要把这 100% 写成产品指标**——PRD §8 的「一次通过率」指真实模型产出。
> `--producer=live` 目前会显式失败（`test/live.test.ts`），不会静默回退成 stub 报告。

一句话：**20 条 golden set + 一条命令 + 退化即红**。
M1 真实管线产出的指标另走 `m1:collect`（见 §10），**不进旧门禁**。

```bash
pnpm install
pnpm --filter @video/spec build          # eval 通过 @video/spec 的 dist 取类型/常量
pnpm --filter @video/render exec remotion browser ensure   # 首次渲染需要 Chromium
pnpm eval                                # 契约 20 条 + 渲染探针 4 条（每领域 1 条）
pnpm eval --gate                         # 同上；门禁失败退出码 1（CI 用）
```

`pnpm eval` 会在 `eval/out/` 产出 `report.md` 与 `report.json`，终端同时打印四项验收指标。

| 参数 | 作用 |
|---|---|
| `--gate` | 门禁失败退出码 1（CI 必须带） |
| `--render=off` | 只跑契约层（毫秒级；不能过门禁，用于本地排查） |
| `--render=1` / `--render=N` | 只渲前 N 条（CI 建议 1） |
| `--render=domain` | 每领域 1 条（默认，4 条） |
| `--render=all` | 20 条全渲（本机约 7min，夜间跑） |
| `--record` | 覆盖 `eval/baseline/report.json`（只写基线，不动 `cases/`） |
| `--timing-baseline` | 耗时也跟基线比（跨机器默认关闭，避免假红） |
| `--out=DIR` / `--baseline=FILE` / `--thresholds=FILE` | 覆盖默认路径 |
| `--producer=stub` | 默认；目前只有离线 stub，真实管线接入点见 §6 |
| `--producer=live` | live 开关；未接入时显式失败（不会静默回退 stub） |
| `--split-date=YYYY-MM-DD` | producer 切换日，写进 `baseline.splitDate`（默认当天） |
| `--accept-producer-switch` | 覆盖不同 producer 的基线时必须显式带上；旧基线自动归档 |

---

## 1. 什么叫「完成」

> 先区分两种「完成」：
> - **契约完成（现在能自动判）**：stub 产出的 Spec 过恒等式、机检 8 条、稿件规则、渲染与一致性。
> - **产品完成（live 接入后才成立）**：真实 LLM + TTS 产出的成片达到下表数字。
> 下表是门禁；但 **offline-stub 的 100% 只覆盖第一种**，不能当第二种汇报。

一次 PR 必须同时满足（数字全部来自 `eval/thresholds.json`）：

| 指标 | 目标 | 红线（门禁） |
|---|---|---|
| 一次通过率（无 major issue） | ≥50% | <40% |
| 人工六维参考中位数 | ≥22/30 | <20 |
| ≥26 分占比 | ≥15% | <15% |
| 预览耗时（45 帧 @0.5 分辨率，p90） | ≤4s | >12s |
| 渲染耗时（90 帧 @0.5 分辨率，p90） | ≤8s | >25s |
| 同 spec + 同音频一致性 | 100% | <100% |
| 与基线比：通过率 | — | 下降 >5 个百分点 |
| 与基线比：一致性 | — | 低于基线 |

另外两条硬约束：

- 渲染样本数 < `consistency.requireSamples`（默认 1）→ 红；`--render=off` 只能本地排查。
- 任一 case 渲染异常 → 红。

这对应 `docs/design-v1.0.md` §17 与 `docs/PRD-v0.1.md` §8 的发布门槛；耗时是**固定探针口径**，
不是 60s 全片（全片口径在真实管线接入后由 `--render=all` + 基线对比覆盖）。

## 2. 目录

```
eval/
├─ cases/                 20 条 golden set（tech/life/business/education 各 5）
├─ thresholds.json        门禁唯一数字来源（改坏它，CI 必红）
├─ baseline/report.json   基线报告（--record 生成，用于退化对比）
├─ src/
│  ├─ cli.ts              一条命令的入口
│  ├─ cases.ts            加载 + 结构校验（20 条 / 每域 5 条 / id 唯一）
│  ├─ producer/stub.ts    离线确定性 producer：一句话 + brief → 合法 VideoSpec
│  ├─ graders/contract.ts 机检 8 条 + 稿件五规则 + 作者预期
│  ├─ graders/render.ts   预览/渲染耗时、同 spec 一致性、响度、字幕结构
│  ├─ aggregate.ts        汇总 + 门禁（含基线退化对比）
│  ├─ report.ts           终端 / Markdown / JSON
│  └─ text.ts, corpus.ts  评测侧文本规则与 stub 语料
└─ test/                  node:test（25 条：结构、契约、门禁、解耦、只读）
```

## 3. 每条 golden case 的字段

```json
{
  "id": "tech-01",
  "domain": "tech",
  "title": "天空为什么是蓝的",
  "input": "为什么天空是蓝的，而不是紫色的",
  "brief": { "targetSeconds": 60, "audience": "…", "tone": "科普", "aspect": "9:16", "voice": "vp_firefly" },
  "expect": { "chapters": { "min": 1, "max": 1 }, "durationSec": { "min": 55, "max": 70 } },
  "human": {
    "ratedAt": "2026-11-28",
    "rater": "eval-baseline-v1（人工盲评）",
    "scores": { "topic": 5, "motion": 4, "texture": 4, "style": 4, "creativity": 3, "layout": 4 },
    "note": "选题干净，瑞利散射解释到位；动效只有高亮，创意一般。"
  },
  "seed": 20261101
}
```

- `input`：用户原话（一句话），评测时原样交给 producer。
- `expect.chapters` / `expect.durationSec`：**作者独立写的预期**，producer 不读；`cases.test.ts` 有专门测试证明改预期不改产物。
- `human.scores`：`design §10.2` 六维（选题/动效/质感/风格/创意/排版），各 5 分；`humanTotal` 由代码求和，不落盘。
- `seed`：producer 的确定性种子（同一 case 每次产出同一 spec）。

### 加一条 case

1. 新建 `cases/<domain>-NN.json`，填上面的字段（文件名必须等于 `id`）。
2. `pnpm --filter @video/eval test` —— 结构、20 条/每域 5 条、预期自洽三项会先卡住。
3. `pnpm eval --record` 更新基线（**只写 `baseline/`**）。

## 4. 分数不可手改

- 报告里的每个数字都由 `pnpm eval` 重新计算；`report.json` / `report.md` 是产物，不是数字来源。
- `--record` 只覆盖 `baseline/report.json`，不写 `cases/`；`test/decoupling.test.ts` 会在运行前后比对 `cases/` 目录签名，被改写就红。
- 人工六维分只在 `cases/*.json` 里出现；改分必须走 PR diff，和代码一起评审。
- `thresholds.json` 有 zod 校验（负数、>100% 直接拒），避免把红线改成「永远绿」。

## 5. 与 fixtures 解耦

- eval 不读 `packages/spec/fixtures/**`（没有 import，也没有路径引用；`test/decoupling.test.ts` 静态扫描 + 运行期只读校验）。
- eval 的 Spec 由 `producer/stub.ts` 从 case 自己的 `input + brief` 生成，音频由 case 自己的词流合成。
- 因此改 fixture 不会改变评分；改 **契约 / 渲染 / 阈值** 才会。

## 6. 接入真实管线（M1 之后）

**已定策略（决策 A）**：`--producer=live` 只是开关，**默认仍是 `stub`**；M1 管线一通就替换
`src/producer/live.ts`，评分器 / `thresholds.json` / 报告格式一律不动，**不做双轨**。
在实现前，`live.ready()` 会在跑任何 case 之前显式失败（`test/live.test.ts`）。

`producer` 是一个窄接口（`ProducedArtifact`）：

```ts
{ caseId, producer, spec: VideoSpec, usage: { tokensIn, tokensOut, credits } | null, producerMs, notes }
```

替换顺序：

1. 在 `src/producer/live.ts` 实现 `produceLive`：跑 `@video/agent`（真 LLM）→ `packages/tts` →
   `services/align` → shots → `resolveChapterShots`，`parseSpec` 全绿后返回；ledger 的 token/积分填进 `usage`。
2. `src/producer/index.ts` 的 `liveProducer.ready()` 去掉失败、接上真实实现；CLI 参数不变。
3. 用 `--render=all` 跑一次，`--record` 生成 **live 基线**（与 stub 同一份 `baseline/report.json`，同一套阈值）。
4. 等 `packages/verify` 落地后，把 VLM 六维接进 `graders/contract.ts` 的 minor 项（当前人工分是参考分，不冒充模型评分）。

**live 基线切换流程（决策 A）**：live 接入后**覆盖同一份** `baseline/report.json`；覆盖前用 tag/commit 保留旧 stub 基线。
报告固定记录 `producer` 与 `baseline.splitDate`；thresholds 不变；**不做 stub/live 跨 producer 退化比较**。

```bash
# 1) 先给旧 stub 基线打 tag（覆盖前）
git tag baseline-stub-2026-11-30

# 2) live 接入后第一次 --record：脚本会拒绝静默覆盖，并提示归档
pnpm eval --producer=live --render=all --record
#    → 报错：拒绝覆盖不同 producer 的基线（旧=stub，新=live）

# 3) 带 --accept-producer-switch + 切换日重跑：旧基线自动归档到 baseline/archive/
pnpm eval --producer=live --render=all --record --split-date=2026-12-08 --accept-producer-switch
```

`--split-date` 缺省为当天（YYYY-MM-DD 校验）；跨 producer 时门禁只记一条
`regression.skipped`（口径不同，比较无意义），其余红线照旧。

## 7. CI

**已定策略（决策 A）**：PR 门禁固定 `windows-latest`；ubuntu 只做夜间实验。

`.github/workflows/eval.yml`（windows-latest，与生产本机一致）：

```yaml
- run: pnpm install --frozen-lockfile
- run: pnpm --filter @video/render exec remotion browser ensure
- run: pnpm --filter @video/spec build
- run: pnpm eval --gate --render=1
```

`.github/workflows/eval-nightly.yml`（`schedule` + `workflow_dispatch`，`continue-on-error: true`）：
同一命令跑 `ubuntu-latest`，只用来对比字体 / Chromium / 一致性，**不阻塞任何合入**。

**实验窗口 2026-11-30 ~ 2026-12-07**：先连续一周固定 `--render=1`，对比 Ubuntu / Windows 的
一致性与耗时；一周后再评估是否扩到 `--render=all` 或迁 runner。

「退化即红」的证据链：

- `thresholds.json` 任一红线被改坏 → `evaluateGate` 失败 → 退出码 1（`test/gate.test.ts` 覆盖）。
- 通过率 / 一致性相对基线下降 → 红（默认比较；耗时比较需 `--timing-baseline`）。
- 渲染异常、样本不足、`--render=off` → 红。

> **F 复核点**：Chromium 缓存键（当前 `hashFiles('pnpm-lock.yaml')`）是否要把 Remotion 版本并入；
> 缓存目录 `packages/render/node_modules/.remotion` 在 windows runner 的命中率；
> 夜间 ubuntu 实验的保留策略。

## 8. 依赖（AGENTS.md 铁律 7）

| 依赖 | 为什么标准库不够 |
|---|---|
| `@video/spec` | 复用 `VideoSpec` 类型、`parseSpec` 五条恒等式、`resolveChapterShots`、整数采样点换算；自己再写一套会与契约漂移 |
| `@video/render` | 评测必须跑真渲染链（bundle → 逐镜头 → concat → 终混 → loudnorm）；重写等于重写合成器 |
| `@video/tts` | 占位人声轨要写 16-bit mono WAV；统一用 `encodeWav`，避免仓库里出现第四份 RIFF 头。只在评测脚本侧引用，不进浏览器组件 |
| `zod` | golden case / 阈值 / 报告的结构校验，与仓库同版本；手写校验会静默放过缺字段 |
| `tsx` / `typescript` | 直接跑 TS（node --test 需要 loader），与其它包一致 |

## 9. 已知限制

- **离线 stub 不是模型质量**：它只产生结构合法的 Spec，用来守住契约、渲染与门禁；报告里以 `producer=offline-stub` 标注。
- **token/积分为 0** 是这一层的正常值（不调 LLM）；接入 `live` 后由 ledger 填。
- 一致性是抽样 5 帧 + 总帧数 + props 哈希；逐帧全量比对在 `packages/render` 的 `verify:frames` 里做（450/450），不在每次 CI 里跑。
- 渲染耗时是固定探针，不是 60s 全片；跨机器耗时回归需 `--timing-baseline` + 合适的 `timeFactor`。
- 渲染探针使用 **eval 自己的** `eval/out/render/<case>/public` 作为 `publicDir`（D 的契约：public 内容参与 bundle 缓存键）；
  `AssetResolver` 只映射人声 / Logo，未知 assetId 或 BGM 一律显式 `AssetResolverError`，不回退 `public/assets` 猜测。

## 10. M1 指标采集（与 20 条 golden set 分开）

M1 真实管线产出不再靠 stub 结构代表模型质量，但也**不把 M1 指标塞进旧门禁**。
新增一条独立命令：

```bash
pnpm --filter @video/eval m1:collect -- --input=<run-dir> --case=m1-01
pnpm --filter @video/eval m1:collect -- --input=<run-dir> --case=m1-01 --gate   # 验收失败退出 1
```

- 输入目录必须含 `spec.json` / `storyboard.json` / `verify-stills.json` / `trace.jsonl`；
  缺任何一份、结构不符、或四份不是同一次运行（propsHash / specId / 镜头数不一致）→ 退出 1，**不造数据**。
- 输出 `out/m1/<case>/metrics.json` + `report.md`。
- 5 条任务在 `eval/m1/cases/`：全部 60–90s，跨任务覆盖 8 类 beat + 6 个 M1 block，
  至少 1 条 numeric、1 条 abstract；不使用外部图片，数字必须带来源与授权说明。
- 指标：纯文字镜头 / 视觉锚点通过率 / 复读率 / block 多样性 / 静帧门首次通过率 /
  修复轮数 / 工具调用 / token / 成本 / 渲染耗时。
- 阈值在 `eval/m1/thresholds.json`，全部标注「M1 实测后校准」。

**旧门禁不变**：`pnpm eval --gate --render=1` 仍然只跑 20 条 golden set 与渲染探针；
`eval/m1/**` 与 `src/m1/**` 只被 `m1:collect` 和对应测试引用，不参与 `evaluateGate`。
细则见 `eval/m1/README.md`。
