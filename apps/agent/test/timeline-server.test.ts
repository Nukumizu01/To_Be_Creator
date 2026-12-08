import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseSpec } from "@video/spec";
import { openJobStore } from "@video/worker/jobs";
import { MockLedger } from "../src/ledger/ledger.js";
import { createAgentHttpServer } from "../src/server.js";
import { ThreadStore, newThread } from "../src/server/store.js";

function fixtureSpec() {
  return parseSpec(
    JSON.parse(
      readFileSync(
        new URL("../../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
        "utf8",
      ),
    ),
  );
}

test("PATCH /threads/:id/timeline：revision 守卫 + 单镜编辑", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-timeline-api-"));
  const ledger = new MockLedger({ initialBalance: 1_000 });
  const store = new ThreadStore(path.join(dir, "threads.json"));
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const spec = fixtureSpec();
  const thread = newThread("th_timeline", "时间线");
  thread.spec = spec;
  store.put(thread);
  const { server } = createAgentHttpServer({
    runtime: {} as never,
    ledger,
    store,
    jobs,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const specResponse = await fetch(`${base}/threads/th_timeline/spec`);
    assert.equal(specResponse.status, 200);
    const rawSpec = (await specResponse.json()) as { id: string; chapters: unknown[] };
    assert.equal(rawSpec.id, spec.id);
    assert.equal(rawSpec.chapters.length, 1);

    const response = await fetch(`${base}/threads/th_timeline/timeline`, {      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectRevision: spec.revision,
        commands: [{ kind: "shot.update", shotId: "sh01", update: { title: "时间线改标题" } }],
      }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      revision: number;
      changedShots: string[];
      spec: { revision: number; chapters: Array<{ shots: Array<{ title: string }> }> };
    };
    assert.equal(body.revision, spec.revision + 1);
    assert.deepEqual(body.changedShots, ["sh01"]);
    assert.equal(body.spec.revision, spec.revision + 1);
    assert.equal(body.spec.chapters[0]!.shots[0]!.title, "时间线改标题");

    const stale = await fetch(`${base}/threads/th_timeline/timeline`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectRevision: spec.revision,
        commands: [{ kind: "shot.update", shotId: "sh01", update: { title: "过期" } }],
      }),
    });
    assert.equal(stale.status, 409);
    const error = (await stale.json()) as { error?: { code?: string } };
    assert.equal(error.error?.code, "TIMELINE_REVISION_CONFLICT");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
