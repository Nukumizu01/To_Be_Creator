import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpecDraft, sizeForRatio } from "../src/spec/draft.js";

test("sizeForRatio：9:16 / 16:9 / 1:1 都是 1080p 档、30fps", () => {
  assert.deepEqual(sizeForRatio("9:16"), { width: 1080, height: 1920, fps: 30 });
  assert.deepEqual(sizeForRatio("16:9"), { width: 1920, height: 1080, fps: 30 });
  assert.deepEqual(sizeForRatio("1:1"), { width: 1080, height: 1080, fps: 30 });
});

test("createSpecDraft：默认 9:16，可显式传入 16:9", () => {
  const input = {
    id: "sp_size01",
    title: "画幅",
    text: "一句话。",
    splitSegments: [{ id: "s001", text: "一句话。", pauseKind: "none" as const, pauseAfterMs: 0 }],
  };
  assert.deepEqual(createSpecDraft(input).size, { width: 1080, height: 1920, fps: 30 });
  assert.deepEqual(createSpecDraft({ ...input, size: sizeForRatio("16:9") }).size, {
    width: 1920,
    height: 1080,
    fps: 30,
  });
});
