import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ISSUE_CODES,
  parseSpec,
  resolveChapterShots,
  validateSpec,
  type VideoSpec,
} from "../src/index.js";
import { listValid, loadValid } from "./helpers.js";

function baseSpec(): VideoSpec {
  return parseSpec(loadValid("spec-3ch-3min.json"));
}

function codesOf(mutate: (spec: VideoSpec) => void): string[] {
  const spec = baseSpec();
  mutate(spec);
  return validateSpec(spec).map((issue) => issue.code);
}

const EXPECTED_CODES = ISSUE_CODES;

test("额外校验：镜头 <800ms 被拒", () => {
  const codes = codesOf((spec) => {
    spec.chapters[0]!.shots[0]!.durationInFrames = 10;
  });
  assert.ok(codes.includes(EXPECTED_CODES.SHOT_TOO_SHORT), codes.join(", "));
});

test("额外校验：镜头 >8s 被拒", () => {
  const codes = codesOf((spec) => {
    spec.chapters[0]!.shots[0]!.durationInFrames = 400;
  });
  assert.ok(codes.includes(EXPECTED_CODES.SHOT_TOO_LONG), codes.join(", "));
});

test("额外校验：口播卡点 10s 允许（上限 12s）", () => {
  const spec = baseSpec();
  const shots = spec.chapters[0]!.shots;
  assert.equal(shots[0]!.recipe, "talking-card", "前提：第 1 镜是口播卡点");
  const oldEnd = shots[1]!.startFrame + shots[1]!.durationInFrames;
  shots[0]!.durationInFrames = 300; // 10s @30fps
  shots[1]!.startFrame = 300;
  shots[1]!.durationInFrames = oldEnd - 300;

  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(!codes.includes(EXPECTED_CODES.SHOT_TOO_LONG), codes.join(", "));
});

test("额外校验：cue 越界被拒", () => {
  const spec = baseSpec();
  const shot = spec.chapters[0]!.shots[0]!;
  shot.cues = [{ atWord: shot.toWord + 5, action: "highlight" }];
  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(codes.includes(EXPECTED_CODES.CUE_OUT_OF_RANGE), codes.join(", "));
});

test("额外校验：cue 顺序被拒", () => {
  const spec = baseSpec();
  const shot = spec.chapters[0]!.shots[0]!;
  shot.cues = [
    { atWord: shot.fromWord + 2, action: "highlight" },
    { atWord: shot.fromWord + 1, action: "reveal" },
  ];
  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(codes.includes(EXPECTED_CODES.CUE_ORDER), codes.join(", "));
});

test("额外校验：章节覆盖完整 —— 词流文本与段文本不一致被拒", () => {
  const spec = baseSpec();
  const chapter = spec.chapters[0]!;
  chapter.measurement.words[0]!.segId = chapter.script.segments[1]!.id;
  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(codes.includes(EXPECTED_CODES.SEGMENT_WORD_TEXT), codes.join(", "));
});

test("额外校验：切句无损 —— script.text 与 segments 拼接不一致被拒", () => {
  const codes = codesOf((spec) => {
    spec.chapters[0]!.script.text += "。";
  });
  assert.ok(codes.includes(EXPECTED_CODES.SCRIPT_TEXT_MISMATCH), codes.join(", "));
});

test("额外校验：段超 32 字被拒", () => {
  const spec = baseSpec();
  spec.chapters[0]!.script.segments[0]!.text = `${"测".repeat(40)}。`;
  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(codes.includes(EXPECTED_CODES.SEGMENT_TEXT_TOO_LONG), codes.join(", "));
});

test("额外校验：pauseSamples 与 pauseAfterMs 不一致被拒", () => {
  const codes = codesOf((spec) => {
    spec.chapters[0]!.script.segments[0]!.pauseSamples += 1;
  });
  assert.ok(codes.includes(EXPECTED_CODES.SEGMENT_PAUSE_MISMATCH), codes.join(", "));
});

test("额外校验：镜头词区间越界被拒", () => {
  const spec = baseSpec();
  spec.chapters[0]!.shots[0]!.toWord = spec.chapters[0]!.measurement.words.length + 10;
  const codes = validateSpec(spec).map((issue) => issue.code);
  assert.ok(codes.includes(EXPECTED_CODES.SHOT_WORD_RANGE), codes.join(", "));
});

test("额外校验：chapter.id 重复被拒", () => {
  const codes = codesOf((spec) => {
    spec.chapters[1]!.id = spec.chapters[0]!.id;
  });
  assert.ok(codes.includes(EXPECTED_CODES.CHAPTER_ID_DUPLICATE), codes.join(", "));
});

test("额外校验：画幅不是 9:16 / 16:9 / 1:1 被拒", () => {
  const codes = codesOf((spec) => {
    spec.size = { width: 1080, height: 1000, fps: 30 };
  });
  assert.ok(codes.includes(EXPECTED_CODES.SIZE_ASPECT_UNSUPPORTED), codes.join(", "));
});

test("额外校验：成片时长超出 15–600s 被拒", () => {
  const codes = codesOf((spec) => {
    for (const chapter of spec.chapters) {
      chapter.measurement.asset.durationSamples = 32_000 * 3;
    }
  });
  assert.ok(codes.includes(EXPECTED_CODES.DURATION_OUT_OF_RANGE), codes.join(", "));
});

test("额外校验：镜头总数超过 240 被拒", () => {
  const spec = parseSpec(loadValid("spec-8ch-10min.json"));
  for (const suffix of ["09", "10"]) {
    const clone = structuredClone(spec.chapters[0]!);
    clone.id = `ch${suffix}`;
    clone.title = `克隆章 ${suffix}`;
    spec.chapters.push(clone);
  }
  const issues = validateSpec(spec);
  const limitIssue = issues.find((issue) => issue.code === EXPECTED_CODES.LIMIT_EXCEEDED);
  assert.ok(limitIssue, issues.map((issue) => issue.code).join(", "));
  assert.ok(Number(limitIssue.actual) > 240);
});

test("resolve：合法 fixture 的帧号就是 resolve 的输出（投影层不可手写）", () => {
  for (const file of listValid()) {
    const spec = parseSpec(loadValid(file));
    for (const chapter of spec.chapters) {
      const resolved = resolveChapterShots(chapter, spec.size.fps);
      assert.equal(resolved.ok, true);
      if (!resolved.ok) continue;
      assert.deepStrictEqual(resolved.shots, chapter.shots, `${file}/${chapter.id} 帧号不是派生值`);
    }
  }
});

test("resolve：锚点越界时返回结构化错误而不是抛异常", () => {
  const chapter = structuredClone(baseSpec().chapters[0]!);
  chapter.shots[0]!.fromWord = chapter.measurement.words.length + 1;
  const result = resolveChapterShots(chapter, 30, ["chapters", 0]);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.issues[0]!.code, EXPECTED_CODES.SHOT_WORD_RANGE);
  assert.match(result.issues[0]!.jsonPath, /^\$\.chapters\[0\]\.shots\[0\]/);
});
