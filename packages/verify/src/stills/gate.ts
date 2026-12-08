/**
 * verify.stills 静帧门。
 *
 *   const gate = verifyStills({ spec, manifest, expectedPropsHash });
 *   if (!gate.pass) throw new Error(gate.errors.map(e => e.detail).join("\n"));
 *
 * 硬门（直接拒绝，不进入规则）：
 * - manifest 缺失 / schemaVersion 不匹配；
 * - manifest.pass=false；
 * - expectedPropsHash 与 manifest.propsHash 不一致；
 * - 某镜 still 缺失、数量 ≠ 3、帧号越界、文件不存在。
 *
 * 通过硬门后跑 5 条 still 规则，任一 error → pass=false；warn 只记录。
 */

import { specToProps, validateScene } from "@video/render";
import type { SceneCheckResult, ShotProps } from "@video/render";
import { sampleToFrame } from "@video/spec";
import type { Chapter, Scene as SpecScene, Shot as SpecShot, VideoSpec } from "@video/spec";

import type { Issue, Severity, StillRuleId } from "../types";
import {
  DEFAULT_STILL_RULE_OPTIONS,
  archetypeRepeatRule,
  captionDuplicationRule,
  dataIntegrityRule,
  overflowRule,
  revealLateRule,
  visualAnchorRule,
  type StillRuleOptions,
  type StillRuleShot,
} from "./rules";
import {
  STILLS_PER_SHOT,
  STILL_SCHEMA_VERSION,
  type StillFinding,
  type StillGateResult,
  type StillMetrics,
  type StillShotMeta,
  type StoryboardManifestRecord,
  type StoryboardShotRecord,
  type VerifyStillsInput,
  type VerifyStillsOptions,
} from "./types";

const SEVERITY_RANK: Record<Severity, number> = { error: 0, warn: 1, info: 2 };

/** verify 只做几何/文本校验，不渲染；任何 assetId 给一个稳定占位即可。 */
function placeholderAsset(assetId: string): { src: string } {
  return { src: `verify://placeholder/${encodeURIComponent(assetId)}` };
}

function resolveOptions(options: VerifyStillsOptions | undefined): {
  fileExists?: (file: string) => boolean;
  expectedStills: number;
  rules: StillRuleOptions;
} {
  return {
    ...(options?.fileExists ? { fileExists: options.fileExists } : {}),
    expectedStills: options?.expectedStills ?? STILLS_PER_SHOT,
    rules: {
      ...DEFAULT_STILL_RULE_OPTIONS,
      ...(options?.similarityThreshold === undefined
        ? {}
        : { similarityThreshold: options.similarityThreshold }),
      ...(options?.duplicationErrorThreshold === undefined
        ? {}
        : { duplicationErrorThreshold: options.duplicationErrorThreshold }),
      ...(options?.longTextMin === undefined ? {} : { longTextMin: options.longTextMin }),
      ...(options?.shortTextMin === undefined ? {} : { shortTextMin: options.shortTextMin }),
      ...(options?.revealLateRatio === undefined
        ? {}
        : { revealLateRatio: options.revealLateRatio }),
    },
  };
}

interface StillContexts {
  shots: StillRuleShot[];
  /** shotId → 镜头起点（ms，证据定位用） */
  startMs: Map<string, number>;
  chapterId: string | null;
  /** specToProps / validateScene 失败的降级说明，不阻断。 */
  warnings: StillFinding[];
}

function metaOf(meta: readonly StillShotMeta[] | undefined): Map<string, StillShotMeta> {
  const map = new Map<string, StillShotMeta>();
  for (const item of meta ?? []) map.set(item.shotId, item);
  return map;
}

function buildContexts(
  spec: VideoSpec,
  manifest: StoryboardManifestRecord | null,
  metaList: readonly StillShotMeta[] | undefined,
): StillContexts {
  const meta = metaOf(metaList);
  const shots: StillRuleShot[] = [];
  const startMs = new Map<string, number>();
  const warnings: StillFinding[] = [];
  const manifestShots = new Map<string, StoryboardShotRecord>();
  for (const entry of manifest?.shots ?? []) manifestShots.set(entry.shotId, entry);

  const fps = spec.size?.fps ?? 30;
  const chapters = spec.chapters ?? [];

  for (const chapter of chapters) {
    let physical = new Map<string, ShotProps>();
    try {
      const props = specToProps(spec, chapter as Chapter, { assets: placeholderAsset });
      physical = new Map(props.shots.map((shot) => [shot.id, shot]));
    } catch (error) {
      warnings.push({
        rule: "still-gate",
        severity: "warn",
        shotId: chapter.shots[0]?.id ?? "manifest",
        chapterId: chapter.id,
        detail: `章 ${chapter.id} 无法转成物理 props，锚点/溢出降级用 manifest：${error instanceof Error ? error.message : String(error)}`,
        suggestion: "检查 spec.scene 是否合法；verify 不会为此阻断。",
        confidence: 0.5,
      });
    }

    for (const shot of chapter.shots as SpecShot[]) {
      const entry = manifestShots.get(shot.id);
      const extra = meta.get(shot.id);
      const physicalShot = physical.get(shot.id);
      const sceneCheck: SceneCheckResult | null = physicalShot?.scene
        ? validateScene(physicalShot.scene, {
            durationInFrames: physicalShot.durationInFrames,
            words: physicalShot.words,
          })
        : null;

      const transcript =
        extra?.transcript ??
        chapter.measurement.words
          .slice(shot.fromWord, shot.toWord + 1)
          .map((word) => word.t)
          .join("");

      const visualTexts = extra?.visualTexts
        ? extra.visualTexts.map((text) => ({ text }))
        : ((shot.scene as SpecScene | undefined)?.layers ?? [])
            .filter((layer) => layer.kind === "text")
            .map((layer) => ({ layerId: layer.id, text: layer.text }));

      const manifestBlock =
        entry && entry.block !== "missing" && entry.block !== "" ? entry.block : undefined;
      const archetype = (shot.scene as SpecScene | undefined)?.archetype;
      // freeform 展开后 archetype 不再是 block；优先用 Spec 的 block 身份，
      // 其次非 freeform 的 archetype，最后才回落到 manifest / 调用方。
      const block =
        shot.block ?? extra?.block ?? (archetype && archetype !== "freeform" ? archetype : manifestBlock) ?? archetype ?? null;
      const visualClaim = shot.visualClaim ?? extra?.visualClaim ?? null;
      const textRole = shot.textRole ?? extra?.textRole ?? null;
      const anchorPct = sceneCheck?.anchor
        ? Number(sceneCheck.anchor.areaPct.toFixed(2))
        : (entry?.anchorPct ?? null);

      const startFrame = shot.startFrame ?? 0;
      startMs.set(shot.id, Math.max(0, Math.round((startFrame * 1000) / Math.max(1, fps))));

      shots.push({
        videoId: spec.id,
        chapterId: chapter.id,
        shotId: shot.id,
        startFrame,
        durationInFrames: shot.durationInFrames,
        fps,
        block,
        visualClaim,
        textRole,
        transcript,
        visualTexts,
        stills: entry?.stills ?? [],
        sceneCheck,
        physicalScene: physicalShot?.scene ?? null,
        specScene: (shot.scene as SpecScene | undefined) ?? null,
        manifestErrors: entry?.errors ?? [],
        anchorPct,
      });
    }
  }

  return { shots, startMs, chapterId: chapters[0]?.id ?? null, warnings };
}

/* ------------------------------------------------------------------ *
 * 硬门
 * ------------------------------------------------------------------ */

function globalFinding(
  chapterId: string,
  shotId: string,
  detail: string,
  suggestion: string,
  severity: Severity = "error",
): StillFinding {
  return {
    rule: "still-gate",
    severity,
    chapterId,
    shotId,
    detail,
    suggestion,
    confidence: 0.95,
  };
}

function preconditionFindings(
  spec: VideoSpec,
  manifest: StoryboardManifestRecord | null,
  expectedPropsHash: string | undefined,
  expectedStills: number,
  fileExists: ((file: string) => boolean) | undefined,
  chapterId: string,
): StillFinding[] {
  const findings: StillFinding[] = [];
  const firstShot = spec.chapters?.[0]?.shots?.[0]?.id ?? "manifest";

  if (!manifest) {
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        "没有 storyboard manifest；先跑 render.storyboard",
        "生成每镜 3 still 的 manifest 后再跑 verify.stills。",
      ),
    );
    return findings;
  }

  if (manifest.schemaVersion !== STILL_SCHEMA_VERSION) {
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        `manifest schemaVersion ${manifest.schemaVersion} ≠ ${STILL_SCHEMA_VERSION}`,
        "重跑 render.storyboard 生成 storyboard@1 manifest。",
      ),
    );
  }

  if (expectedPropsHash !== undefined && manifest.propsHash !== expectedPropsHash) {
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        `storyboard 与当前 props 不一致（propsHash ${manifest.propsHash} ≠ ${expectedPropsHash}）`,
        "Spec 已变化；重跑 render.storyboard，不要复用旧 still。",
      ),
    );
  }

  if (manifest.pass !== true) {
    const detail = manifest.shots
      .flatMap((shot) => shot.errors.map((error) => `${shot.shotId} ${error.code}: ${error.message}`))
      .slice(0, 3)
      .join("；");
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        `storyboard 未全部通过${detail ? `：${detail}` : ""}`,
        "先修 manifest 里的 scene error，再重跑 storyboard。",
      ),
    );
  }

  if (manifest.fps !== spec.size.fps) {
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        `manifest fps ${manifest.fps} ≠ spec fps ${spec.size.fps}`,
        "用同一份 Spec 重跑 storyboard。",
      ),
    );
  }
  if (manifest.size.width !== spec.size.width || manifest.size.height !== spec.size.height) {
    findings.push(
      globalFinding(
        chapterId,
        firstShot,
        `manifest 画幅 ${manifest.size.width}×${manifest.size.height} 与 spec 不一致`,
        "用同一份 Spec 重跑 storyboard。",
      ),
    );
  }

  const entries = new Map(manifest.shots.map((shot) => [shot.shotId, shot]));
  let sawShot = false;
  for (const chapter of spec.chapters ?? []) {
    for (const shot of chapter.shots) {
      sawShot = true;
      const entry = entries.get(shot.id);
      if (!entry) {
        findings.push(
          globalFinding(
            chapter.id,
            shot.id,
            `${shot.id} 没有 storyboard 记录`,
            "重跑 render.storyboard，确保每镜都有 still。",
          ),
        );
        continue;
      }
      if (entry.stills.length !== expectedStills) {
        findings.push(
          globalFinding(
            chapter.id,
            shot.id,
            `${shot.id} 有 ${entry.stills.length} 张 still ≠ ${expectedStills}`,
            "每镜必须恰好 3 张（10% / 50% / 85%）。",
          ),
        );
      }
      // render.storyboard 的 still.frame 是**镜内相对帧**（每镜单独合成），
      // 合法区间是 [0, durationInFrames)，不是章内绝对帧。
      const end = shot.durationInFrames;
      for (const still of entry.stills) {
        if (!Number.isInteger(still.frame) || still.frame < 0 || still.frame >= end) {
          findings.push(
            globalFinding(
              chapter.id,
              shot.id,
              `${shot.id} still frame=${still.frame} 越界 [0, ${end})`,
              "用 render.storyboard 重新计算帧号，不要手写。",
            ),
          );
        }
        if (fileExists && !fileExists(still.file)) {
          findings.push(
            globalFinding(
              chapter.id,
              shot.id,
              `${shot.id} still 文件不存在：${still.file}`,
              "重跑 render.storyboard，或修正 manifest 里的文件路径。",
            ),
          );
        }
      }
    }
  }
  if (!sawShot) {
    findings.push(
      globalFinding(chapterId, firstShot, "spec 里没有镜头，无法跑静帧门", "先生成 shots。"),
    );
  }

  const specShots = new Set(
    (spec.chapters ?? []).flatMap((chapter) => chapter.shots.map((shot) => shot.id)),
  );
  for (const shotId of entries.keys()) {
    if (!specShots.has(shotId)) {
      findings.push(
        globalFinding(
          chapterId,
          shotId,
          `manifest 含未知镜头 ${shotId}`,
          "删除过期 still 或重跑 storyboard。",
          "warn",
        ),
      );
    }
  }

  return findings;
}

/* ------------------------------------------------------------------ *
 * 规则 → Issue
 * ------------------------------------------------------------------ */

function toIssue(
  spec: VideoSpec,
  manifest: StoryboardManifestRecord | null,
  finding: StillFinding,
  startMs: Map<string, number>,
  counters: Map<StillRuleId, number>,
): Issue {
  const count = (counters.get(finding.rule) ?? 0) + 1;
  counters.set(finding.rule, count);

  const entry = manifest?.shots.find((shot) => shot.shotId === finding.shotId);
  const evidence = finding.still ?? entry?.stills[1] ?? entry?.stills[0];

  return {
    id: `${spec.id}/${finding.rule}/${String(count).padStart(2, "0")}`,
    videoId: spec.id,
    chapterId: finding.chapterId,
    shotId: finding.shotId,
    ...(finding.layerId ? { layerId: finding.layerId } : {}),
    stage: "still",
    timeMs: startMs.get(finding.shotId) ?? 0,
    severity: finding.severity,
    rule: finding.rule,
    evidenceFrame: evidence ? evidence.frame : null,
    evidencePath: evidence ? evidence.file : null,
    suggestion: finding.suggestion,
    detail: finding.detail,
    confidence: finding.confidence,
  };
}

function maxBlockRun(blocks: readonly (string | null)[]): number {
  let max = 0;
  let run = 0;
  let previous: string | null = null;
  for (const block of blocks) {
    if (block && block === previous) {
      run += 1;
    } else if (block) {
      run = 1;
      previous = block;
      max = Math.max(max, run);
      continue;
    } else {
      run = 0;
      previous = null;
      continue;
    }
    max = Math.max(max, run);
  }
  return max;
}

function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

function buildMetrics(
  shots: readonly StillRuleShot[],
  issues: readonly Issue[],
): StillMetrics {
  const errorShots = new Set<string>();
  const duplicateShots = new Set<string>();
  const lateRevealShots = new Set<string>();
  const dataUnverifiedShots = new Set<string>();
  const overflowShots = new Set<string>();
  const textOnlyShots = new Set<string>();
  const noAnchorShots = new Set<string>();
  const byRule: Partial<Record<StillRuleId, number>> = {};

  for (const issue of issues) {
    byRule[issue.rule as StillRuleId] = (byRule[issue.rule as StillRuleId] ?? 0) + 1;
    if (issue.severity !== "error") continue;
    errorShots.add(issue.shotId);
    if (issue.rule === "caption-duplication") duplicateShots.add(issue.shotId);
    if (issue.rule === "reveal-late") lateRevealShots.add(issue.shotId);
    if (issue.rule === "data-integrity") dataUnverifiedShots.add(issue.shotId);
    if (issue.rule === "overflow") overflowShots.add(issue.shotId);
    if (issue.rule === "visual-anchor") {
      if (issue.detail.includes("SCENE_TEXT_ONLY")) textOnlyShots.add(issue.shotId);
      else noAnchorShots.add(issue.shotId);
    }
  }

  for (const shot of shots) {
    const textOnly =
      shot.sceneCheck?.errors.some((issue) => issue.code === "SCENE_TEXT_ONLY") ||
      shot.manifestErrors.some((issue) => issue.code === "SCENE_TEXT_ONLY");
    if (textOnly) textOnlyShots.add(shot.shotId);
    const hasAnchor =
      shot.sceneCheck?.anchor?.ok === true ||
      (shot.sceneCheck === null && shot.manifestErrors.length === 0 && shot.anchorPct !== null);
    if (!hasAnchor && !textOnly) noAnchorShots.add(shot.shotId);
  }

  const anchors = shots
    .map((shot) => shot.anchorPct)
    .filter((value): value is number => value !== null);
  const blocks = shots.map((shot) => shot.block);
  const kinds = new Set(blocks.filter((block): block is string => Boolean(block)));

  return {
    shotCount: shots.length,
    stillCount: shots.reduce((sum, shot) => sum + shot.stills.length, 0),
    passShots: shots.length - errorShots.size,
    failShots: errorShots.size,
    errorCount: issues.filter((issue) => issue.severity === "error").length,
    warnCount: issues.filter((issue) => issue.severity === "warn").length,
    textOnlyShots: textOnlyShots.size,
    noAnchorShots: noAnchorShots.size,
    duplicateShots: duplicateShots.size,
    lateRevealShots: lateRevealShots.size,
    dataUnverifiedShots: dataUnverifiedShots.size,
    overflowShots: overflowShots.size,
    maxBlockRun: maxBlockRun(blocks),
    blockKinds: kinds.size,
    anchorMinPct: anchors.length > 0 ? Math.min(...anchors) : null,
    anchorP50Pct: percentile(anchors, 0.5),
    byRule,
  };
}

function sortIssues(issues: readonly Issue[]): Issue[] {
  return [...issues].sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      a.timeMs - b.timeMs ||
      a.rule.localeCompare(b.rule) ||
      a.id.localeCompare(b.id),
  );
}

function metadataWarnings(shots: readonly StillRuleShot[]): StillFinding[] {
  const findings: StillFinding[] = [];
  for (const shot of shots) {
    const missing: string[] = [];
    if (!shot.block) missing.push("block");
    if (!shot.visualClaim) missing.push("visualClaim");
    if (!shot.textRole) missing.push("textRole");
    if (!shot.sceneCheck) missing.push("scene");
    if (missing.length === 0) continue;
    findings.push({
      rule: "still-gate",
      severity: "warn",
      chapterId: shot.chapterId,
      shotId: shot.shotId,
      detail: `${shot.shotId} 缺少元数据：${missing.join(" / ")}（已降级为 warn）`,
      suggestion: "从 shotPlan/scenePlan 补 block / visualClaim / textRole，并重跑 storyboard。",
      confidence: 0.55,
    });
  }
  return findings;
}

/* ------------------------------------------------------------------ *
 * 主入口
 * ------------------------------------------------------------------ */

/** 同步静帧门；Runtime 的 async 工具可以直接包一层。 */
export function verifyStills(input: VerifyStillsInput): StillGateResult {
  const { spec, manifest, expectedPropsHash, shots: meta, dataClaims } = input;
  const { fileExists, expectedStills, rules } = resolveOptions(input.options);
  const contexts = buildContexts(spec, manifest, meta);
  const chapterId = contexts.chapterId ?? manifest?.chapterId ?? "ch01";

  const precondition = preconditionFindings(
    spec,
    manifest,
    expectedPropsHash,
    expectedStills,
    fileExists,
    chapterId,
  );
  const counters = new Map<StillRuleId, number>();

  let findings: StillFinding[];
  if (precondition.some((finding) => finding.severity === "error")) {
    // 直接拒绝：不再跑规则，避免把 manifest 问题淹没在几十条派生 Issue 里。
    findings = [...precondition];
  } else {
    const ruleFindings: StillFinding[] = [
      ...visualAnchorRule(contexts.shots),
      ...captionDuplicationRule(contexts.shots, rules),
      ...archetypeRepeatRule(contexts.shots),
      ...revealLateRule(contexts.shots, rules),
      ...dataIntegrityRule(contexts.shots, dataClaims),
      ...overflowRule(contexts.shots),
    ];

    // validateScene 的软警告（例如锚点面积接近 6%）也记录为 warn。
    for (const shot of contexts.shots) {
      for (const warning of shot.sceneCheck?.warnings ?? []) {
        ruleFindings.push({
          rule: "visual-anchor",
          severity: "warn",
          chapterId: shot.chapterId,
          shotId: shot.shotId,
          detail: `${shot.shotId} ${warning}`,
          suggestion: "M1 实测后校准；结构不变，只调数值。",
          confidence: 0.5,
        });
      }
    }

    findings = [
      ...precondition,
      ...contexts.warnings,
      ...metadataWarnings(contexts.shots),
      ...ruleFindings,
    ];
  }

  const issues = sortIssues(
    findings.map((finding) => toIssue(spec, manifest, finding, contexts.startMs, counters)),
  );
  const errors = issues.filter((issue) => issue.severity === "error");
  const warns = issues.filter((issue) => issue.severity === "warn");
  const metrics = buildMetrics(contexts.shots, issues);
  const pass = errors.length === 0;

  return {
    gateId: "verify.stills",
    stage: "still",
    pass,
    issues,
    errors,
    warns,
    acceptedWithWarnings: pass && warns.length > 0,
    metrics,
    evidence: {
      specId: spec.id,
      specRevision: spec.revision,
      chapterId: contexts.chapterId,
      manifestPropsHash: manifest?.propsHash ?? null,
      expectedPropsHash: expectedPropsHash ?? null,
      blockManifestVersion: manifest?.blockManifestVersion ?? null,
      shots: contexts.shots.length,
      stills: contexts.shots.reduce((sum, shot) => sum + shot.stills.length, 0),
      blockKinds: metrics.blockKinds,
      anchorMinPct: metrics.anchorMinPct,
      maxBlockRun: metrics.maxBlockRun,
    },
    nextActions: pass
      ? [{ tool: "render.video", reason: "静帧门已通过" }]
      : [{ tool: "repair", reason: "按 still Issue 修最小单元后重跑 verify.stills" }],
  };
}

/** 给 async Runtime port 用的薄包装。 */
export async function verifyStillsAsync(input: VerifyStillsInput): Promise<StillGateResult> {
  return verifyStills(input);
}
