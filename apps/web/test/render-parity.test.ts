/**
 * 预览 / 出片同引擎的契约测试。
 *
 * 前端不能直接 import render 的 `specToProps`（会通过 @video/spec 包入口带出
 * node:crypto），所以 `lib/render-adapter.ts` 自己实现了唯一换算点。本测试用
 * **同一份 Spec** 调用 render 的官方适配器，对预览 props 做深度相等断言：
 * 任何一处漂移（words 的 f/n、atWord → atFrame、recipe、时长）都会直接红。
 *
 * 同时：
 * - 用 render 的 `buildStoryboardManifest` 重新生成 storyboard，和 mock 的
 *   storyboard-916.json 逐字段比对，防止 fixture 过期；
 * - 每个 scene 都过 render 的 `validateScene`（锚点 / 槽位 / 溢出）。
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { VideoSpec } from "@video/spec";
import { SAMPLE_RATE, VOICES, buildSpec } from "../src/lib/api/fixtures.ts";
import storyboard916 from "../src/lib/api/storyboard-916.json";
import type { StoryboardManifestView } from "../src/lib/contracts.ts";
import { buildChapterPreview } from "../src/lib/render-adapter.ts";
import { specToProps } from "../../../packages/render/src/adapters/fromSpec.ts";
import { applyM1DemoSubstitution } from "../../../packages/render/src/m1-demo.ts";
import { validateScene } from "../../../packages/render/src/kit/registry.ts";
import {
  STORYBOARD_FRACTIONS,
  buildStoryboardManifest,
  stillFrame,
} from "../../../packages/render/src/pipeline/storyboard.ts";

const SIZE = { width: 1080, height: 1920, fps: 30 as const };

function buildView(ratio: "9:16" | "16:9" = "9:16") {
  return buildSpec({
    id: "sp_parity01",
    title: "同引擎",
    ratio,
    voice: VOICES[0]!,
  });
}

/** Web 的只读投影 → 官方 VideoSpec（测试专用；正式链路直接吃 specToProps 的输入）。 */
function toVideoSpec(view: ReturnType<typeof buildView>): VideoSpec {
  const chapter = view.chapters[0];
  if (!chapter) throw new Error("缺少章节");
  const durationSamples = chapter.words.at(-1)?.endSample ?? 0;
  return {
    schemaVersion: "0.4.0",
    id: "sp_parity01",
    revision: 1,
    status: "timed",
    size: { width: view.size.width, height: view.size.height, fps: SIZE.fps },
    theme: {
      palette: [...view.theme.palette],
      font: view.theme.font,
      caption: { ...view.theme.caption },
    },
    audio: { bgm: null, targetLufs: -14 },
    chapters: [
      {
        id: chapter.id,
        title: chapter.title,
        script: {
          text: chapter.narration,
          segments: chapter.segments.map((segment) => ({
            id: segment.id,
            text: segment.text,
            pauseAfterMs: 0,
            pauseKind: "none" as const,
            startSample: segment.startSample,
            endSample: segment.endSample,
            pauseSamples: 0,
          })),
        },
        voice: { profileId: "vp_parity", version: "test-1", seed: 1 },
        measurement: {
          asset: {
            id: `sha256:${"0".repeat(64)}`,
            sampleRate: SAMPLE_RATE,
            durationSamples,
          },
          words: chapter.words,
        },
        shots: chapter.shots.map((shot) => ({ ...shot })),
      },
    ],
  };
}

test("预览 props 与 render 的 specToProps 深度一致（含 atWord → atFrame）", () => {
  const view = buildView("9:16");
  const chapter = view.chapters[0]!;
  const preview = buildChapterPreview(view, chapter);

  const full = toVideoSpec(view);
  const canonical = specToProps(full, full.chapters[0]!, {
    assets: () => ({ src: "preview://asset" }),
  });

  assert.deepEqual(preview.props.shots, canonical.shots);
  assert.deepEqual(preview.props.size, canonical.size);
  assert.deepEqual(preview.props.theme, canonical.theme);
  assert.equal(preview.props.fps, canonical.fps);
  assert.equal(preview.props.durationInFrames, canonical.durationInFrames);

  // scene 用的是物理 atFrame，不是 Spec 的 atWord；且都落在镜内。
  for (const shot of preview.props.shots) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    for (const layer of shot.scene.layers) {
      const atFrame = layer.motion.atFrame;
      if (atFrame === undefined) continue;
      assert.ok(atFrame >= 0 && atFrame < shot.durationInFrames, `${shot.id}/${layer.id} atFrame 越界`);
    }
  }
});

test("旧 Spec 无 scene：预览与出片都走 legacy recipe，不猜新场景", () => {
  const view = buildView("16:9");
  const chapter = view.chapters[0]!;
  assert.ok(chapter.shots.every((shot) => shot.scene === undefined));
  const preview = buildChapterPreview(view, chapter);
  assert.ok(preview.props.shots.every((shot) => shot.scene === undefined));

  const full = toVideoSpec(view);
  // 出片侧 legacy 会先跑 M1 显式降级，再进 specToProps；预览调用同一个映射。
  const substituted = applyM1DemoSubstitution(full);
  const canonical = specToProps(substituted.spec, substituted.spec.chapters[0]!, {
    assets: () => ({ src: "preview://asset" }),
  });
  assert.deepEqual(preview.props.shots, canonical.shots);
  for (const shot of preview.props.shots) {
    assert.ok(["talking-card", "keyword"].includes(shot.recipe));
  }
});

test("每个 scene 都通过 render 的 validateScene（锚点 / 槽位 / 溢出）", () => {
  const view = buildView("9:16");
  const preview = buildChapterPreview(view, view.chapters[0]!);
  for (const shot of preview.props.shots) {
    assert.ok(shot.scene, `${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, {
      durationInFrames: shot.durationInFrames,
      words: shot.words,
      size: SIZE,
    });
    assert.equal(result.errors.length, 0, `${shot.id}: ${JSON.stringify(result.errors)}`);
    assert.ok(result.anchor?.ok, `${shot.id} 没有合格锚点`);
  }
});

test("mock storyboard 与 render 的 storyboard@1 逐字段一致（fixture 不过期）", () => {
  const view = buildView("9:16");
  const preview = buildChapterPreview(view, view.chapters[0]!);
  const manifest = buildStoryboardManifest(preview.props, { chapterId: "ch01" });
  const fixture = storyboard916 as unknown as StoryboardManifestView;
  assert.deepEqual(fixture.shots, manifest.shots);
  assert.equal(fixture.pass, manifest.pass);
  assert.equal(fixture.propsHash, manifest.propsHash);
  assert.equal(fixture.schemaVersion, manifest.schemaVersion);

  for (const record of fixture.shots) {
    assert.equal(record.stills.length, 3, `${record.shotId} still 数不是 3`);
    record.stills.forEach((still, index) => {
      assert.equal(still.fraction, STORYBOARD_FRACTIONS[index]);
      assert.equal(still.frame, stillFrame(record.durationInFrames, STORYBOARD_FRACTIONS[index]!));
    });
  }
});

test("M1 画面版式有变化：12 镜至少 4 种 block，且没有连续 3 镜同 block", () => {
  const view = buildView("9:16");
  const shots = view.chapters[0]!.shots;
  const blocks = shots.map((shot) => shot.scene?.archetype ?? "missing");
  assert.ok(new Set(blocks).size >= 4);
  for (let index = 2; index < blocks.length; index += 1) {
    const same = blocks[index] === blocks[index - 1] && blocks[index] === blocks[index - 2];
    assert.equal(same, false, `${shots[index]!.id} 连续 3 镜同 block`);
  }
});

test("静帧 Issue 带 stage=still，成片 Issue 保持 stage=video", async () => {
  const { ISSUES } = await import("../src/lib/api/fixtures.ts");
  const still = ISSUES.filter((issue) => issue.stage === "still");
  assert.ok(still.length >= 1);
  assert.ok(still.every((issue) => issue.shotId && issue.evidenceFrame !== undefined));
  assert.ok(ISSUES.some((issue) => issue.stage === "video"));
});

test("freeform scene：预览保留 Agent 的 region 图层，不再回退 recipe", () => {
  const spec = buildSpec({ id: "sp_freeform", title: "自由画面", ratio: "9:16", voice: VOICES[0]! });
  const chapter = spec.chapters[0]!;
  const shot = chapter.shots[0]!;
  shot.scene = {
    archetype: "freeform",
    layers: [
      {
        id: "l01",
        slot: "free-l01",
        kind: "text",
        text: "自由标题",
        size: "title",
        region: [0.08, 0.16, 0.84, 0.2],
        motion: { preset: "fade", atWord: shot.fromWord },
      },
      {
        id: "l02",
        slot: "free-l02",
        kind: "shape",
        shape: "rect",
        fill: "accent",
        region: [0.58, 0.42, 0.3, 0.28],
        motion: { preset: "fade", atWord: shot.fromWord },
      },
    ],
  };

  const preview = buildChapterPreview(spec, chapter);
  const previewShot = preview.chapter.shots[0]!;
  assert.equal(previewShot.scene?.archetype, "freeform");
  assert.deepEqual(previewShot.scene?.layers[1]?.region, [0.58, 0.42, 0.3, 0.28]);
});
