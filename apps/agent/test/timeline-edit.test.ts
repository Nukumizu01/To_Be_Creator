import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseSpec, type VideoSpec } from "@video/spec";
import { applyTimelineCommands, TimelineError } from "../src/lib/timeline.js";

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

test("timeline：shot.update 改单镜，其他镜不动，revision +1", () => {
  const spec = fixtureSpec();
  const result = applyTimelineCommands(
    spec,
    [
      {
        kind: "shot.update",
        shotId: "sh01",
        update: { title: "新标题", kicker: "新眉题", bullets: ["a", "b"] },
      },
    ],
    { expectRevision: spec.revision },
  );
  assert.equal(result.revision, spec.revision + 1);
  assert.deepEqual(result.changedShots, ["sh01"]);
  const shot = result.spec.chapters[0]!.shots[0]!;
  assert.equal(shot.title, "新标题");
  assert.equal(shot.kicker, "新眉题");
  assert.deepEqual(shot.bullets, ["a", "b"]);
  assert.equal(result.spec.chapters[0]!.shots[1]!.title, spec.chapters[0]!.shots[1]!.title);
  assert.equal(spec.chapters[0]!.shots[0]!.title, "短波长的代价", "原 spec 不被修改");
});

test("timeline：revision 冲突返回 409", () => {
  const spec = fixtureSpec();
  assert.throws(
    () =>
      applyTimelineCommands(
        spec,
        [{ kind: "shot.update", shotId: "sh01", update: { title: "x" } }],
        { expectRevision: spec.revision + 1 },
      ),
    (error: unknown) =>
      error instanceof TimelineError &&
      error.code === "TIMELINE_REVISION_CONFLICT" &&
      error.status === 409,
  );
});

test("timeline：split 增加一镜且词流仍连续覆盖", () => {
  const spec = fixtureSpec();
  const before = spec.chapters[0]!.shots[0]!;
  const atWord = before.fromWord + Math.ceil((before.toWord - before.fromWord) / 2);
  const result = applyTimelineCommands(
    spec,
    [{ kind: "shot.split", shotId: before.id, atWord }],
    { expectRevision: spec.revision },
  );
  const shots = result.spec.chapters[0]!.shots;
  assert.equal(shots.length, spec.chapters[0]!.shots.length + 1);
  assert.equal(shots[0]!.toWord, atWord - 1);
  assert.equal(shots[1]!.fromWord, atWord);
  assert.match(shots[1]!.id, /^sh\d{2,3}$/u);
  assert.equal(result.spec.chapters[0]!.shots.at(-1)!.toWord, spec.chapters[0]!.measurement.words.length - 1);
});

test("timeline：merge 合并下一镜，词流仍连续覆盖", () => {
  const spec = fixtureSpec();
  const first = spec.chapters[0]!.shots[0]!;
  const second = spec.chapters[0]!.shots[1]!;
  const result = applyTimelineCommands(
    spec,
    [{ kind: "shot.merge", shotId: first.id }],
    { expectRevision: spec.revision },
  );
  const shots = result.spec.chapters[0]!.shots;
  assert.equal(shots.length, spec.chapters[0]!.shots.length - 1);
  assert.equal(shots[0]!.toWord, second.toWord);
  assert.equal(shots[1]!.fromWord, second.toWord + 1);
});

test("timeline：批量命令原子；任一条失败不改原 spec", () => {
  const spec = fixtureSpec();
  assert.throws(
    () =>
      applyTimelineCommands(
        spec,
        [
          { kind: "shot.update", shotId: "sh01", update: { title: "会被丢弃" } },
          { kind: "shot.update", shotId: "sh999", update: { title: "不存在" } },
        ],
        { expectRevision: spec.revision },
      ),
    (error: unknown) =>
      error instanceof TimelineError && error.code === "TIMELINE_SHOT_NOT_FOUND",
  );
  assert.equal(spec.revision, fixtureSpec().revision);
  assert.equal(spec.chapters[0]!.shots[0]!.title, "短波长的代价");
});

test("timeline：改范围留下空洞会被 coverage 拦住", () => {
  const spec = fixtureSpec();
  const first = spec.chapters[0]!.shots[0]!;
  assert.throws(
    () =>
      applyTimelineCommands(
        spec,
        [{ kind: "shot.range", shotId: first.id, fromWord: first.fromWord, toWord: first.toWord - 1 }],
        { expectRevision: spec.revision },
      ),
    (error: unknown) => error instanceof TimelineError && error.code === "TIMELINE_COVERAGE_INVALID",
  );
});
