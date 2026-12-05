# M1 基线

**当前不预置 M1 数值基线。** 原因：

- M1 真实管线（LLM + TTS + 对齐 + storyboard + verify.stills）尚未在 eval 侧接入；
- 用 stub 或手工数字填一份“M1 基线”会伪造产品指标，违反 eval 的「不造数据」原则；
- 旧 20 条 golden set 的 stub 基线仍在 `eval/baseline/report.json`，旧门禁不受影响。

首次真实 M1 跑通后：

1. `pnpm --filter @video/eval m1:collect -- --input=<run-dir> --case=m1-01 --out=eval/m1/baseline/m1-01`
2. 把 `metrics.json` 随 PR 提交，并在报告中记录 run 的 `producer` / commit / 日期；
3. 阈值仍读 `eval/m1/thresholds.json`，先按实测校准再收紧；
4. 不在旧 `pnpm eval --gate` 里比较 M1 基线。
