import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { openJobStore } from "@video/worker/jobs";
import { createAgent } from "../src/runtime.js";
import { createAgentHttpServer } from "../src/server.js";
import { createHttpApi } from "../../web/src/lib/api/http.ts";
import { ThreadStore } from "../src/server/store.js";
import { MockLedger } from "../src/ledger/ledger.js";
import { FakeChatModel } from "./helpers.js";
import { outlineDraftFor, scenarioHandlers, SCENARIOS } from "./fixtures/scenarios.js";
import { createFixtureAlignTool, makeTempAssetDir } from "./fixtures/spec-fixture.js";

async function request<T>(
  base: string,
  method: string,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Headers; data: T }> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    data: (text ? JSON.parse(text) : undefined) as T,
  };
}

test("场景失败 abort 后：确认卡标为 expired，再点确认得到 NO_PENDING 而不是假 pending", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-server-abort-"));
  const scenario = SCENARIOS[0]!;
  const model = new FakeChatModel({
    ...scenarioHandlers(scenario),
    // 连续纯文字：schema 重试 + 节点重画都修不好，最终 abort。
    FreeformSceneDraft: () => ({
      shots: [
        {
          shotId: "sh01",
          layers: [
            {
              region: [0.08, 0.16, 0.84, 0.2],
              kind: "text",
              text: "纯文字",
              size: "title",
              motion: { preset: "fade" },
            },
            {
              region: [0.08, 0.44, 0.84, 0.2],
              kind: "text",
              text: "没有锚点",
              size: "body",
              motion: { preset: "fade" },
            },
          ],
        },
      ],
    }),
  });
  const ledger = new MockLedger({ initialBalance: 10_000 });
  const runtime = createAgent({
    model,
    ledger,
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("server-abort-"),
  });
  const store = new ThreadStore(path.join(dir, "threads.json"));
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const { server } = createAgentHttpServer({ runtime, ledger, store, jobs });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const created = await request<{ thread: { id: string } }>(base, "POST", "/threads", {
      input: scenario.input,
    });
    const threadId = created.data.thread.id;
    await request(base, "POST", `/threads/${threadId}/resume`, {
      resume: { kind: "discuss", text: "开始生成", start: true, idempotencyKey: "a1" },
    });
    await request(base, "POST", `/threads/${threadId}/resume`, {
      resume: { kind: "brief", approved: true, idempotencyKey: "a2" },
    });
    const aborted = await request<{ status: string; message?: string }>(
      base,
      "POST",
      `/threads/${threadId}/resume`,
      { resume: { kind: "outline", approved: true, idempotencyKey: "a3" } },
    );
    assert.equal(aborted.data.status, "aborted");
    assert.match(aborted.data.message ?? "", /纯文字|画面/u);

    const snapshot = await request<{
      lastError?: string;
      messages: Array<{ interrupt?: { kind: string }; interruptState?: string }>;
    }>(base, "GET", `/threads/${threadId}`);
    assert.match(snapshot.data.lastError ?? "", /纯文字|画面/u);
    assert.equal(
      snapshot.data.messages.filter((message) => message.interruptState === "pending").length,
      0,
      "abort 后不能留下可点击的 pending 卡",
    );
    assert.equal(
      snapshot.data.messages.filter((message) => message.interruptState === "expired").length,
      1,
      "被中断的确认卡要标为 expired",
    );

    const retry = await request<{ error?: { code?: string } }>(
      base,
      "POST",
      `/threads/${threadId}/resume`,
      { resume: { kind: "outline", approved: true, idempotencyKey: "a4" } },
    );
    assert.equal(retry.status, 409);
    assert.equal(retry.data.error?.code, "NO_PENDING");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("真实 HTTP 服务：讨论 → 聊天 patch → 确认 → 成片 → 下载 mp4", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vv-server-e2e-"));
  const scenario = SCENARIOS[0]!;
  const outlineDraft = outlineDraftFor(scenario);

  const model = new FakeChatModel({
    ...scenarioHandlers(scenario),
    OutlineDraft: (_request, index) => ({
      ...outlineDraft,
      title: `${outlineDraft.title}·第${index + 1}版`,
    }),
    BriefPatchReply: (request) => {
      const text = String(request.messages.at(-1)?.content ?? "");
      if (text.includes("第二镜")) {
        return { patch: {}, reply: "这句我记到后续分镜要求里。" };
      }
      return { patch: { tone: "更轻松一点" }, reply: "已把口吻改得更轻松。" };
    },
    ScriptPreview: () => ({
      title: "雨夜的车站",
      text: "雨下了一整夜，车站的灯还亮着。她站在站台边，等一封迟到的信。列车进站又离开，带走了很多人。最后，一封信从门缝里滑进来。",
    }),
    OutlinePatchReply: () => ({ patch: { instruction: "开场更直接一点" }, reply: "已按你的意见重排大纲。" }),
  });

  const ledger = new MockLedger({ initialBalance: 10_000 });
  const runtime = createAgent({
    model,
    ledger,
    tools: { align: createFixtureAlignTool() },
    assetDir: makeTempAssetDir("server-e2e-"),
  });
  const store = new ThreadStore(path.join(dir, "threads.json"));
  const jobs = openJobStore(path.join(dir, "jobs.db"));
  const { server } = createAgentHttpServer({ runtime, ledger, store, jobs });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  try {
    // ① 首轮讨论
    const created = await request<{
      interrupt?: { kind: string };
      thread: { id: string };
    }>(base, "POST", "/threads", { input: scenario.input });
    assert.equal(created.status, 200);
    assert.equal(created.data.interrupt?.kind, "discuss");
    const threadId = created.data.thread.id;

    // ② 用户确认开始 → 需求确认卡
    const brief = await request<{
      interrupt?: { kind: string; brief?: { tone: string }; scriptPreview?: string };
      thread: {
        messages: Array<{ role: string; text: string }>;
        trace?: Array<{ kind: string; title: string; status: string }>;
      };
    }>(base, "POST", `/threads/${threadId}/resume`, {
      resume: { kind: "discuss", text: "开始生成", start: true, idempotencyKey: "d1" },
    });
    assert.equal(brief.data.interrupt?.kind, "confirm_brief");
    assert.match(brief.data.interrupt?.scriptPreview ?? "", /雨下了一整夜/u);
    assert.match(
      brief.data.thread.messages.at(-1)?.text ?? "",
      /完整文稿[\s\S]*雨下了一整夜/u,
      "需求确认前要先以文字展示完整文稿",
    );
    const trace = brief.data.thread.trace ?? [];
    assert.ok(trace.some((event) => event.kind === "run"), "运行过程要有流程事件");
    assert.ok(
      trace.some((event) => event.kind === "node" && event.title.includes("文稿")),
      "运行过程要展示 previewScript 节点",
    );
    assert.ok(
      trace.some((event) => event.kind === "llm"),
      "运行过程要展示 LLM 调用",
    );
    console.log(
      `[e2e trace] ${trace.map((event) => `${event.kind}:${event.title}`).join(" | ")}`,
    );
    assert.ok(
      brief.data.thread.messages.some(
        (message) => message.role === "me" && message.text === "开始生成",
      ),
      "讨论回复必须出现在消息流里",
    );

    // ③ 确认卡挂起时，聊天框自由文本 → BriefPatch → resume 应用
    const patched = await request<{
      status: string;
      interrupt?: { kind: string; brief?: { tone: string } };
      thread: { messages: Array<{ role: string; text: string }> };
    }>(base, "POST", `/threads/${threadId}/chat`, { text: "口吻改得轻松一点" });
    assert.equal(patched.data.status, "interrupt");
    assert.equal(patched.data.interrupt?.kind, "confirm_brief");
    assert.equal(patched.data.interrupt?.brief?.tone, "更轻松一点");
    assert.ok(
      patched.data.thread.messages.some(
        (message) => message.role === "me" && message.text === "口吻改得轻松一点",
      ),
      "聊天 patch 的用户原话也要进消息流",
    );
    assert.equal(
      patched.data.thread.messages.at(-1)?.text,
      "已把口吻改得更轻松。",
      "AI 消息应说明 patch 应用结果",
    );
    assert.ok(model.callsFor("BriefPatchReply") > 0);

    // ③b 字段层面改不了的意见 → 记成 directive，带到后续分镜
    const note = await request<{
      status: string;
      interrupt?: { kind: string };
      thread: { messages: Array<{ text: string }> };
    }>(base, "POST", `/threads/${threadId}/chat`, { text: "第二镜慢一点，停留久一些" });
    assert.equal(note.data.status, "interrupt");
    assert.equal(note.data.interrupt?.kind, "confirm_brief");
    assert.equal(note.data.thread.messages.at(-1)?.text, "这句我记到后续分镜要求里。");

    // ④ 批准需求 → 大纲
    const outline = await request<{
      interrupt?: { kind: string; outline?: { title: string; sections: Array<{ id: string }> } };
    }>(base, "POST", `/threads/${threadId}/resume`, {
      resume: { kind: "brief", approved: true, idempotencyKey: "b1" },
    });
    assert.equal(outline.data.interrupt?.kind, "confirm_outline");
    const firstTitle = outline.data.interrupt?.outline?.title ?? "";
    assert.ok(firstTitle.length > 0);

    // ⑤ 大纲卡挂起时，聊天框自由文本 → OutlinePatch → 重排大纲
    const regenerated = await request<{
      interrupt?: { kind: string; outline?: { title: string } };
      thread: { messages: Array<{ text: string }> };
    }>(base, "POST", `/threads/${threadId}/chat`, { text: "开场更直接一点" });
    assert.equal(regenerated.data.interrupt?.kind, "confirm_outline");
    assert.notEqual(regenerated.data.interrupt?.outline?.title, firstTitle);
    assert.equal(model.callsFor("OutlineDraft"), 2);
    assert.equal(regenerated.data.thread.messages.at(-1)?.text, "已按你的意见重排大纲。");

    // ⑤b 防呆：迟到的「确认需求」不能塞进大纲节点
    const stale = await request<{ error?: { code?: string; message?: string } }>(
      base,
      "POST",
      `/threads/${threadId}/resume`,
      { resume: { kind: "brief", approved: true, idempotencyKey: "b_stale" } },
    );
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error?.code, "STALE_RESUME");
    assert.match(stale.data.error?.message ?? "", /大纲/u);
    const afterStale = await request<{
      messages: Array<{ text: string; interrupt?: { kind: string }; interruptState?: string }>;
    }>(base, "GET", `/threads/${threadId}`);
    const stillPending = afterStale.data.messages.filter(
      (message) => message.interruptState === "pending",
    );
    assert.equal(stillPending.length, 1);
    assert.equal(stillPending[0]?.interrupt?.kind, "confirm_outline");
    assert.equal(
      afterStale.data.messages.some((message) => message.text.startsWith("这一步没有完成")),
      false,
      "防呆拒绝不能变成 abort 消息",
    );

    // ⑥ 批准大纲 → 等待渲染
    const rendering = await request<{
      interrupt?: { kind: string; jobId?: string };
      thread: {
        spec: {
          audioUrl?: string;
          chapters: Array<{
            shots: Array<{ id: string; fromWord: number; scene?: unknown }>;
            words: Array<{ startSample: number; endSample: number }>;
          }>;
        } | null;
        trace?: Array<{ kind: string; title: string; status: string }>;
      };
    }>(base, "POST", `/threads/${threadId}/resume`, {
      resume: { kind: "outline", approved: true, idempotencyKey: "o1" },
    });
    assert.equal(rendering.data.interrupt?.kind, "await_render");
    const spec = rendering.data.thread.spec;
    assert.ok(spec, "应产出 timed Spec");
    assert.ok(spec!.audioUrl, "预览应拿到旁白音频地址");
    const audio = await fetch(`${base}${spec!.audioUrl}`);
    assert.equal(audio.status, 200);
    assert.match(audio.headers.get("content-type") ?? "", /audio\/wav/u);
    assert.ok((await audio.arrayBuffer()).byteLength > 44, "旁白 wav 应可播放");
    const renderTrace = rendering.data.thread.trace ?? [];
    assert.ok(
      renderTrace.some((event) => event.title.includes("语音合成")),
      "运行过程要展示 TTS 步骤",
    );
    assert.ok(
      renderTrace.some((event) => event.title.includes("强制对齐")),
      "运行过程要展示对齐步骤",
    );
    assert.ok(
      renderTrace.some((event) => event.title.includes("自由画面")),
      "运行过程要展示 Agent 画面生成步骤",
    );
    assert.ok(
      renderTrace.some((event) => event.title.includes("渲染任务已入队")),
      "运行过程要展示渲染 job",
    );

    // 渲染阶段也能插入用户对话：消息落库，不丢输入
    const duringRender = await request<{
      status: string;
      thread: { messages: Array<{ role: string; text: string }> };
    }>(base, "POST", `/threads/${threadId}/chat`, { text: "第二镜慢一点，停留久一些" });
    assert.equal(duringRender.status, 200);
    assert.ok(
      duringRender.data.thread.messages.some(
        (message) => message.role === "me" && message.text === "第二镜慢一点，停留久一些",
      ),
      "渲染中插入的用户消息也要出现",
    );
    assert.match(duringRender.data.thread.messages.at(-1)?.text ?? "", /渲染/u);

    // 渲染进度：从 job 表同步到快照
    const job = jobs.enqueue({
      threadId,
      spec: { id: "sp_progress_e2e" },
      dedupeKey: `progress_${threadId}`,
    });
    jobs.setProgress(job.id, "rendering", 0.42);
    const record = store.get(threadId)!;
    record.renderJobId = job.id;
    store.put(record);
    const progressed = await request<{ renderProgress: number }>(base, "GET", `/threads/${threadId}`);
    assert.equal(progressed.data.renderProgress, 0.42);
    jobs.setProgress(job.id, "done", 1);
    const chapter = spec!.chapters[0]!;
    assert.ok(
      chapter.shots.every((shot) => shot.scene),
      "前端快照里的每个镜头都应带 scene",
    );
    const timeline = chapter.shots.map((shot, index) => {
      const next = chapter.shots[index + 1];
      return {
        shotId: shot.id,
        startSample: chapter.words[shot.fromWord]!.startSample,
        endSample: next ? chapter.words[next.fromWord]!.startSample : chapter.words.at(-1)!.endSample,
      };
    });
    assert.ok(timeline.length > 0);
    const shotCall = model.calls.find((call) => call.schemaName === "ShotDraftList");
    assert.ok(shotCall, "应调用分镜模型");
    assert.match(String(shotCall.messages[0]?.content ?? ""), /第二镜/u, "directive 应进入分镜 prompt");

    // ⑦ 模拟 worker 渲染回调，落一个真实文件到临时目录
    const mp4 = path.join(dir, "final.mp4");
    const mp4Bytes = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from("ftypisom", "ascii"),
      Buffer.alloc(8),
      Buffer.from("vibevideo-e2e-download", "utf8"),
    ]);
    writeFileSync(mp4, mp4Bytes);
    const callback = await request<{
      status: string;
      thread: { render?: { downloadUrl: string; width: number; height: number } };
    }>(base, "POST", `/threads/${threadId}/render/callback`, {
      idempotencyKey: "r1",
      resume: { kind: "render", status: "done", mp4, timeline },
    }, { "x-worker-token": "m1-local-worker" });
    assert.equal(callback.status, 200);
    assert.equal(callback.data.thread.render?.downloadUrl, `/threads/${threadId}/download`);

    // ⑧ 确认成片
    const done = await request<{ thread: { status: string } }>(
      base,
      "POST",
      `/threads/${threadId}/render/confirm`,
      {},
    );
    assert.equal(done.data.thread.status, "done");

    // ⑨ 真实 GET /threads/:id/download：200 + attachment + 字节一致
    const download = await fetch(`${base}/threads/${threadId}/download`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type") ?? "", /video\/mp4/u);
    assert.match(download.headers.get("content-disposition") ?? "", /attachment/u);
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert.deepEqual(downloaded, mp4Bytes);

    // ⑩ 预览与下载读同一份文件
    const media = await fetch(`${base}/media/${threadId}/final.mp4`);
    assert.equal(media.status, 200);
    assert.deepEqual(Buffer.from(await media.arrayBuffer()), mp4Bytes);

    // ⑪ web 的 HTTP 适配器读同一个真实服务：URL 绝对化后可直接下载
    const webApi = createHttpApi(base);
    const webThread = await webApi.getThread(threadId);
    assert.equal(webThread.render?.downloadUrl, `${base}/threads/${threadId}/download`);
    assert.ok(webThread.spec?.preview?.src.startsWith(base), "预览地址应指向真实服务");
    const webDownload = await fetch(webThread.render!.downloadUrl);
    assert.equal(webDownload.status, 200);
    assert.deepEqual(Buffer.from(await webDownload.arrayBuffer()), mp4Bytes);

    // ⑫ 删除项目：线程 404，项目列表不再包含
    const removed = await fetch(`${base}/threads/${threadId}`, { method: "DELETE" });
    assert.equal(removed.status, 200);
    const gone = await fetch(`${base}/threads/${threadId}`);
    assert.equal(gone.status, 404);
    const projects = (await (await fetch(`${base}/projects`)).json()) as Array<{ threadId: string }>;
    assert.equal(projects.some((project) => project.threadId === threadId), false);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    jobs.close();
  }
});
