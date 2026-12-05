/**
 * @video/verify 的公共类型。
 *
 * 一条 Issue 必须能定位到「章 / 镜头 / 毫秒 / 证据帧」，
 * 修复时只改它指向的最小单元（design-v1.0 §10.3）。
 */

export type Severity = "error" | "warn" | "info";

/** 成片机检（verify.video）的 8 条通用规则。 */
export const VIDEO_RULE_IDS = [
  "shot-duration",
  "info-increment",
  "caption-overflow",
  "black-frame-silence",
  "loudness",
  "hook-first-frame",
  "ending-freeze",
  "palette",
] as const;

/** 分镜静帧门（verify.stills）规则。 */
export const STILL_RULE_IDS = [
  "visual-anchor",
  "caption-duplication",
  "archetype-repeat",
  "reveal-late",
  "data-integrity",
  "overflow",
  "still-gate",
] as const;

/** 全部规则（旧 video 规则 + 新 still 规则）。 */
export const RULE_IDS = [...VIDEO_RULE_IDS, ...STILL_RULE_IDS] as const;

export type VideoRuleId = (typeof VIDEO_RULE_IDS)[number];
export type StillRuleId = (typeof STILL_RULE_IDS)[number];
export type RuleId = VideoRuleId | StillRuleId;

export const RULE_LABELS: Record<RuleId, string> = {
  "shot-duration": "镜头时长 0.8–8s（口播可 12s）",
  "info-increment": "每 1.5–3s 一个信息增量",
  "caption-overflow": "字幕不溢出、不遮挡主体",
  "black-frame-silence": "无黑帧、无静音 >0.5s",
  loudness: "音量 −14 LUFS",
  "hook-first-frame": "首 1.5s 出主题",
  "ending-freeze": "结尾 3s 有可截图帧",
  palette: "主色 ≤3",
  "visual-anchor": "每镜至少 1 个合格非文字锚点（纯文字 = error）",
  "caption-duplication": "画面标题/大字不复读字幕（整句复读 = error）",
  "archetype-repeat": "同 block 连续 ≤2；10 镜至少 3 种 block",
  "reveal-late": "主视觉在镜头前 20% 入场",
  "data-integrity": "data-chart 数值来自稿子/用户数据且有来源",
  overflow: "文本不溢出槽位",
  "still-gate": "静帧门前置条件（manifest / still / propsHash）",
};

/** 六维：选题 / 动效 / 质感 / 风格 / 创意 / 排版（good-vido rubric） */
export type VlmDimensionName = "topic" | "motion" | "texture" | "style" | "idea" | "layout";

export const VLM_DIMENSIONS: ReadonlyArray<{ key: VlmDimensionName; label: string }> = [
  { key: "topic", label: "选题" },
  { key: "motion", label: "动效工艺" },
  { key: "texture", label: "质感细节" },
  { key: "style", label: "技术风格" },
  { key: "idea", label: "创意惊艳" },
  { key: "layout", label: "设计排版" },
];

export interface Issue {
  /** 稳定 id：`<videoId>/<rule>/<n>`，同一输入重跑不变 */
  id: string;
  videoId: string;
  chapterId: string;
  shotId: string;
  /** 出错图层（still 阶段可定位到 layer）；旧视频规则没有图层时为 undefined */
  layerId?: string;
  /** 评审阶段：静帧门 / 成片机检（design §10.3） */
  stage: "still" | "video";
  /** 问题发生点（ms），从 0 开始 */
  timeMs: number;
  severity: Severity;
  rule: RuleId;
  /** 证据帧的帧号（由 timeMs × fps 派生，整数帧）；没有证据帧时为 null */
  evidenceFrame: number | null;
  /** 证据帧文件路径（相对 report.json）；web/API 透传用，不进 agent 契约 */
  evidencePath: string | null;
  suggestion: string;
  /** 机检实测值，人读摘要直接引用 */
  detail: string;
  /** 0–1，机检对该条判断的置信度（越低越该人工复核） */
  confidence: number;
}

export interface Shot {
  id: string;
  chapterId: string;
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface Chapter {
  id: string;
  startMs: number;
  endMs: number;
  shotIds: string[];
}

export interface VideoMetrics {
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sampleFps: number;
  shotCount: number;
  aslMs: number;
  cutsPerMinute: number;
  /** 静音时长 / 总时长 */
  silenceRatio: number;
  /** 底部字幕带在采样帧中出现的比例，用来判断是否口播型 */
  captionRatio: number;
  measuredLufs: number | null;
  truePeakDb: number | null;
  dominantColors: Array<{ hex: string; share: number }>;
  /** 首 1.5s 内可截图帧的最大锐度 */
  hookSharpness: number;
  /** 全片锐度中位数，作为「可截图」的参照 */
  medianSharpness: number;
  /** 结尾 3s 内可截图帧的锐度 */
  endingSharpness: number;
  /** 维持层里 >3s 无信息增量的总时长 */
  infoGapMs: number;
}

export interface CheckOutcome {
  rule: RuleId;
  label: string;
  pass: boolean;
  /** 机检实际命中次数（可能 > listed，因为列表被截断） */
  detected: number;
  /** 写进 issues 的条数 */
  listed: number;
  /** 一句话结论 + 实测值 */
  detail: string;
  measured?: Record<string, number | string | null>;
}

export interface VlmScore {
  score: number;
  reason: string;
}

export interface VlmResult {
  status: "ok" | "skipped" | "failed";
  model: string | null;
  scores: Partial<Record<VlmDimensionName, VlmScore>>;
  total: number | null;
  verdict: string | null;
  summary: string | null;
  error?: string;
  ms?: number;
  usage?: { in: number; out: number };
}

export interface VideoResult {
  id: string;
  file: string;
  metrics: VideoMetrics;
  shots: Shot[];
  chapters: Chapter[];
  checks: CheckOutcome[];
  issues: Issue[];
  vlm: VlmResult;
  /** 证据帧目录（相对 report.json） */
  evidenceDir: string;
  ms: number;
}

export interface AuditEntry {
  issueId: string;
  videoId: string;
  rule: RuleId;
  severity: Severity;
  timeMs: number;
  shotId: string;
  detail: string;
  /** 证据帧帧号（整数） */
  evidenceFrame: number | null;
  /** 证据帧路径（相对 report.json），抽查单里用它显示图片 */
  evidencePath: string | null;
  /** human：人工判定结果，抽样后回填 */
  verdict: "true-positive" | "false-positive" | "unreviewed";
  note: string;
}

export interface AuditSummary {
  sampled: number;
  reviewed: number;
  falsePositives: number;
  /** 误报率 = falsePositives / reviewed */
  falsePositiveRate: number;
  target: number;
  entries: AuditEntry[];
}

export interface VerifyReport {
  schema: "verify-report/1";
  generatedAt: string;
  tool: { package: string; version: string; sampleFps: number };
  input: { source: string; files: string[] };
  videos: VideoResult[];
  totals: {
    videos: number;
    issues: number;
    bySeverity: Record<Severity, number>;
    /** verify.video 报告的 byRule 只统计 8 条视频规则。 */
    byRule: Record<VideoRuleId, number>;
    durationMs: number;
    ms: number;
  };
  audit?: AuditSummary;
}
