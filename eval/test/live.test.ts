import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGoldenSet } from "../src/cases.js";
import { assertLiveReady, isTransientProducerError, produceLive } from "../src/producer/live.js";
import { resolveProducer } from "../src/producer/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const evalRoot = path.resolve(here, "..");

test("--producer=live 未就绪时显式失败（不静默回退 stub）", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "eval-live-"));
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "src/cli.ts",
      "--producer=live",
      "--render=off",
      "--quiet",
      `--out=${path.join(dir, "out")}`,
      `--baseline=${path.join(dir, "baseline.json")}`,
    ],
    {
      cwd: evalRoot,
      encoding: "utf8",
      timeout: 180_000,
      env: {
        ...process.env,
        AGENT_API_BASE_URL: "http://127.0.0.1:9",
        AGENT_TTS_BASE_URL: "http://127.0.0.1:9",
        AGENT_ALIGN_BASE_URL: "http://127.0.0.1:9",
      },
    },
  );

  assert.equal(result.status, 1, result.stderr);
  const stderr = result.stderr ?? "";
  assert.match(stderr, /producer=live 未就绪/u);
  assert.match(stderr, /不会静默回退 stub/u);
  assert.ok(!/门禁: 通过/u.test(result.stdout ?? ""), "live 未就绪时不得输出通过报告");
});

test("golden set 不因 producer 选择而变形（live 未就绪不影响只读数据）", () => {
  const golden = loadGoldenSet();
  assert.equal(golden.cases.length, 20);
});

test("producer 开关：默认 stub，live 未就绪失败，未知名字直接拒", async () => {
  const stub = resolveProducer("stub");
  assert.equal(stub.name, "stub");
  await assert.doesNotReject(stub.ready());

  const live = resolveProducer("live");
  assert.equal(live.name, "live");
  await assert.rejects(
    assertLiveReady({
      apiBaseUrl: "http://127.0.0.1:9",
      ttsBaseUrl: "http://127.0.0.1:9",
      alignBaseUrl: "http://127.0.0.1:9",
      readyTimeoutMs: 500,
    }),
    /未就绪/u,
  );
  assert.throws(() => resolveProducer("draft"), /只接受 stub \| live/u);
});

test("produceLive：通过 API 驱动 discuss→brief→outline→await_render 并取回 Spec", async () => {
  const fixture = readFileSync(
    new URL("../../packages/spec/fixtures/valid/spec-scene-60s.json", import.meta.url),
    "utf8",
  );
  let resumeCount = 0;
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    const text = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(text);
  };
  const resultFor = (kind: string) => ({
    status: "interrupt",
    interrupt: { kind },
    thread: {
      id: "th_live",
      status: "draft",
      messages: [{ usage: { tokensIn: 120, tokensOut: 80, credits: 0.2 } }],
    },
  });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url ?? "";
    if (req.method === "GET" && url === "/threads/th_live/spec") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(fixture);
      return;
    }
    if (req.method === "GET") {
      json(res, 200, {});
      return;
    }
    if (req.method === "POST" && url === "/threads") {
      resumeCount = 0;
      json(res, 200, resultFor("discuss"));
      return;
    }
    if (req.method === "POST" && url === "/threads/th_live/resume") {
      resumeCount += 1;
      json(
        res,
        200,
        resultFor(resumeCount === 1 ? "confirm_brief" : resumeCount === 2 ? "confirm_outline" : "await_render"),
      );
      return;
    }
    json(res, 404, { error: { code: "NOT_FOUND" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const base = `http://127.0.0.1:${address.port}`;

  try {
    await assertLiveReady({ apiBaseUrl: base, ttsBaseUrl: base, alignBaseUrl: base });
    const artifact = await produceLive(loadGoldenSet().cases[0]!, { apiBaseUrl: base });
    assert.equal(artifact.caseId, loadGoldenSet().cases[0]!.id);
    assert.equal(artifact.spec.chapters.length, 1);
    assert.match(artifact.producer, /^live@/u);
    assert.deepEqual(artifact.usage, { tokensIn: 120, tokensOut: 80, credits: 0.2 });
    assert.ok(artifact.producerMs >= 0);
    assert.ok(artifact.notes.some((note) => note.includes("thread=th_live")));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("live producer��˲ʱ provider/�����������ԣ����ݴ�������", () => {
  for (const message of [
    "fetch failed",
    "read ECONNRESET",
    "connect ETIMEDOUT 1.2.3.4:443",
    "socket hang up",
    "HTTP 503 Service Unavailable",
    "HTTP 429 rate limit",
  ]) {
    assert.equal(isTransientProducerError(new Error(message)), true, message);
  }
  for (const message of [
    'SCENE_TEXT_ONLY: ��ͷ sh04 ֻ�� text ͼ��',
    'DATA_UNVERIFIED: ͼ����ֵ 100 ���ڸ�����',
    "Agent ����ʧ��",
    "HTTP 400 bad request",
  ]) {
    assert.equal(isTransientProducerError(new Error(message)), false, message);
  }
});
