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
  // 有真实数字才用 stat-slam / data-chart；口播稿没有阿拉伯数字时，
  // evidence 仍要能落到非统计型视觉，否则整个 beats 链路会被 DATA_UNVERIFIED 卡死。
  evidence: ["stat-slam", "data-chart", "hero-statement", "split-compare"],
  mechanism: ["split-compare", "stat-slam"],
  contrast: ["split-compare"],
  process: ["list-reveal"],
  example: ["hero-statement"],
  payoff: ["hero-statement", "title-card"],
};

export const M1_GENERATION_BLOCKS = Object.values(BEAT_BLOCK_MAP)
  .flat()
  .filter((block, index, all) => all.indexOf(block) === index);

/**
 * 工具层的多样性回退：严格映射表不变（测试/契约仍按 BEAT_BLOCK_MAP 校验），
 * 但 shotPlan.write 在“连续同 block >2”时可以从这里换一个可承载同一语义的 block。
 * 典型场景：连续 3 个 process beat 只有 list-reveal，必须允许 split/hero 降级，
 * 否则 1 beat = 1 镜与 diversity 规则会形成死锁。
 */
const DIVERSITY_FALLBACK: Record<Beat["beatType"], readonly M1Archetype[]> = {
  hook: ["hero-statement", "title-card", "split-compare"],
  claim: ["hero-statement", "split-compare", "title-card"],
  evidence: ["stat-slam", "data-chart", "hero-statement", "split-compare"],
  mechanism: ["split-compare", "stat-slam", "hero-statement"],
  contrast: ["split-compare", "hero-statement", "list-reveal"],
  process: ["list-reveal", "split-compare", "hero-statement"],
  example: ["hero-statement", "split-compare", "list-reveal"],
  payoff: ["hero-statement", "title-card", "split-compare"],
};

export function diversityBlocks(beatType: Beat["beatType"]): readonly M1Archetype[] {
  const merged = [...BEAT_BLOCK_MAP[beatType], ...DIVERSITY_FALLBACK[beatType]];
  return merged.filter((block, index) => merged.indexOf(block) === index);
}

export interface ShotPlanBuildOptions {
  /** 工具层允许为 diversity 做 block 降级；测试/严格校验默认关闭。 */
  allowDiversityFallback?: boolean;
}

const GENERIC_CLAIMS = new Set([
  "展示标题",
  "展示内容",
  "画面展示",
  "让观众看到画面",
  "没有新的信息",
]);

const NUMBER_PATTERN = /\d+(?:\.\d+)?/gu;

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 中文数字 → number；只处理常规写法（二十五 / 一百二十 / 两千 / 百）。 */
export function chineseNumberToValue(token: string): number | null {
  let total = 0;
  let section = 0;
  let number = 0;
  for (const char of token) {
    const digit = CN_DIGITS[char];
    if (digit !== undefined) {
      number = digit;
      continue;
    }
    const unit = CN_UNITS[char];
    if (unit !== undefined) {
      section += (number === 0 ? 1 : number) * unit;
      number = 0;
      continue;
    }
    if (char === "万") {
      total += (section + number) * 10_000;
      section = 0;
      number = 0;
      continue;
    }
    return null;
  }
  const value = total + section + number;
  return value > 0 ? value : null;
}

/**
 * 稿件里的“数据型数字”：阿拉伯数字 + 中文百分比/倍数写法。
 * 只解析「百分之X」「X%」「X倍」「X成」，避免把“一句话”“几百次”当数据。
 */
const CN_DATA_PATTERN =
  /百分之([零一二两三四五六七八九十百千万]+)|([零一二两三四五六七八九十百千万]+)\s*(?:%|％|倍|成|次|人|天|年|秒|分钟|小时|元|块|克|公斤|公里|米)/gu;

function chineseDataNumbers(text: string): number[] {
  const values: number[] = [];
  for (const match of text.matchAll(CN_DATA_PATTERN)) {
    const token = match[1] ?? match[2];
    if (!token) continue;
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const before = text.slice(Math.max(0, start - 1), start);
    const after = text.slice(end, end + 1);
    // “几百次 / 一百多次 / 大约一百次”是模糊量词，不是数据。
    if (
      before === "几" ||
      before === "多" ||
      before === "约" ||
      after === "几" ||
      after === "多"
    ) {
      continue;
    }
    const value = chineseNumberToValue(token);
    if (value !== null) values.push(value);
  }
  return values;
}

export function numbersIn(text: string): number[] {
  const ascii = (text.match(NUMBER_PATTERN) ?? []).map((value) => Number(value)).filter(Number.isFinite);
  return [...ascii, ...chineseDataNumbers(text)];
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

export function assertShotBlock(
  shot: ShotPlanShot,
  options: ShotPlanBuildOptions = {},
): void {
  blockOf(shot);
  const allowed = options.allowDiversityFallback
    ? diversityBlocks(shot.beatType)
    : BEAT_BLOCK_MAP[shot.beatType];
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
  options: ShotPlanBuildOptions = {},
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
    assertShotBlock(shot, options);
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
          suggestion:
            "交替 block，避免同 block 连续 >2；不要原样重试。shotPlan 尚不存在时先读 beats，再重写 shotPlan。",
          nextActions: [
            'artifact.get beats 用 {"slice":{"offset":0,"limit":20}}',
            "shotPlan.write 重写：交替 block（同 block 连续 ≤2）",
          ],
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
        suggestion:
          "按 beat 语义分散到 ≥3 种 block；不要原样重试。shotPlan 尚不存在时先读 beats，再重写 shotPlan。",
        nextActions: [
          'artifact.get beats 用 {"slice":{"offset":0,"limit":20}}',
          "shotPlan.write 重写：交替 block 并覆盖 ≥3 种 block",
        ],
      });
    }
  }
}

/**
 * 工具层确定性修复：只改 block / primaryCarrier / 空话 visualClaim，
 * 不改 beatId、词区间或镜头数。用于 shotPlan.write，避免 LLM 的
 * “连续 3 镜同 block”把整条链路卡死；严格契约仍由 validateShotPlan 承担。
 */
export function coerceShotPlanDraft(
  draft: ShotPlanDraft,
  beats: readonly Beat[],
  scriptText: string,
): { draft: ShotPlanDraft; warnings: string[] } {
  const beatById = new Map(beats.map((beat) => [beat.id, beat]));
  const numbers = numbersIn(scriptText);
  const numberGroups = new Set(numbers).size;
  const warnings: string[] = [];

  const feasibleBlocks = (beat: Beat): readonly M1Archetype[] => {
    const allowed = diversityBlocks(beat.beatType).filter((block) => {
      if (block === "stat-slam") return numbers.length > 0;
      if (block === "data-chart") return numberGroups >= 2;
      return true;
    });
    return allowed.length > 0 ? allowed : diversityBlocks(beat.beatType);
  };

  const shots: ShotPlanDraft["shots"] = draft.shots.map((item) => {
    const beat = beatById.get(item.beatId);
    if (!beat) return { ...item };

    let block = item.block;
    const feasible = feasibleBlocks(beat);
    if (!feasible.includes(block)) {
      const replacement = feasible[0] ?? diversityBlocks(beat.beatType)[0] ?? block;
      warnings.push(`shot ${item.beatId} block ${block} → ${replacement}（beat=${beat.beatType}）`);
      block = replacement;
    }

    let primaryCarrier = item.primaryCarrier;
    if (primaryCarrier === "text" || primaryCarrier === "image") {
      warnings.push(`shot ${item.beatId} primaryCarrier ${primaryCarrier} → shape`);
      primaryCarrier = "shape";
    }

    let visualClaim = item.visualClaim;
    if (GENERIC_CLAIMS.has(visualClaim.trim())) {
      const replacement = beat.keyPhrase.trim() || beat.intent.trim() || visualClaim;
      warnings.push(`shot ${item.beatId} visualClaim 空话 → ${replacement}`);
      visualClaim = replacement;
    }

    return { ...item, block, primaryCarrier, visualClaim };
  });

  // 连续 3 镜同 block：换一个仍能承载该 beat 的 block。
  for (let index = 2; index < shots.length; index += 1) {
    const previous = shots[index - 1]!;
    const current = shots[index]!;
    if (current.block !== previous.block || current.block !== shots[index - 2]!.block) continue;
    const beat = beatById.get(current.beatId);
    if (!beat) continue;
    const candidates = feasibleBlocks(beat).filter((block) => block !== current.block);
    const replacement = candidates.find((block) => block !== previous.block) ?? candidates[0];
    if (replacement) {
      warnings.push(`shot ${current.beatId} diversity ${current.block} → ${replacement}`);
      shots[index] = { ...current, block: replacement };
    }
  }

  // ≥10 镜至少 3 种 block。
  if (shots.length >= 10) {
    const distinct = new Set(shots.map((shot) => shot.block));
    for (let index = 0; index < shots.length && distinct.size < 3; index += 1) {
      const current = shots[index]!;
      const beat = beatById.get(current.beatId);
      if (!beat) continue;
      const candidate = feasibleBlocks(beat).find(
        (block) =>
          !distinct.has(block) &&
          !(index >= 2 && shots[index - 1]!.block === block && shots[index - 2]!.block === block),
      );
      if (candidate) {
        warnings.push(`shot ${current.beatId} block 多样性 ${current.block} → ${candidate}`);
        shots[index] = { ...current, block: candidate };
        distinct.add(candidate);
      }
    }
  }

  return {
    draft: { shots },
    warnings: [...new Set(warnings)],
  };
}

export function buildShotPlan(
  draft: ShotPlanDraft,
  beats: readonly Beat[],
  scriptText: string,
  options: ShotPlanBuildOptions = {},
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

  validateShotPlan(shots, beats, scriptText, options);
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
