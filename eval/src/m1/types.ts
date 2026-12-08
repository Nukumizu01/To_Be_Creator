/**
 * M1 评测契约：任务 / 输入产物 / 指标 / 阈值。
 *
 * 与 20 条 golden set 分开维护：
 * - golden set 验证契约与渲染链（offline-stub 也能跑）；
 * - M1 任务验证真实管线产出的 `spec + storyboard + verify.stills + trace`。
 *
 * 本文件只定义数据契约，不读文件、不渲染、不调模型。
 * 输入产物的结构镜像沿用 `packages/verify/src/stills/types.ts` 与
 * `apps/agent/src/director/types.ts` 的公开字段，避免 eval 反向依赖它们的源码。
 */

import { BEAT_TYPES, type BeatType } from "@video/spec";
import { z } from "zod";

/* ------------------------------------------------------------------ *
 * 任务
 * ------------------------------------------------------------------ */

/** design §9.3 / visual-system §8.2：M1 只允许 6 个 block。 */
export const M1_BLOCKS = [
  "hero-statement",
  "stat-slam",
  "split-compare",
  "list-reveal",
  "data-chart",
  "title-card",
] as const;
export type M1Block = (typeof M1_BLOCKS)[number];
export const M1BlockSchema = z.enum(M1_BLOCKS);

export const M1BeatTypeSchema = z.enum(BEAT_TYPES);
export type M1BeatType = BeatType;

const M1BeatSchema = z.strictObject({
  type: M1BeatTypeSchema,
  /** 这一拍让观众多知道什么；不是“展示标题”这类空话。 */
  intent: z.string().min(2).max(120),
  /** 这一拍预期的 block；必须落在 M1 的 6 个 block 内。 */
  block: M1BlockSchema,
});
export type M1Beat = z.infer<typeof M1BeatSchema>;

const M1EvidenceSchema = z.strictObject({
  /** 可被稿子/图表引用的真实数字；禁止编造。 */
  claim: z.string().min(2).max(160),
  values: z.array(z.number()).min(1).max(12),
  unit: z.string().min(1).max(16).optional(),
  /** 来源必须可追溯（定义 / 官方数据 / 用户提供）。 */
  source: z.string().min(2).max(200),
  /** 授权或使用依据；M1 只接公开定义/自有素材，不接未授权图片。 */
  license: z.string().min(2).max(120),
});
export type M1Evidence = z.infer<typeof M1EvidenceSchema>;

export const M1TaskSchema = z
  .strictObject({
    id: z.string().regex(/^m1-\d{2}$/, "M1 任务 id 必须是 m1-NN"),
    title: z.string().min(2).max(80),
    /**
     * numeric：必须带至少一条可核验数字（evidence 非空）；
     * abstract：纯抽象解释，不允许塞未核验数字。
     */
    kind: z.enum(["numeric", "abstract"]),
    input: z.string().min(4).max(300),
    brief: z.strictObject({
      targetSeconds: z.number().int().min(60).max(90),
      audience: z.string().min(1).max(120),
      tone: z.string().min(1).max(40),
      aspect: z.literal("9:16"),
      voice: z.string().regex(/^vp_[a-z0-9_]+$/),
    }),
    /** 允许区间；与 brief.targetSeconds 自洽，且必须落在 60–90s。 */
    durationSec: z.strictObject({
      min: z.number().min(60).max(90),
      max: z.number().min(60).max(90),
    }),
    /** 8 类 beat 的任务级规划；跨 5 条任务必须覆盖全部 8 类。 */
    beats: z.array(M1BeatSchema).min(4).max(12),
    /** 本任务至少应出现的 block。 */
    requiredBlocks: z.array(M1BlockSchema).min(2).max(6),
    evidence: z.array(M1EvidenceSchema).max(8),
    assets: z.strictObject({
      /** M1 明确不使用外部图片（visual-system §8.1 / §8.5）。 */
      images: z.array(z.string()).max(0),
      bgm: z.null(),
      /** 素材授权说明；即使无外部素材也必须写清楚。 */
      license: z.string().min(4).max(200),
    }),
    acceptance: z.strictObject({
      /** 任务里列出的 beat 必须全部在 Spec 的 shot.beatType 里出现。 */
      requireAllBeats: z.literal(true),
      minShots: z.number().int().min(4).max(60),
      maxShots: z.number().int().min(4).max(60),
    }),
    notes: z.string().max(400).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.durationSec.min > value.durationSec.max) {
      ctx.addIssue({
        code: "custom",
        message: "durationSec.min 不能大于 max",
        path: ["durationSec"],
      });
    }
    if (
      value.brief.targetSeconds < value.durationSec.min ||
      value.brief.targetSeconds > value.durationSec.max
    ) {
      ctx.addIssue({
        code: "custom",
        message: "brief.targetSeconds 必须落在 durationSec 区间内",
        path: ["brief", "targetSeconds"],
      });
    }
    if (value.acceptance.minShots > value.acceptance.maxShots) {
      ctx.addIssue({
        code: "custom",
        message: "acceptance.minShots 不能大于 maxShots",
        path: ["acceptance"],
      });
    }

    const beatTypes = value.beats.map((beat) => beat.type);
    const uniqueBeats = new Set(beatTypes);
    if (uniqueBeats.size !== beatTypes.length) {
      ctx.addIssue({ code: "custom", message: "同一任务内 beat.type 不允许重复", path: ["beats"] });
    }
    if (value.beats[0]?.type !== "hook") {
      ctx.addIssue({ code: "custom", message: "首个 beat 必须是 hook", path: ["beats", 0] });
    }
    if (value.beats[value.beats.length - 1]?.type !== "payoff") {
      ctx.addIssue({
        code: "custom",
        message: "最后一个 beat 必须是 payoff",
        path: ["beats", value.beats.length - 1],
      });
    }

    const required = new Set(value.requiredBlocks);
    for (const [index, beat] of value.beats.entries()) {
      if (!required.has(beat.block)) {
        ctx.addIssue({
          code: "custom",
          message: `beat ${beat.type} 的 block ${beat.block} 必须写进 requiredBlocks`,
          path: ["beats", index, "block"],
        });
      }
    }

    if (value.kind === "numeric") {
      if (value.evidence.length === 0) {
        ctx.addIssue({
          code: "custom",
          message: "numeric 任务必须至少有一条 evidence（真实数字 + 来源）",
          path: ["evidence"],
        });
      }
      if (!beatTypes.includes("evidence")) {
        ctx.addIssue({
          code: "custom",
          message: "numeric 任务必须规划 evidence beat",
          path: ["beats"],
        });
      }
    } else if (value.evidence.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "abstract 任务不允许携带数字 evidence；需要数字请改 kind=numeric",
        path: ["evidence"],
      });
    }
  });
export type M1Task = z.infer<typeof M1TaskSchema>;

/* ------------------------------------------------------------------ *
 * 输入产物（结构镜像）
 * ------------------------------------------------------------------ */

const StoryboardStillSchema = z.strictObject({
  fraction: z.number(),
  frame: z.number().int().min(0),
  file: z.string().min(1),
});

const StoryboardSceneIssueSchema = z.looseObject({
  code: z.string(),
  path: z.string(),
  message: z.string(),
});

const StoryboardShotSchema = z.strictObject({
  shotId: z.string().min(1),
  block: z.string().min(1),
  durationInFrames: z.number().int().min(1),
  stills: z.array(StoryboardStillSchema),
  anchorPct: z.number().nullable(),
  anchorPath: z.string().nullable().optional(),
  anchorLayers: z.array(z.string()).optional(),
  errors: z.array(StoryboardSceneIssueSchema),
  warnings: z.array(z.string()),
  pass: z.boolean(),
});

/** `kit -- storyboard` 的 manifest（storyboard@1）。 */
export const StoryboardManifestSchema = z.strictObject({
  schemaVersion: z.literal("storyboard@1"),
  blockManifestVersion: z.string().min(1).optional(),
  chapterId: z.string().min(1),
  fps: z.number().int().min(1),
  size: z.strictObject({
    width: z.number().int().min(1),
    height: z.number().int().min(1),
  }),
  durationInFrames: z.number().int().min(1),
  propsHash: z.string().min(1),
  shots: z.array(StoryboardShotSchema).min(1),
  pass: z.boolean(),
  acceptedWithWarnings: z.array(z.string()).optional(),
});
export type StoryboardManifest = z.infer<typeof StoryboardManifestSchema>;
export type StoryboardShot = z.infer<typeof StoryboardShotSchema>;

const VerifyStillsMetricsSchema = z.looseObject({
  shotCount: z.number().int().min(1),
  stillCount: z.number().int().min(0),
  passShots: z.number().int().min(0),
  failShots: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  warnCount: z.number().int().min(0),
  textOnlyShots: z.number().int().min(0),
  noAnchorShots: z.number().int().min(0),
  duplicateShots: z.number().int().min(0),
  lateRevealShots: z.number().int().min(0),
  dataUnverifiedShots: z.number().int().min(0),
  overflowShots: z.number().int().min(0),
  maxBlockRun: z.number().int().min(0),
  blockKinds: z.number().int().min(0),
  anchorMinPct: z.number().nullable(),
  anchorP50Pct: z.number().nullable(),
});

const VerifyStillsEvidenceSchema = z.looseObject({
  specId: z.string().min(1),
  specRevision: z.number().int().min(1),
  chapterId: z.string().nullable(),
  manifestPropsHash: z.string().nullable(),
  expectedPropsHash: z.string().nullable().optional(),
  blockManifestVersion: z.string().nullable().optional(),
  shots: z.number().int().min(0),
  stills: z.number().int().min(0),
  blockKinds: z.number().int().min(0),
  anchorMinPct: z.number().nullable(),
  maxBlockRun: z.number().int().min(0),
});

/** `packages/verify` 的 `StillGateResult`（只取评测需要的字段，忽略 Issue 明细）。 */
export const VerifyStillsReportSchema = z.looseObject({
  gateId: z.literal("verify.stills"),
  stage: z.literal("still"),
  pass: z.boolean(),
  metrics: VerifyStillsMetricsSchema,
  evidence: VerifyStillsEvidenceSchema,
  acceptedWithWarnings: z.boolean().optional(),
});
export type VerifyStillsReport = z.infer<typeof VerifyStillsReportSchema>;

export const TraceCostSchema = z.looseObject({
  llmCalls: z.number().min(0),
  llmTokens: z.number().min(0),
  gpuSeconds: z.number().min(0),
  ttsSeconds: z.number().min(0),
  frames: z.number().min(0),
  wallMs: z.number().min(0),
});

/**
 * Director trace 的一行（JSONL）。
 * `gate` 是 verify 工具的 GateResult；这里保持 unknown，由指标层按字段安全读取。
 */
export const TraceEventSchema = z.looseObject({
  traceId: z.string().optional(),
  runId: z.string().optional(),
  stepId: z.string().optional(),
  loopIndex: z.number().int().optional(),
  decision: z
    .looseObject({ tool: z.string().optional(), rationale: z.string().optional() })
    .nullable()
    .optional(),
  tool: z.string().nullable(),
  preconditions: z.enum(["pass", "fail", "skipped"]).optional(),
  result: z.enum(["ok", "error", "budget"]),
  errorCode: z.string().optional(),
  cost: TraceCostSchema,
  gate: z.unknown().optional(),
  model: z.string().nullable().optional(),
  timestamp: z.string().optional(),
  /** 可选：平台费用（若 trace 后续补了这个字段，评测直接汇总）。 */
  platformCost: z.number().min(0).optional(),
});
export type TraceEvent = z.infer<typeof TraceEventSchema>;

/* ------------------------------------------------------------------ *
 * 阈值
 * ------------------------------------------------------------------ */

const ThresholdNumber = z.number().min(0);

export const M1ThresholdsSchema = z.strictObject({
  version: z.literal(1),
  calibration: z.string().min(1),
  /** 纯文字镜头：0 容忍。 */
  textOnlyShots: z.strictObject({ target: ThresholdNumber, max: ThresholdNumber }),
  /** 视觉锚点通过率（anchorPct ≥6%）。 */
  anchorPassRate: z.strictObject({ target: ThresholdNumber.max(1), min: ThresholdNumber.max(1) }),
  /** 复读率（duplicateShots / shots）。 */
  repetitionRate: z.strictObject({ target: ThresholdNumber.max(1), max: ThresholdNumber.max(1) }),
  /** 任意 10 镜窗口内至少几种 block。 */
  blockDiversity: z.strictObject({ target: ThresholdNumber, min: ThresholdNumber }),
  /** 静帧门首轮通过率。 */
  stillGateFirstPassRate: z.strictObject({
    target: ThresholdNumber.max(1),
    min: ThresholdNumber.max(1),
  }),
  /** 修复轮数：总 patch/repair 调用 / 有 error 的镜头数。 */
  fixRounds: z.strictObject({
    target: ThresholdNumber,
    max: ThresholdNumber,
    maxPerShot: ThresholdNumber,
  }),
  /** 工具调用 / 60s 片。 */
  toolCallsPer60s: z.strictObject({ target: ThresholdNumber, max: ThresholdNumber }),
  /** token / 60s；null = M1 实测后校准。 */
  tokensPer60s: z.strictObject({
    target: ThresholdNumber.nullable(),
    max: ThresholdNumber.nullable(),
  }),
  /** 平台费用 / 60s（人民币或积分，按 trace 口径）；null = 待校准。 */
  costPer60s: z.strictObject({
    target: ThresholdNumber.nullable(),
    max: ThresholdNumber.nullable(),
  }),
  /** 成片渲染耗时（60–90s 片）；design §17：≤4min 目标 / >8min 红线。 */
  renderMs: z.strictObject({ target: ThresholdNumber, max: ThresholdNumber }),
});
export type M1Thresholds = z.infer<typeof M1ThresholdsSchema>;

/* ------------------------------------------------------------------ *
 * 指标结果
 * ------------------------------------------------------------------ */

export interface M1InputFile {
  name: string;
  bytes: number;
  sha256: string;
}

export interface M1Check {
  id: string;
  ok: boolean;
  actual: string;
  target: string;
  redline: string;
  detail: string;
}

export interface M1Acceptance {
  ok: boolean;
  checks: M1Check[];
}

export interface M1Metrics {
  schemaVersion: 1;
  generatedAt: string;
  caseId: string;
  taskTitle: string;
  taskKind: "numeric" | "abstract";
  inputDir?: string;
  durationSec: number;
  durationTargetSec: number;
  shots: number;
  /** Spec 的 shot.beatType 实际覆盖（去重，按 design 顺序）。 */
  beatTypesSeen: string[];
  /** verify.stills 的纯文字镜头（官方口径）。 */
  textOnlyShots: number;
  /** 从 Spec 的 scene 复算的纯文字镜头；用于发现报告与 Spec 不一致。 */
  specTextOnlyShots: number;
  anchor: {
    passShots: number;
    totalShots: number;
    passRate: number;
    minPct: number | null;
    p10Pct: number | null;
    p50Pct: number | null;
  };
  repetition: {
    duplicateShots: number;
    totalShots: number;
    rate: number;
  };
  blocks: {
    kinds: number;
    kindsPer10Shots: number;
    minWindowKinds: number;
    windowSize: number;
    maxRun: number;
    distribution: Array<{ block: string; shots: number }>;
  };
  stillGate: {
    finalPass: boolean;
    finalPassRate: number;
    errors: number;
    warns: number;
    firstPassRate: number | null;
    firstPassShots: number | null;
    firstPassTotal: number | null;
    firstPassSource: "trace" | "unavailable";
    failedRounds: number;
    dataUnverifiedShots: number;
  };
  fixes: {
    rounds: number;
    repairedShots: number;
    avgPerRepairedShot: number;
    maxFailedRoundsPerShot: number;
    byTool: Record<string, number>;
  };
  tools: {
    calls: number;
    per60s: number;
    failed: number;
    byTool: Record<string, number>;
  };
  usage: {
    llmCalls: number;
    tokens: number;
    tokensIn: null;
    tokensOut: null;
    tokensPer60s: number;
    platformCost: number | null;
    costPer60s: number | null;
    gpuSeconds: number;
    ttsSeconds: number;
  };
  timing: {
    stillRenderMs: number | null;
    videoRenderMs: number | null;
    traceWallMs: number;
    renderSource: "trace";
  };
  acceptance: M1Acceptance;
  thresholds: M1Thresholds;
  inputs: M1InputFile[];
}
