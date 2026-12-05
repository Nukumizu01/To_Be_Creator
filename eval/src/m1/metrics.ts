/**
 * M1 指标计算：纯函数。
 *
 * 口径来源：design §17 / visual-system §7.1。
 * 所有数字都可从四份输入重算；缺失的指标返回 null 或显式检查失败，
 * 不用默认值伪装成“通过”。
 */

import { BEAT_TYPES, type VideoSpec } from "@video/spec";
import { percentile } from "../aggregate.js";
import type {
  M1Acceptance,
  M1Check,
  M1InputFile,
  M1Metrics,
  M1Task,
  M1Thresholds,
  StoryboardShot,
  TraceEvent,
} from "./types.js";
import type { M1Artifacts } from "./inputs.js";

const ANCHOR_MIN_PCT = 6;
const BLOCK_WINDOW = 10;

export interface MetricsOptions {
  generatedAt?: string;
  inputs?: M1InputFile[];
  inputDir?: string;
}

export function computeM1Metrics(
  artifacts: M1Artifacts,
  task: M1Task,
  thresholds: M1Thresholds,
  options: MetricsOptions = {},
): M1Metrics {
  const { spec, summary, storyboard, verifyStills, trace } = artifacts;
  const durationSec = summary.durationMs / 1000;
  const shots = storyboard.shots.length;

  const specTextOnlyShots = countSpecTextOnly(spec);
  const anchor = computeAnchor(storyboard.shots);
  const repetition = {
    duplicateShots: verifyStills.metrics.duplicateShots,
    totalShots: shots,
    rate: shots === 0 ? 0 : verifyStills.metrics.duplicateShots / shots,
  };
  const blocks = computeBlocks(storyboard.shots);
  const traceStats = computeTraceStats(trace, durationSec);
  const fixStats = computeFixStats(trace);
  const stillGate = {
    finalPass: verifyStills.pass,
    finalPassRate: shots === 0 ? 0 : verifyStills.metrics.passShots / shots,
    errors: verifyStills.metrics.errorCount,
    warns: verifyStills.metrics.warnCount,
    firstPassRate: traceStats.firstPass?.rate ?? null,
    firstPassShots: traceStats.firstPass?.passShots ?? null,
    firstPassTotal: traceStats.firstPass?.shotCount ?? null,
    firstPassSource: traceStats.firstPass ? ("trace" as const) : ("unavailable" as const),
    failedRounds: traceStats.failedGateRounds,
    dataUnverifiedShots: verifyStills.metrics.dataUnverifiedShots,
  };

  const metrics: M1Metrics = {
    schemaVersion: 1,
    generatedAt: options.generatedAt ?? "",
    caseId: task.id,
    taskTitle: task.title,
    taskKind: task.kind,
    ...(options.inputDir ? { inputDir: options.inputDir } : {}),
    durationSec,
    durationTargetSec: task.brief.targetSeconds,
    shots,
    beatTypesSeen: collectSpecBeats(spec),
    textOnlyShots: verifyStills.metrics.textOnlyShots,
    specTextOnlyShots,
    anchor,
    repetition,
    blocks,
    stillGate,
    fixes: fixStats,
    tools: {
      calls: traceStats.toolCalls,
      per60s: traceStats.toolCallsPer60s,
      failed: traceStats.failedToolCalls,
      byTool: traceStats.byTool,
    },
    usage: {
      llmCalls: traceStats.llmCalls,
      tokens: traceStats.tokens,
      tokensIn: null,
      tokensOut: null,
      tokensPer60s: traceStats.tokensPer60s,
      platformCost: traceStats.platformCost,
      costPer60s: traceStats.costPer60s,
      gpuSeconds: traceStats.gpuSeconds,
      ttsSeconds: traceStats.ttsSeconds,
    },
    timing: {
      stillRenderMs: traceStats.stillRenderMs,
      videoRenderMs: traceStats.videoRenderMs,
      traceWallMs: traceStats.traceWallMs,
      renderSource: "trace",
    },
    acceptance: { ok: false, checks: [] },
    thresholds,
    inputs: options.inputs ?? [],
  };

  metrics.acceptance = evaluateAcceptance(metrics, task);
  return metrics;
}

/* ------------------------------------------------------------------ *
 * Spec / storyboard
 * ------------------------------------------------------------------ */

/** 纯文字镜头：没有 scene，或 scene 只有 text 层。 */
export function countSpecTextOnly(spec: VideoSpec): number {
  let count = 0;
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      if (!shot.scene || !shot.scene.layers.some((layer) => layer.kind !== "text")) count += 1;
    }
  }
  return count;
}

export function computeAnchor(shots: readonly StoryboardShot[]): M1Metrics["anchor"] {
  const values = shots
    .map((shot) => shot.anchorPct)
    .filter((value): value is number => value !== null);
  const passShots = values.filter((value) => value >= ANCHOR_MIN_PCT).length;
  return {
    passShots,
    totalShots: shots.length,
    passRate: shots.length === 0 ? 0 : passShots / shots.length,
    minPct: values.length === 0 ? null : Math.min(...values),
    p10Pct: values.length === 0 ? null : percentile(values, 0.1),
    p50Pct: values.length === 0 ? null : percentile(values, 0.5),
  };
}

export function computeBlocks(shots: readonly StoryboardShot[]): M1Metrics["blocks"] {
  const blocks = shots.map((shot) => shot.block);
  const counts = new Map<string, number>();
  let maxRun = 0;
  let currentRun = 0;
  let previous: string | null = null;
  for (const block of blocks) {
    counts.set(block, (counts.get(block) ?? 0) + 1);
    if (block === previous) currentRun += 1;
    else currentRun = 1;
    previous = block;
    if (currentRun > maxRun) maxRun = currentRun;
  }

  const windowSize = Math.min(BLOCK_WINDOW, blocks.length);
  let minWindowKinds = windowSize === 0 ? 0 : Number.POSITIVE_INFINITY;
  if (windowSize > 0) {
    for (let start = 0; start + windowSize <= blocks.length; start += 1) {
      const kinds = new Set(blocks.slice(start, start + windowSize)).size;
      if (kinds < minWindowKinds) minWindowKinds = kinds;
    }
  }
  if (!Number.isFinite(minWindowKinds)) minWindowKinds = 0;

  const distribution = [...counts.entries()]
    .map(([block, count]) => ({ block, shots: count }))
    .sort((left, right) => right.shots - left.shots || left.block.localeCompare(right.block));

  return {
    kinds: counts.size,
    kindsPer10Shots: shots.length === 0 ? 0 : (counts.size / shots.length) * BLOCK_WINDOW,
    minWindowKinds,
    windowSize,
    maxRun,
    distribution,
  };
}

/* ------------------------------------------------------------------ *
 * Trace
 * ------------------------------------------------------------------ */

interface GateSummary {
  pass: boolean | null;
  passShots: number;
  shotCount: number;
  errorShotIds: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNumber(record: Record<string, unknown> | null, key: string): number | null {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 从 trace 的 gate 字段安全读取 verify.stills 摘要；结构不符时返回 null。 */
export function readGateSummary(gate: unknown): GateSummary | null {
  const outer = asRecord(gate);
  if (!outer) return null;
  // 兼容 { gate: { ... } } 与直接 StillGateResult 两种落盘形态。
  const record = asRecord(outer.gate) ?? outer;
  const metrics = asRecord(record.metrics);
  if (!metrics) return null;
  const shotCount = readNumber(metrics, "shotCount");
  const passShots = readNumber(metrics, "passShots");
  if (shotCount === null || passShots === null) return null;

  const errorShotIds = new Set<string>();
  for (const key of ["errors", "issues"] as const) {
    const list = record[key];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const issue = asRecord(item);
      if (!issue) continue;
      if (issue.severity !== undefined && issue.severity !== "error") continue;
      const shotId = issue.shotId;
      if (typeof shotId === "string") errorShotIds.add(shotId);
    }
  }

  const pass = typeof record.pass === "boolean" ? record.pass : null;
  return { pass, passShots, shotCount, errorShotIds: [...errorShotIds] };
}

export function isRepairTool(tool: string): boolean {
  return /\.patch$/u.test(tool) || /(^|\.)(repair|fix|critic)(\.|$)/u.test(tool);
}

interface TraceStats {
  toolCalls: number;
  toolCallsPer60s: number;
  failedToolCalls: number;
  byTool: Record<string, number>;
  llmCalls: number;
  tokens: number;
  tokensPer60s: number;
  platformCost: number | null;
  costPer60s: number | null;
  gpuSeconds: number;
  ttsSeconds: number;
  stillRenderMs: number | null;
  videoRenderMs: number | null;
  traceWallMs: number;
  failedGateRounds: number;
  firstPass: { passShots: number; shotCount: number; rate: number } | null;
}

export function computeTraceStats(trace: readonly TraceEvent[], durationSec: number): TraceStats {
  const byTool: Record<string, number> = {};
  let toolCalls = 0;
  let failedToolCalls = 0;
  let llmCalls = 0;
  let tokens = 0;
  let gpuSeconds = 0;
  let ttsSeconds = 0;
  let traceWallMs = 0;
  let stillRenderMs: number | null = null;
  let videoRenderMs: number | null = null;
  let platformCost: number | null = null;
  let failedGateRounds = 0;
  let firstPass: TraceStats["firstPass"] = null;

  for (const event of trace) {
    llmCalls += event.cost.llmCalls;
    tokens += event.cost.llmTokens;
    gpuSeconds += event.cost.gpuSeconds;
    ttsSeconds += event.cost.ttsSeconds;
    traceWallMs += event.cost.wallMs;
    if (event.platformCost !== undefined) platformCost = (platformCost ?? 0) + event.platformCost;

    if (event.tool === null) continue;
    toolCalls += 1;
    byTool[event.tool] = (byTool[event.tool] ?? 0) + 1;
    if (event.result === "error") failedToolCalls += 1;

    if (event.tool === "render.storyboard") stillRenderMs = (stillRenderMs ?? 0) + event.cost.wallMs;
    if (event.tool === "render.video") videoRenderMs = (videoRenderMs ?? 0) + event.cost.wallMs;

    if (event.tool === "verify.stills") {
      const gate = readGateSummary(event.gate);
      if (gate) {
        const failed = gate.pass === false || gate.passShots < gate.shotCount;
        if (failed) failedGateRounds += 1;
        if (!firstPass) {
          firstPass = {
            passShots: gate.passShots,
            shotCount: gate.shotCount,
            rate: gate.shotCount === 0 ? 0 : gate.passShots / gate.shotCount,
          };
        }
      }
    }
  }

  const per60 = durationSec > 0 ? 60 / durationSec : 0;
  return {
    toolCalls,
    toolCallsPer60s: toolCalls * per60,
    failedToolCalls,
    byTool,
    llmCalls,
    tokens,
    tokensPer60s: tokens * per60,
    platformCost,
    costPer60s: platformCost === null ? null : platformCost * per60,
    gpuSeconds,
    ttsSeconds,
    stillRenderMs,
    videoRenderMs,
    traceWallMs,
    failedGateRounds,
    firstPass,
  };
}

function computeFixStats(trace: readonly TraceEvent[]): M1Metrics["fixes"] {
  const byTool: Record<string, number> = {};
  let rounds = 0;
  const failedRoundsByShot = new Map<string, number>();

  for (const event of trace) {
    if (event.tool !== null && isRepairTool(event.tool)) {
      rounds += 1;
      byTool[event.tool] = (byTool[event.tool] ?? 0) + 1;
    }
    if (event.tool === "verify.stills") {
      const gate = readGateSummary(event.gate);
      if (!gate) continue;
      for (const shotId of gate.errorShotIds) {
        failedRoundsByShot.set(shotId, (failedRoundsByShot.get(shotId) ?? 0) + 1);
      }
    }
  }

  const repairedShots = failedRoundsByShot.size;
  const maxFailedRoundsPerShot =
    repairedShots === 0 ? 0 : Math.max(...failedRoundsByShot.values());
  return {
    rounds,
    repairedShots,
    avgPerRepairedShot: repairedShots === 0 ? 0 : rounds / repairedShots,
    maxFailedRoundsPerShot,
    byTool,
  };
}

/* ------------------------------------------------------------------ *
 * 验收 / 阈值
 * ------------------------------------------------------------------ */

function check(
  id: string,
  ok: boolean,
  actual: string,
  target: string,
  redline: string,
  detail: string,
): M1Check {
  return { id, ok, actual, target, redline, detail };
}

function checkHigher(
  id: string,
  actual: number,
  target: number,
  redline: number,
  detail: string,
  format: (value: number) => string = (value) => value.toFixed(3),
): M1Check {
  return check(
    id,
    actual >= redline,
    format(actual),
    `${format(target)}`,
    `≥${format(redline)}`,
    detail,
  );
}

function checkLower(
  id: string,
  actual: number,
  target: number,
  redline: number,
  detail: string,
  format: (value: number) => string = (value) => value.toFixed(3),
): M1Check {
  return check(
    id,
    actual <= redline,
    format(actual),
    `${format(target)}`,
    `≤${format(redline)}`,
    detail,
  );
}

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const ms = (value: number): string => `${(value / 1000).toFixed(1)}s`;

export function evaluateAcceptance(metrics: M1Metrics, task: M1Task): M1Acceptance {
  const checks: M1Check[] = [];
  const threshold = metrics.thresholds;
  const flatBeats = collectBeats(task);

  /* ---------- 任务覆盖 ---------- */
  const durationOk =
    metrics.durationSec >= task.durationSec.min && metrics.durationSec <= task.durationSec.max;
  checks.push(
    check(
      "task.duration",
      durationOk,
      `${metrics.durationSec.toFixed(1)}s`,
      `${task.durationSec.min}–${task.durationSec.max}s`,
      `${task.durationSec.min}–${task.durationSec.max}s`,
      `brief 目标 ${task.brief.targetSeconds}s（音频驱动，不裁剪加速）`,
    ),
  );

  const presentBeats = new Set(metrics.beatTypesSeen);
  const missingBeats = flatBeats.filter((type) => !presentBeats.has(type));
  checks.push(
    check(
      "task.beats",
      missingBeats.length === 0,
      missingBeats.length === 0 ? `${flatBeats.length}/${flatBeats.length}` : `缺少 ${missingBeats.join(", ")}`,
      "全部出现",
      "全部出现",
      "Spec 的 shot.beatType 必须覆盖任务规划的全部 beat",
    ),
  );

  const presentBlocks = new Set(metrics.blocks.distribution.map((item) => item.block));
  const missingBlocks = task.requiredBlocks.filter((block) => !presentBlocks.has(block));
  checks.push(
    check(
      "task.blocks",
      missingBlocks.length === 0,
      missingBlocks.length === 0 ? task.requiredBlocks.join(", ") : `缺少 ${missingBlocks.join(", ")}`,
      task.requiredBlocks.join(", "),
      "全部出现",
      "storyboard 的 block 必须覆盖任务 requiredBlocks",
    ),
  );

  const shotsOk =
    metrics.shots >= task.acceptance.minShots && metrics.shots <= task.acceptance.maxShots;
  checks.push(
    check(
      "task.shots",
      shotsOk,
      String(metrics.shots),
      `${task.acceptance.minShots}–${task.acceptance.maxShots}`,
      `${task.acceptance.minShots}–${task.acceptance.maxShots}`,
      "镜头数按任务接受区间",
    ),
  );

  /* ---------- 质量门槛 ---------- */
  checks.push(
    checkLower(
      "textOnlyShots",
      metrics.textOnlyShots,
      threshold.textOnlyShots.target,
      threshold.textOnlyShots.max,
      "verify.stills 的纯文字镜头数；design §17：0 容忍",
      (value) => String(value),
    ),
  );

  checks.push(
    check(
      "textOnly.consistency",
      metrics.specTextOnlyShots === metrics.textOnlyShots,
      `spec=${metrics.specTextOnlyShots} / verify=${metrics.textOnlyShots}`,
      "一致",
      "一致",
      "Spec 复算与 verify.stills 报告必须一致；不一致说明报告过期或口径漂移",
    ),
  );

  checks.push(
    checkHigher(
      "anchorPassRate",
      metrics.anchor.passRate,
      threshold.anchorPassRate.target,
      threshold.anchorPassRate.min,
      `anchorPct ≥${ANCHOR_MIN_PCT}% 的镜头占比（visual-system §3）`,
      pct,
    ),
  );

  checks.push(
    checkLower(
      "repetitionRate",
      metrics.repetition.rate,
      threshold.repetitionRate.target,
      threshold.repetitionRate.max,
      "复读镜头 / 总镜头；design §17：目标 0 / 红线 >3%",
      pct,
    ),
  );

  checks.push(
    checkHigher(
      "blockDiversity",
      metrics.blocks.minWindowKinds,
      threshold.blockDiversity.target,
      threshold.blockDiversity.min,
      `任意 ${metrics.blocks.windowSize} 镜窗口内最少的 block 种类；visual-system §7.1`,
      (value) => `${value.toFixed(0)} 种`,
    ),
  );

  if (metrics.stillGate.firstPassRate === null) {
    checks.push(
      check(
        "stillGateFirstPassRate",
        false,
        "n/a",
        pct(threshold.stillGateFirstPassRate.target),
        `≥${pct(threshold.stillGateFirstPassRate.min)}`,
        "trace 中没有可用的 verify.stills 事件；无法计算首轮通过率（不猜）",
      ),
    );
  } else {
    checks.push(
      checkHigher(
        "stillGateFirstPassRate",
        metrics.stillGate.firstPassRate,
        threshold.stillGateFirstPassRate.target,
        threshold.stillGateFirstPassRate.min,
        "trace 中第一次 verify.stills 的 passShots / shotCount",
        pct,
      ),
    );
  }

  checks.push(
    check(
      "stillGate.finalPass",
      metrics.stillGate.finalPass,
      metrics.stillGate.finalPass ? "pass" : "fail",
      "pass",
      "pass",
      `最终静帧门：${metrics.stillGate.errors} error / ${metrics.stillGate.warns} warn`,
    ),
  );

  checks.push(
    checkLower(
      "fixRounds.avg",
      metrics.fixes.avgPerRepairedShot,
      threshold.fixRounds.target,
      threshold.fixRounds.max,
      "patch/repair 工具调用数 / 有 error 的镜头数（trace 口径）",
      (value) => value.toFixed(2),
    ),
  );

  checks.push(
    checkLower(
      "fixRounds.maxPerShot",
      metrics.fixes.maxFailedRoundsPerShot,
      threshold.fixRounds.maxPerShot,
      threshold.fixRounds.maxPerShot,
      "同一镜头在多少次 verify.stills 里仍有 error（trace 口径）",
      (value) => String(value),
    ),
  );

  checks.push(
    checkLower(
      "toolCallsPer60s",
      metrics.tools.per60s,
      threshold.toolCallsPer60s.target,
      threshold.toolCallsPer60s.max,
      "trace 中 tool != null 的事件数，按实际时长折算到 60s",
      (value) => value.toFixed(1),
    ),
  );

  checks.push(
    tokenCheck(
      "tokensPer60s",
      metrics.usage.tokensPer60s,
      threshold.tokensPer60s.target,
      threshold.tokensPer60s.max,
      "trace.cost.llmTokens 汇总 / 实际时长 ×60",
    ),
  );

  checks.push(
    tokenCheck(
      "costPer60s",
      metrics.usage.costPer60s,
      threshold.costPer60s.target,
      threshold.costPer60s.max,
      "trace.platformCost 汇总 / 实际时长 ×60；trace 未带费用时为 n/a",
    ),
  );

  if (metrics.timing.videoRenderMs === null) {
    checks.push(
      check(
        "renderMs",
        false,
        "n/a",
        ms(threshold.renderMs.target),
        `≤${ms(threshold.renderMs.max)}`,
        "trace 中没有 render.video 事件；无法计算成片渲染耗时（不猜）",
      ),
    );
  } else {
    checks.push(
      checkLower(
        "renderMs",
        metrics.timing.videoRenderMs,
        threshold.renderMs.target,
        threshold.renderMs.max,
        "trace 中 render.video 的 wallMs；design §17 的 60s 片口径",
        ms,
      ),
    );
  }

  if (task.kind === "numeric") {
    checks.push(
      check(
        "dataIntegrity",
        metrics.stillGate.dataUnverifiedShots === 0,
        String(metrics.stillGate.dataUnverifiedShots),
        "0",
        "0",
        "numeric 任务的 data-chart 数值必须有来源；verify.stills 的 data-integrity error 必须为 0",
      ),
    );
  }

  return { ok: checks.every((item) => item.ok), checks };
}

function tokenCheck(
  id: string,
  actual: number | null,
  target: number | null,
  redline: number | null,
  detail: string,
): M1Check {
  if (redline === null) {
    return check(id, true, actual === null ? "n/a" : actual.toFixed(2), "待校准", "待校准", `${detail}；M1 实测后校准`);
  }
  if (actual === null) {
    return check(id, false, "n/a", target === null ? "—" : target.toFixed(2), `≤${redline.toFixed(2)}`, detail);
  }
  return check(
    id,
    actual <= redline,
    actual.toFixed(2),
    target === null ? "—" : target.toFixed(2),
    `≤${redline.toFixed(2)}`,
    detail,
  );
}

function collectBeats(task: M1Task): string[] {
  return task.beats.map((beat) => beat.type);
}

/** 给报告用：Spec 里实际出现的 beat 类型（去重、按 design 顺序）。 */
export function collectSpecBeats(spec: VideoSpec): string[] {
  const seen = new Set<string>();
  for (const chapter of spec.chapters) {
    for (const shot of chapter.shots) {
      if (shot.beatType) seen.add(shot.beatType);
    }
  }
  return BEAT_TYPES.filter((type) => seen.has(type));
}
