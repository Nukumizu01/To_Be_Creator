#!/usr/bin/env tsx
/**
 * M1 真实 LLM 自主 E2E（beats 链路）。
 *
 * 与 `m1-e2e.ts` 的区别：
 * - 不使用 ScriptedPlanner，也不种 fixture spec；
 * - Director 用真实 LLM（apps/agent/.env 的 OpenCode Go 配置）自己选工具；
 * - TTS 走 RuntimeTtsTool → GSV firefly 9880；align 走 HttpAlignTool → 8787；
 * - starboard / still gate / video 走真实 Remotion ports；
 * - verify.video 走 RuntimeVerifyTool（真实机检，不用 FakeVerifyTool）。
 *
 * 输出：`apps/agent/out/m1-e2e-llm/`
 *   artifacts/ trace.json spec.json words.json voice.wav
 *   storyboard/ stills/ verify-stills.json verify-video.json
 *   final.mp4 metrics.json
 */

import { copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contentHash, type VideoSpec } from "@video/spec";
import { probe, type AssetResolver } from "@video/render";
import {
  DIRECTOR_SYSTEM_PROMPT,
  HttpAlignTool,
  LlmDirectorPlanner,
  MockLedger,
  RuntimeTtsTool,
  RuntimeVerifyTool,
  createAgentDeps,
  createDirectorRuntime,
  requireChatModelFromEnv,
  type AlignRequest,
  type AlignResult,
  type AlignTool,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type ChatModel,
  type DirectorPlanner,
  type DirectorRunResult,
  type PlannerDecision,
  type PlannerInput,
  type TtsSynthesizeRequest,
  type TtsSynthesizeResult,
  type TtsTool,
  type VerifyRunRequest,
  type VerifyResult,
  type VerifyTool,
} from "../src/index.js";
import {
  collectRenderExecution,
  createRenderPorts,
  ensureRenderDirs,
  writeArtifactDumps,
  type RenderDirs,
  type RenderTiming,
} from "./m1-e2e-support.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = resolve(HERE, "..");
const DEFAULT_OUT = join(AGENT_DIR, "out", "m1-e2e-llm");
const DEFAULT_TTS_BASE_URL = "http://127.0.0.1:9880";
const DEFAULT_ALIGN_BASE_URL = "http://127.0.0.1:8787";
const USER_INPUT =
  "做一条 60 秒视频，讲为什么天空是蓝的。口吻清晰，面向普通观众。正文控制在 240 字左右，TTS 后不超过 65 秒。";

interface CliOptions {
  check: boolean;
  help: boolean;
  outDir: string;
}

interface LlmUsageSummary {
  calls: number;
  chargedCalls: number;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  credits: number;
  platformCostUsd: number;
  wallMs: number;
  byNode: Record<string, { calls: number; tokensIn: number; tokensOut: number }>;
}

interface LlmE2EMetrics {
  ok: boolean;
  generatedAt: string;
  pipelineOnly: false;
  agentGenerated: true;
  input: { userInput: string; generation: "beats"; planSource: "llm" };
  llm: LlmUsageSummary;
  director: {
    runId: string;
    status: string;
    stopReason: string;
    toolCalls: number;
    steps: number;
    llmCalls: number;
    ttsSeconds: number;
    renderFrames: number;
    tracePath: string;
    tools: string[];
    finalSummary: string | null;
    warnings: string[];
  };
  tts: {
    wallMs: number;
    calls: number;
    segments: number;
    assetId: string | null;
    wavPath: string | null;
    sampleRate: number | null;
    durationSamples: number | null;
    durationSec: number | null;
  };
  align: {
    wallMs: number;
    calls: number;
    words: number;
    partial: boolean | null;
    checks: unknown;
    warnings: string[];
    errors: string[];
    wordsPath: string | null;
  };
  spec: {
    path: string | null;
    id: string | null;
    hash: string | null;
    durationSec: number | null;
    durationInFrames: number | null;
    shots: number | null;
  };
  storyboard: {
    pass: boolean;
    shots: number;
    stills: number;
    blockDistribution: Record<string, number>;
    anchorPassRate: number;
    anchorMinPct: number | null;
    manifestPath: string;
    stillsDir: string;
  };
  verifyStills: {
    pass: boolean;
    errors: number;
    warns: number;
    gatePath: string;
  };
  verifyVideo: {
    pass: boolean;
    errors: number;
    warns: number;
    gatePath: string;
  };
  render: {
    frames: number;
    wallMs: number;
    finalPath: string;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    sizeBytes: number | null;
    renderedShots: number | null;
    cachedShots: number | null;
  };
  timing: {
    totalWallMs: number;
    directorRunWallMs: number;
    llmWallMs: number;
    ttsWallMs: number;
    alignWallMs: number;
    storyboardStillWallMs: number;
    renderVideoWallMs: number;
  };
  paths: {
    outDir: string;
    artifactsDir: string;
    tracePath: string;
    specPath: string | null;
    wordsPath: string | null;
    voicePath: string | null;
    finalMp4: string;
    metricsPath: string;
  };
  error?: { code: string; message: string; stack?: string };
}

interface MediaCapture {
  voiceFile: string | null;
  voicePublicFile: string;
}

interface TtsCapture {
  wallMs: number;
  calls: number;
  segments: number;
}

interface AlignCapture {
  wallMs: number;
  calls: number;
  last: AlignResult | null;
}

class TimingChatModel implements ChatModel {
  readonly id: string;
  calls = 0;
  wallMs = 0;

  constructor(private readonly inner: ChatModel) {
    this.id = inner.id;
  }

  async complete<T>(request: ChatCompletionRequest<T>): Promise<ChatCompletionResponse<T>> {
    const started = Date.now();
    try {
      return await this.inner.complete(request);
    } finally {
      this.calls += 1;
      this.wallMs += Date.now() - started;
    }
  }
}

class CapturingTtsTool implements TtsTool {
  readonly capture: TtsCapture = { wallMs: 0, calls: 0, segments: 0 };

  constructor(private readonly inner: TtsTool) {}

  async synthesize(request: TtsSynthesizeRequest): Promise<TtsSynthesizeResult> {
    const started = Date.now();
    try {
      return await this.inner.synthesize(request);
    } finally {
      this.capture.wallMs += Date.now() - started;
      this.capture.calls += 1;
      this.capture.segments += request.segments.length;
    }
  }
}

class CapturingAlignTool implements AlignTool {
  readonly capture: AlignCapture = { wallMs: 0, calls: 0, last: null };

  constructor(
    private readonly inner: AlignTool,
    private readonly onWav: (wavPath: string) => void,
  ) {}

  async align(request: AlignRequest): Promise<AlignResult> {
    this.onWav(request.wavPath);
    const started = Date.now();
    try {
      const result = await this.inner.align(request);
      this.capture.last = result;
      return result;
    } finally {
      this.capture.wallMs += Date.now() - started;
      this.capture.calls += 1;
    }
  }
}

class LoggingPlanner implements DirectorPlanner {
  readonly id: string;

  constructor(private readonly inner: DirectorPlanner) {
    this.id = inner.id;
  }

  async decide(input: PlannerInput): Promise<PlannerDecision | null> {
    const decision = await this.inner.decide(input);
    if (decision) {
      console.log(
        `[director] loop ${input.loopIndex} → ${decision.tool}${decision.rationale ? `（${decision.rationale}）` : ""}`,
      );
    } else {
      console.log(`[director] loop ${input.loopIndex} → <stop>`);
    }
    return decision;
  }
}

const LLM_DIRECTOR_SYSTEM = `${DIRECTOR_SYSTEM_PROMPT}

当前任务使用 beats 生成链路（AGENT_GENERATION=beats），不要使用 shots.plan。
请按下面的阶段推进；每轮仍然只选一个工具，并根据 project.get_state / 上一步结果决定是否继续：

1. skill.load {name:"video-production"}
2. brief.write {topic, durationSec, tone, audience, expectedRevision:null}
3. outline.write {expectedRevision:null}
4. script.write {expectedRevision:null}
5. tts.synthesize {expectedRevision:null}
6. align.run {expectedRevision:null}
7. skill.load {name:"motion-director"}
8. beats.write {expectedRevision:null}
9. shotPlan.write {expectedRevision:null}
10. scenePlan.write {expectedRevision:null}
11. spec.resolve {expectedRevision:null}
12. spec.validate {expectedRevision:null}
13. render.storyboard {expectedRevision:null}
14. verify.stills {expectedRevision:null}
15. render.video {expectedRevision:null, scale:1}
16. verify.video {expectedRevision:null}
17. finish {verdict:"completed", summary:"...", confirmedByUser:false}

写 artifact 前的首写用 expectedRevision:null；重写时先 project.get_state 读最新 revision。
工具失败时读 code / message / nextActions，改路径或修正入参；不要原样重复 3 次。
不要提前 finish；finish 前必须 verify.video pass。用户输入已经包含主题/时长/口吻/受众，不需要 ask_user。`;

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { check: false, help: false, outDir: DEFAULT_OUT };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--check":
      case "--dry-run":
        options.check = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--out": {
        const value = argv[++index];
        if (!value) throw new Error("--out 需要路径");
        options.outDir = resolve(value);
        break;
      }
      default:
        throw new Error(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  return options;
}

function usage(): string {
  return [
    "m1-e2e-llm.ts — M1 真实 LLM 自主 E2E（beats 链路）",
    "",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e-llm.ts --check",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e-llm.ts",
    "",
    "可选：",
    "  --out <dir>  默认 apps/agent/out/m1-e2e-llm",
  ].join("\n");
}

function makeDirs(outDir: string): RenderDirs {
  return {
    outDir,
    storeDir: join(outDir, "store"),
    publicDir: join(outDir, "public"),
    storyboardDir: join(outDir, "storyboard"),
    stillsDir: join(outDir, "stills"),
    cacheDir: join(outDir, "cache"),
    renderDir: join(outDir, "render"),
  };
}

function errorCodeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code: unknown }).code);
  }
  return "E2E_LLM_ERROR";
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeLlm(
  model: TimingChatModel,
  ledger: MockLedger,
): LlmUsageSummary {
  const events = ledger.listEvents().filter((event) => event.reason === "llm");
  const byNode: Record<string, { calls: number; tokensIn: number; tokensOut: number }> = {};
  let tokensIn = 0;
  let tokensOut = 0;
  let platformCostUsd = 0;

  for (const event of events) {
    tokensIn += event.tokensIn;
    tokensOut += event.tokensOut;
    platformCostUsd += event.platformCostUsd;
    const node = byNode[event.node] ?? { calls: 0, tokensIn: 0, tokensOut: 0 };
    node.calls += 1;
    node.tokensIn += event.tokensIn;
    node.tokensOut += event.tokensOut;
    byNode[event.node] = node;
  }

  return {
    calls: model.calls,
    chargedCalls: events.length,
    tokensIn,
    tokensOut,
    tokensTotal: tokensIn + tokensOut,
    credits: ledger.totalCredits,
    platformCostUsd,
    wallMs: model.wallMs,
    byNode,
  };
}

function checkConfig(options: CliOptions): void {
  requireChatModelFromEnv();
  const model = requireChatModelFromEnv();
  const report = {
    ok: true,
    mode: "check",
    outDir: options.outDir,
    generation: "beats",
    userInput: USER_INPUT,
    llm: { model: model.id, baseUrl: process.env["AGENT_LLM_BASE_URL"] ?? null },
    tts: process.env["AGENT_TTS_BASE_URL"] ?? DEFAULT_TTS_BASE_URL,
    align: process.env["AGENT_ALIGN_BASE_URL"] ?? DEFAULT_ALIGN_BASE_URL,
  };
  console.log(JSON.stringify(report, null, 2));
}

async function writeFailureMetrics(options: {
  outDir: string;
  error: unknown;
  runtime: ReturnType<typeof createDirectorRuntime> | null;
  result: DirectorRunResult | null;
  model: TimingChatModel | null;
  ledger: MockLedger;
  tts: CapturingTtsTool;
  align: CapturingAlignTool;
  directorRunWallMs: number;
  totalWallMs: number;
}): Promise<string> {
  const {
    outDir,
    error,
    runtime,
    result,
    model,
    ledger,
    tts,
    align,
    directorRunWallMs,
    totalWallMs,
  } = options;
  mkdirSync(outDir, { recursive: true });
  const artifactsDir = runtime ? await writeArtifactDumps(runtime, outDir) : join(outDir, "artifacts");
  const tracePath = join(outDir, "trace.json");
  if (result) {
    writeFileSync(
      tracePath,
      `${JSON.stringify({ runId: result.runId, status: result.status, trace: result.trace }, null, 2)}\n`,
      "utf8",
    );
  }

  const metricsPath = join(outDir, "metrics.json");
  const metrics = {
    ok: false,
    generatedAt: new Date().toISOString(),
    pipelineOnly: false,
    agentGenerated: true,
    input: { userInput: USER_INPUT, generation: "beats", planSource: "llm" },
    llm: model ? summarizeLlm(model, ledger) : null,
    director: result
      ? {
          runId: result.runId,
          status: result.status,
          stopReason: result.stopReason,
          toolCalls: result.budget.toolCalls,
          steps: result.budget.steps,
          llmCalls: result.budget.llmCalls,
          ttsSeconds: result.budget.ttsSeconds,
          renderFrames: result.budget.renderFrames,
          tracePath,
          tools: result.trace.filter((event) => event.tool !== null).map((event) => event.tool as string),
          finalSummary: result.finalSummary,
          warnings: result.warnings,
        }
      : null,
    tts: {
      wallMs: tts.capture.wallMs,
      calls: tts.capture.calls,
      segments: tts.capture.segments,
    },
    align: {
      wallMs: align.capture.wallMs,
      calls: align.capture.calls,
      words: align.capture.last?.words.length ?? 0,
      partial: align.capture.last?.partial ?? null,
      checks: align.capture.last?.checks ?? null,
      warnings: align.capture.last?.warnings ?? [],
      errors: align.capture.last?.errors ?? [],
    },
    timing: {
      totalWallMs,
      directorRunWallMs,
      llmWallMs: model?.wallMs ?? 0,
      ttsWallMs: tts.capture.wallMs,
      alignWallMs: align.capture.wallMs,
    },
    paths: {
      outDir,
      artifactsDir,
      tracePath,
      metricsPath,
    },
    error: {
      code: errorCodeOf(error),
      message: errorMessageOf(error),
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    },
  };
  writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  return metricsPath;
}

function tcpReachable(url: string, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolveReachable) => {
    const parsed = new URL(url);
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
    const socket = createConnection({ host: parsed.hostname, port });
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveReachable(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function assertServices(ttsUrl: string, alignUrl: string): Promise<void> {
  const [ttsOk, alignOk] = await Promise.all([
    tcpReachable(ttsUrl),
    tcpReachable(alignUrl),
  ]);
  const failures: string[] = [];
  if (!ttsOk) failures.push(`TTS ${ttsUrl}`);
  if (!alignOk) failures.push(`align ${alignUrl}`);
  if (failures.length > 0) {
    const error = new Error(
      `服务不可达 [SERVICE_UNREACHABLE]: ${failures.join(" / ")}；请先启动服务，禁止用占位媒体伪造 real-llm`,
    );
    (error as Error & { code: string }).code = "SERVICE_UNREACHABLE";
    throw error;
  }
}

async function run(options: CliOptions): Promise<void> {
  const totalStartedAt = Date.now();
  const outDir = options.outDir;
  const ttsBaseUrl = process.env["AGENT_TTS_BASE_URL"] ?? DEFAULT_TTS_BASE_URL;
  const alignBaseUrl = process.env["AGENT_ALIGN_BASE_URL"] ?? DEFAULT_ALIGN_BASE_URL;

  // 自主 run 必须从空 store 开始；否则上一轮的 brief/outline revision 会让首写冲突。
  rmSync(outDir, { recursive: true, force: true });
  const dirs = makeDirs(outDir);
  ensureRenderDirs(dirs);
  mkdirSync(join(dirs.publicDir, "assets"), { recursive: true });

  process.env["AGENT_GENERATION"] = "beats";

  const baseModel = requireChatModelFromEnv();
  const model = new TimingChatModel(baseModel);
  const ledger = new MockLedger({ initialBalance: 1_000_000 });

  const media: MediaCapture = {
    voiceFile: null,
    voicePublicFile: join(dirs.publicDir, "assets", "voice.wav"),
  };
  const assets: AssetResolver = (assetId) => {
    if (!media.voiceFile) {
      throw new Error(`AssetResolver：voice wav 尚未就绪（${assetId}）`);
    }
    return { src: "assets/voice.wav", file: media.voiceFile };
  };

  const tts = new CapturingTtsTool(
    new RuntimeTtsTool({
      baseUrl: ttsBaseUrl,
      cacheDir: join(outDir, "tts-cache"),
      profile: "firefly",
      sampleRate: 32_000,
    }),
  );
  const align = new CapturingAlignTool(
    new HttpAlignTool({ baseUrl: alignBaseUrl }),
    (wavPath) => {
      media.voiceFile = wavPath;
      mkdirSync(dirname(media.voicePublicFile), { recursive: true });
      copyFileSync(wavPath, media.voicePublicFile);
      console.log(`[align] voice wav → ${media.voicePublicFile}`);
    },
  );
  const verify = new RuntimeVerifyTool({ outDir: join(outDir, "verify-video") });

  const deps = createAgentDeps({
    model,
    ledger,
    tools: { tts, align, verify },
    assetDir: join(outDir, "agent-assets"),
  });

  const { ports, timing } = createRenderPorts({ assets, dirs, logPrefix: "[llm]" });
  const runId = `m1llm_${Date.now()}`;
  const planner = new LoggingPlanner(
    new LlmDirectorPlanner({
      model,
      ledger,
      threadId: runId,
      system: LLM_DIRECTOR_SYSTEM,
    }),
  );
  const runtime = createDirectorRuntime({
    deps,
    storeRoot: dirs.storeDir,
    planner,
    ports,
    projectId: "p_m1_e2e_llm",
    runId,
    generation: "beats",
    throwOnError: false,
  });

  let result: DirectorRunResult | null = null;
  let directorRunWallMs = 0;

  try {
    console.log(`[llm] ${baseModel.id}`);
    console.log(`[tts] ${ttsBaseUrl} / [align] ${alignBaseUrl}`);
    console.log(`[input] ${USER_INPUT}`);

    // 服务不可达时在烧 LLM 之前失败；不会进入 Director loop。
    await assertServices(ttsBaseUrl, alignBaseUrl);

    const runStartedAt = Date.now();
    result = await runtime.run({ userInput: USER_INPUT });
    directorRunWallMs = Date.now() - runStartedAt;

    console.log(`[director] status=${result.status} stopReason=${result.stopReason}`);
    if (result.lastResult) {
      console.log(`[director] lastResult=${result.lastResult.tool} ok=${result.lastResult.ok} ${result.lastResult.code ?? ""} ${result.lastResult.summary}`);
    }

    if (result.stopReason !== "completed" && result.stopReason !== "completed_with_warnings") {
      throw new Error(
        `Director 未完成 [${result.lastResult?.code ?? "DIRECTOR_STOPPED"}] stopReason=${result.stopReason}: ${result.lastResult?.summary ?? result.finalSummary ?? "no result"}`,
      );
    }
    if (result.lastResult?.tool !== "finish") {
      throw new Error(
        `Director 未 finish [DIRECTOR_NO_FINISH]: lastResult=${result.lastResult?.tool ?? "null"}`,
      );
    }

    const specFound = await runtime.store.latest("spec");
    const audioFound = await runtime.store.latest("audio");
    const wordsFound = await runtime.store.latest("words");
    const verifyVideoFound = await runtime.store.latest("verifyVideo");
    const verifyVideo = verifyVideoFound?.content as
      | { pass?: boolean; errors?: unknown[]; warns?: unknown[] }
      | undefined;
    if (verifyVideo?.pass !== true) {
      throw new Error(
        `verify.video 未通过 [VERIFY_BLOCKED]: ${(verifyVideo?.errors ?? [])
          .map((issue) =>
            typeof issue === "object" && issue && "message" in issue
              ? String(issue.message)
              : String(issue),
          )
          .join(" | ") || "missing verifyVideo"}`,
      );
    }

    const artifactsDir = await writeArtifactDumps(runtime, outDir);
    const spec = specFound?.content as VideoSpec | undefined;
    if (!spec) throw new Error("缺少 spec artifact（不伪造成片）");
    const specPath = join(outDir, "spec.json");
    writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");

    const audio = audioFound?.content as
      | {
          assetId?: string;
          wavPath?: string;
          sampleRate?: number;
          durationSamples?: number;
          segments?: unknown[];
        }
      | undefined;
    if (!audio?.wavPath || !existsSync(audio.wavPath)) {
      throw new Error("缺少真实 TTS 整轨 wav（不伪造音频）");
    }
    const voicePath = join(outDir, "voice.wav");
    copyFileSync(audio.wavPath, voicePath);

    const wordsContent = wordsFound?.content as
      | { words?: unknown[]; sampleRate?: number }
      | undefined;
    const wordsPath = join(outDir, "words.json");
    writeFileSync(
      wordsPath,
      `${JSON.stringify(
        {
          sampleRate: wordsContent?.sampleRate ?? audio.sampleRate ?? 32_000,
          checks: align.capture.last?.checks ?? null,
          warnings: align.capture.last?.warnings ?? [],
          errors: align.capture.last?.errors ?? [],
          words: wordsContent?.words ?? [],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const execution = await collectRenderExecution({ runtime, result, dirs, timing });
    const verifyVideoPath = join(outDir, "verify-video.json");
    writeFileSync(verifyVideoPath, `${JSON.stringify(verifyVideo, null, 2)}\n`, "utf8");
    const videoInfo = await probe(execution.finalPath);
    const durationSamples = audio.durationSamples ?? null;
    const sampleRate = audio.sampleRate ?? null;

    const metrics: LlmE2EMetrics = {
      ok: true,
      generatedAt: new Date().toISOString(),
      pipelineOnly: false,
      agentGenerated: true,
      input: { userInput: USER_INPUT, generation: "beats", planSource: "llm" },
      llm: summarizeLlm(model, ledger),
      director: {
        runId: result.runId,
        status: result.status,
        stopReason: result.stopReason,
        toolCalls: result.budget.toolCalls,
        steps: result.budget.steps,
        llmCalls: result.budget.llmCalls,
        ttsSeconds: result.budget.ttsSeconds,
        renderFrames: result.budget.renderFrames,
        tracePath: execution.tracePath,
        tools: result.trace.filter((event) => event.tool !== null).map((event) => event.tool as string),
        finalSummary: result.finalSummary,
        warnings: result.warnings,
      },
      tts: {
        wallMs: tts.capture.wallMs,
        calls: tts.capture.calls,
        segments: audio.segments?.length ?? tts.capture.segments,
        assetId: audio.assetId ?? null,
        wavPath: voicePath,
        sampleRate,
        durationSamples,
        durationSec:
          durationSamples !== null && sampleRate !== null ? durationSamples / sampleRate : null,
      },
      align: {
        wallMs: align.capture.wallMs,
        calls: align.capture.calls,
        words: align.capture.last?.words.length ?? wordsContent?.words?.length ?? 0,
        partial: align.capture.last?.partial ?? null,
        checks: align.capture.last?.checks ?? null,
        warnings: align.capture.last?.warnings ?? [],
        errors: align.capture.last?.errors ?? [],
        wordsPath,
      },
      spec: {
        path: specPath,
        id: spec.id,
        hash: contentHash(spec),
        durationSec:
          spec.chapters[0]?.measurement.asset.durationSamples !== undefined &&
          spec.chapters[0]?.measurement.asset.sampleRate !== undefined
            ? spec.chapters[0].measurement.asset.durationSamples /
              spec.chapters[0].measurement.asset.sampleRate
            : null,
        durationInFrames: spec.chapters[0]?.shots.reduce(
          (sum, shot) => sum + shot.durationInFrames,
          0,
        ) ?? null,
        shots: spec.chapters[0]?.shots.length ?? null,
      },
      storyboard: {
        pass: execution.manifest.pass,
        shots: execution.manifest.shots.length,
        stills: execution.stillCount,
        blockDistribution: execution.blockDistribution,
        anchorPassRate: execution.anchorPassRate,
        anchorMinPct: execution.anchorMinPct,
        manifestPath: execution.manifestPath,
        stillsDir: dirs.stillsDir,
      },
      verifyStills: {
        pass: execution.stillGate.pass === true,
        errors: (execution.stillGate.errors ?? []).length,
        warns: (execution.stillGate.warns ?? []).length,
        gatePath: execution.verifyStillsPath,
      },
      verifyVideo: {
        pass: verifyVideo.pass === true,
        errors: (verifyVideo.errors ?? []).length,
        warns: (verifyVideo.warns ?? []).length,
        gatePath: verifyVideoPath,
      },
      render: {
        frames: execution.renderManifest.frames ?? videoInfo.videoFrames ?? 0,
        wallMs: timing.renderVideoWallMs,
        finalPath: execution.finalPath,
        durationSeconds: videoInfo.durationSeconds,
        width: videoInfo.width,
        height: videoInfo.height,
        fps: spec.size.fps,
        sizeBytes: statSync(execution.finalPath).size,
        renderedShots: execution.renderedShots,
        cachedShots: execution.cachedShots,
      },
      timing: {
        totalWallMs: Date.now() - totalStartedAt,
        directorRunWallMs,
        llmWallMs: model.wallMs,
        ttsWallMs: tts.capture.wallMs,
        alignWallMs: align.capture.wallMs,
        storyboardStillWallMs: timing.storyboardStillWallMs,
        renderVideoWallMs: timing.renderVideoWallMs,
      },
      paths: {
        outDir,
        artifactsDir,
        tracePath: execution.tracePath,
        specPath,
        wordsPath,
        voicePath,
        finalMp4: execution.finalPath,
        metricsPath: join(outDir, "metrics.json"),
      },
    };

    const metricsPath = join(outDir, "metrics.json");
    writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
    printSummary(metrics);
  } catch (error) {
    const metricsPath = await writeFailureMetrics({
      outDir,
      error,
      runtime,
      result,
      model,
      ledger,
      tts,
      align,
      directorRunWallMs,
      totalWallMs: Date.now() - totalStartedAt,
    });
    console.error(`\nM1 LLM E2E FAILED: [${errorCodeOf(error)}] ${errorMessageOf(error)}\n`);
    console.error(`失败记录：${metricsPath}`);
    process.exitCode = 1;
  }
}

function printSummary(metrics: LlmE2EMetrics): void {
  console.log(
    [
      "",
      "=== M1 LLM E2E ===",
      `llm         ${metrics.llm.calls} calls / ${metrics.llm.tokensTotal} tokens / ${(metrics.llm.wallMs / 1000).toFixed(1)}s`,
      `director    ${metrics.director.status} / ${metrics.director.toolCalls} tools / ${metrics.director.steps} steps`,
      `tools       ${metrics.director.tools.join(" → ")}`,
      `tts         ${(metrics.tts.wallMs / 1000).toFixed(1)}s / ${metrics.tts.segments} 段 / ${(metrics.tts.durationSec ?? 0).toFixed(3)}s`,
      `align       ${(metrics.align.wallMs / 1000).toFixed(1)}s / ${metrics.align.words} words / partial=${String(metrics.align.partial)}`,
      `storyboard  pass=${metrics.storyboard.pass} shots=${metrics.storyboard.shots} stills=${metrics.storyboard.stills}`,
      `verify      stills=${metrics.verifyStills.pass} video=${metrics.verifyVideo.pass}`,
      `render      ${metrics.render.frames} frames / ${(metrics.timing.renderVideoWallMs / 1000).toFixed(1)}s`,
      `total wall  ${(metrics.timing.totalWallMs / 1000).toFixed(1)}s`,
      `final       ${metrics.render.finalPath}`,
      `metrics     ${metrics.paths.metricsPath}`,
      `pipelineOnly ${String(metrics.pipelineOnly)} / agentGenerated ${String(metrics.agentGenerated)}`,
      "",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(errorMessageOf(error));
    console.error(usage());
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }
  if (options.check) {
    try {
      checkConfig(options);
    } catch (error) {
      console.error(`配置校验失败：${errorMessageOf(error)}`);
      process.exitCode = 1;
    }
    return;
  }
  await run(options);
}

await main();
