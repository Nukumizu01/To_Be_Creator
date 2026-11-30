# 评测报告（golden set v1）

> ⚠️ **producer = offline-stub（离线确定性 stub，不调 LLM / TTS）。**
> 本报告的通过率、耗时、一致性只证明 **契约 / 渲染链 / 门禁本身**，**不代表模型质量**；
> live producer 未接入前，**不得把 100% 通过率写成产品指标**（PRD §8 的一次通过率指真实模型产出）。

- 生成时间：2026-11-30T12:07:04.942Z
- producer：`offline-stub@1（不调 LLM / TTS）`
- 基线拆分日（producer 切换点）：2026-11-30
- 环境：win32-x64 · node v22.18.0 · 16 核
- 样本：20 条（渲染 4 条：tech-01, life-01, business-01, education-01）

## 四项验收指标（offline-stub 契约基线）

> 下表的通过率是 **stub 结构产出**的契约通过率，不是模型质量指标；对外汇报请等 live producer 接入。

| 指标 | 本次 | 目标 | 红线 | 结论 |
|---|---|---|---|---|
| 一次通过率 | 100.0%（20/20） | ≥50.0% | <40.0% | ✅ |
| 预览耗时（p90 / p50） | 5523ms / 4971ms（45 帧 @0.5） | ≤4000ms | >12000ms | ✅ |
| 渲染耗时（p90 / p50） | 11122ms / 9013ms（90 帧 @0.5） | ≤8000ms | >25000ms | ✅ |
| 同 spec + 同音频一致性 | 20/20（100.0%） | 100% | 出现不可复现 | ✅ |

> 预览/渲染耗时为**固定探针**口径（前 N 帧、0.5 分辨率、含逐镜头渲染 + concat + mux + 终混），不是 60s 全片耗时；全片口径见 design §17，接入真实管线后用 `--render=all` 才比较。

人工六维参考分：中位数 23.5/30（目标 ≥22，红线 <20）；≥26 分占比 25.0%（目标 ≥15.0%）。 参考分是 golden set 自带的人工评分，**运行期不重算、不写回**。

token / 积分：0 in + 0 out / 0.0000 积分（只对 LLM 计费；离线 stub 不调模型，故为 0）。

## 门禁

**通过 ✅**

| 检查 | 结果 | 说明 |
|---|---|---|
| passRate | ✅ | 100.0%（20/20），目标 ≥50% / 红线 <40% |
| humanMedian | ✅ | 23.5/30，目标 ≥22 / 红线 <20 |
| humanTopShare | ✅ | 25% 条目 ≥26 分，目标 ≥15% |
| render.samples | ✅ | 渲染样本 4 条（要求 ≥1） |
| render.errors | ✅ | 无渲染异常 |
| preview.p90 | ✅ | 5523ms（45 帧 @0.5 分辨率），目标 ≤4000ms / 红线 >12000ms |
| render.p90 | ✅ | 11122ms（90 帧 @0.5 分辨率），目标 ≤8000ms / 红线 >25000ms |
| consistency.ratio | ✅ | 20/20 帧一致（100.0%），要求 100% |
| consistency.frames | ✅ | mp4 总帧数一致=true / props 哈希一致=true |
| regression.passRate | ✅ | 通过率 100.0% vs 基线 100.0%（允许下降 ≤5%） |
| regression.consistency | ✅ | 一致性 100.0% vs 基线 100.0% |

## 20 条清单

| # | id | 领域 | 章 | 时长 | 镜头 | 人工分 | 结果 | 主要问题 |
|---|---|---|---|---|---|---|---|---|
| 1 | tech-01 | tech | 1 | 58.8s | 25 | 24/30 | ✅ | — |
| 2 | tech-02 | tech | 1 | 90.9s | 38 | 22/30 | ✅ | — |
| 3 | tech-03 | tech | 2 | 146.9s | 62 | 27/30 | ✅ | — |
| 4 | tech-04 | tech | 3 | 243.8s | 102 | 21/30 | ✅ | — |
| 5 | tech-05 | tech | 3 | 305.3s | 128 | 26/30 | ✅ | — |
| 6 | life-01 | life | 1 | 59.0s | 25 | 23/30 | ✅ | — |
| 7 | life-02 | life | 1 | 73.6s | 31 | 25/30 | ✅ | — |
| 8 | life-03 | life | 1 | 119.4s | 51 | 22/30 | ✅ | — |
| 9 | life-04 | life | 2 | 176.8s | 75 | 26/30 | ✅ | — |
| 10 | life-05 | life | 3 | 272.2s | 115 | 20/30 | ✅ | — |
| 11 | business-01 | business | 1 | 59.6s | 25 | 21/30 | ✅ | — |
| 12 | business-02 | business | 1 | 89.9s | 37 | 24/30 | ✅ | — |
| 13 | business-03 | business | 2 | 150.3s | 63 | 26/30 | ✅ | — |
| 14 | business-04 | business | 2 | 212.7s | 89 | 23/30 | ✅ | — |
| 15 | business-05 | business | 3 | 301.7s | 126 | 25/30 | ✅ | — |
| 16 | education-01 | education | 1 | 60.2s | 24 | 22/30 | ✅ | — |
| 17 | education-02 | education | 1 | 91.7s | 37 | 27/30 | ✅ | — |
| 18 | education-03 | education | 2 | 150.7s | 62 | 24/30 | ✅ | — |
| 19 | education-04 | education | 3 | 238.4s | 98 | 20/30 | ✅ | — |
| 20 | education-05 | education | 3 | 301.1s | 123 | 23/30 | ✅ | — |

## 渲染探针

| id | 画幅 | 预览 | 渲染 | 一致性 | 响度 | 字幕 |
|---|---|---|---|---|---|---|
| tech-01 | 540×960 | 5523ms | 9013ms | 5/5 | -13.77 LUFS | ✅ |
| life-01 | 540×960 | 5025ms | 11122ms | 5/5 | -13.49 LUFS | ✅ |
| business-01 | 960×540 | 4843ms | 11059ms | 5/5 | -14.00 LUFS | ✅ |
| education-01 | 540×960 | 4971ms | 8525ms | 5/5 | -13.59 LUFS | ✅ |

## 失败详情（major）

无。

## 口径与不可手改

- 一次通过率 = 无 major issue 的 case 数 / 20；major 全部来自 `docs/design-v1.0.md` §10.1 机检、§11 稿件规则与作者预期。
- 同 spec 一致性 = 同一 props 连渲两次，抽样 5 帧比 PNG 字节，并要求 mp4 总帧数与 props 哈希一致。
- 分数不落盘、不手改：报告每次由 `pnpm eval` 重新计算；`--record` 只覆盖 `baseline/report.json`，不碰 `cases/`。
- golden set 只作评测数据，**不作为任何 prompt 的 few-shot**；生产 stub 不读取 `cases/` 之外的期望字段。
- **live producer 未接入**：`--producer=live` 会显式失败（见 `test/live.test.ts`），不会静默回退成 stub 报告。
- 退化比较只在**同一 producer** 内进行；stub → live 切换时旧基线归档到 `baseline/archive/`，不做跨 producer 对比。

