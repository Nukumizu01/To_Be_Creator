import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openJobStore } from "@video/worker/jobs";
import { AssetStore } from "../src/assets/index.js";
import { createAgentHttpServer } from "../src/server.js";
import { MockLedger } from "../src/ledger/ledger.js";
import { ThreadStore } from "../src/server/store.js";

test("assets API：POST 注册 → GET 列表 → GET 文件字节", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-assets-api-"));
  const assetDir = path.join(dir, "assets");
  const file = path.join(dir, "cover.png");
  writeFileSync(file, "api-png-bytes");

  const assets = new AssetStore({ dir: assetDir });
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const { server } = createAgentHttpServer({
    runtime: {} as never,
    ledger: new MockLedger({ initialBalance: 1 }),
    store: new ThreadStore(path.join(dir, "threads.json")),
    jobs,
    assets,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const registered = await fetch(`${base}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        file,
        kind: "image",
        license: { type: "user-owned" },
      }),
    });
    assert.equal(registered.status, 201);
    const created = (await registered.json()) as {
      asset: { id: string; kind: string; license: { type: string }; previewUrl?: string };
      deduped: boolean;
    };
    assert.match(created.asset.id, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(created.deduped, false);
    assert.equal(created.asset.license.type, "user-owned");
    assert.equal(created.asset.previewUrl, `/assets/${encodeURIComponent(created.asset.id)}/file`);

    const listed = await fetch(`${base}/assets`);
    const list = (await listed.json()) as Array<{ id: string }>;
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, created.asset.id);

    const downloaded = await fetch(`${base}${created.asset.previewUrl!}`);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.headers.get("content-type"), "image/png");
    assert.equal(Buffer.from(await downloaded.arrayBuffer()).toString(), "api-png-bytes");

    const invalid = await fetch(`${base}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ file, kind: "image", license: { type: "cc-by" } }),
    });
    assert.equal(invalid.status, 400);
    const error = (await invalid.json()) as { error?: { code?: string } };
    assert.equal(error.error?.code, "ASSET_LICENSE_INVALID");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    jobs.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
