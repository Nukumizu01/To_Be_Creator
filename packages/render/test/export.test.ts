import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { extractCoverFrame } from "../src/export/cover";
import { toSrt } from "../src/export/srt";
import { runFfmpeg } from "../src/pipeline/ffmpeg";

function sceneSpec() {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

test("SRT：从 Spec 词流派生单行 cue，时间单调递增", () => {
  const spec = sceneSpec();
  const srt = toSrt(spec);
  assert.match(srt, /^1\n\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}\n/u);
  const blocks = srt.trim().split(/\n\n/u);
  assert.ok(blocks.length > 10);
  let previousEnd = -1;
  for (const block of blocks) {
    const [indexLine, timeLine, text] = block.split("\n");
    assert.match(indexLine!, /^\d+$/u);
    const match = /^(\d{2}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2}):(\d{2}):(\d{2}),(\d{3})$/u.exec(
      timeLine ?? "",
    );
    assert.ok(match, timeLine);
    const start =
      Number(match[1]) * 3_600_000 +
      Number(match[2]) * 60_000 +
      Number(match[3]) * 1_000 +
      Number(match[4]);
    const end =
      Number(match[5]) * 3_600_000 +
      Number(match[6]) * 60_000 +
      Number(match[7]) * 1_000 +
      Number(match[8]);
    assert.ok(start >= previousEnd, `cue 重叠：${timeLine}`);
    assert.ok(end > start, `cue 时长为 0：${timeLine}`);
    assert.ok((text ?? "").length > 0);
    previousEnd = end;
  }
});

test("cover：从成片抽帧输出 PNG", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-cover-"));
  try {
    const video = path.join(dir, "source.mp4");
    const sourcePng = new URL("../../style/references/noir-cinema.png", import.meta.url);
    await runFfmpeg([
      "-y",
      "-loop",
      "1",
      "-i",
      sourcePng.pathname.replace(/^\/([A-Za-z]:)/u, "$1"),
      "-t",
      "1",
      "-r",
      "30",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      video,
    ]);
    const cover = path.join(dir, "cover.png");
    await extractCoverFrame({ video, output: cover, atMs: 500 });
    const bytes = readFileSync(cover);
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(bytes.byteLength > 64);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
