import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type VideoSpec } from "@video/spec";
import {
  runStillGateLoop,
  verifyStills,
  type StoryboardManifestRecord,
} from "../../../packages/verify/src/index.ts";
import { fixStillIssues } from "../src/lib/stillFixer.js";

function textFirstShotSpec(): VideoSpec {
  const spec = parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const shot = spec.chapters[0]!.shots[0]!;
  shot.scene = {
    archetype: "freeform",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "free-headline",
        region: [0.1, 0.38, 0.8, 0.2],
        text: "抬头看见的那片蓝",
        size: "hero",
        color: "fg",
        motion: { preset: "fade", atWord: 0 },
      },
    ],
  } as NonNullable<typeof shot.scene>;
  return spec;
}

function manifestFor(spec: VideoSpec): StoryboardManifestRecord {
  const chapter = spec.chapters[0]!;
  return {
    schemaVersion: "storyboard@1",
    blockManifestVersion: "1.0.0",
    chapterId: chapter.id,
    fps: spec.size.fps,
    size: { width: spec.size.width, height: spec.size.height },
    durationInFrames: chapter.shots.reduce((sum, shot) => sum + shot.durationInFrames, 0),
    propsHash: "still-loop-test",
    pass: true,
    acceptedWithWarnings: [],
    shots: chapter.shots.map((shot) => ({
      shotId: shot.id,
      block: shot.block ?? shot.scene?.archetype ?? "missing",
      durationInFrames: shot.durationInFrames,
      stills: [0.1, 0.5, 0.85].map((fraction) => ({
        fraction,
        frame: Math.max(
          0,
          Math.min(shot.durationInFrames - 1, Math.round(shot.durationInFrames * fraction)),
        ),
        file: `out/stills/${shot.id}-f${fraction}.png`,
      })),
      anchorPct: 12,
      errors: [],
      warnings: [],
      pass: true,
    })),
  };
}

test("critic.stills 闭环：纯文字 → 确定性补锚点 → 再验通过", async () => {
  const spec = textFirstShotSpec();
  const result = await runStillGateLoop(spec, {
    evaluate: (current) =>
      verifyStills({
        spec: current,
        manifest: manifestFor(current),
        options: { fileExists: () => true },
      }),
    fix: (current, errors) => fixStillIssues(current, errors),
  });

  assert.equal(result.passed, true);
  assert.equal(result.fixRounds, 1);
  assert.equal(result.evaluations, 2);
  assert.equal(result.spec.revision, spec.revision + 1);
  const scene = result.spec.chapters[0]!.shots[0]!.scene!;
  assert.ok(scene.layers.some((layer) => layer.kind !== "text"));
  assert.equal(result.gate.metrics.textOnlyShots, 0);
});
