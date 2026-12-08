import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type Scene, type VideoSpec } from "@video/spec";
import type { Issue } from "@video/verify";
import { fixStillIssues } from "../src/lib/stillFixer.js";

function fixtureSpec(): VideoSpec {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

function issue(spec: VideoSpec, rule: Issue["rule"], shotId = "sh01"): Issue {
  return {
    id: `${spec.id}/${rule}/01`,
    videoId: spec.id,
    chapterId: "ch01",
    shotId,
    stage: "still",
    timeMs: 0,
    severity: "error",
    rule,
    detail: "test",
    suggestion: "test",
    confidence: 1,
    evidenceFrame: null,
    evidencePath: null,
  };
}

function freeformTextOnly(spec: VideoSpec, text: string): VideoSpec {
  const next = structuredClone(spec);
  const shot = next.chapters[0]!.shots[0]!;
  shot.scene = {
    archetype: "freeform",
    layers: [
      {
        id: "l01",
        kind: "text",
        slot: "free-headline",
        region: [0.1, 0.38, 0.8, 0.2],
        text,
        size: "hero",
        color: "fg",
        motion: { preset: "fade", atWord: 0 },
      },
    ],
  } as Scene;
  return next;
}

test("still fixer：freeform 纯文字镜补一个非文字锚点", () => {
  const spec = freeformTextOnly(fixtureSpec(), "抬头看见的那片蓝");
  const fixed = fixStillIssues(spec, [issue(spec, "visual-anchor")]);
  assert.ok(fixed);
  assert.equal(fixed.revision, spec.revision + 1);
  const scene = fixed.chapters[0]!.shots[0]!.scene!;
  assert.ok(scene.layers.some((layer) => layer.kind !== "text"));
  assert.doesNotThrow(() => parseSpec(fixed));
});

test("still fixer：删掉与口播整句复读的文本层", () => {
  const spec = fixtureSpec();
  const chapter = spec.chapters[0]!;
  const shot = chapter.shots[0]!;
  const transcript = chapter.measurement.words
    .slice(shot.fromWord, shot.toWord + 1)
    .map((word) => word.t)
    .join("");
  const withDuplicate = freeformTextOnly(spec, transcript);
  withDuplicate.chapters[0]!.shots[0]!.scene!.layers.push({
    id: "l02",
    kind: "shape",
    slot: "free-anchor",
    region: [0.66, 0.1, 0.26, 0.26],
    shape: "ring",
    fill: "accent",
    alpha: 0.35,
    motion: { preset: "scale-in" },
  } as Scene["layers"][number]);
  const fixed = fixStillIssues(withDuplicate, [issue(withDuplicate, "caption-duplication")]);
  assert.ok(fixed);
  const scene = fixed.chapters[0]!.shots[0]!.scene!;
  assert.equal(scene.layers.filter((layer) => layer.kind === "text").length, 0);
});

test("still fixer：无法确定性修复时返回 null", () => {
  const spec = fixtureSpec();
  assert.equal(fixStillIssues(spec, [issue(spec, "data-integrity")]), null);
  assert.equal(fixStillIssues(spec, []), null);
});
