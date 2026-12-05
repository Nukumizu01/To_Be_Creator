import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildM1Props } from "../src/kit/examples";
import {
  RenderAbortError,
  classifyAbortReason,
  throwIfAborted,
} from "../src/pipeline/abort";
import { renderChapter, renderShotFile, renderShotStill } from "../src/pipeline/render";
import { runProject } from "../src/pipeline/run";
import { renderStoryboard } from "../src/pipeline/storyboard";
import { buildStoryboardManifest } from "../src/pipeline/storyboard";

function makeTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "video-render-abort-"));
}

function timeoutSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort(new DOMException("timed out", "TimeoutError"));
  return controller.signal;
}

test("abort：reason 归类 ABORTED / TIMEOUT，错误可结构化", () => {
  assert.equal(classifyAbortReason(new DOMException("stop", "AbortError")), "ABORTED");
  assert.equal(classifyAbortReason(new DOMException("timeout", "TimeoutError")), "TIMEOUT");
  assert.equal(classifyAbortReason(new Error("render timeout")), "TIMEOUT");
  assert.equal(classifyAbortReason(undefined), "ABORTED");

  assert.throws(
    () => throwIfAborted(timeoutSignal(), { stage: "unit", shotId: "sh01", output: "a.png" }),
    (error: unknown) => {
      assert.ok(error instanceof RenderAbortError);
      assert.equal(error.code, "TIMEOUT");
      assert.deepEqual(error.toJSON(), {
        ok: false,
        code: "TIMEOUT",
        stage: "unit",
        message: "TIMEOUT: 渲染超时（sh01） @ unit",
        shotId: "sh01",
        output: "a.png",
        reason: { name: "TimeoutError", message: "timed out" },
      });
      return true;
    },
  );

  assert.doesNotThrow(() => throwIfAborted(new AbortController().signal, { stage: "unit" }));
});

test("render.still / render.shot / render.video 入口：已中止时在触达 Remotion 前失败", async () => {
  const props = buildM1Props();
  const shot = props.shots[0]!;
  const dir = makeTempDir();
  try {
    await assert.rejects(
      renderShotStill({
        serveUrl: "not-a-bundle",
        props,
        shot,
        frame: 10,
        output: path.join(dir, "still.png"),
        signal: timeoutSignal(),
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "TIMEOUT",
    );
    await assert.rejects(
      renderShotFile({
        serveUrl: "not-a-bundle",
        props,
        shot,
        output: path.join(dir, "shot.mp4"),
        signal: timeoutSignal(),
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "TIMEOUT",
    );
    await assert.rejects(
      renderChapter({
        serveUrl: "not-a-bundle",
        props,
        outDir: dir,
        label: "ch01",
        publicDir: dir,
        signal: timeoutSignal(),
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "TIMEOUT",
    );
    await assert.rejects(
      runProject({
        name: "abort",
        chapters: [props],
        outDir: dir,
        publicDir: dir,
        log: () => undefined,
        signal: timeoutSignal(),
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "TIMEOUT",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("storyboard：中止后不再调用后续 renderStill，删除本轮 still 与旧 manifest", async () => {
  const dir = makeTempDir();
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props, {
    stillPath: (shot, still) =>
      path.join(dir, "stills", `${shot.id}-f${String(still.frame).padStart(4, "0")}.png`),
  });
  const manifestPath = path.join(dir, "storyboard.json");
  writeFileSync(manifestPath, JSON.stringify({ old: true }), "utf8");

  const controller = new AbortController();
  let calls = 0;
  try {
    await assert.rejects(
      renderStoryboard(manifest, props, {
        signal: controller.signal,
        renderStill: async (_shot, still) => {
          calls += 1;
          mkdirSync(path.dirname(still.file), { recursive: true });
          writeFileSync(still.file, "partial", "utf8");
          // 第一张 still 渲染期间收到取消。
          controller.abort(new DOMException("user aborted", "AbortError"));
        },
        writeManifest: (value) => writeFileSync(manifestPath, JSON.stringify(value), "utf8"),
        removeManifest: () => rmSync(manifestPath, { force: true }),
        removeFile: (file) => rmSync(file, { force: true }),
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "ABORTED",
    );

    assert.equal(calls, 1, "中止后不应再调用后续 renderStill");
    assert.equal(existsSync(manifestPath), false, "不能留下 pass=true 半成品 manifest");
    assert.equal(
      existsSync(manifest.shots[0]!.stills[0]!.file),
      false,
      "本轮未完成 still 应被清理",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("storyboard：超时在中止点前不调用任何 renderStill", async () => {
  const dir = makeTempDir();
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props, {
    stillPath: (shot, still) =>
      path.join(dir, "stills", `${shot.id}-f${String(still.frame).padStart(4, "0")}.png`),
  });
  let calls = 0;
  try {
    await assert.rejects(
      renderStoryboard(manifest, props, {
        signal: timeoutSignal(),
        renderStill: async () => {
          calls += 1;
        },
        writeManifest: () => undefined,
      }),
      (error: unknown) => error instanceof RenderAbortError && error.code === "TIMEOUT",
    );
    assert.equal(calls, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("storyboard：正常路径仍渲染 18 张 still 并只写一次 manifest", async () => {
  const dir = makeTempDir();
  const props = buildM1Props();
  const manifest = buildStoryboardManifest(props, {
    stillPath: (shot, still) =>
      path.join(dir, "stills", `${shot.id}-f${String(still.frame).padStart(4, "0")}.png`),
  });
  const manifestPath = path.join(dir, "storyboard.json");
  let calls = 0;
  let writes = 0;
  try {
    const result = await renderStoryboard(manifest, props, {
      renderStill: async (_shot, still) => {
        calls += 1;
        mkdirSync(path.dirname(still.file), { recursive: true });
        writeFileSync(still.file, "ok", "utf8");
      },
      writeManifest: (value) => {
        writes += 1;
        writeFileSync(manifestPath, JSON.stringify(value), "utf8");
      },
      removeManifest: () => rmSync(manifestPath, { force: true }),
      removeFile: (file) => rmSync(file, { force: true }),
    });

    assert.equal(calls, 18);
    assert.equal(writes, 1);
    assert.equal(result.rendered, 18);
    assert.equal(existsSync(manifestPath), true);
    const saved = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      pass: boolean;
      shots: unknown[];
    };
    assert.equal(saved.pass, true);
    assert.equal(saved.shots.length, 6);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
