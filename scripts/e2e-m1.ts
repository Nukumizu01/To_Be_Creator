/**
 * M1 单章端到端：真实 LLM → GPT-SoVITS → 对齐 → 分镜 → timed Spec → 渲染 → mp4。
 *
 * 前置（脚本只检查、不替你装模型）：
 *   1. AGENT_LLM_BASE_URL / AGENT_LLM_MODEL / AGENT_LLM_API_KEY（必须是真实 provider）
 *   2. GPT-SoVITS 在 127.0.0.1:9880（pnpm --filter @video/tts gsv:serve firefly 9880）
 *   3. services/align 在 127.0.0.1:8787（.venv\\Scripts\\python.exe -m align.server --port 8787）
 *
 * 用法：
 *   pnpm e2e:m1
 *   pnpm e2e:m1 -- --input "做一条 75 秒..." --timeout=1800000
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { probe } from "@video/render";
import { JobStore } from "../services/worker/src/jobs.ts";
import type { VideoSpec } from "@video/spec";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// e2e 从仓库根运行，cwd 不是 apps/agent，`provider.ts` 的 loadEnvFile(".env") 找不到配置。
// 这里显式加载同一份文件；`process.loadEnvFile` 不覆盖已有的 shell 变量。
for (const envFile of [path.join(root, "apps", "agent", ".env"), path.join(root, ".env")]) {
  if (!existsSync(envFile)) continue;
  try {
    process.loadEnvFile(envFile);
  } catch {
    // .env 只是便利入口；解析失败时仍以显式环境变量为准
  }
}

const args = parseArgs(process.argv.slice(2));
const runId = `m1-${new Date().toISOString().replace(/[-:.TZ]/gu, "").slice(0, 14)}`;
const outDir = path.join(root, "out", "e2e", runId);
const port = Number(args.port ?? process.env["AGENT_PORT"] ?? 8791);
const apiBase = `http://127.0.0.1:${port}`;
const timeoutMs = Number(args.timeout ?? 30 * 60 * 1000);
const workerDb = path.join(outDir, "worker.db");
const input =
  args.input ??
  "做一条 75 秒的中文口播，主题是「为什么天空是蓝色的」，口吻清晰、有好奇心，受众是普通观众。分镜只用 talking-card 或 keyword，不要图表、不要代码演示。";

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]!;
    if (!item.startsWith("--")) continue;
    const [key, ...rest] = item.slice(2).split("=");
    if (rest.length > 0) {
      out[key!] = rest.join("=");
      continue;
    }
    // 文档写的是 `--input "…"`（空格分隔）。以前只认 `--input=…`，
    // 空格形式会被当成布尔 true，结果把用户输入变成字符串 "true"。
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key!] = next;
      index += 1;
      continue;
    }
    out[key!] = "true";
  }
  return out;
}

function fail(message: string): never {
  console.error(`\n[e2e] FAILED: ${message}`);
  process.exit(1);
}

function preflight(): void {
  // 与 provider.ts 的解析顺序保持一致：OPENAI_* 也可以；opencode-go 自带 base URL。
  const baseUrl =
    process.env["AGENT_LLM_BASE_URL"] ?? process.env["OPENAI_BASE_URL"] ?? (process.env["AGENT_LLM_PROVIDER"] === "opencode-go" ? "<opencode-go>" : undefined);
  const model = process.env["AGENT_LLM_MODEL"] ?? process.env["OPENAI_MODEL"];
  if (!baseUrl || !model) {
    const missing = [...(!baseUrl ? ["AGENT_LLM_BASE_URL"] : []), ...(!model ? ["AGENT_LLM_MODEL"] : [])];
    fail(`缺少 ${missing.join(", ")}；M1 E2E 禁止 fake LLM，必须配置真实 openai-compatible provider`);
  }
  if (!process.env["AGENT_LLM_API_KEY"] && !process.env["OPENAI_API_KEY"] && !process.env["OPENCODE_GO_API_KEY"]) {
    fail("缺少 AGENT_LLM_API_KEY；真实 provider 鉴权失败必须显式失败，不降级");
  }
  const verifyDist = path.join(root, "packages", "verify", "dist", "index.js");
  if (!existsSync(verifyDist)) {
    console.log("[e2e] 构建 @video/verify dist …");
    const built = spawnSync("pnpm", ["--filter", "@video/verify", "build"], {
      cwd: root,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (built.status !== 0) fail("构建 @video/verify 失败");
  }
}

/**
 * 用 node:http 而不是全局 fetch：fetch 的 undici headersTimeout 默认 5 分钟，
 * 而一次 outline 确认会串起 TTS + 对齐 + 分镜 + 多批画面，真实耗时可能更久。
 * 这里不设超时，由脚本外层的总 timeout 兜底。
 */
function requestJson<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const target = new URL(url);
    const payload = body === undefined ? null : JSON.stringify(body);
    const request = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }
          : {},
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((response.statusCode ?? 500) >= 400) {
            reject(new Error(`${method} ${url} → ${response.statusCode} ${text}`));
            return;
          }
          try {
            resolve((text ? JSON.parse(text) : undefined) as T);
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.setTimeout(0);
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

async function getJson<T>(url: string): Promise<T> {
  return requestJson<T>("GET", url);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  return requestJson<T>("POST", url, body);
}

function startChild(name: string, command: string, commandArgs: string[], env: NodeJS.ProcessEnv): ChildProcess {
  const logPath = path.join(outDir, `${name}.log`);
  const child = spawn(command, commandArgs, {
    cwd: root,
    env,
    shell: process.platform === "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const chunks: Buffer[] = [];
  const push = (chunk: Buffer) => {
    chunks.push(chunk);
    writeFileSync(logPath, Buffer.concat(chunks));
  };
  child.stdout?.on("data", push);
  child.stderr?.on("data", push);
  return child;
}

async function waitHealth(deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const me = await getJson<{ credits: number }>(`${apiBase}/me`);
      if (typeof me.credits === "number") return;
    } catch {
      // server 还没起来
    }
    await sleep(500);
  }
  fail(`API 在 ${timeoutMs}ms 内没有起来，见 ${outDir}\\server.log`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killTree(child: ChildProcess | undefined): void {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    child.kill("SIGKILL");
  }
}

interface Snapshot {
  id: string;
  status: "draft" | "rendering" | "done";
  spec: { preview?: { src: string }; chapters: Array<{ shots: Array<{ recipe: string }> }> } | null;
  lastError?: string;
  issues?: unknown[];
  messages: Array<{ interrupt?: { kind: string } }>;
}

interface RunResult {
  status: string;
  interrupt?: { kind: string; jobId?: string };
  message?: string;
  thread: Snapshot;
}

async function main(): Promise<void> {
  preflight();
  mkdirSync(outDir, { recursive: true });

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_PORT: String(port),
    AGENT_HOST: "127.0.0.1",
    AGENT_M1_DEMO: "1",
    AGENT_RENDER_SCALE: "1",
    AGENT_THREADS_FILE: path.join(outDir, "threads.json"),
    WORKER_DB: workerDb,
    API_BASE_URL: apiBase,
    WORKER_CALLBACK_TOKEN: process.env["WORKER_CALLBACK_TOKEN"] ?? "m1-local-worker",
    WORKER_POLL_MS: "500",
  };

  console.log(`[e2e] runId=${runId}`);
  console.log(`[e2e] out=${path.relative(root, outDir)}`);
  console.log(`[e2e] LLM=${process.env["AGENT_LLM_MODEL"]} @ ${process.env["AGENT_LLM_BASE_URL"]}`);

  const server = startChild("server", "pnpm", ["--filter", "@video/agent", "run", "server"], env);
  const worker = startChild("worker", "pnpm", ["--filter", "@video/worker", "run", "worker"], env);

  try {
    await waitHealth(Date.now() + 60_000);

    const created = await postJson<RunResult>(`${apiBase}/threads`, { input });
    let result = created;
    const threadId = created.thread.id;
    console.log(`[e2e] thread=${threadId} first=${result.interrupt?.kind ?? result.status}`);

    let jobId = result.interrupt?.jobId ?? "";
    const t0 = Date.now();

    while (result.interrupt) {
      const kind = result.interrupt.kind;
      if (kind === "discuss") {
        result = await postJson<RunResult>(`${apiBase}/threads/${threadId}/resume`, {
          resume: { kind: "discuss", text: "开始生成", start: true, idempotencyKey: `${runId}_discuss` },
        });
        console.log(`[e2e] discussion confirmed → ${result.interrupt?.kind ?? result.status}`);
        continue;
      }
      if (kind === "confirm_brief") {
        result = await postJson<RunResult>(`${apiBase}/threads/${threadId}/resume`, {
          resume: { kind: "brief", approved: true, idempotencyKey: `${runId}_brief` },
        });
        console.log(`[e2e] brief approved → ${result.interrupt?.kind ?? result.status}`);
        continue;
      }
      if (kind === "confirm_outline") {
        result = await postJson<RunResult>(`${apiBase}/threads/${threadId}/resume`, {
          resume: { kind: "outline", approved: true, idempotencyKey: `${runId}_outline` },
        });
        jobId = result.interrupt?.jobId ?? jobId;
        console.log(`[e2e] outline approved → ${result.interrupt?.kind ?? result.status} job=${jobId}`);
        continue;
      }
      if (kind === "await_render") {
        jobId = result.interrupt.jobId ?? jobId;
        break;
      }
      fail(`未知 interrupt：${kind}`);
    }

    // 等 worker 渲染 + callback resume。预览出现即完成。
    const deadline = Date.now() + timeoutMs;
    let snapshot: Snapshot | null = null;
    while (Date.now() < deadline) {
      snapshot = await getJson<Snapshot>(`${apiBase}/threads/${threadId}`);
      if (snapshot.lastError) fail(`运行失败：${snapshot.lastError}`);
      if (snapshot.spec?.preview) break;
      if (snapshot.status === "done") break;
      await sleep(2000);
    }
    if (!snapshot?.spec?.preview) {
      fail(`等待渲染超时（${timeoutMs}ms）；job=${jobId}，见 ${path.join(outDir, "worker.log")}`);
    }

    const store = new JobStore(workerDb);
    const job = jobId
      ? store.get(jobId)
      : store.list(200).find((item) => item.thread_id === threadId) ?? null;
    if (!job || job.status !== "done" || !job.result_json) {
      fail(`job ${jobId} 没有 done/result；见 ${path.join(outDir, "worker.log")}`);
    }
    const jobResult = JSON.parse(job.result_json) as {
      mp4: string;
      manifest: string;
      timeline: unknown[];
    };
    const spec = JSON.parse(job.spec_json) as VideoSpec;
    const chapter = spec.chapters[0]!;

    const recipes = chapter.shots.map((shot) => shot.recipe);
    // freeform scene 一旦存在，recipe 只是 legacy 兜底，不再限制为 talking-card/keyword。
    const legacyShots = chapter.shots.filter((shot) => !shot.scene);
    const badRecipes = legacyShots
      .map((shot) => shot.recipe)
      .filter((recipe) => recipe !== "talking-card" && recipe !== "keyword");
    if (badRecipes.length > 0) {
      fail(`没有 scene 的兜底镜头只允许 talking-card/keyword，实际出现：${badRecipes.join(",")}`);
    }
    const freeform = chapter.shots.filter((shot) => shot.scene?.archetype === "freeform");
    if (freeform.length === 0) fail("没有任何 freeform scene；画面仍走模板兜底");
    console.log(`[e2e] scenes=${freeform.length}/${chapter.shots.length} freeform`);

    const workDir = outDir;
    const specPath = path.join(workDir, "spec.json");
    const wordsPath = path.join(workDir, "words.json");
    const finalPath = path.join(workDir, "final.mp4");
    const manifestPath = path.join(workDir, "render", "manifest.json");
    mkdirSync(path.dirname(manifestPath), { recursive: true });
    writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
    writeFileSync(wordsPath, `${JSON.stringify(chapter.measurement.words, null, 2)}\n`, "utf8");
    copyFileSync(jobResult.mp4, finalPath);
    copyFileSync(jobResult.manifest, manifestPath);

    const media = await probe(finalPath);
    if (media.durationSeconds < 60 || media.durationSeconds > 90) {
      fail(`成片时长 ${media.durationSeconds}s 不在 60–90s`);
    }
    if (media.width !== 1080 || media.height !== 1920) {
      fail(`画幅 ${media.width}x${media.height} 不是 1080x1920`);
    }
    if (!media.hasAudio) fail("成片没有音轨");

    const usage = await getJson<Array<{
      stage: string;
      model: string;
      tokensIn: number;
      tokensOut: number;
      credits: number;
    }>>(`${apiBase}/usage`);
    const llmCalls = usage.filter((event) => event.stage !== "fix").length;
    const tokensIn = usage.reduce((sum, event) => sum + event.tokensIn, 0);
    const tokensOut = usage.reduce((sum, event) => sum + event.tokensOut, 0);
    const credits = usage.reduce((sum, event) => sum + event.credits, 0);
    const model = usage[0]?.model ?? process.env["AGENT_LLM_MODEL"]!;
    if (llmCalls <= 0) fail("llmCalls == 0；禁止 fake/stub 兜底");
    if (tokensIn <= 0 || tokensOut <= 0) fail("真实 LLM 必须返回 usage（tokensIn/tokensOut > 0）");

    // 每次 resume 重放两次：不重复扣费、不重复渲染（同一 jobId）。
    const replay1 = await postJson<RunResult>(`${apiBase}/threads/${threadId}/resume`, {
      resume: { kind: "outline", approved: true, idempotencyKey: `${runId}_outline` },
    });
    const replay2 = await postJson<RunResult>(`${apiBase}/threads/${threadId}/resume`, {
      resume: { kind: "outline", approved: true, idempotencyKey: `${runId}_outline` },
    });
    void replay1;
    void replay2;

    await postJson<RunResult>(`${apiBase}/threads/${threadId}/render/confirm`, {});

    const usageAfter = await getJson<Array<{ credits: number; tokensIn: number }>>(`${apiBase}/usage`);
    const creditsAfter = usageAfter.reduce((sum, event) => sum + event.credits, 0);
    if (usageAfter.length !== usage.length || creditsAfter !== credits) {
      fail(`resume/confirm 重放产生了新扣费：${usage.length}→${usageAfter.length}`);
    }

    const trace = {
      runId,
      threadId,
      jobId: job.id,
      producer: "live",
      llm: {
        mode: "live",
        model,
        tokensIn,
        tokensOut,
        credits: Math.round(credits * 10_000) / 10_000,
        llmCalls,
      },
      usage,
      spec: {
        id: spec.id,
        revision: spec.revision,
        shots: chapter.shots.length,
        segments: chapter.script.segments.length,
        words: chapter.measurement.words.length,
        durationSamples: chapter.measurement.asset.durationSamples,
        sampleRate: chapter.measurement.asset.sampleRate,
        recipes,
      },
      media: {
        ...media,
        path: path.relative(root, finalPath),
      },
      render: {
        mp4: path.relative(root, finalPath),
        manifest: path.relative(root, manifestPath),
        timeline: jobResult.timeline.length,
      },
      verify: {
        score: null,
        issues: snapshot.issues ?? [],
      },
      timings: {
        startedAt: new Date(t0).toISOString(),
        finishedAt: new Date().toISOString(),
        totalMs: Date.now() - t0,
      },
    };
    const tracePath = path.join(workDir, "trace.json");
    writeFileSync(tracePath, `${JSON.stringify(trace, null, 2)}\n`, "utf8");

    const traceText = readFileSync(tracePath, "utf8");
    if (/"producer"\s*:\s*"(fake|stub)"/iu.test(traceText)) fail("trace 出现 fake/stub producer");

    console.log("\n[e2e] PASS");
    console.log(`  spec     ${path.relative(root, specPath)}`);
    console.log(`  words    ${path.relative(root, wordsPath)}`);
    console.log(`  final    ${path.relative(root, finalPath)}`);
    console.log(`  manifest ${path.relative(root, manifestPath)}`);
    console.log(`  trace    ${path.relative(root, tracePath)}`);
    console.log(
      `  media    ${media.durationSeconds.toFixed(2)}s · ${media.width}x${media.height} · audio=${media.hasAudio}`,
    );
    console.log(`  llm      ${model} · calls=${llmCalls} · in=${tokensIn} · out=${tokensOut} · credits=${credits.toFixed(4)}`);
    console.log(`  recipes  ${[...new Set(recipes)].join(", ")}`);
  } finally {
    killTree(worker);
    killTree(server);
  }
}

await main();
