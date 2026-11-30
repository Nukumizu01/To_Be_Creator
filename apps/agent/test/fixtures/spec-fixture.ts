import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { VideoSpec, Word } from "@video/spec";
import { FakeAlignTool } from "../../src/index.js";

/** 读取地基 Agent 的 1ch-60s fixture；fake align 用它做时长/置信度模板。 */
export const fixture60s: VideoSpec = JSON.parse(
  readFileSync(
    new URL("../../../../packages/spec/fixtures/valid/spec-1ch-60s.json", import.meta.url),
    "utf8",
  ),
) as VideoSpec;

export const fixtureWords: Word[] = fixture60s.chapters[0]!.measurement.words;

export function createFixtureAlignTool(): FakeAlignTool {
  return new FakeAlignTool({ templateWords: fixtureWords });
}

export function makeTempAssetDir(prefix = "video-agent-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}
