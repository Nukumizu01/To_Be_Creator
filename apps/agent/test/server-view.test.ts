import assert from "node:assert/strict";
import test from "node:test";
import { toSnapshot } from "../src/server/view.js";
import type { ThreadRecord } from "../src/server/store.js";

function baseThread(patch: Partial<ThreadRecord> = {}): ThreadRecord {
  return {
    id: "th_demo01",
    title: "雨夜的车站",
    status: "rendering",
    createdAt: 1,
    updatedAt: 2,
    messages: [],
    brief: null,
    outline: null,
    spec: null,
    issues: [],
    critique: null,
    estimates: { next: 0, nextLabel: "", breakdown: [] },
    renderProgress: 1,
    trace: [],
    resumeCache: {},
    lastStage: "review",
    ...patch,
  };
}

test("成片完成后快照带下载地址，前端不需要知道本地路径", () => {
  const snapshot = toSnapshot(
    baseThread({
      render: {
        threadId: "th_demo01",
        jobId: "job_1",
        mp4: "D:/secret/path/final.mp4",
        manifest: "D:/secret/path/manifest.json",
        timeline: [],
        width: 1080,
        height: 1920,
        fps: 30,
      },
    }),
  );

  assert.deepEqual(snapshot.render, {
    downloadUrl: "/threads/th_demo01/download",
    width: 1080,
    height: 1920,
    fps: 30,
  });
  assert.equal(JSON.stringify(snapshot).includes("secret"), false, "不把本机路径暴露给前端");
});

test("还没成片时快照不带 render 字段", () => {
  const snapshot = toSnapshot(baseThread({ renderProgress: 0.4 }));
  assert.equal(snapshot.render, undefined);
});
