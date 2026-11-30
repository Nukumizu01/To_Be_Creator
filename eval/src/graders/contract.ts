/**
 * 契约级评分（不渲染，毫秒级）。
 *
 * 评分口径全部来自 `docs/design-v1.0.md` §10.1（机检 8 条）/ §11（稿件规则）
 * 与 §17（质量门槛）。任何一条 major 都算「不可直接发布」，计入失败。
 *
 * 这一层不 import `@video/render`：CI 上即使 Chromium / ffmpeg 没准备好，
 * 契约与预期仍然要能给出结论（渲染项由 `graders/render.ts` 单独补）。
 */

import {
  MAX_DURATION_MS,
  MAX_SEGMENT_CHARS,
  MIN_DURATION_MS,
  SHOT_MAX_MS,
  SHOT_MAX_MS_TALKING_CARD,
  SHOT_MIN_MS,
  summarizeSpec,
  validateSpec,
  type Chapter,
  type VideoSpec,
} from "@video/spec";
import { hasArabicDigits, hasEmoji, hanCount, lastChar, spokenChars } from "../text.js";
import type { CaseResult, GoldenCase, Issue, ProducedArtifact } from "../types.js";

/** 帧 → 毫秒（整数比较，避免浮点秒）。 */
function frameMs(frames: number, fps: number): number {
  return (frames * 1000) / fps;
}

function p50(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function major(code: string, message: string, where?: string): Issue {
  return { code, message, severity: "major", ...(where ? { where } : {}) };
}

function minor(code: string, message: string, where?: string): Issue {
  return { code, message, severity: "minor", ...(where ? { where } : {}) };
}

export interface ContractGrade {
  issues: Issue[];
  durationMs: number;
  chapters: number;
  shots: number;
  segments: number;
  pass: boolean;
}

export function gradeContract(caseItem: GoldenCase, artifact: ProducedArtifact): ContractGrade {
  const spec = artifact.spec;
  const issues: Issue[] = [];

  /* ---------- 0. 结构 + 五条恒等式（再验一遍，防 producer 绕过闸门） ---------- */
  for (const issue of validateSpec(spec)) {
    issues.push(major(issue.code, issue.message, issue.jsonPath));
  }

  const summary = summarizeSpec(spec);
  const durationSec = summary.durationMs / 1000;

  /* ---------- 1. 作者预期（producer 不读） ---------- */
  if (summary.chapters < caseItem.expect.chapters.min || summary.chapters > caseItem.expect.chapters.max) {
    issues.push(
      major(
        "EXPECT_CHAPTERS",
        `章数 ${summary.chapters} 不在预期 ${caseItem.expect.chapters.min}–${caseItem.expect.chapters.max}（design §4.4）`,
      ),
    );
  }
  if (durationSec < caseItem.expect.durationSec.min || durationSec > caseItem.expect.durationSec.max) {
    issues.push(
      major(
        "EXPECT_DURATION",
        `时长 ${durationSec.toFixed(1)}s 不在预期 ${caseItem.expect.durationSec.min}–${caseItem.expect.durationSec.max}s（音频驱动，不许裁剪加速）`,
      ),
    );
  }
  if (summary.durationMs < MIN_DURATION_MS || summary.durationMs > MAX_DURATION_MS) {
    issues.push(major("DURATION_HARD_LIMIT", `时长 ${summary.durationMs}ms 超出 ${MIN_DURATION_MS}–${MAX_DURATION_MS}ms 硬边界`));
  }

  /* ---------- 2. 稿件规则（design §11） ---------- */
  spec.chapters.forEach((chapter, index) => {
    issues.push(...checkScript(chapter, index, spec.size.fps));
  });

  /* ---------- 3. 机检 8 条（design §10.1；第 5 条在渲染层测响度） ---------- */
  issues.push(...checkShots(spec));
  issues.push(...checkSilence(spec));
  issues.push(...checkFirstAndEnding(spec));
  issues.push(...checkPalette(spec));

  const pass = issues.every((issue) => issue.severity !== "major");
  return {
    issues,
    durationMs: summary.durationMs,
    chapters: summary.chapters,
    shots: summary.shots,
    segments: summary.segments,
    pass,
  };
}

function checkScript(chapter: Chapter, index: number, fps: number): Issue[] {
  const issues: Issue[] = [];
  const where = `${chapter.id}.script`;
  const text = chapter.script.text;
  const han = hanCount(text);
  const durationSamples = chapter.measurement.asset.durationSamples;
  const sampleRate = chapter.measurement.asset.sampleRate;
  const durationSec = (durationSamples * 1000) / sampleRate / 1000;
  const rate = durationSec > 0 ? han / durationSec : 0;

  // 规则 1：汉字数 ∈ 目标秒数 × 3.9 ~ 6.0
  if (rate < 3.9 || rate > 6.0) {
    issues.push(
      major(
        "SCRIPT_RATE",
        `第 ${index + 1} 章语速 ${rate.toFixed(2)} 字/秒，超出 3.9–6.0（${han} 字 / ${durationSec.toFixed(1)}s）`,
        where,
      ),
    );
  }
  // 规则 2：禁阿拉伯数字（字幕与朗读统一中文数字）
  if (hasArabicDigits(text)) {
    issues.push(major("SCRIPT_ARABIC_DIGITS", `第 ${index + 1} 章稿件含阿拉伯数字：${text.slice(0, 40)}…`, where));
  }
  // 规则 3：禁 emoji
  if (hasEmoji(text)) {
    issues.push(major("SCRIPT_EMOJI", `第 ${index + 1} 章稿件含 emoji`, where));
  }
  // 规则 4：末句有标点
  if (!["。", "！", "？"].includes(lastChar(text))) {
    issues.push(major("SCRIPT_LAST_PUNCT", `第 ${index + 1} 章末句缺少句末标点`, where));
  }
  // 规则 5：单句 ≤32 汉字
  for (const [si, segment] of chapter.script.segments.entries()) {
    const spoken = spokenChars(segment.text).length;
    if (spoken > MAX_SEGMENT_CHARS) {
      issues.push(
        major(
          "SEGMENT_TOO_LONG",
          `第 ${index + 1} 章第 ${si + 1} 段 ${spoken} 字，超过 ${MAX_SEGMENT_CHARS} 字`,
          `${chapter.id}.script.segments[${si}]`,
        ),
      );
    }
  }
  void fps;
  return issues;
}

function checkShots(spec: VideoSpec): Issue[] {
  const issues: Issue[] = [];
  const fps = spec.size.fps;
  const durations: number[] = [];

  spec.chapters.forEach((chapter, index) => {
    chapter.shots.forEach((shot) => {
      const ms = frameMs(shot.durationInFrames, fps);
      durations.push(ms);
      const maxMs = shot.recipe === "talking-card" ? SHOT_MAX_MS_TALKING_CARD : SHOT_MAX_MS;
      if (ms < SHOT_MIN_MS) {
        issues.push(
          major(
            "M1_SHOT_TOO_SHORT",
            `第 ${index + 1} 章 ${shot.id} 仅 ${ms.toFixed(0)}ms，短于 ${SHOT_MIN_MS}ms`,
            `${chapter.id}.${shot.id}`,
          ),
        );
      }
      if (ms > maxMs) {
        issues.push(
          major(
            "M1_SHOT_TOO_LONG",
            `第 ${index + 1} 章 ${shot.id} ${ms.toFixed(0)}ms，超过 ${maxMs}ms`,
            `${chapter.id}.${shot.id}`,
          ),
        );
      }
    });
  });

  // M2：每 1.5–3s 一个信息增量（用镜头时长中位数近似）
  const median = p50(durations);
  if (durations.length > 0 && (median < 1500 || median > 3000)) {
    issues.push(
      major("M2_INFO_CADENCE", `镜头时长中位数 ${median.toFixed(0)}ms，不在 1500–3000ms（每 1.5–3s 一个信息增量）`),
    );
  }

  // M3：字幕配置 + 每镜词流可断行（视觉溢出由 render 的 verify:overflow 覆盖）
  for (const [ci, chapter] of spec.chapters.entries()) {
    const caption = spec.theme.caption;
    if (caption.maxCharsPerLine < 6 || caption.maxCharsPerLine > 16) {
      issues.push(minor("M3_CAPTION_CONFIG", `maxCharsPerLine=${caption.maxCharsPerLine} 超出 6–16 的移动端可读区间`));
    }
    if (caption.maxLines > 2) {
      issues.push(minor("M3_CAPTION_LINES", `maxLines=${caption.maxLines} > 2，9:16 下会遮挡主体`));
    }
    if (caption.safeBottomPx < 120) {
      issues.push(minor("M3_CAPTION_SAFE_AREA", `safeBottomPx=${caption.safeBottomPx} < 120，字幕压到平台 UI 区`));
    }
    for (const shot of chapter.shots) {
      for (const word of chapter.measurement.words.slice(shot.fromWord, shot.toWord + 1)) {
        if ([...word.t].length > 4) {
          issues.push(
            minor(
              "M3_CAPTION_TOKEN",
              `第 ${ci + 1} 章 ${shot.id} 存在 ${[...word.t].length} 字的词 ${word.t}，字幕无法按词高亮`,
              `${chapter.id}.${shot.id}`,
            ),
          );
          break;
        }
      }
    }
  }

  return issues;
}

function checkSilence(spec: VideoSpec): Issue[] {
  const issues: Issue[] = [];
  const maxGapMs = 700; // 停顿表最长 600ms；>0.7s 视为静音（design §10.1 第 4 条）

  spec.chapters.forEach((chapter, index) => {
    const { words, asset } = chapter.measurement;
    const sampleRate = asset.sampleRate;
    words.forEach((word, wi) => {
      if (wi === 0) return;
      const previous = words[wi - 1]!;
      const gapMs = ((word.startSample - previous.endSample) * 1000) / sampleRate;
      if (gapMs > maxGapMs) {
        issues.push(
          major(
            "M4_SILENCE",
            `第 ${index + 1} 章 ${previous.t}→${word.t} 之间有 ${gapMs.toFixed(0)}ms 静音（>${maxGapMs}ms）`,
            `${chapter.id}.measurement.words[${wi}]`,
          ),
        );
      }
    });
  });
  return issues;
}

function checkFirstAndEnding(spec: VideoSpec): Issue[] {
  const issues: Issue[] = [];
  const fps = spec.size.fps;
  const first = spec.chapters[0];
  const lastChapter = spec.chapters[spec.chapters.length - 1];

  if (first) {
    const shot = first.shots[0];
    if (!shot || shot.startFrame !== 0) {
      issues.push(major("M6_FIRST_THEME", "首镜不从第 0 帧开始，前 1.5s 无法出主题"));
    } else {
      const ms = frameMs(shot.durationInFrames, fps);
      if (ms < 1500) {
        issues.push(major("M6_FIRST_THEME", `首镜仅 ${ms.toFixed(0)}ms（<1.5s），主题来不及出现`));
      }
      if (!shot.title || shot.title.trim().length === 0) {
        issues.push(major("M6_FIRST_THEME", "首镜缺少标题，前 1.5s 无主题信息"));
      }
    }
  }

  if (lastChapter) {
    const shot = lastChapter.shots[lastChapter.shots.length - 1];
    if (!shot) {
      issues.push(major("M7_ENDING", "末章没有镜头，结尾 3s 无可截图帧"));
    } else {
      const ms = frameMs(shot.durationInFrames, fps);
      if (ms < 1500) {
        issues.push(major("M7_ENDING", `末镜仅 ${ms.toFixed(0)}ms（<1.5s），结尾 3s 缺可截图帧`));
      }
      if (!shot.title || shot.title.trim().length === 0) {
        issues.push(major("M7_ENDING", "末镜缺少标题，结尾画面没有信息"));
      }
    }
  }

  return issues;
}

function checkPalette(spec: VideoSpec): Issue[] {
  const palette = spec.theme.palette;
  const unique = new Set(palette.map((color) => color.toUpperCase()));
  if (unique.size !== palette.length) {
    return [minor("M8_PALETTE_DUPLICATE", `主色重复：${palette.join(", ")}`)];
  }
  if (unique.size > 3) return [major("M8_PALETTE", `主色 ${unique.size} 个，超过 3 个`)];
  return [];
}

/** 渲染层补上的第 5 条机检（响度）与一致性，汇总成 CaseResult。 */
export function toCaseResult(
  caseItem: GoldenCase,
  artifact: ProducedArtifact,
  grade: ContractGrade,
  usage: CaseResult["usage"],
  specHash: string,
): CaseResult {
  return {
    id: caseItem.id,
    domain: caseItem.domain,
    title: caseItem.title,
    pass: grade.pass,
    durationMs: grade.durationMs,
    chapters: grade.chapters,
    shots: grade.shots,
    segments: grade.segments,
    issues: grade.issues,
    human: {
      total: Object.values(caseItem.human.scores).reduce((sum, value) => sum + value, 0),
      scores: { ...caseItem.human.scores },
    },
    usage: usage ?? null,
    producerMs: artifact.producerMs,
    specHash,
    render: null,
  };
}
