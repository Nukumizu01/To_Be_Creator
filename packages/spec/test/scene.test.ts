import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ISSUE_CODES,
  M1_SCENE_ARCHETYPES,
  M2_SCENE_ARCHETYPES,
  SCENE_ARCHETYPES,
  SCHEMA_VERSION,
  parseSpec,
  resolveChapterShots,
  safeParseSpec,
  summarizeSpec,
  type VideoSpec,
} from "../src/index.js";
import { loadValid } from "./helpers.js";

function sceneSpec(): VideoSpec {
  return parseSpec(loadValid("spec-scene-60s.json"));
}

function cloneRawSceneSpec(): Record<string, unknown> {
  return structuredClone(loadValid("spec-scene-60s.json")) as Record<string, unknown>;
}

type RawShot = {
  fromWord: number;
  toWord: number;
  startFrame: number;
  durationInFrames: number;
  scene?: Record<string, unknown> & {
    archetype: string;
    layers: Array<Record<string, unknown> & { kind: string; id: string; motion: Record<string, unknown> }>;
  };
  intent?: string;
  beatType?: string;
  visualClaim?: string;
  textRole?: string;
};

function shotsOf(raw: Record<string, unknown>): RawShot[] {
  const chapters = raw["chapters"] as Array<{ shots: RawShot[] }>;
  return chapters[0]!.shots;
}

function expectRejected(input: unknown): string[] {
  const result = safeParseSpec(input);
  assert.equal(result.success, false);
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.code);
}

test("scene：10 个 block + freeform 都在 schema 枚举里，M1 6 个 + M2 4 个不重不漏", () => {
  assert.equal(SCENE_ARCHETYPES.length, 11);
  assert.deepEqual(
    [...M1_SCENE_ARCHETYPES, ...M2_SCENE_ARCHETYPES, "freeform"].sort(),
    [...SCENE_ARCHETYPES].sort(),
  );
  assert.equal(new Set([...M1_SCENE_ARCHETYPES, ...M2_SCENE_ARCHETYPES, "freeform"]).size, 11);
});

test("scene：所有 archetype 都能通过结构校验（freeform 使用 region 图层）", () => {
  for (const archetype of SCENE_ARCHETYPES) {
    const raw = cloneRawSceneSpec();
    const scene = shotsOf(raw)[0]!.scene!;
    scene.archetype = archetype;
    if (archetype === "freeform") {
      scene.layers = scene.layers.map((layer, index) => ({
        ...layer,
        slot: `free-l${String(index + 1).padStart(2, "0")}`,
        region: [0.08, 0.16, 0.84, 0.2],
      }));
    }
    assert.equal(safeParseSpec(raw).success, true, `${archetype} 应通过结构校验`);
  }
});

test("scene：未知 archetype 直接失败，不静默降级", () => {
  const raw = cloneRawSceneSpec();
  shotsOf(raw)[0]!.scene!.archetype = "timeline";
  const result = safeParseSpec(raw);
  assert.equal(result.success, false);
  if (result.success) return;
  assert.ok(
    result.error.issues.some(
      (issue) => issue.code.startsWith("SCHEMA_") && issue.jsonPath.endsWith("scene.archetype"),
    ),
    result.error.message,
  );
});

test("scene：禁止 atFrame / startFrame / 毫秒 / 采样点字段（strictObject）", () => {
  const forbidden: Array<{ field: string; place: (scene: NonNullable<RawShot["scene"]>) => void }> = [
    { field: "atFrame", place: (scene) => (scene.layers[0]!.motion["atFrame"] = 0) },
    { field: "startFrame", place: (scene) => (scene["startFrame"] = 0) },
    { field: "durationInFrames", place: (scene) => (scene["durationInFrames"] = 30) },
    { field: "startMs", place: (scene) => (scene["startMs"] = 0) },
    { field: "endMs", place: (scene) => (scene["endMs"] = 1000) },
    { field: "startSample", place: (scene) => (scene["startSample"] = 0) },
    { field: "endSample", place: (scene) => (scene["endSample"] = 32000) },
  ];

  for (const { field, place } of forbidden) {
    const raw = cloneRawSceneSpec();
    place(shotsOf(raw)[0]!.scene!);
    const codes = expectRejected(raw);
    assert.ok(
      codes.includes("SCHEMA_UNRECOGNIZED_KEYS"),
      `${field} 必须被 strictObject 拒绝，实际 ${codes.join(", ")}`,
    );
  }
});

test("scene：text-only 直接失败（SCENE_TEXT_ONLY）", () => {
  const raw = cloneRawSceneSpec();
  const shot = shotsOf(raw)[0]!;
  shot.scene = {
    archetype: "hero-statement",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "headline",
        text: "只有文字",
        size: "hero",
        motion: { preset: "fade", atWord: shot.fromWord },
      },
    ],
  };
  const codes = expectRejected(raw);
  assert.ok(codes.includes(ISSUE_CODES.SCENE_TEXT_ONLY), codes.join(", "));
});

test("scene：atWord 必须落在本镜词区间内（SCENE_ATWORD_OUT_OF_RANGE）", () => {
  for (const bad of ["before", "after"] as const) {
    const raw = cloneRawSceneSpec();
    const shot = shotsOf(raw)[0]!;
    shot.scene!.layers[0]!.motion["atWord"] = bad === "before" ? Math.max(0, shot.fromWord - 1) : shot.toWord + 1;
    /* fromWord=0 时 before 无法越界，跳过；用 after 覆盖 */
    if (bad === "before" && shot.fromWord === 0) continue;
    const codes = expectRejected(raw);
    assert.ok(codes.includes(ISSUE_CODES.SCENE_ATWORD_OUT_OF_RANGE), `${bad}: ${codes.join(", ")}`);
  }
});

test("scene：emphasis.atWord 也受本镜词区间约束", () => {
  const raw = cloneRawSceneSpec();
  const shot = shotsOf(raw)[0]!;
  const emphasis = { preset: "pop", atWord: shot.toWord + 2 };
  shot.scene!.layers[0]!.motion["emphasis"] = emphasis;
  const codes = expectRejected(raw);
  assert.ok(codes.includes(ISSUE_CODES.SCENE_ATWORD_OUT_OF_RANGE), codes.join(", "));
});

test("scene：图层 1–12；超过 12 层被拒", () => {
  const raw = cloneRawSceneSpec();
  const scene = shotsOf(raw)[0]!.scene!;
  const template = scene.layers[0]!;
  scene.layers = Array.from({ length: 13 }, (_, index) => ({
    ...structuredClone(template),
    id: `l${String(index + 1).padStart(2, "0")}`,
  }));
  const result = safeParseSpec(raw);
  assert.equal(result.success, false);
  if (result.success) return;
  assert.ok(
    result.error.issues.some((issue) => issue.jsonPath.includes("scene.layers")),
    result.error.message,
  );
});

test("scene：生成元数据可选，旧 Spec 没有元数据也合法", () => {
  const raw = cloneRawSceneSpec();
  for (const shot of shotsOf(raw)) {
    delete shot.intent;
    delete shot.beatType;
    delete shot.visualClaim;
    delete shot.textRole;
  }
  const spec = parseSpec(raw);
  assert.equal(spec.chapters[0]!.shots[0]!.intent, undefined);
});

test("scene：未知 beatType 被拒（8 类 beat 之外不猜）", () => {
  const raw = cloneRawSceneSpec();
  shotsOf(raw)[0]!.beatType = "transition";
  const codes = expectRejected(raw);
  assert.ok(codes.some((code) => code.startsWith("SCHEMA_")), codes.join(", "));
});

test("scene：不参与时间计算 —— 删除 scene 后帧号与摘要完全不变", () => {
  const withScene = sceneSpec();

  const raw = structuredClone(loadValid("spec-scene-60s.json")) as Record<string, unknown>;
  for (const shot of shotsOf(raw)) delete shot.scene;
  const withoutScene = parseSpec(raw);

  assert.equal(summarizeSpec(withoutScene).totalFrames, summarizeSpec(withScene).totalFrames);
  assert.equal(
    summarizeSpec(withoutScene).durationSamples,
    summarizeSpec(withScene).durationSamples,
  );

  for (let ci = 0; ci < withScene.chapters.length; ci += 1) {
    const a = withScene.chapters[ci]!;
    const b = withoutScene.chapters[ci]!;
    assert.deepEqual(
      a.shots.map((shot) => [shot.startFrame, shot.durationInFrames]),
      b.shots.map((shot) => [shot.startFrame, shot.durationInFrames]),
    );
    const resolved = resolveChapterShots(a, withScene.size.fps);
    assert.equal(resolved.ok, true);
    if (resolved.ok) assert.deepEqual(resolved.shots, a.shots);
  }
});

test("scene：schemaVersion 已升到 0.4.0", () => {
  assert.equal(SCHEMA_VERSION, "0.4.0");
  assert.equal(sceneSpec().schemaVersion, "0.4.0");
});
