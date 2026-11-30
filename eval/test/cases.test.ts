import assert from "node:assert/strict";
import test from "node:test";
import { contentHash } from "@video/spec";
import { humanMedian, humanTopShare, loadGoldenSet } from "../src/cases.js";
import { gradeContract } from "../src/graders/contract.js";
import { produceStub } from "../src/producer/stub.js";
import { DOMAINS, humanTotal } from "../src/types.js";

const golden = loadGoldenSet();

test("golden set 正好 20 条，四领域各 5 条，id 唯一", () => {
  assert.equal(golden.cases.length, 20);
  assert.equal(golden.byId.size, 20);
  for (const domain of DOMAINS) {
    assert.equal(golden.cases.filter((item) => item.domain === domain).length, 5, domain);
  }
  for (const item of golden.cases) {
    assert.match(item.id, /^(tech|life|business|education)-\d{2}$/);
  }
});

test("人工六维参考分满足 design §17（中位数 ≥22，≥26 占比 ≥15%）", () => {
  assert.ok(humanMedian(golden.cases) >= 22, `median=${humanMedian(golden.cases)}`);
  assert.ok(humanTopShare(golden.cases) >= 0.15, `topShare=${humanTopShare(golden.cases)}`);
  for (const item of golden.cases) {
    const total = humanTotal(item.human);
    assert.ok(total >= 0 && total <= 30, `${item.id} human total=${total}`);
  }
});

test("每条预期与 brief 目标自洽（软目标 ±20% 内）", () => {
  for (const item of golden.cases) {
    const { targetSeconds } = item.brief;
    assert.ok(
      item.expect.durationSec.min <= targetSeconds * 1.05 && item.expect.durationSec.max >= targetSeconds * 0.95,
      `${item.id} 预期 ${item.expect.durationSec.min}-${item.expect.durationSec.max}s 未覆盖目标 ${targetSeconds}s`,
    );
    assert.ok(item.expect.chapters.min <= item.expect.chapters.max);
  }
});

test("producer 不读 expect：篡改预期不会改变产物", () => {
  const base = golden.byId.get("tech-01")!;
  const first = produceStub(base);
  const tampered = {
    ...base,
    expect: { chapters: { min: 9, max: 9 }, durationSec: { min: 15, max: 16 } },
  };
  const second = produceStub(tampered);
  assert.equal(contentHash(first.spec), contentHash(second.spec));
});

test("20 条 stub 产出全部通过契约门禁（机检 8 条 + 稿件规则 + 预期）", () => {
  const failures: string[] = [];
  for (const item of golden.cases) {
    const artifact = produceStub(item);
    const grade = gradeContract(item, artifact);
    const majors = grade.issues.filter((issue) => issue.severity === "major");
    if (majors.length > 0) failures.push(`${item.id}: ${majors.map((issue) => issue.code).join(",")}`);
  }
  assert.deepEqual(failures, []);
});

test("章节规划与 design §4.4 表一致", () => {
  const expectations: Array<[number, number]> = [
    [60, 1],
    [120, 1],
    [150, 2],
    [240, 3],
    [300, 3],
    [600, 7],
  ];
  for (const [seconds, chapters] of expectations) {
    const artifact = produceStub({ ...golden.cases[0]!, brief: { ...golden.cases[0]!.brief, targetSeconds: seconds } });
    assert.equal(artifact.spec.chapters.length, chapters, `${seconds}s -> ${chapters} 章`);
  }
});
