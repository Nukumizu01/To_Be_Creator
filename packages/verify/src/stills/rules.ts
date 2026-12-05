/**
 * verify.stills 的 5 条硬规则（纯函数）。
 *
 * 视觉锚点与文本溢出**不重新实现**：直接消费 @video/render 的
 * `validateScene`（内部复用 `checkAnchor`）结果，避免出现第三份锚点规则。
 */

import type { SceneCheckResult, ShotProps } from "@video/render";
import type { Scene as SpecScene } from "@video/spec";

/** render 的 index 没直接导出 Scene；从 ShotProps.scene 派生，保持单一来源。 */
type PhysicalScene = NonNullable<ShotProps["scene"]>;

import type {
  StoryboardSceneIssue,
  StoryboardStillRecord,
  StillDataClaim,
  StillFinding,
} from "./types";

export interface StillRuleShot {
  videoId: string;
  chapterId: string;
  shotId: string;
  startFrame: number;
  durationInFrames: number;
  fps: number;
  block: string | null;
  visualClaim: string | null;
  textRole: string | null;
  transcript: string;
  visualTexts: Array<{ layerId?: string; text: string }>;
  stills: StoryboardStillRecord[];
  sceneCheck: SceneCheckResult | null;
  physicalScene: PhysicalScene | null;
  specScene: SpecScene | null;
  manifestErrors: StoryboardSceneIssue[];
  anchorPct: number | null;
}

export interface StillRuleOptions {
  similarityThreshold: number;
  duplicationErrorThreshold: number;
  longTextMin: number;
  shortTextMin: number;
  revealLateRatio: number;
}

export const DEFAULT_STILL_RULE_OPTIONS: StillRuleOptions = {
  similarityThreshold: 0.6,
  duplicationErrorThreshold: 0.8,
  longTextMin: 8,
  shortTextMin: 4,
  revealLateRatio: 0.2,
};

const OVERFLOW_CODES = new Set(["SCENE_TEXT_OVERFLOW", "SCENE_TEXT_LIMIT"]);
const ANCHOR_CODES = new Set([
  "SCENE_TEXT_ONLY",
  "SCENE_NO_ANCHOR",
  "SCENE_SLOT_MISSING",
  "SCENE_SLOT_KIND",
  "SCENE_SLOT_DUPLICATE",
  "SCENE_REQUIRED_SLOT",
  "SCENE_ANCHOR",
  "SCENE_SCHEMA",
  "SCENE_BLOCK_NOT_IMPLEMENTED",
  "SCENE_MISSING",
]);

function layerIdAtPath(scene: SpecScene | PhysicalScene | null, path: string): string | undefined {
  const match = /layers\[(\d+)\]/.exec(path);
  if (!match || !scene) return undefined;
  const index = Number(match[1]);
  return scene.layers[index]?.id;
}

/** 去掉空白/标点/符号后比较，避免「，」「。」造成假差异。 */
export function normalizeStillText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
}

function bigrams(value: string): string[] {
  const chars = Array.from(value);
  if (chars.length <= 1) return chars;
  const grams: string[] = [];
  for (let index = 0; index < chars.length - 1; index += 1) {
    grams.push(`${chars[index]}${chars[index + 1]}`);
  }
  return grams;
}

/** Dice 系数（字符 bigram），0–1；对中文短标题比编辑距离稳定。 */
export function textSimilarity(a: string, b: string): number {
  const left = normalizeStillText(a);
  const right = normalizeStillText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const leftGrams = bigrams(left);
  const rightGrams = bigrams(right);
  if (leftGrams.length === 0 || rightGrams.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const gram of leftGrams) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let overlap = 0;
  for (const gram of rightGrams) {
    const count = counts.get(gram) ?? 0;
    if (count > 0) {
      overlap += 1;
      counts.set(gram, count - 1);
    }
  }
  return (2 * overlap) / (leftGrams.length + rightGrams.length);
}

function finding(
  shot: StillRuleShot,
  rule: StillFinding["rule"],
  severity: StillFinding["severity"],
  detail: string,
  suggestion: string,
  options: { layerId?: string; confidence?: number; still?: StoryboardStillRecord } = {},
): StillFinding {
  return {
    rule,
    severity,
    shotId: shot.shotId,
    chapterId: shot.chapterId,
    detail,
    suggestion,
    confidence: options.confidence ?? 0.8,
    ...(options.layerId ? { layerId: options.layerId } : {}),
    ...(options.still ? { still: options.still } : {}),
  };
}

/* ------------------------------------------------------------------ *
 * 1. visual-anchor：每镜至少 1 个合格非文字锚点；纯文字 = error
 * ------------------------------------------------------------------ */

export function visualAnchorRule(shots: readonly StillRuleShot[]): StillFinding[] {
  const findings: StillFinding[] = [];

  for (const shot of shots) {
    if (shot.sceneCheck) {
      const seen = new Set<string>();
      const issues = shot.sceneCheck.errors.filter((issue) => {
        if (OVERFLOW_CODES.has(issue.code) || !ANCHOR_CODES.has(issue.code)) return false;
        const key = `${issue.code}|${issue.path}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      for (const issue of issues) {
        findings.push(
          finding(
            shot,
            "visual-anchor",
            "error",
            `${shot.shotId} scene ${issue.code}：${issue.message}`,
            "按 block manifest 修槽位/锚点；纯文字镜头必须加 shape / icon / chart / image。",
            {
              layerId: layerIdAtPath(shot.specScene ?? shot.physicalScene, issue.path),
              confidence: 0.92,
            },
          ),
        );
      }
      if (!shot.sceneCheck.anchor?.ok && issues.length === 0) {
        const issue = shot.sceneCheck.anchor?.issue;
        findings.push(
          finding(
            shot,
            "visual-anchor",
            "error",
            issue
              ? `${shot.shotId} ${issue.code}：${issue.message}`
              : `${shot.shotId} 没有合格视觉锚点`,
            "加单层 ≥6% 安全区的非文字层、chart/image，或 ≥3 形状/箭头组。",
            { confidence: 0.9 },
          ),
        );
      }
      continue;
    }

    if (shot.manifestErrors.length > 0) {
      const issues = shot.manifestErrors.filter((issue) => ANCHOR_CODES.has(issue.code));
      for (const issue of issues) {
        findings.push(
          finding(
            shot,
            "visual-anchor",
            "error",
            `${shot.shotId} manifest ${issue.code}：${issue.message}`,
            "重跑 render.storyboard 前先修 scene 锚点。",
            { confidence: 0.85 },
          ),
        );
      }
      if (issues.length === 0 && shot.anchorPct === null) {
        findings.push(
          finding(
            shot,
            "visual-anchor",
            "error",
            `${shot.shotId} manifest 没有 anchorPct，无法证明存在合格锚点`,
            "补跑 render.storyboard 或给 shot 提供 scene。",
            { confidence: 0.7 },
          ),
        );
      }
      continue;
    }

    if (shot.anchorPct === null) {
      findings.push(
        finding(
          shot,
          "visual-anchor",
          "warn",
          `${shot.shotId} 缺少 scene / anchorPct，无法机检视觉锚点`,
          "给 shot 提供 scene，或让 render.storyboard 产出 anchorPct。",
          { confidence: 0.5 },
        ),
      );
    }
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 2. caption-duplication：标题/视觉文字 vs 字幕
 * ------------------------------------------------------------------ */

export function captionDuplicationRule(
  shots: readonly StillRuleShot[],
  options: StillRuleOptions = DEFAULT_STILL_RULE_OPTIONS,
): StillFinding[] {
  const findings: StillFinding[] = [];

  for (const shot of shots) {
    const transcript = normalizeStillText(shot.transcript);
    if (!transcript) continue;

    for (const visual of shot.visualTexts) {
      const text = normalizeStillText(visual.text);
      if (text.length < options.shortTextMin) continue;
      const similarity = textSimilarity(text, transcript);
      const sameSentence = text === transcript;
      const long = text.length >= options.longTextMin;
      const isError = sameSentence || (long && similarity >= options.duplicationErrorThreshold);

      if (isError) {
        findings.push(
          finding(
            shot,
            "caption-duplication",
            "error",
            `${shot.shotId} 画面文字「${visual.text}」与字幕相似度 ${(similarity * 100).toFixed(0)}%（${text.length} 字）${sameSentence ? "，整句复读" : ""}`,
            "改写成标签 / 结论 / 出处 / 数据，不要重复口播整句。",
            { layerId: visual.layerId, confidence: 0.86 },
          ),
        );
      } else if (similarity >= options.similarityThreshold) {
        findings.push(
          finding(
            shot,
            "caption-duplication",
            "warn",
            `${shot.shotId} 画面文字「${visual.text}」与字幕相似度 ${(similarity * 100).toFixed(0)}%（${text.length} 字）`,
            "缩短成关键词，或改成字幕没有的信息。",
            { layerId: visual.layerId, confidence: 0.62 },
          ),
        );
      }
    }
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 3. archetype-repeat：同 block 连续 >2 = error；10 镜 <3 种 = warn
 * ------------------------------------------------------------------ */

export function archetypeRepeatRule(shots: readonly StillRuleShot[]): StillFinding[] {
  const findings: StillFinding[] = [];
  if (shots.length === 0) return findings;

  let runStart = 0;
  for (let index = 1; index <= shots.length; index += 1) {
    const current = shots[index]?.block ?? null;
    const previous = shots[index - 1]?.block ?? null;
    if (index < shots.length && current !== null && current === previous) continue;

    const length = index - runStart;
    if (previous !== null && length > 2) {
      const at = shots[runStart + 2]!;
      findings.push(
        finding(
          at,
          "archetype-repeat",
          "error",
          `${shots[runStart]!.shotId}–${shots[index - 1]!.shotId} 连续 ${length} 镜使用 \`${previous}\`（上限 2）`,
          "在第 3 镜换 block，或拆 beat；不要为多样性硬塞不匹配的 block。",
          { confidence: 0.9 },
        ),
      );
    }
    runStart = index;
  }

  const known = shots.map((shot) => shot.block).filter((block): block is string => Boolean(block));
  const kinds = new Set(known);
  if (shots.length >= 10 && kinds.size < 3) {
    const first = shots[0]!;
    findings.push(
      finding(
        first,
        "archetype-repeat",
        "warn",
        `${shots.length} 镜只有 ${kinds.size} 种 block：${[...kinds].join(" / ") || "未知"}`,
        "60–90s 单章至少用 3 种 M1 block（hero/stat/split/list/chart/title-card）。",
        { confidence: 0.7 },
      ),
    );
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 4. reveal-late：主视觉是否在镜头前 20% 出现
 * ------------------------------------------------------------------ */

export function revealLateRule(
  shots: readonly StillRuleShot[],
  options: StillRuleOptions = DEFAULT_STILL_RULE_OPTIONS,
): StillFinding[] {
  const findings: StillFinding[] = [];

  for (const shot of shots) {
    const anchor = shot.sceneCheck?.anchor;
    if (!anchor?.ok || !shot.physicalScene) continue;

    const anchorIds = new Set(anchor.anchors);
    const layers = shot.physicalScene.layers.filter((layer) => anchorIds.has(layer.id));
    if (layers.length === 0) {
      findings.push(
        finding(
          shot,
          "reveal-late",
          "warn",
          `${shot.shotId} 有 anchorPct 但找不到锚点图层，无法判断入场时间`,
          "检查 anchorLayers 与 scene.layers.id 是否一致。",
          { confidence: 0.45 },
        ),
      );
      continue;
    }

    // 主视觉「出现」看最早入场的锚点层：list-reveal 的编号圆点是 stagger 的，
    // 等最后一颗圆点入场才算出现会把正常逐条揭示误判成迟到。
    const entries = layers.map((layer) => Math.max(0, layer.motion.atFrame ?? 0));
    const entryFrame = Math.min(...entries);
    const limitFrame = Math.ceil(shot.durationInFrames * options.revealLateRatio);
    const s1 = shot.stills[0];
    const s1Frame = s1?.frame ?? Math.round(shot.durationInFrames * 0.1);
    const label = layers.map((layer) => layer.id).join(",");

    if (entryFrame > limitFrame) {
      findings.push(
        finding(
          shot,
          "reveal-late",
          "error",
          `${shot.shotId} 主视觉（${label}）在 atFrame ${entryFrame} 才入场，晚于镜头 20%（${limitFrame} 帧）；S1 10% 帧缺席`,
          "把主视觉入场提前到前 20%，或换更早出现的锚点层。",
          { layerId: layers[0]?.id, confidence: 0.84, ...(s1 ? { still: s1 } : {}) },
        ),
      );
    } else if (entryFrame > s1Frame) {
      findings.push(
        finding(
          shot,
          "reveal-late",
          "warn",
          `${shot.shotId} 主视觉在 atFrame ${entryFrame} 入场（S1 在 ${s1Frame} 帧），10% still 可能看不到`,
          "尽量让主视觉在 S1（10%）前出现完成，以便静帧门判断。",
          { layerId: layers[0]?.id, confidence: 0.55, ...(s1 ? { still: s1 } : {}) },
        ),
      );
    }
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 5. data-integrity：data-chart 有来源；给了用户数据时数值必须一致
 * ------------------------------------------------------------------ */

function sourceOf(shot: StillRuleShot): string | null {
  if (!shot.specScene) return null;
  for (const layer of shot.specScene.layers) {
    if (layer.kind !== "text") continue;
    if (layer.slot.includes("source") || /来源|source|数据来源/i.test(layer.text)) {
      const text = layer.text.trim();
      if (text) return text;
    }
  }
  return null;
}

export function dataIntegrityRule(
  shots: readonly StillRuleShot[],
  claims: Record<string, StillDataClaim> = {},
): StillFinding[] {
  const findings: StillFinding[] = [];

  for (const shot of shots) {
    if (!shot.specScene) continue;
    const charts = shot.specScene.layers.filter((layer) => layer.kind === "chart");
    const isDataChart =
      shot.block === "data-chart" ||
      charts.some((layer) => layer.kind === "chart" && layer.chart.type !== "counter");
    if (!isDataChart) continue;

    if (charts.length === 0) {
      findings.push(
        finding(
          shot,
          "data-integrity",
          "error",
          `${shot.shotId} 是 data-chart 但没有 chart 图层`,
          "加真实图表，或降级到 stat-slam / hero-statement。",
          { confidence: 0.86 },
        ),
      );
      continue;
    }

    const source = sourceOf(shot);
    if (!source) {
      findings.push(
        finding(
          shot,
          "data-integrity",
          "error",
          `${shot.shotId} 的图表没有来源（source）`,
          "补 `来源：…` 文本；无来源的数字不得画图。",
          { confidence: 0.9, layerId: charts[0]?.id },
        ),
      );
      continue;
    }

    const claim = claims[shot.shotId];
    if (!claim) continue;
    const values = charts.flatMap((layer) =>
      layer.kind === "chart" ? layer.chart.series.map((point) => point.value) : [],
    );
    const sameLength = values.length === claim.values.length;
    const sameValues = sameLength && values.every((value, index) => value === claim.values[index]);
    if (!sameValues) {
      findings.push(
        finding(
          shot,
          "data-integrity",
          "error",
          `${shot.shotId} 图表数值 [${values.join(", ")}] ≠ 稿子/用户数据 [${claim.values.join(", ")}]`,
          "改用来源里的真实数值，或删掉图表；不允许四舍五入到失真。",
          { confidence: 0.92, layerId: charts[0]?.id },
        ),
      );
    } else if (claim.source && !source.includes(claim.source)) {
      findings.push(
        finding(
          shot,
          "data-integrity",
          "warn",
          `${shot.shotId} 来源「${source}」与数据声明「${claim.source}」不一致`,
          "统一来源文案，保证可追溯。",
          { confidence: 0.6, layerId: charts[0]?.id },
        ),
      );
    }
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 6. overflow：文本溢出 = error（复用 render 的 fitText 结果）
 * ------------------------------------------------------------------ */

export function overflowRule(shots: readonly StillRuleShot[]): StillFinding[] {
  const findings: StillFinding[] = [];

  for (const shot of shots) {
    const errors = shot.sceneCheck
      ? shot.sceneCheck.errors.filter((issue) => OVERFLOW_CODES.has(issue.code))
      : shot.manifestErrors.filter((issue) => OVERFLOW_CODES.has(issue.code));

    for (const issue of errors) {
      findings.push(
        finding(
          shot,
          "overflow",
          "error",
          `${shot.shotId} ${issue.code}：${issue.message}`,
          "改短文案、减小字号或换槽位；文本不得超出槽位。",
          {
            layerId: layerIdAtPath(shot.specScene ?? shot.physicalScene, issue.path),
            confidence: 0.9,
          },
        ),
      );
    }
  }

  return findings;
}
