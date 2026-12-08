import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openJobStore } from "@video/worker/jobs";
import { ScriptedPlanner, type PlannerDecision } from "../src/director/index.js";
import { MockLedger } from "../src/ledger/ledger.js";
import { createAgent } from "../src/runtime.js";
import { createAgentHttpServer } from "../src/server.js";
import { ThreadStore } from "../src/server/store.js";
import { FakeChatModel } from "./helpers.js";

const STEPS: PlannerDecision[] = [
  { tool: "project.get_state", input: {} },
  {
    tool: "plan.update",
    input: {
      expectedRevision: null,
      todos: [
        { id: "t01", title: "读需求", status: "pending", acceptance: "ok" },
        { id: "t02", title: "写稿", status: "pending", acceptance: "ok" },
        { id: "t03", title: "出片", status: "pending", acceptance: "ok" },
      ],
    },
  },
  { tool: "finish", input: { verdict: "failed", summary: "director server smoke" } },
];

test("Director 模式：POST /threads 走 loop，resume 返回 409", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-director-server-"));
  const ledger = new MockLedger({ initialBalance: 10_000 });
  const runtime = createAgent({ model: new FakeChatModel({}), ledger });
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const { server } = createAgentHttpServer({
    runtime,
    ledger,
    store: new ThreadStore(path.join(dir, "threads.json")),
    jobs,
    runtimeMode: "director",
    director: {
      planner: new ScriptedPlanner(STEPS),
      storeRoot: path.join(dir, "director"),
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const response = await fetch(`${base}/threads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: "做一条为什么天空是蓝的视频" }),
    });
    assert.equal(response.status, 200);
    const result = (await response.json()) as {
      status: string;
      thread: {
        id: string;
        status: string;
        lastError?: string;
        messages: Array<{ role: string; text: string }>;
        trace: Array<{ kind: string; title: string; status: string }>;
      };
    };
    assert.equal(result.status, "aborted");
    assert.equal(result.thread.status, "draft");
    assert.equal(result.thread.lastError, "unrecoverable");
    assert.equal(result.thread.messages.length, 2);
    assert.match(result.thread.messages[1]!.text, /director server smoke/u);
    assert.ok(result.thread.trace.some((event) => event.title === "project.get_state"));
    assert.ok(result.thread.trace.some((event) => event.title === "plan.update"));
    assert.ok(result.thread.trace.some((event) => event.title === "finish"));

    const resume = await fetch(`${base}/threads/${result.thread.id}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ resume: { kind: "discuss", text: "继续", start: true, idempotencyKey: "d1" } }),
    });
    assert.equal(resume.status, 409);
    const error = (await resume.json()) as { error?: { code?: string } };
    assert.equal(error.error?.code, "DIRECTOR_NO_RESUME");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
