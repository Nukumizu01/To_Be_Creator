/**
 * 离线 stub producer：一句话 + brief → 合法 VideoSpec。
 *
 * 为什么需要它：
 * M1 管线（真 LLM + GPT-SoVITS + WhisperX）尚未接通，评测不能因此在 CI 里空转。
 * stub 只做**确定性结构生产**（切句 / 停顿 / 采样点 / 锚点 / 投影），
 * 用来验证契约、渲染与门禁本身；它不冒充模型质量。
 *
 * 边界：
 * - 不读 `expect`（章数/时长是作者独立写的预期，读完就失去评测意义）
 * - 不读任何契约样本目录（与地基包提供的样本解耦）
 * - 不调网络 / 不调模型 / 不调 TTS
 *
 * 接入真实管线时只替换 `src/producer/index.ts` 的选择逻辑，评分器不用改。
 */

import { createHash } from "node:crypto";
import {
  parseSpec,
  resolveChapterShots,
  roundDiv,
  type Chapter,
  type PauseKind,
  type Segment,
  type Shot,
  type VideoSpec,
  type Word,
} from "@video/spec";
import { chapterTitle, composeChapterText } from "../corpus.js";
import { hanCount, PAUSE_MS, splitSegments, spokenChars } from "../text.js";
import type { GoldenCase, ProducedArtifact } from "../types.js";

export const STUB_VERSION = "stub@1";

/** 32kHz 与设计 §6.1 的实测基准一致。 */
const SAMPLE_RATE = 32000;
/** 每汉字 6000 样本 ≈ 5.33 字/秒；扣掉停顿后的有效语速 ≈ 4.4 字/秒（design §11 的 3.9–6.0 区间中部）。 */
const SAMPLES_PER_CHAR = 6000;
/** 目标字数 ≈ 目标秒数 × 4.4（含停顿后的有效语速）。 */
const CHARS_PER_SECOND = 4.4;

const MS = (ms: number): number => roundDiv(ms * SAMPLE_RATE, 1000);

const SHOT_MIN_MS = 800;
/** 信息增量节奏：2.2–2.4s 一刀（design §10.1 第 2 条：1.5–3s）。 */
const SHOT_CUT_MS = 2200;

const PALETTE: Record<GoldenCase["domain"], readonly [string, string, string]> = {
  tech: ["#0E1116", "#F5F7FA", "#4CC2FF"],
  life: ["#101413", "#F6F3EE", "#FFB020"],
  business: ["#0F1216", "#F7F7F2", "#34C759"],
  education: ["#12100E", "#FFF8E7", "#FF6B4A"],
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * 章数规划（design §4.4 表）：
 * ≤120s → 1；2–5min → 2–3；5–10min → 4–8。
 * 用「每章约 90s」反推，并夹到设计区间。
 */
export function planChapters(targetSeconds: number): number {
  if (targetSeconds <= 120) return 1;
  if (targetSeconds <= 300) return Math.min(3, Math.max(2, Math.round(targetSeconds / 90)));
  return Math.min(8, Math.max(4, Math.round(targetSeconds / 90)));
}

interface PendingShot {
  fromWord: number;
  toWord: number;
  recipe: "talking-card" | "keyword";
}

/** 按 cadence 切镜（默认 2.2s 一刀），尾镜不足 1.5s 并进前一镜（保证 0.8–8s 与结尾可截图）。 */
function planShots(words: readonly Word[], cadenceMs: number): PendingShot[] {
  const out: PendingShot[] = [];
  let start = 0;

  const push = (endWord: number, recipe: "talking-card" | "keyword") => {
    if (endWord < start) return;
    const durationSamples = words[endWord]!.endSample - words[start]!.startSample;
    const previous = out[out.length - 1];
    // 尾镜太短并进前一镜：普通镜头 <800ms，收尾镜头 <1500ms（结尾 3s 要可截图）
    const minSamples = endWord === words.length - 1 ? MS(1500) : MS(SHOT_MIN_MS);
    if (previous && durationSamples < minSamples) {
      previous.toWord = endWord;
      return;
    }
    out.push({ fromWord: start, toWord: endWord, recipe });
    start = endWord + 1;
  };

  for (let i = 0; i < words.length; i += 1) {
    const durationSamples = words[i]!.endSample - words[start]!.startSample;
    const shouldCut = durationSamples >= MS(cadenceMs) || i === words.length - 1;
    if (!shouldCut) continue;
    push(i, out.length === 0 ? "talking-card" : "keyword");
  }

  // 收尾镜头用口播卡点承载「结尾 3s 可截图」
  const last = out[out.length - 1];
  if (last && last.toWord === words.length - 1 && out.length > 1) last.recipe = "talking-card";

  return out;
}

function cleanTitle(text: string, maxChars: number, fallback: string): string {
  const cleaned = [...spokenChars(text)].slice(0, maxChars).join("");
  return cleaned.length > 0 ? cleaned : fallback;
}

function buildBullets(words: readonly Word[]): string[] | undefined {
  const text = words.map((word) => word.t).join("");
  const chars = [...text];
  if (chars.length < 6) return undefined;
  const half = Math.ceil(chars.length / 2);
  const first = chars.slice(0, Math.min(14, half)).join("");
  const second = chars.slice(half, half + 14).join("");
  const bullets = [first, second].filter((item) => item.length > 0);
  return bullets.length > 0 ? bullets : undefined;
}

function buildChapter(
  caseItem: GoldenCase,
  index: number,
  total: number,
  targetHan: number,
  cadenceMs: number,
): Chapter {
  const text = composeChapterText(caseItem.input, caseItem.domain, targetHan, caseItem.seed + index * 7);
  const split = splitSegments(text);
  const lastIndex = split.length - 1;

  const segments: Segment[] = [];
  const words: Word[] = [];
  let cursor = 0;

  split.forEach((piece, si) => {
    const spoken = spokenChars(piece.text);
    const startSample = cursor;
    const segId = `s${String(si + 1).padStart(3, "0")}`;

    for (const ch of spoken) {
      words.push({
        t: ch,
        segId,
        startSample: cursor,
        endSample: cursor + SAMPLES_PER_CHAR,
        score: 0.96,
      });
      cursor += SAMPLES_PER_CHAR;
    }

    const endSample = cursor;
    const pauseKind: PauseKind = si === lastIndex ? "none" : piece.pauseKind;
    const pauseAfterMs = si === lastIndex ? 0 : PAUSE_MS[piece.pauseKind];
    const pauseSamples = si === lastIndex ? 0 : MS(pauseAfterMs);
    cursor = endSample + pauseSamples;

    segments.push({
      id: segId,
      text: piece.text,
      pauseAfterMs,
      pauseKind,
      startSample,
      endSample,
      pauseSamples,
    });
  });

  const durationSamples = cursor;
  const planned = planShots(words, cadenceMs);
  const chapterId = `ch${String(index + 1).padStart(2, "0")}`;
  const title = chapterTitle(index, total, caseItem.title);

  const shots: Shot[] = planned.map((plan, si) => {
    const slice = words.slice(plan.fromWord, plan.toWord + 1);
    const shotTitle = cleanTitle(slice.map((word) => word.t).join(""), 16, title);
    const mid = Math.floor((plan.fromWord + plan.toWord) / 2);
    const bullets = plan.recipe === "keyword" ? buildBullets(slice) : undefined;
    return {
      id: `sh${String(si + 1).padStart(2, "0")}`,
      fromWord: plan.fromWord,
      toWord: plan.toWord,
      recipe: plan.recipe,
      title: shotTitle,
      ...(bullets ? { bullets } : {}),
      cues: [{ atWord: Math.max(plan.fromWord, mid), action: "highlight" }],
      startFrame: 0,
      durationInFrames: 1,
    };
  });

  const draft: Chapter = {
    id: chapterId,
    title,
    script: { text, segments },
    voice: {
      profileId: caseItem.brief.voice,
      version: `${STUB_VERSION}:${caseItem.brief.voice}`,
      seed: caseItem.seed,
    },
    measurement: {
      asset: {
        id: `sha256:${sha256(`stub-audio:${caseItem.id}:${chapterId}`)}`,
        mimeType: "audio/wav",
        sampleRate: SAMPLE_RATE,
        channels: 1,
        durationSamples,
      },
      words,
    },
    shots,
  };

  const resolved = resolveChapterShots(draft, 30);
  if (!resolved.ok) {
    throw new Error(`resolve 失败：${resolved.issues.map((issue) => issue.message).join("; ")}`);
  }
  return { ...draft, shots: resolved.shots };
}

export function produceStub(caseItem: GoldenCase): ProducedArtifact {
  const started = performance.now();
  const fps = 30;
  const width = caseItem.brief.aspect === "9:16" ? 1080 : 1920;
  const height = caseItem.brief.aspect === "9:16" ? 1920 : 1080;
  const chapterCount = planChapters(caseItem.brief.targetSeconds);
  const targetSeconds = caseItem.brief.targetSeconds;
  // 镜头预算 240（design §8.4）：目标越长，切镜节奏越疏，保证总数不超预算。
  const cadenceMs = Math.max(SHOT_CUT_MS, Math.ceil((targetSeconds * 1000) / 210));

  const buildAll = (totalHan: number): Chapter[] => {
    const perChapter = Math.max(60, Math.floor(totalHan / chapterCount));
    const chapters: Chapter[] = [];
    for (let index = 0; index < chapterCount; index += 1) {
      // 均分；把余数留给最后一章，避免总时长偏短
      const target =
        index === chapterCount - 1 ? totalHan - perChapter * (chapterCount - 1) : perChapter;
      chapters.push(buildChapter(caseItem, index, chapterCount, Math.max(60, target), cadenceMs));
    }
    return chapters;
  };

  // 停顿会让有效语速低于每字采样率；按实测总时长回拉一次字数，保证软目标 ±2%
  let totalHan = Math.round(targetSeconds * CHARS_PER_SECOND);
  let chapters = buildAll(totalHan);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const samples = chapters.reduce((sum, chapter) => sum + chapter.measurement.asset.durationSamples, 0);
    const actualSeconds = samples / SAMPLE_RATE;
    const deviation = actualSeconds / targetSeconds - 1;
    if (Math.abs(deviation) <= 0.02) break;
    totalHan = Math.max(chapterCount * 60, Math.round(totalHan / (1 + deviation)));
    chapters = buildAll(totalHan);
  }

  const palette = PALETTE[caseItem.domain];
  const draft = {
    schemaVersion: "0.4.0",
    id: `sp_${sha256(`stub-spec:${caseItem.id}`).slice(0, 12)}`,
    revision: 1,
    status: "timed",
    title: caseItem.title,
    locale: "zh-CN",
    size: { width, height, fps },
    theme: {
      palette: [...palette],
      font: "Noto Sans SC",
      logo: {
        assetId: `sha256:${sha256(`stub-logo:${caseItem.id}`)}`,
        placement: "outro",
        opacity: 0.9,
      },
      caption: { maxCharsPerLine: 12, maxLines: 1, safeBottomPx: 240, style: "brand" },
      motion: "subtle",
    },
    audio: { bgm: null, targetLufs: -14 },
    chapters,
  };

  // 唯一闸门：stub 产出的 Spec 必须和真实管线一样通过五条恒等式
  const spec: VideoSpec = parseSpec(draft);

  return {
    caseId: caseItem.id,
    producer: STUB_VERSION,
    spec,
    usage: null,
    producerMs: Math.round(performance.now() - started),
    notes: [
      `chapters=${chapterCount}`,
      `han=${hanCount(chapters.map((chapter) => chapter.script.text).join(""))}`,
      `producer=offline-stub(no LLM/TTS)`,
    ],
  };
}
