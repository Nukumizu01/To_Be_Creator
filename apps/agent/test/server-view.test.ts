import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { toSnapshot } from "../src/server/view.js";
import { ThreadStore, type ThreadRecord } from "../src/server/store.js";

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
    coverUrl: "/threads/th_demo01/cover",
    srtUrl: "/threads/th_demo01/srt",
    publishUrl: "/threads/th_demo01/publish",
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

test("旧会话带 lastError 时，残留 pending 确认卡在加载时标为 expired", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-store-expired-"));
  const file = path.join(dir, "threads.json");
  const thread = baseThread({
    lastError: "SCENE_BUILD_FAILED：纯文字镜头",
    messages: [
      {
        id: "m_old",
        role: "ai",
        text: "这一步没有完成",
        at: 1,
        interrupt: { kind: "confirm_outline", outline: { id: "ol1", title: "t", sections: [] } } as never,
        interruptState: "pending",
      },
    ],
  });
  writeFileSync(file, JSON.stringify({ version: 1, threads: [thread] }), "utf8");

  const store = new ThreadStore(file);
  assert.equal(
    store.get(thread.id)?.messages[0]?.interruptState,
    "expired",
    "带 lastError 的旧会话不能继续显示可点击的确认卡",
  );
});
