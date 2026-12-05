import assert from "node:assert/strict";
import { test } from "node:test";

import { ISSUE_CODES, safeParseSpec } from "../src/index.js";
import { listInvalid, loadInvalid } from "./helpers.js";

type InvalidCase = {
  file: string;
  identity: 1 | 2 | 3 | 4 | 5;
  code: string;
  description: string;
};

/** 6 个坏样本：每个只违反一条恒等式（生成器已自检，这里做验收）。 */
const CASES: InvalidCase[] = [
  {
    file: "identity-1-sample-sum.json",
    identity: 1,
    code: ISSUE_CODES.I1_SAMPLE_SUM,
    description: "段间 1 样本空洞 → Σ(段+停顿) ≠ 整轨",
  },
  {
    file: "identity-2-word-overlap.json",
    identity: 2,
    code: ISSUE_CODES.I2_WORD_OVERLAP,
    description: "字区间重叠 → 词流不单调",
  },
  {
    file: "identity-2-word-tail.json",
    identity: 2,
    code: ISSUE_CODES.I2_WORD_TAIL,
    description: "末字提前结束 → 词流没盖到整轨结尾",
  },
  {
    file: "identity-3-frame-sum.json",
    identity: 3,
    code: ISSUE_CODES.I3_FRAME_SUM,
    description: "末镜多 12 帧 → Σ帧 ≠ round(总毫秒 × fps / 1000)",
  },
  {
    file: "identity-4-shot-gap.json",
    identity: 4,
    code: ISSUE_CODES.I4_SHOT_GAP,
    description: "接缝留 15 帧空档 → 相邻镜头不连续",
  },
  {
    file: "identity-5-shot-start-off-word.json",
    identity: 5,
    code: ISSUE_CODES.I5_SHOT_NOT_ON_WORD,
    description: "镜头起点偏 1 帧 → 没落在字的起始采样点上",
  },
];

const SCENE_CASES = [
  { file: "scene-atword-out-of-range.json", code: ISSUE_CODES.SCENE_ATWORD_OUT_OF_RANGE },
  { file: "scene-text-only.json", code: ISSUE_CODES.SCENE_TEXT_ONLY },
  { file: "scene-unknown-archetype.json", code: undefined },
] as const;

test("坏样本清单：6 个恒等式 + 3 个 Scene 结构 = 9 个", () => {
  assert.deepEqual(
    listInvalid(),
    [...CASES.map((testCase) => testCase.file), ...SCENE_CASES.map((testCase) => testCase.file)],
  );
});

for (const testCase of CASES) {
  test(`坏样本被拒：${testCase.file}（${testCase.description}）`, () => {
    const result = safeParseSpec(loadInvalid(testCase.file));

    assert.equal(result.success, false);
    if (result.success) return;

    const { issues, source } = result.error;
    assert.equal(source, "invariant", "必须是恒等式失败，不能是结构解析失败");
    assert.ok(issues.length >= 1);

    /* 每个错误都必须带 jsonPath，且能分级到字段 */
    for (const issue of issues) {
      assert.match(issue.jsonPath, /^\$(\.[A-Za-z_$][A-Za-z0-9_$]*|\[\d+\])+$/, `非法 jsonPath: ${issue.jsonPath}`);
      assert.ok(!issue.code.startsWith("SCHEMA_"), `不允许出现结构错误：${issue.code}`);
    }

    /* 只违反一条恒等式：所有 issue 的 identity 必须一致 */
    const identities = new Set(issues.map((issue) => issue.identity));
    assert.deepEqual([...identities], [testCase.identity], `混合了其他恒等式：${[...identities].join(",")}`);

    assert.ok(
      issues.some((issue) => issue.code === testCase.code),
      `缺少预期错误 ${testCase.code}，实际：${issues.map((issue) => issue.code).join(", ")}`,
    );

    /* 错误必须指向具体章节/镜头/字段，而不是整个 spec */
    for (const issue of issues) {
      assert.ok(issue.jsonPath.startsWith("$.chapters["), `错误没有定位到章节：${issue.jsonPath}`);
    }
  });
}

for (const testCase of SCENE_CASES) {
  test(`Scene 坏样本被拒：${testCase.file}`, () => {
    const result = safeParseSpec(loadInvalid(testCase.file));

    assert.equal(result.success, false);
    if (result.success) return;

    const { issues, source } = result.error;
    assert.ok(issues.length >= 1);

    for (const issue of issues) {
      assert.match(issue.jsonPath, /^\$(\.[A-Za-z_$][A-Za-z0-9_$]*|\[\d+\])+$/, `非法 jsonPath: ${issue.jsonPath}`);
      assert.ok(issue.jsonPath.startsWith("$.chapters["), `错误没有定位到章节：${issue.jsonPath}`);
    }

    if (testCase.code === undefined) {
      assert.equal(source, "schema", "未知 archetype 必须是结构失败");
      assert.ok(
        issues.some((issue) => issue.code.startsWith("SCHEMA_") && issue.jsonPath.endsWith("scene.archetype")),
        issues.map((issue) => `${issue.code}@${issue.jsonPath}`).join(", "),
      );
    } else {
      assert.equal(source, "invariant", "Scene 结构规则不是 schema 失败");
      assert.ok(
        issues.some((issue) => issue.code === testCase.code),
        `缺少预期错误 ${testCase.code}，实际：${issues.map((issue) => issue.code).join(", ")}`,
      );
    }
  });
}

test("坏样本：抛出的 SpecValidationError 带 issues 与 jsonPaths", () => {
  const result = safeParseSpec(loadInvalid("identity-3-frame-sum.json"));
  assert.equal(result.success, false);
  if (result.success) return;

  const error = result.error;
  assert.ok(error instanceof Error);
  assert.ok(error.jsonPaths.length >= 1);
  assert.match(error.message, /IDENTITY_3_FRAME_SUM/);
  assert.match(error.jsonPaths[0]!, /^\$\.chapters\[0\]\.shots$/);
  assert.equal(JSON.parse(JSON.stringify(error.toJSON())).issues.length, error.issues.length);
});
