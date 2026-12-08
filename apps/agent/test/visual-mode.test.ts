import assert from "node:assert/strict";
import { test } from "node:test";
import { visualV2Enabled } from "../src/lib/visualMode.js";
import { createScenesNode } from "../src/nodes/scenes.js";

test("AGENT_VISUAL_V2：默认开启，只有 0 关闭", () => {
  assert.equal(visualV2Enabled({}), true);
  assert.equal(visualV2Enabled({ AGENT_VISUAL_V2: "1" }), true);
  assert.equal(visualV2Enabled({ AGENT_VISUAL_V2: "0" }), false);
});

test("AGENT_VISUAL_V2=0：scenes 节点直接跳过，不调用模型", async () => {
  const previous = process.env["AGENT_VISUAL_V2"];
  process.env["AGENT_VISUAL_V2"] = "0";
  try {
    const node = createScenesNode({} as never);
    const output = await node({ abortReason: undefined } as never);
    assert.deepEqual(output, {});
  } finally {
    if (previous === undefined) delete process.env["AGENT_VISUAL_V2"];
    else process.env["AGENT_VISUAL_V2"] = previous;
  }
});
