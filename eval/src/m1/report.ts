/**
 * M1 报告：metrics.json 的人读版本。
 *
 * 报告只读 `M1Metrics`，不重新计算；所有数字与 JSON 一致。
 */

import type { M1Check, M1Metrics } from "./types.js";

const pct = (value: number | null): string => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const num = (value: number | null, digits = 3): string =>
  value === null ? "n/a" : value.toFixed(digits);

const CHECK_LABELS: Record<string, string> = {
  "task.duration": "任务时长",
  "task.beats": "beat 覆盖",
  "task.blocks": "requiredBlocks",
  "task.shots": "镜头数",
  textOnlyShots: "纯文字镜头",
  "textOnly.consistency": "纯文字口径一致",
  anchorPassRate: "视觉锚点通过率",
  repetitionRate: "复读率",
  blockDiversity: "block 多样性",
  stillGateFirstPassRate: "静帧门首次通过率",
  "stillGate.finalPass": "静帧门最终通过",
  "fixRounds.avg": "平均修复轮数",
  "fixRounds.maxPerShot": "单镜最大 error 轮数",
  toolCallsPer60s: "工具调用 / 60s",
  tokensPer60s: "token / 60s",
  costPer60s: "成本 / 60s",
  renderMs: "成片渲染耗时",
  dataIntegrity: "数据真实性",
};

export function toM1Markdown(metrics: M1Metrics): string {
  const out: string[] = [];
  const { acceptance, thresholds } = metrics;

  out.push(`# M1 指标报告 — ${metrics.caseId} · ${metrics.taskTitle}`);
  out.push("");
  out.push("> M1 口径：9:16 / 60–90s / 6 blocks（16:9 不在 M1）；指标定义见 `docs/design-v1.0.md` §17 与 `packages/render/docs/visual-system-v1.0.md` §7.1。");
  out.push("> 本报告由 `m1:collect` 从 `spec.json + storyboard.json + verify-stills.json + trace.jsonl` 重算；缺任何一份输入都会失败，不补默认值。");
  out.push("");
  out.push(`- 生成时间：${metrics.generatedAt || "（测试未设置）"}`);
  out.push(`- 任务：\`${metrics.caseId}\` · ${metrics.taskKind}`);
  out.push(`- 时长：${metrics.durationSec.toFixed(1)}s（任务目标 ${metrics.durationTargetSec}s）`);
  out.push(`- 镜头：${metrics.shots} · block ${metrics.blocks.kinds} 种 · beat ${metrics.beatTypesSeen.join(" / ") || "未标注"}`);
  out.push(`- 验收：**${acceptance.ok ? "通过 ✅" : "失败 ❌"}**（${acceptance.checks.filter((item) => item.ok).length}/${acceptance.checks.length} 项）`);
  out.push("");

  out.push("## 核心指标");
  out.push("");
  out.push("| 指标 | 本次 | 目标 | 红线 | 结论 | 说明 |");
  out.push("|---|---|---|---|---|---|");
  for (const check of acceptance.checks) {
    out.push(row(check));
  }
  out.push("");

  out.push("## 指标明细");
  out.push("");
  out.push("| 指标 | 值 | 口径 |");
  out.push("|---|---|---|");
  out.push(`| 纯文字镜头 | ${metrics.textOnlyShots} | verify.stills；Spec 复算 ${metrics.specTextOnlyShots} |`);
  out.push(
    `| 视觉锚点通过率 | ${pct(metrics.anchor.passRate)}（${metrics.anchor.passShots}/${metrics.anchor.totalShots}） | anchorPct ≥6%；min ${num(metrics.anchor.minPct, 2)}% / p10 ${num(metrics.anchor.p10Pct, 2)}% / p50 ${num(metrics.anchor.p50Pct, 2)}% |`,
  );
  out.push(
    `| 复读率 | ${pct(metrics.repetition.rate)}（${metrics.repetition.duplicateShots}/${metrics.repetition.totalShots}） | verify.stills duplicateShots |`,
  );
  out.push(
    `| block 多样性 | ${metrics.blocks.kinds} 种；10 镜窗口最少 ${metrics.blocks.minWindowKinds} 种；最大连续 ${metrics.blocks.maxRun} | storyboard 顺序 |`,
  );
  out.push(
    `| 静帧门首次通过率 | ${pct(metrics.stillGate.firstPassRate)}（${metrics.stillGate.firstPassShots ?? "n/a"}/${metrics.stillGate.firstPassTotal ?? "n/a"}） | 来源 ${metrics.stillGate.firstPassSource}；失败轮 ${metrics.stillGate.failedRounds} |`,
  );
  out.push(
    `| 静帧门最终 | ${metrics.stillGate.finalPass ? "pass" : "fail"}（${pct(metrics.stillGate.finalPassRate)}） | ${metrics.stillGate.errors} error / ${metrics.stillGate.warns} warn |`,
  );
  out.push(
    `| 修复轮数 | 总 ${metrics.fixes.rounds} / 修复镜头 ${metrics.fixes.repairedShots} = ${num(metrics.fixes.avgPerRepairedShot, 2)}；单镜最大 ${metrics.fixes.maxFailedRoundsPerShot} | trace 的 .patch / repair 工具 + verify.stills error |`,
  );
  out.push(
    `| 工具调用 | ${metrics.tools.calls} 次（${num(metrics.tools.per60s, 1)} / 60s）；失败 ${metrics.tools.failed} | trace 中 tool != null |`,
  );
  out.push(
    `| token / 成本 | ${metrics.usage.tokens} tokens（in/out 未分列）；${metrics.usage.platformCost === null ? "费用 n/a" : `${num(metrics.usage.platformCost, 4)}`}；${num(metrics.usage.tokensPer60s, 0)} tokens / 60s | trace.cost + platformCost |`,
  );
  out.push(
    `| 渲染耗时 | 成片 ${metrics.timing.videoRenderMs === null ? "n/a" : `${(metrics.timing.videoRenderMs / 1000).toFixed(1)}s`}；storyboard ${metrics.timing.stillRenderMs === null ? "n/a" : `${(metrics.timing.stillRenderMs / 1000).toFixed(1)}s`} | trace.wallMs |`,
  );
  out.push("");

  out.push("## block 分布");
  out.push("");
  out.push("| block | 镜头数 |");
  out.push("|---|---|");
  for (const item of metrics.blocks.distribution) {
    out.push(`| ${item.block} | ${item.shots} |`);
  }
  out.push("");

  out.push("## 工具调用");
  out.push("");
  out.push("| 工具 | 次数 |");
  out.push("|---|---|");
  const tools = Object.entries(metrics.tools.byTool).sort((left, right) => right[1] - left[1]);
  if (tools.length === 0) out.push("| — | 0 |");
  for (const [tool, count] of tools) out.push(`| ${tool} | ${count} |`);
  out.push("");

  out.push("## 输入");
  out.push("");
  out.push("| 文件 | 字节 | sha256 |");
  out.push("|---|---|---|");
  if (metrics.inputs.length === 0) out.push("| — | — | — |");
  for (const file of metrics.inputs) out.push(`| ${file.name} | ${file.bytes} | ${file.sha256.slice(0, 16)}… |`);
  out.push("");

  out.push("## 口径与不可手改");
  out.push("");
  out.push("- 所有数字由 `m1:collect` 从输入产物重算；`metrics.json` / `report.md` 是产物，不是数字来源。");
  out.push(`- M1 阈值当前标注「${thresholds.calibration}」；只调数值，不改指标定义与结构。`);
  out.push("- 首次通过率取 trace 中**第一次** `verify.stills` 的 passShots / shotCount；没有该事件时为 n/a 并判失败，不用最终报告冒充首轮。");
  out.push("- 修复轮数 = `.patch` / `repair` 类工具调用；单镜最大轮数 = 同一镜头在多次 `verify.stills` 中仍有 error 的次数。");
  out.push("- token 来自 `trace.cost.llmTokens` 汇总；in/out 目前 trace 未分列，报告显式写 null，不拆分估计。");
  out.push("- 本报告不参与旧 `pnpm eval --gate`；20 条 golden set 的 stub 门禁保持独立。");
  out.push("");

  return `${out.join("\n")}\n`;
}

function row(check: M1Check): string {
  return `| ${CHECK_LABELS[check.id] ?? check.id} | ${escapePipe(check.actual)} | ${escapePipe(check.target)} | ${escapePipe(check.redline)} | ${check.ok ? "✅" : "❌"} | ${escapePipe(check.detail)} |`;
}

function escapePipe(text: string): string {
  return text.replace(/\|/gu, "\\|");
}
