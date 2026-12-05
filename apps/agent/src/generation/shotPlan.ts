/**
 * ShotPlan：把 Beat 映射成「一镜一主张」。
 *
 * 模型写 visualClaim / primaryCarrier / block / textRole / revealPlan /
 * transitionIntent；词区间直接继承 beat，镜头号由代码写。
 *
 * M1 只允许 6 个 block，并按 beat 类型做回退：
 * process → list-reveal；mechanism → split-compare / stat-slam；
 * example / quote → hero-statement。
 */

import { blockManifest, KIT_MANIFEST_VERSION } from "@video/render";
import type { Beat, ShotPlanArtifact, ShotPlanShot } from "./types.js";
import type { M1Archetype } from "./types.js";
import type { ShotPlanDraft } from "./schemas.js";
import { toolError } from "../director/errors.js";

/** M1 beat → block 回退表（design §9.3 / visual-system §2.1）。 */
export const BEAT_BLOCK_MAP: Record<Beat["beatType"], readonly M1Archetype[]> = {
  hook: ["hero-statement", "title-card"],
  claim: ["hero-statement", "split-compare"],
  evidence: ["stat-slam", "data-chart"],
  mechanism: ["split-compare", "stat-slam"],
  contrast: ["split-compare"],
  process: ["list-reveal"],
  example: ["hero-statement"],
  payoff: ["hero-statement", "title-card"],
};

export const M1_GENERATION_BLOCKS = Object.values(BEAT_BLOCK_MAP)
  .flat()
  .filter((block, index, all) => all.indexOf(block) === index);

const GENERIC_CLAIMS = new Set([
  "展示标题",
  "展示内容",
  "画面展示",
  "让观众看到画面",
  "没有新的信息",
]);

const NUMBER_PATTERN = /\d+(?:\.\d+)?/gu;

export function numbersIn(text: string): number[] {
  return (text.match(NUMBER_PATTERN) ?? []).map((value) => Number(value)).filter(Number.isFinite);
}

function blockOf(shot: ShotPlanShot): M1Archetype {
  const manifest = blockManifest(shot.block);
  if (!manifest) {
    throw toolError({
      code: "SCENE_UNKNOWN_BLOCK",
      message: `未知 block：${shot.block}`,
      path: `shots.${shot.id}.block`,
      expected: M1_GENERATION_BLOCKS.join(" / "),
      actual: shot.block,
      suggestion: "只使用 M1 已注册的 6 个 block",
      nextActions: ["shotPlan.patch"],
    });
  }
  return shot.block;
}

export function assertShotBlock(shot: ShotPlanShot): void {
  blockOf(shot);
  const allowed = BEAT_BLOCK_MAP[shot.beatType];
  if (!allowed.includes(shot.block)) {
    throw toolError({
      code: "SHOT_BLOCK_INVALID",
      message: `beat ${shot.beatType} 不能使用 block ${shot.block}`,
      path: `shots.${shot.id}.block`,
      expected: allowed.join(" / "),
      actual: shot.block,
      suggestion: "按 M1 回退表选择 block",
      nextActions: ["shotPlan.patch"],
    });
  }
}

function assertShotContent(shot: ShotPlanShot, scriptText: string): void {
  if (shot.primaryCarrier === "text") {
    throw toolError({
      code: "SHOT_NO_ANCHOR",
      message: `镜头 ${shot.id} 的 primaryCarrier 是 text：文字不算视觉锚点`,
      path: `shots.${shot.id}.primaryCarrier`,
      expected: "shape / icon / chart",
      actual: "text",
      suggestion: "给这一镜指定形状、图标或图表作为主视觉",
      nextActions: ["shotPlan.patch"],
    });
  }
  if (shot.primaryCarrier === "image") {
    throw toolError({
      code: "ASSET_NOT_AUTHORIZED",
      message: `镜头 ${shot.id} 想用图片主视觉，但 M1 不使用 image-focus / 未授权素材`,
      path: `shots.${shot.id}.primaryCarrier`,
      expected: "shape / icon / chart",
      actual: "image",
      suggestion: "改用形状、图标或图表；M2 再接入授权图片",
      nextActions: ["shotPlan.patch"],
    });
  }
  if (GENERIC_CLAIMS.has(shot.visualClaim.trim())) {
    throw toolError({
      code: "SHOT_NO_ANCHOR",
      message: `镜头 ${shot.id} 的 visualClaim 是空话：「${shot.visualClaim}」`,
      path: `shots.${shot.id}.visualClaim`,
      expected: "这一镜让观众多知道的具体信息",
      actual: shot.visualClaim,
      suggestion: "写清新增信息，而不是「展示标题」",
      nextActions: ["shotPlan.patch"],
    });
  }

  const numbers = numbersIn(scriptText);
  if (shot.block === "stat-slam" && numbers.length === 0) {
    throw toolError({
      code: "DATA_UNVERIFIED",
      message: `镜头 ${shot.id} 使用 stat-slam，但稿子里没有数字`,
      path: `shots.${shot.id}.block`,
      expected: "稿子或用户提供至少 1 个真实数字",
      actual: "0 个数字",
      suggestion: "改成 hero-statement / split-compare，或补真实数据",
      nextActions: ["shotPlan.patch"],
    });
  }
  if (shot.block === "data-chart" && new Set(numbers).size < 2) {
    throw toolError({
      code: "DATA_UNVERIFIED",
      message: `镜头 ${shot.id} 使用 data-chart，但稿子里少于 2 组真实数据`,
      path: `shots.${shot.id}.block`,
      expected: "≥2 组可追溯数据",
      actual: `${new Set(numbers).size} 组`,
      suggestion: "单值用 stat-slam；无数据不要画图",
      nextActions: ["shotPlan.patch"],
    });
  }
}

/** 1 主 beat = 1 镜；同 block 连续 ≤2；≥10 镜至少 3 种 block。 */
export function validateShotPlan(
  shots: readonly ShotPlanShot[],
  beats: readonly Beat[],
  scriptText: string,
): void {
  if (shots.length === 0) {
    throw toolError({
      code: "SHOT_BEAT_COVERAGE",
      message: "shotPlan 为空",
      path: "shots",
      expected: "每个 beat 恰好 1 镜",
      actual: "0 镜",
      suggestion: "重新生成 shotPlan",
      nextActions: ["shotPlan.write"],
    });
  }

  const beatById = new Map(beats.map((beat) => [beat.id, beat]));
  const seen = new Set<string>();
  shots.forEach((shot, index) => {
    const beat = beatById.get(shot.beatId);
    if (!beat) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `镜头 ${shot.id} 引用了不存在的 beat ${shot.beatId}`,
        path: `shots[${index}].beatId`,
        expected: beats.map((item) => item.id).join(" / "),
        actual: shot.beatId,
        suggestion: "只引用本 revision 的 beat",
        nextActions: ["shotPlan.write"],
      });
    }
    if (seen.has(shot.beatId)) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `beat ${shot.beatId} 出现在多个镜头里`,
        path: `shots[${index}].beatId`,
        expected: "1 主 beat = 1 镜",
        actual: `重复 ${shot.beatId}`,
        suggestion: "每个 beat 只保留一个镜头",
        nextActions: ["shotPlan.patch"],
      });
    }
    seen.add(shot.beatId);

    if (shot.fromWord !== beat.fromWord || shot.toWord !== beat.toWord) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `镜头 ${shot.id} 的词区间与 beat ${beat.id} 不一致`,
        path: `shots[${index}]`,
        expected: `[${beat.fromWord},${beat.toWord}]`,
        actual: `[${shot.fromWord},${shot.toWord}]`,
        suggestion: "镜头词区间由 beat 派生，不要手写",
        nextActions: ["shotPlan.write"],
      });
    }
    if (shot.beatType !== beat.beatType) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `镜头 ${shot.id} 的 beatType 与 beat ${beat.id} 不一致`,
        path: `shots[${index}].beatType`,
        expected: beat.beatType,
        actual: shot.beatType,
        suggestion: "从 beat 继承 beatType",
        nextActions: ["shotPlan.write"],
      });
    }
    assertShotBlock(shot);
    assertShotContent(shot, scriptText);
  });

  for (const beat of beats) {
    if (!seen.has(beat.id)) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `beat ${beat.id} 没有对应镜头`,
        path: "shots",
        expected: "每个 beat 至少 1 镜",
        actual: `缺少 ${beat.id}`,
        suggestion: "为每个 beat 补一个镜头",
        nextActions: ["shotPlan.write"],
      });
    }
  }

  let run = 1;
  for (let index = 1; index < shots.length; index += 1) {
    if (shots[index]!.block === shots[index - 1]!.block) {
      run += 1;
      if (run > 2) {
        throw toolError({
          code: "SHOT_DIVERSITY",
          message: `block ${shots[index]!.block} 连续出现 ${run} 镜（上限 2）`,
          path: `shots[${index}].block`,
          expected: "同 block 连续 ≤2",
          actual: `${run} 连`,
          suggestion: "换一个能承载同一主张的 block",
          nextActions: ["shotPlan.patch"],
        });
      }
    } else {
      run = 1;
    }
  }

  if (shots.length >= 10) {
    const distinct = new Set(shots.map((shot) => shot.block));
    if (distinct.size < 3) {
      throw toolError({
        code: "SHOT_DIVERSITY",
        message: `${shots.length} 镜只用了 ${distinct.size} 种 block`,
        path: "shots",
        expected: "≥10 镜至少 3 种 block",
        actual: [...distinct].join(" / "),
        suggestion: "按 beat 语义分散到 hero / stat / split / list / chart / title",
        nextActions: ["shotPlan.patch"],
      });
    }
  }
}

export function buildShotPlan(
  draft: ShotPlanDraft,
  beats: readonly Beat[],
  scriptText: string,
): { shots: ShotPlanShot[]; warnings: string[] } {
  const warnings: string[] = [];
  const beatById = new Map(beats.map((beat) => [beat.id, beat]));
  const draftByBeat = new Map<string, ShotPlanDraft["shots"][number]>();
  for (const item of draft.shots) {
    if (draftByBeat.has(item.beatId)) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `shotPlan 为 beat ${item.beatId} 生成了多个镜头`,
        path: "shots",
        expected: "1 主 beat = 1 镜",
        actual: `重复 ${item.beatId}`,
        suggestion: "每个 beat 只写一条 shot",
        nextActions: ["shotPlan.write"],
      });
    }
    draftByBeat.set(item.beatId, item);
  }

  const shots: ShotPlanShot[] = beats.map((beat, index) => {
    const item = draftByBeat.get(beat.id);
    if (!item) {
      throw toolError({
        code: "SHOT_BEAT_COVERAGE",
        message: `beat ${beat.id} 没有对应 shotPlan 条目`,
        path: "shots",
        expected: beats.map((entry) => entry.id).join(" / "),
        actual: `缺少 ${beat.id}`,
        suggestion: "为每个 beat 写一条 shot",
        nextActions: ["shotPlan.write"],
      });
    }
    return {
      id: `sh${String(index + 1).padStart(2, "0")}`,
      beatId: beat.id,
      primaryBeatId: beat.id,
      beatType: beat.beatType,
      fromWord: beat.fromWord,
      toWord: beat.toWord,
      intent: beat.intent,
      visualClaim: item.visualClaim,
      primaryCarrier: item.primaryCarrier,
      block: item.block,
      textRole: item.textRole,
      revealPlan: item.revealPlan,
      transitionIntent: item.transitionIntent,
    };
  });

  const unknown = draft.shots.filter((item) => !beatById.has(item.beatId));
  if (unknown.length > 0) {
    warnings.push(`shotPlan 忽略了 ${unknown.length} 个不存在的 beatId`);
  }

  validateShotPlan(shots, beats, scriptText);
  return { shots, warnings };
}

export function shotPlanArtifact(
  shots: ShotPlanShot[],
  input: {
    beatsRevision: number;
    wordsRevision: number;
    warnings?: string[];
  },
): ShotPlanArtifact {
  return {
    beatsRevision: input.beatsRevision,
    wordsRevision: input.wordsRevision,
    blockManifestVersion: KIT_MANIFEST_VERSION,
    shots,
    warnings: input.warnings ?? [],
  };
}
