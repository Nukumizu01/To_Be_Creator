import assert from "node:assert/strict";
import test from "node:test";
import {
  Annotation,
  Command,
  END,
  MemorySaver,
  START,
  StateGraph,
  interrupt,
} from "@langchain/langgraph";
import { z } from "zod";
import { MockLedger, callStructured } from "../src/index.js";
import { FakeChatModel } from "./helpers.js";

const OutputSchema = z.strictObject({ value: z.number().int() });

const ReplayState = Annotation.Root({
  result: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
});

test("interrupt replay：节点重放两次，但扣费次数 == 1", async () => {
  const model = new FakeChatModel({ UnitOutput: () => ({ value: 42 }) });
  const ledger = new MockLedger({ initialBalance: 100 });
  const threadId = "replay_thread";

  const graph = new StateGraph(ReplayState)
    .addNode("draft", async () => {
      // 模拟 design §15.1 的危险场景：LLM 调用在 interrupt 之前，resume 会重放节点。
      const result = await callStructured({
        model,
        ledger,
        threadId,
        node: "draft",
        round: 0,
        budget: { max: 10, used: 0 },
        system: "只输出 JSON",
        messages: [{ role: "user", content: "给我一个整数" }],
        schema: OutputSchema,
        schemaName: "UnitOutput",
      });
      const resumed = interrupt({ kind: "test_pause" });
      return { result: `${result.data.value}:${String(resumed)}` };
    })
    .addEdge(START, "draft")
    .addEdge("draft", END)
    .compile({ checkpointer: new MemorySaver() });

  const config = { configurable: { thread_id: threadId } };

  await graph.invoke({}, config);
  assert.equal(model.calls.length, 1);
  assert.equal(ledger.chargeCount, 1);
  assert.equal(ledger.duplicateCount, 0);

  const final = await graph.invoke(new Command({ resume: "ok" }), config);

  assert.equal(final.result, "42:ok");
  assert.equal(model.calls.length, 2, "LangGraph 确实重放了节点");
  assert.equal(ledger.chargeCount, 1, "同一 callId 只扣一次");
  assert.equal(ledger.duplicateCount, 1);
  assert.equal(ledger.listEvents().length, 1);
  assert.equal(ledger.getBalance(), 98.5);
});
