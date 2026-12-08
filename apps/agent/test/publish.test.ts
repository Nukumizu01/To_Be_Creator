import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { openJobStore } from "@video/worker/jobs";
import { MockLedger } from "../src/ledger/ledger.js";
import { buildPublishManifest } from "../src/publish.js";
import { createAgentHttpServer } from "../src/server.js";
import { ThreadStore, newThread } from "../src/server/store.js";

function fixtureSpec() {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

test("publish：标题/简介/标签/文件名/导出清单", () => {
  const spec = fixtureSpec();
  const manifest = buildPublishManifest({
    threadId: "th_pub",
    title: "为什么天空是蓝色",
    brief: { topic: "为什么天空是蓝色", tone: "清晰", audience: "大众" },
    spec,
    render: { width: 1080, height: 1920, fps: 30 },
    files: {
      video: "/threads/th_pub/download",
      cover: "/threads/th_pub/cover",
      srt: "/threads/th_pub/srt",
    },
    now: () => 1_700_000_000_000,
  });
  assert.equal(manifest.version, 1);
  assert.equal(manifest.title, "为什么天空是蓝色");
  assert.match(manifest.description, /主题：为什么天空是蓝色/u);
  assert.match(manifest.description, /镜头：\d+ 个/u);
  assert.match(manifest.description, /时长：60 秒/u);
  assert.ok(manifest.hashtags.includes("#知识科普"));
  assert.ok(manifest.hashtags.includes("#AI视频"));
  assert.ok(manifest.hashtags.includes("#VibeVideo"));
  assert.equal(manifest.fileName, "为什么天空是蓝色.mp4");
  assert.deepEqual(manifest.files, {
    video: "/threads/th_pub/download",
    cover: "/threads/th_pub/cover",
    srt: "/threads/th_pub/srt",
  });
  assert.equal(manifest.createdAt, "2023-11-14T22:13:20.000Z");
});

test("publish：长标题截断，标签去重限量，无 Spec 不标 AI 视频", () => {
  const manifest = buildPublishManifest({
    threadId: "th_pub_long",
    title: "这是一个非常非常长的标题".repeat(8),
    brief: { topic: "VibeVideo" },
    files: { video: "/v" },
    now: () => 0,
  });
  assert.ok(manifest.title.length <= 60);
  assert.ok(manifest.title.endsWith("…"));
  assert.equal(new Set(manifest.hashtags).size, manifest.hashtags.length);
  assert.ok(manifest.hashtags.length <= 8);
  assert.equal(manifest.hashtags.includes("#AI视频"), false);
  assert.equal(manifest.video.durationSec, 0);
  assert.match(manifest.fileName, /\.mp4$/u);
});

test("publish API：GET manifest 与 publish.json 附件", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-publish-api-"));
  const ledger = new MockLedger({ initialBalance: 1_000 });
  const store = new ThreadStore(path.join(dir, "threads.json"));
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const spec = fixtureSpec();
  const thread = newThread("th_pub_api", "为什么天空是蓝色");
  thread.spec = spec;
  thread.render = {
    threadId: "th_pub_api",
    jobId: "job_1",
    mp4: path.join(dir, "final.mp4"),
    manifest: path.join(dir, "manifest.json"),
    timeline: [],
    width: 1080,
    height: 1920,
    fps: 30,
  };
  store.put(thread);
  const { server } = createAgentHttpServer({ runtime: {} as never, ledger, store, jobs });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const response = await fetch(`${base}/threads/th_pub_api/publish`);
    assert.equal(response.status, 200);
    const manifest = (await response.json()) as {
      title: string;
      fileName: string;
      files: { video: string; cover: string; srt: string };
    };
    assert.equal(manifest.title, "为什么天空是蓝色");
    assert.equal(manifest.fileName, "为什么天空是蓝色.mp4");
    assert.equal(manifest.files.video, "/threads/th_pub_api/download");

    const json = await fetch(`${base}/threads/th_pub_api/publish.json`);
    assert.equal(json.status, 200);
    assert.match(json.headers.get("content-disposition") ?? "", /attachment/u);
    const attachment = (await json.json()) as { version: number; hashtags: string[] };
    assert.equal(attachment.version, 1);
    assert.ok(attachment.hashtags.length > 0);

    const missing = newThread("th_no_render", "未渲染");
    store.put(missing);
    const notReady = await fetch(`${base}/threads/th_no_render/publish`);
    assert.equal(notReady.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
