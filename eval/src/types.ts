/**
 * 评测契约：golden case / 阈值 / 报告。
 *
 * 这里的 schema 是 eval 自己的数据契约，**不继承** Spec 的 zod 对象；
 * 只借用 `@video/spec` 导出的 `VideoSpec` 类型与校验函数，避免两套字段定义。
 */

import { z } from "zod";

/* ------------------------------------------------------------------ *
 * Golden set
 * ------------------------------------------------------------------ */

export const DOMAINS = ["tech", "life", "business", "education"] as const;
export type Domain = (typeof DOMAINS)[number];
export const DomainSchema = z.enum(DOMAINS);

/** design §10.2：VLM 六维，各 5 分，合计 30。 */
export const HUMAN_DIMENSIONS = ["topic", "motion", "texture", "style", "creativity", "layout"] as const;
export type HumanDimension = (typeof HUMAN_DIMENSIONS)[number];

const Score5 = z.number().int().min(0).max(5);

export const HumanReviewSchema = z.strictObject({
  /** 人工验收日期（不是运行日期；运行期不允许改写，见 README「分数不可手改」）。 */
  ratedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rater: z.string().min(1),
  scores: z.strictObject({
    topic: Score5,
    motion: Score5,
    texture: Score5,
    style: Score5,
    creativity: Score5,
    layout: Score5,
  }),
  note: z.string().min(1).max(280),
});
export type HumanReview = z.infer<typeof HumanReviewSchema>;

export const GoldenCaseSchema = z
  .strictObject({
    id: z.string().regex(/^(tech|life|business|education)-\d{2}$/),
    domain: DomainSchema,
    title: z.string().min(2),
    /** 用户原话（一句话）；评测时原样交给 producer，不做改写。 */
    input: z.string().min(4),
    /** 对话澄清后的 brief（真实管线里由 confirmBrief 产出；stub 直接读）。 */
    brief: z.strictObject({
      targetSeconds: z.number().int().min(30).max(600),
      audience: z.string().min(1),
      tone: z.string().min(1),
      aspect: z.enum(["9:16", "16:9"]),
      voice: z.string().regex(/^vp_[a-z0-9_]+$/),
    }),
    /** 独立于 producer 的作者预期：producer 不读这两个字段。 */
    expect: z.strictObject({
      chapters: z.strictObject({ min: z.number().int().min(1), max: z.number().int().min(1) }),
      durationSec: z.strictObject({ min: z.number().min(15), max: z.number().max(600) }),
    }),
    human: HumanReviewSchema,
    /** 固定随机种子，保证同一 case 每次生产结果一致。 */
    seed: z.number().int(),
  })
  .superRefine((value, ctx) => {
    if (value.expect.chapters.min > value.expect.chapters.max) {
      ctx.addIssue({ code: "custom", message: "expect.chapters.min 不能大于 max", path: ["expect", "chapters"] });
    }
    if (value.expect.durationSec.min >= value.expect.durationSec.max) {
      ctx.addIssue({
        code: "custom",
        message: "expect.durationSec.min 必须小于 max",
        path: ["expect", "durationSec"],
      });
    }
  });
export type GoldenCase = z.infer<typeof GoldenCaseSchema>;

export function humanTotal(review: HumanReview): number {
  return HUMAN_DIMENSIONS.reduce((sum, key) => sum + review.scores[key], 0);
}

/* ------------------------------------------------------------------ *
 * 阈值（CI 门禁的唯一数字来源）
 * ------------------------------------------------------------------ */

export const ThresholdsSchema = z.strictObject({
  version: z.literal(1),
  /** design §17 / PRD §8：一次通过率 ≥50%，红线 <40%。 */
  passRate: z.strictObject({ target: z.number().min(0).max(1), min: z.number().min(0).max(1) }),
  /** 人工六维参考分：中位数 ≥22/30，≥26 分占比 ≥15%。 */
  human: z.strictObject({
    medianTarget: z.number().min(0).max(30),
    medianMin: z.number().min(0).max(30),
    topShareTarget: z.number().min(0).max(1),
    topShareMin: z.number().min(0).max(1),
  }),
  /** 预览探针：固定帧数 @ 0.5 分辨率（报告里写明口径，不冒充满片耗时）。 */
  preview: z.strictObject({
    frames: z.number().int().min(1),
    targetMs: z.number().min(1),
    maxMs: z.number().min(1),
  }),
  render: z.strictObject({
    frames: z.number().int().min(1),
    targetMs: z.number().min(1),
    maxMs: z.number().min(1),
  }),
  /** 同 spec + 同音频一致性必须 100%。 */
  consistency: z.strictObject({
    minRatio: z.number().min(0).max(1),
    requireSamples: z.number().int().min(1),
  }),
  /** 与 baseline/report.json 比：退化即红。 */
  regression: z.strictObject({
    passRateDrop: z.number().min(0).max(1),
    timeFactor: z.number().min(1),
    extraMs: z.number().min(0),
  }),
});
export type Thresholds = z.infer<typeof ThresholdsSchema>;

/* ------------------------------------------------------------------ *
 * 产物与报告
 * ------------------------------------------------------------------ */

export type Severity = "major" | "minor";

export interface Issue {
  code: string;
  message: string;
  severity: Severity;
  /** 定位：`ch01/sh03` 或 `chapters[0].script`。 */
  where?: string;
}

export interface Percentiles {
  samples: number;
  p50: number;
  p90: number;
  max: number;
}

export interface Consistency {
  framesCompared: number;
  framesMatched: number;
  ratio: number;
  shotKeysStable: boolean;
  mp4FramesEqual: boolean;
}

export interface RenderProbe {
  caseId: string;
  chapterId: string;
  scale: number;
  size: { width: number; height: number };
  frames: { preview: number; render: number };
  previewMs: number;
  renderMs: number;
  consistency: Consistency;
  loudness: { lufs: number; truePeakDb: number } | null;
  captions: { pages: number; ok: boolean; failures: string[] };
  renderError: string | null;
}

export interface CaseResult {
  id: string;
  domain: Domain;
  title: string;
  pass: boolean;
  durationMs: number;
  chapters: number;
  shots: number;
  segments: number;
  issues: Issue[];
  human: { total: number; scores: Record<HumanDimension, number> };
  usage: { tokensIn: number; tokensOut: number; credits: number } | null;
  producerMs: number;
  specHash: string | null;
  render: RenderProbe | null;
}

export interface Metrics {
  passRate: number;
  passed: number;
  total: number;
  humanMedian: number;
  humanTopShare: number;
  previewMs: Percentiles;
  renderMs: Percentiles;
  consistency: Consistency;
  tokens: { in: number; out: number };
  credits: number;
  elapsedMs: number;
}

export interface GateResult {
  ok: boolean;
  checks: Array<{ id: string; ok: boolean; detail: string }>;
  failures: string[];
}

export type ProducerKind = "stub" | "live";

export interface Report {
  schemaVersion: 1;
  generatedAt: string;
  environment: { node: string; platform: string; cpus: number; producer: string; producerKind: ProducerKind };
  /** producer 切换点（stub → live 的日期）；同一 producer 内重录基线不改语义。 */
  producerSplitDate: string;
  renderedCases: string[];
  cases: CaseResult[];
  metrics: Metrics;
  thresholds: Thresholds;
  gate: GateResult;
}

/** 运行期从 producer 拿到的中间产物（不落盘到 cases/）。 */
export interface ProducedArtifact {
  caseId: string;
  producer: string;
  /** 已通过 parseSpec 的 spec。 */
  spec: import("@video/spec").VideoSpec;
  usage: { tokensIn: number; tokensOut: number; credits: number } | null;
  producerMs: number;
  notes: string[];
}
