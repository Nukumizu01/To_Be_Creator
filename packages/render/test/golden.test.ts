import assert from "node:assert/strict";
import { test } from "node:test";
import { contentHash } from "../src/canonical";
import { M1_BLOCK_EXAMPLES } from "../src/kit/examples";
import { BLOCKS } from "../src/kit/registry";

/**
 * 6 个 M1 block 的 golden scene 哈希。
 *
 * 改 block 默认布局 / 图层 / 运动时，必须同时重跑 `kit -- storyboard` 并更新这里；
 * 禁止只让测试跟着实现漂移。
 */
const GOLDEN: Record<string, string> = {
  "hero-statement": "7c54e29a67a0a001d3100ba23c3a03d73519e83415668444b269d0b899947b3d",
  "stat-slam": "b7bc7e86d843ea772dc86c42c48ec62ec4b5f52ef3c2bc4848699873efa6479c",
  "split-compare": "946066b2f4fdfdd6dcee7cba4532196d04b9e83f53302121f64b9ad650f48f59",
  "list-reveal": "fb03a077fb7ed32612a65dbb9067ad1f8072635eb78a3da18f2aa10e1e26b3d3",
  "data-chart": "969f087c512ec711b16be330be2ac5bfcb9920f43770186f517b257778815eaf",
  "title-card": "094906861ac31b9596cbb1c5621beacf79e5aad3ac48b73c2b45be468581d4cc",
};

test("6 block golden：scene 哈希与基线一致", () => {
  assert.deepEqual(Object.keys(GOLDEN).sort(), Object.keys(M1_BLOCK_EXAMPLES).sort());
  for (const [id, expected] of Object.entries(GOLDEN)) {
    assert.equal(contentHash(M1_BLOCK_EXAMPLES[id as keyof typeof M1_BLOCK_EXAMPLES]), expected, id);
  }
});

test("manifest.exampleScene 与 golden 是同一份场景", () => {
  for (const block of BLOCKS) {
    assert.equal(contentHash(block.exampleScene), GOLDEN[block.id], block.id);
  }
});
