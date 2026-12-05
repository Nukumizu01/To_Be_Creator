import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { BEAT_TYPES } from "@video/spec";
import { loadGoldenSet } from "../src/cases.js";
import { assertM1Coverage, loadM1Tasks, M1_CASES_DIR } from "../src/m1/cases.js";
import { M1_BLOCKS, M1TaskSchema } from "../src/m1/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tasks = loadM1Tasks();

test("M1 任务正好 5 条，id / 文件名校验通过", () => {
  assert.equal(tasks.tasks.length, 5);
  assert.equal(tasks.byId.size, 5);
  assert.deepEqual(
    tasks.tasks.map((task) => task.id),
    ["m1-01", "m1-02", "m1-03", "m1-04", "m1-05"],
  );
  for (const task of tasks.tasks) {
    assert.match(task.id, /^m1-\d{2}$/u);
    assert.ok(task.title.length >= 2);
  }
});

test("5 条任务覆盖全部 8 类 beat 与 6 个 M1 block", () => {
  const beats = new Set(tasks.tasks.flatMap((task) => task.beats.map((beat) => beat.type)));
  assert.deepEqual([...beats].sort(), [...BEAT_TYPES].sort());

  const blocks = new Set(tasks.tasks.flatMap((task) => task.requiredBlocks));
  assert.deepEqual([...blocks].sort(), [...M1_BLOCKS].sort());
});

test("任务时长都在 60–90s，且与 brief 目标自洽", () => {
  for (const task of tasks.tasks) {
    assert.ok(task.durationSec.min >= 60, `${task.id} min`);
    assert.ok(task.durationSec.max <= 90, `${task.id} max`);
    assert.ok(task.brief.targetSeconds >= task.durationSec.min);
    assert.ok(task.brief.targetSeconds <= task.durationSec.max);
    assert.equal(task.brief.aspect, "9:16");
  }
});

test("至少 1 条 numeric（真实数字 + 来源）与 1 条 abstract（无数字）", () => {
  const numeric = tasks.tasks.filter((task) => task.kind === "numeric");
  const abstract = tasks.tasks.filter((task) => task.kind === "abstract");
  assert.ok(numeric.length >= 1, "缺少 numeric 任务");
  assert.ok(abstract.length >= 1, "缺少 abstract 任务");

  for (const task of numeric) {
    assert.ok(task.evidence.length >= 1, `${task.id} 缺 evidence`);
    assert.ok(task.beats.some((beat) => beat.type === "evidence"), `${task.id} 缺 evidence beat`);
    for (const item of task.evidence) {
      assert.ok(item.values.length >= 1);
      assert.ok(item.source.length >= 2);
      assert.ok(item.license.length >= 2);
    }
  }
  for (const task of abstract) {
    assert.equal(task.evidence.length, 0, `${task.id} abstract 不应带数字 evidence`);
  }
});

test("M1 不复用 20 条旧 golden 的标题 / 输入作为任务", () => {
  const golden = loadGoldenSet();
  const oldTitles = new Set(golden.cases.map((item) => item.title));
  const oldInputs = new Set(golden.cases.map((item) => item.input));
  for (const task of tasks.tasks) {
    assert.ok(!oldTitles.has(task.title), `${task.id} 复用了旧 golden 标题：${task.title}`);
    assert.ok(!oldInputs.has(task.input), `${task.id} 复用了旧 golden 输入`);
  }
});

test("M1 不使用外部图片，素材授权必须写明", () => {
  for (const task of tasks.tasks) {
    assert.deepEqual(task.assets.images, []);
    assert.equal(task.assets.bgm, null);
    assert.ok(task.assets.license.length >= 4);
  }
});

test("schema 拒绝：numeric 无 evidence / abstract 带数字 / 时长越界", () => {
  const base = tasks.byId.get("m1-01")!;
  assert.equal(
    M1TaskSchema.safeParse({ ...base, evidence: [] }).success,
    false,
    "numeric 无 evidence 应拒绝",
  );
  assert.equal(
    M1TaskSchema.safeParse({ ...tasks.byId.get("m1-03")!, evidence: base.evidence }).success,
    false,
    "abstract 带 evidence 应拒绝",
  );
  assert.equal(
    M1TaskSchema.safeParse({
      ...base,
      brief: { ...base.brief, targetSeconds: 59 },
      durationSec: { min: 59, max: 90 },
    }).success,
    false,
    "59s 应拒绝",
  );
});

test("覆盖校验拒绝缺 beat 的任务集合（不能少跑一条也绿）", () => {
  const broken = tasks.tasks.map((task) => ({
    ...task,
    beats: task.beats.map((beat) => ({ ...beat, type: beat.type === "process" ? "example" : beat.type })),
  }));
  // 把 process 改掉后要么重复 beat，要么覆盖不到 8 类；两种都必须拒绝。
  assert.throws(() => assertM1Coverage(broken), /8 类|重复/u);
});

test("M1 代码不引用 packages/spec/fixtures", () => {
  const m1Root = path.join(here, "..", "src", "m1");
  const offenders: string[] = [];
  for (const file of listFiles(m1Root)) {
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(file, "utf8");
    if (/spec[\\/]fixtures|fixtures[\\/](valid|invalid)|@video\/spec\/fixtures/u.test(text)) {
      offenders.push(path.relative(m1Root, file));
    }
  }
  assert.deepEqual(offenders, []);
});

test("任务目录只有 5 个 json，没有隐藏的旧 golden 复用文件", () => {
  const files = readdirSync(M1_CASES_DIR).filter((name) => name.endsWith(".json"));
  assert.equal(files.length, 5);
});

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}
