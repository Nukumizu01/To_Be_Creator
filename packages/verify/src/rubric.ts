/**
 * good-vido 六维评分卡（锚点原文来自 SKILL.md §三 / 好视频定义 §5.3）。
 *
 * 分数只做参考，机检才是硬门槛（design §10.2）。
 * 这里把锚点写成结构化数据，既给 VLM 当 prompt，也给报告当「判定依据」，
 * 避免评语变成没有出处的形容词。
 */

import { VLM_DIMENSIONS, type VlmDimensionName, type VlmResult, type VlmScore } from "./types";

export interface RubricDimension {
  key: VlmDimensionName;
  label: string;
  /** 1 分 / 3 分 / 5 分锚点 */
  anchors: { one: string; three: string; five: string };
  /** 机检能提供的旁证 */
  probes: string[];
}

export const RUBRIC: readonly RubricDimension[] = [
  {
    key: "topic",
    label: "选题",
    anchors: {
      one: "纯蹭热点，无自身角度，需要背景知识",
      three: "有角度但一句话说不清",
      five: "一句话能说完且意外，自带情绪与传播动力",
    },
    probes: ["首 1.5s 是否直接给出主题", "能否用 12 字转述"],
  },
  {
    key: "motion",
    label: "动效工艺",
    anchors: {
      one: "全程一个节奏，或乱切",
      three: "节奏基本匹配内容，但无亮点",
      five: "每一拍都落在信息点上，快慢有呼吸，转场有语法",
    },
    probes: ["ASL / 剪切频率", "每个镜头是否换了两样东西"],
  },
  {
    key: "texture",
    label: "质感细节",
    anchors: {
      one: "塑料感、糊、穿帮明显，无噪点",
      three: "主体尚可，背景与边缘粗糙",
      five: "任意暂停都是成品帧，材质与光可信，有颗粒/次表面/景深",
    },
    probes: ["边缘密度、明度、饱和度", "是否保留颗粒与单一光源方向"],
  },
  {
    key: "style",
    label: "技术风格",
    anchors: {
      one: "无统一风格，像素材拼接，镜头间不像同一部片",
      three: "有风格但中途漂移",
      five: "全片规则自洽，3 秒可识别，可复用到下一条",
    },
    probes: ["主色数量与集中度", "光源/色温/运动是否统一"],
  },
  {
    key: "idea",
    label: "创意惊艳",
    anchors: {
      one: "全是见过的套路，类型复刻",
      three: "有一处小反转或亮点",
      five: "有「没见过」的瞬间，熟悉 × 反差 × 一句话可转述，且可延展",
    },
    probes: ["钩子公式：熟悉度 × 反差 × 可转述", "是否有第二层（观点/模板）"],
  },
  {
    key: "layout",
    label: "设计排版",
    anchors: {
      one: "字幕裸奔、默认字体、无安全区",
      three: "字幕能看，位置合理，但缺乏系统",
      five: "字体/网格/信息层级/HUD/章节卡构成系统，服务叙事",
    },
    probes: ["字幕带出现比例与安全区", "是否有 HUD/章节卡/信息设计"],
  },
];

export const VERDICT_RULES = [
  { max: 19, verdict: "可发布不可沉淀" },
  { max: 26, verdict: "合格" },
  { max: 30, verdict: "值得投币" },
] as const;

export function verdictFor(total: number): string {
  for (const rule of VERDICT_RULES) {
    if (total <= rule.max) return rule.verdict;
  }
  return "值得投币";
}

/** 归零规则：任一维 ≤1 分先修它（乘积会放大成 0）。 */
export function zeroFactors(scores: Partial<Record<VlmDimensionName, VlmScore>>): VlmDimensionName[] {
  return VLM_DIMENSIONS.map((dimension) => dimension.key).filter((key) => (scores[key]?.score ?? 5) <= 1);
}

export interface RubricPromptInput {
  videoId: string;
  durationMs: number;
  metrics: {
    aslMs: number;
    cutsPerMinute: number;
    shotCount: number;
    captionRatio: number;
    measuredLufs: number | null;
    dominantColors: Array<{ hex: string; share: number }>;
    silenceRatio: number;
  };
  /** 机检已命中的问题（让 VLM 不要重复夸它） */
  knownIssues: string[];
  /** 实际给了几张图（影响 prompt 里的说明） */
  imageCount?: number;
}

export function buildRubricPrompt(input: RubricPromptInput): string {
  const { metrics } = input;
  const anchors = RUBRIC.map(
    (dimension) =>
      `- ${dimension.key}（${dimension.label}）：1 分=${dimension.anchors.one}；3 分=${dimension.anchors.three}；5 分=${dimension.anchors.five}`,
  ).join("\n");

  return [
    "你是短视频评审。用 good-vido 六维评分卡给这条非实拍视频打分。",
    "",
    "## 评分卡（锚点，必须按锚点给分，不要自由发挥）",
    anchors,
    "",
    "## 裁决口径",
    "总分 <20 可发布不可沉淀；20–26 合格；≥27 值得投币。分数只做参考，不能替代机检。",
    "任一维 ≤1 分时，先指出该维，不要用其它维的高分掩盖。",
    "",
    "## 本条实测（机检，来自逐帧测量，可信）",
    `- 片长 ${(input.durationMs / 1000).toFixed(1)}s，镜头 ${metrics.shotCount} 个，ASL ${(metrics.aslMs / 1000).toFixed(2)}s，${metrics.cutsPerMinute.toFixed(1)} cuts/min`,
    `- 字幕带出现比例 ${(metrics.captionRatio * 100).toFixed(0)}%，静音占比 ${(metrics.silenceRatio * 100).toFixed(0)}%`,
    `- 响度 ${metrics.measuredLufs === null ? "未知" : `${metrics.measuredLufs.toFixed(1)} LUFS`}`,
    `- 主色 ${metrics.dominantColors.map((color) => `${color.hex} ${(color.share * 100).toFixed(0)}%`).join(" / ") || "无"}`,
    input.knownIssues.length > 0 ? `- 机检已命中（不要把这当成优点）：${input.knownIssues.join("；")}` : "",
    "",
    "## 看图",
    `${input.imageCount ?? 9} 张图按时间均匀采样（第 1 张最早、最后 1 张最晚），不是同一时刻的拼图。`,
    "判断质感时看纹理/颗粒/光源方向；判断排版时看字幕系统、安全区、HUD；判断动效时结合上面的 ASL 与实际画面差异。",
    "",
    "## 输出（只输出 JSON，不要 markdown 代码块）",
    `{"scores":{"topic":{"score":0-5,"reason":"≤60字，必须引用画面或实测数字"},"motion":{...},"texture":{...},"style":{...},"idea":{...},"layout":{...}},"summary":"≤80字，先说不合格的那一维","verdict":"可发布不可沉淀|合格|值得投币"}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export interface ParsedVlm {
  scores: Partial<Record<VlmDimensionName, VlmScore>>;
  summary: string | null;
  verdict: string | null;
  total: number | null;
}

function clampScore(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(0, Math.min(5, Math.round(number)));
}

/** 宽容解析：去掉代码块、截第一对花括号，逐维校验后再算总分。 */
export function parseVlmResponse(text: string): ParsedVlm {
  const cleaned = text
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(`VLM 没有返回 JSON：${text.slice(0, 200)}`);

  const raw = JSON.parse(cleaned.slice(start, end + 1)) as {
    scores?: Record<string, { score?: unknown; reason?: unknown } | number>;
    summary?: unknown;
    verdict?: unknown;
  };

  const scores: Partial<Record<VlmDimensionName, VlmScore>> = {};
  let total = 0;
  let count = 0;
  for (const dimension of VLM_DIMENSIONS) {
    const entry = raw.scores?.[dimension.key];
    const score = clampScore(typeof entry === "object" && entry !== null ? entry.score : entry);
    if (score === null) continue;
    const reason =
      typeof entry === "object" && entry !== null && typeof entry.reason === "string" ? entry.reason.trim() : "";
    scores[dimension.key] = { score, reason: reason.slice(0, 120) };
    total += score;
    count += 1;
  }
  if (count === 0) throw new Error("VLM 返回缺少 scores");

  return {
    scores,
    summary: typeof raw.summary === "string" ? raw.summary.slice(0, 200) : null,
    verdict: typeof raw.verdict === "string" ? raw.verdict : null,
    total: count === VLM_DIMENSIONS.length ? total : null,
  };
}

export function emptyVlm(status: VlmResult["status"], note?: string): VlmResult {
  return {
    status,
    model: null,
    scores: {},
    total: null,
    verdict: null,
    summary: null,
    error: note,
  };
}
