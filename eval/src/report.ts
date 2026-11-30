/**
 * 报告输出：终端摘要 + Markdown + JSON（同一份 metrics，不二次计算）。
 */

import type { CaseResult, Report } from "./types.js";

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const ms = (value: number): string => `${value.toFixed(0)}ms`;

export function printSummary(report: Report): void {
  const { metrics, gate } = report;
  const isStub = report.environment.producer.includes("offline");
  const lines: string[] = [];
  lines.push("");
  lines.push("=== 评测报告（eval/out/report.md）===");
  lines.push(
    `producer: ${report.environment.producer} · 基线拆分日 ${report.producerSplitDate} · 样本: ${metrics.total} 条 · 渲染样本: ${report.renderedCases.length} 条`,
  );
  lines.push("");
  if (isStub) {
    lines.push("⚠️  offline-stub 基线：通过率/一致性只证明契约、渲染与门禁本身，");
    lines.push("    ⚠️  不代表模型质量（live producer 未接入），不可当产品指标对外汇报。");
  } else {
    lines.push("✅ live producer：通过率按 PRD §8 的产品口径解读（机检硬门槛 + 人工参考分）。");
  }
  lines.push("");
  lines.push("  指标                  结果                 门槛");
  lines.push(
    `  一次通过率            ${pct(metrics.passRate).padEnd(20)} ≥${pct(report.thresholds.passRate.target)}（红线 <${pct(
      report.thresholds.passRate.min,
    )}）`,
  );
  lines.push(
    `  预览耗时 p90          ${ms(metrics.previewMs.p90).padEnd(20)} ≤${report.thresholds.preview.targetMs}ms（红线 >${
      report.thresholds.preview.maxMs
    }ms）`,
  );
  lines.push(
    `  渲染耗时 p90          ${ms(metrics.renderMs.p90).padEnd(20)} ≤${report.thresholds.render.targetMs}ms（红线 >${
      report.thresholds.render.maxMs
    }ms）`,
  );
  lines.push(
    `  同 spec 一致性        ${`${metrics.consistency.framesMatched}/${metrics.consistency.framesCompared}`.padEnd(20)} 必须 100%`,
  );
  lines.push(
    `  人工六维参考中位数    ${`${metrics.humanMedian.toFixed(1)}/30`.padEnd(20)} ≥${report.thresholds.human.medianTarget}`,
  );
  lines.push(
    `  token / 积分          ${`${metrics.tokens.in}+${metrics.tokens.out} / ${metrics.credits.toFixed(4)}`.padEnd(20)} 仅 LLM 计费`,
  );
  lines.push(`  本次耗时              ${(metrics.elapsedMs / 1000).toFixed(1)}s`);
  lines.push("");
  lines.push(gate.ok ? "门禁: 通过 ✅" : `门禁: 失败 ❌（${gate.failures.length} 项）`);
  for (const failure of gate.failures) lines.push(`  - ${failure}`);
  lines.push("");
  console.log(lines.join("\n"));
}

export function toMarkdown(report: Report): string {
  const { metrics, thresholds, gate } = report;
  const isStub = report.environment.producer.includes("offline");
  const out: string[] = [];

  out.push("# 评测报告（golden set v1）");
  out.push("");
  if (isStub) {
    out.push("> ⚠️ **producer = offline-stub（离线确定性 stub，不调 LLM / TTS）。**");
    out.push("> 本报告的通过率、耗时、一致性只证明 **契约 / 渲染链 / 门禁本身**，**不代表模型质量**；");
    out.push("> live producer 未接入前，**不得把 100% 通过率写成产品指标**（PRD §8 的一次通过率指真实模型产出）。");
  } else {
    out.push("> ✅ **producer = live**：本报告按 PRD §8 的产品口径解读。");
  }
  out.push("");
  out.push(`- 生成时间：${report.generatedAt}`);
  out.push(`- producer：\`${report.environment.producer}\``);
  out.push(`- 基线拆分日（producer 切换点）：${report.producerSplitDate}`);
  out.push(`- 环境：${report.environment.platform} · node ${report.environment.node} · ${report.environment.cpus} 核`);
  out.push(`- 样本：${metrics.total} 条（渲染 ${report.renderedCases.length} 条：${report.renderedCases.join(", ") || "无"}）`);
  out.push("");

  out.push(isStub ? "## 四项验收指标（offline-stub 契约基线）" : "## 四项验收指标");
  out.push("");
  if (isStub) {
    out.push("> 下表的通过率是 **stub 结构产出**的契约通过率，不是模型质量指标；对外汇报请等 live producer 接入。");
    out.push("");
  }
  out.push("| 指标 | 本次 | 目标 | 红线 | 结论 |");
  out.push("|---|---|---|---|---|");
  out.push(
    `| 一次通过率 | ${pct(metrics.passRate)}（${metrics.passed}/${metrics.total}） | ≥${pct(
      thresholds.passRate.target,
    )} | <${pct(thresholds.passRate.min)} | ${metrics.passRate >= thresholds.passRate.min ? "✅" : "❌"} |`,
  );
  out.push(
    `| 预览耗时（p90 / p50） | ${ms(metrics.previewMs.p90)} / ${ms(metrics.previewMs.p50)}（${
      thresholds.preview.frames
    } 帧 @0.5） | ≤${thresholds.preview.targetMs}ms | >${thresholds.preview.maxMs}ms | ${
      metrics.previewMs.p90 <= thresholds.preview.maxMs ? "✅" : "❌"
    } |`,
  );
  out.push(
    `| 渲染耗时（p90 / p50） | ${ms(metrics.renderMs.p90)} / ${ms(metrics.renderMs.p50)}（${
      thresholds.render.frames
    } 帧 @0.5） | ≤${thresholds.render.targetMs}ms | >${thresholds.render.maxMs}ms | ${
      metrics.renderMs.p90 <= thresholds.render.maxMs ? "✅" : "❌"
    } |`,
  );
  out.push(
    `| 同 spec + 同音频一致性 | ${metrics.consistency.framesMatched}/${metrics.consistency.framesCompared}（${pct(
      metrics.consistency.ratio,
    )}） | 100% | 出现不可复现 | ${metrics.consistency.ratio >= thresholds.consistency.minRatio ? "✅" : "❌"} |`,
  );
  out.push("");
  out.push(
    `> 预览/渲染耗时为**固定探针**口径（前 N 帧、0.5 分辨率、含逐镜头渲染 + concat + mux + 终混），不是 60s 全片耗时；` +
      `全片口径见 design §17，接入真实管线后用 \`--render=all\` 才比较。`,
  );
  out.push("");
  out.push(
    `人工六维参考分：中位数 ${metrics.humanMedian.toFixed(1)}/30（目标 ≥${thresholds.human.medianTarget}，红线 <${
      thresholds.human.medianMin
    }）；≥26 分占比 ${pct(metrics.humanTopShare)}（目标 ≥${pct(thresholds.human.topShareTarget)}）。` +
      ` 参考分是 golden set 自带的人工评分，**运行期不重算、不写回**。`,
  );
  out.push("");
  out.push(
    `token / 积分：${metrics.tokens.in} in + ${metrics.tokens.out} out / ${metrics.credits.toFixed(4)} 积分（只对 LLM 计费；离线 stub 不调模型，故为 0）。`,
  );
  out.push("");

  out.push("## 门禁");
  out.push("");
  out.push(gate.ok ? "**通过 ✅**" : "**失败 ❌**");
  out.push("");
  out.push("| 检查 | 结果 | 说明 |");
  out.push("|---|---|---|");
  for (const check of gate.checks) {
    out.push(`| ${check.id} | ${check.ok ? "✅" : "❌"} | ${escapePipe(check.detail)} |`);
  }
  out.push("");

  out.push("## 20 条清单");
  out.push("");
  out.push("| # | id | 领域 | 章 | 时长 | 镜头 | 人工分 | 结果 | 主要问题 |");
  out.push("|---|---|---|---|---|---|---|---|---|");
  report.cases.forEach((item, index) => {
    const majors = item.issues.filter((issue) => issue.severity === "major");
    out.push(
      `| ${index + 1} | ${item.id} | ${item.domain} | ${item.chapters} | ${(item.durationMs / 1000).toFixed(1)}s | ${
        item.shots
      } | ${item.human.total}/30 | ${item.pass ? "✅" : "❌"} | ${
        majors.length === 0 ? "—" : escapePipe(majors.map((issue) => issue.code).join(", "))
      } |`,
    );
  });
  out.push("");

  if (report.renderedCases.length > 0) {
    out.push("## 渲染探针");
    out.push("");
    out.push("| id | 画幅 | 预览 | 渲染 | 一致性 | 响度 | 字幕 |");
    out.push("|---|---|---|---|---|---|---|");
    for (const item of report.cases) {
      if (!item.render) continue;
      const probe = item.render;
      out.push(
        `| ${item.id} | ${probe.size.width}×${probe.size.height} | ${ms(probe.previewMs)} | ${ms(probe.renderMs)} | ${
          probe.consistency.framesMatched
        }/${probe.consistency.framesCompared} | ${probe.loudness ? `${probe.loudness.lufs.toFixed(2)} LUFS` : "—"} | ${
          probe.captions.ok ? "✅" : "❌"
        } |`,
      );
    }
    out.push("");
  }

  const failures = report.cases.flatMap((item) =>
    item.issues
      .filter((issue) => issue.severity === "major")
      .map((issue) => ({ id: item.id, ...issue })),
  );
  out.push("## 失败详情（major）");
  out.push("");
  if (failures.length === 0) {
    out.push("无。");
  } else {
    out.push("| id | code | 说明 | 定位 |");
    out.push("|---|---|---|---|");
    for (const failure of failures.slice(0, 60)) {
      out.push(`| ${failure.id} | ${failure.code} | ${escapePipe(failure.message)} | ${failure.where ?? "—"} |`);
    }
    if (failures.length > 60) out.push(`| … | … | 省略 ${failures.length - 60} 条 | |`);
  }
  out.push("");

  out.push("## 口径与不可手改");
  out.push("");
  out.push("- 一次通过率 = 无 major issue 的 case 数 / 20；major 全部来自 `docs/design-v1.0.md` §10.1 机检、§11 稿件规则与作者预期。");
  out.push("- 同 spec 一致性 = 同一 props 连渲两次，抽样 5 帧比 PNG 字节，并要求 mp4 总帧数与 props 哈希一致。");
  out.push("- 分数不落盘、不手改：报告每次由 `pnpm eval` 重新计算；`--record` 只覆盖 `baseline/report.json`，不碰 `cases/`。");
  out.push("- golden set 只作评测数据，**不作为任何 prompt 的 few-shot**；生产 stub 不读取 `cases/` 之外的期望字段。");
  out.push("- **live producer 未接入**：`--producer=live` 会显式失败（见 `test/live.test.ts`），不会静默回退成 stub 报告。");
  out.push("- 退化比较只在**同一 producer** 内进行；stub → live 切换时旧基线归档到 `baseline/archive/`，不做跨 producer 对比。");
  out.push("");
  return `${out.join("\n")}\n`;
}

function escapePipe(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/** 给报告渲染的辅助（测试用）。 */
export function summarizeCaseLine(item: CaseResult): string {
  return `${item.id} ${item.pass ? "PASS" : "FAIL"} ${(item.durationMs / 1000).toFixed(1)}s ${item.chapters}ch ${item.shots}shots`;
}
