#!/usr/bin/env tsx
/**
 * M1 端到端收口脚本（Director ports → render.storyboard → verify.stills → render.video）。
 *
 * 输入：`packages/spec/fixtures/valid/spec-scene-60s.json`（1 章 / 21 镜 / 6 个 M1 block / 60s）。
 * 输出：`apps/agent/out/m1-e2e/`
 *   - storyboard/manifest.json   storyboard@1 manifest
 *   - stills/*.png               每镜 3 张静帧（21 × 3 = 63）
 *   - verify-stills.json         verify.stills 的 GateResult
 *   - final.mp4                  成片
 *   - metrics.json               时长 / 镜头 / block 分布 / anchor / 耗时 / 路径
 *   - trace.json                 Director trace
 *
 * 重要：
 * - 默认不接真实 TTS / align。脚本会为 spec 的 audio assetId 生成 60s PCM16 / 32k / mono
 *   占位 wav（以及占位 BGM / logo），因此音频链是 **pipeline-only**，不能用于声称产品质量。
 * - 静帧与成片都是真实 Remotion 渲染；不伪造 still，也不伪造 verify.stills pass。
 * - 缺 assets / publicDir 会明确失败；storyboard 未 pass 或静帧门未过时不会渲染成片。
 *
 * 用法：
 *   pnpm --filter @video/agent tsx scripts/m1-e2e.ts --check
 *   pnpm --filter @video/agent tsx scripts/m1-e2e.ts
 *   pnpm --filter @video/agent tsx scripts/m1-e2e.ts --audio D:\path\real-60s.wav
 *   pnpm --filter @video/agent tsx scripts/m1-e2e.ts --real-media
 *
 * `--real-media`：使用 fixture 稿件走真实 GSV TTS（firefly）+ align 8787，得到真实
 * 60s 级整轨 wav / segments / words，再构建 timed Spec 并跑同一套渲染链路。
 * 输出目录默认 `apps/agent/out/m1-e2e-real/`，metrics 标记 `pipelineOnly: false`。
 */

import { existsSync, mkdirSync, readFileSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import {
  contentHash,
  parseSpec,
  resolveChapterShots,
  summarizeSpec,
  type Scene,
  type Shot,
  type VideoSpec,
} from "@video/spec";
import {
  buildStoryboardManifest,
  ffmpegPath,
  ffprobePath,
  probe,
  renderShotStill,
  runProject,
  specToProps,
  type AssetResolver,
  type ResolvedAsset,
  type RunResult,
  type StoryboardManifest,
} from "@video/render";
import {
  GsvClient,
  getVoiceProfile,
  resolveBaseParams,
  resolveVoiceProfile,
  synthesizeChapter,
  type ChapterSynthesisResult,
  type ResolvedVoiceProfile,
} from "@video/tts";
import {
  HttpAlignTool,
  createAgentDeps,
  createDirectorRuntime,
  ScriptedPlanner,
  writeWav,
  type AlignResult,
  type ChatModel,
  type DirectorPorts,
  type DirectorRunResult,
} from "../src/index.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT_DIR = resolve(HERE, "..");
const REPO_ROOT = resolve(AGENT_DIR, "..", "..");

const DEFAULT_SPEC = join(REPO_ROOT, "packages", "spec", "fixtures", "valid", "spec-scene-60s.json");
const DEFAULT_ASSETS_MANIFEST = join(REPO_ROOT, "packages", "spec", "fixtures", "assets.json");
const DEFAULT_OUT = join(AGENT_DIR, "out", "m1-e2e");
const DEFAULT_REAL_OUT = join(AGENT_DIR, "out", "m1-e2e-real");
const DEFAULT_TTS_BASE_URL = "http://127.0.0.1:9880";
const DEFAULT_ALIGN_BASE_URL = "http://127.0.0.1:8787";

const PLACEHOLDER_SAMPLE_RATE = 32_000;
const PLACEHOLDER_VOICE = "placeholder-voice-60s.wav";
const PLACEHOLDER_BGM = "placeholder-bgm-60s.wav";
const PLACEHOLDER_LOGO = "placeholder-logo.png";

interface CliOptions {
  check: boolean;
  help: boolean;
  realMedia: boolean;
  specPath: string;
  outDir: string;
  audioPath?: string;
  scale: number;
}

interface AudioPlan {
  file: string;
  relative: string;
  placeholder: boolean;
  source: "cli" | "assets-manifest" | "generated";
  reason: string;
}

interface E2EMetrics {
  ok: boolean;
  generatedAt: string;
  pipelineOnly: boolean;
  pipelineOnlyReason: string;
  spec: {
    path: string;
    id: string;
    schemaVersion: string;
    revision: number;
    hash: string;
    fps: number;
    durationInFrames: number;
    durationSec: number;
    chapters: number;
    shots: number;
    summary: unknown;
  };
  audio: {
    assetId: string;
    path: string;
    relative: string;
    placeholder: boolean;
    source: string;
    reason: string;
    sampleRate: number;
    samples: number;
    durationSec: number;
  };
  assets: {
    publicDir: string;
    audioAssetId: string;
    bgmAssetId: string | null;
    logoAssetId: string | null;
    bgmPlaceholder: boolean;
    logoPlaceholder: boolean;
  };
  storyboard: {
    pass: boolean;
    shots: number;
    stills: number;
    blockDistribution: Record<string, number>;
    anchorPassCount: number;
    anchorPassRate: number;
    anchorMinPct: number | null;
    manifestPath: string;
    stillsDir: string;
  };
  verifyStills: {
    pass: boolean;
    errors: number;
    warns: number;
    acceptedWithWarnings: boolean;
    gatePath: string;
    metrics: unknown;
  };
  render: {
    ok: boolean;
    requested: boolean;
    frames: number;
    wallMs: number;
    renderedShots: number | null;
    cachedShots: number | null;
    mp4Source: string | null;
    finalPath: string | null;
  };
  timing: {
    totalWallMs: number;
    storyboardStillWallMs: number;
    renderVideoWallMs: number;
  };
  director: {
    runId: string;
    status: string;
    stopReason: string;
    toolCalls: number;
    steps: number;
    tracePath: string;
    tools: string[];
  };
  paths: {
    outDir: string;
    storeDir: string;
    storyboardDir: string;
    stillsDir: string;
    verifyStills: string;
    finalMp4: string | null;
    metrics: string;
  };
  realMedia?: {
    tts: {
      wallMs: number;
      elapsedMs: number;
      synthElapsedMs: number;
      synthCalls: number;
      segmentCacheHits: number;
      httpCalls: number;
      wavPath: string;
      sampleRate: number;
      durationSamples: number;
      durationSec: number;
      segments: number;
      chapterKey: string;
      voiceProfileId: string;
      voiceVersion: string;
    };
    align: {
      wallMs: number;
      words: number;
      segments: number;
      checks: unknown;
      partial: boolean;
      warnings: string[];
      errors: string[];
    };
    specPath: string;
  };
  error?: { message: string; stack?: string };
}

const PLACEHOLDER_WARNING =
  "AUDIO/ASSET PLACEHOLDER：人声、BGM、logo 均为脚本生成的占位素材（pipeline-only），" +
  "只验证 Director ports → storyboard → still gate → render 链路，不代表真实配音/对齐质量。";

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    check: false,
    help: false,
    realMedia: false,
    specPath: DEFAULT_SPEC,
    outDir: DEFAULT_OUT,
    scale: 1,
  };
  let outProvided = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--check":
      case "--dry-run":
        options.check = true;
        break;
      case "--real-media":
        options.realMedia = true;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      case "--spec": {
        const value = argv[++index];
        if (!value) throw new Error("--spec 需要路径");
        options.specPath = resolve(value);
        break;
      }
      case "--out": {
        const value = argv[++index];
        if (!value) throw new Error("--out 需要路径");
        options.outDir = resolve(value);
        outProvided = true;
        break;
      }
      case "--audio": {
        const value = argv[++index];
        if (!value) throw new Error("--audio 需要 wav 路径");
        options.audioPath = resolve(value);
        break;
      }
      case "--scale": {
        const value = argv[++index];
        const parsed = value === undefined ? Number.NaN : Number(value);
        if (!Number.isFinite(parsed) || parsed < 0.25 || parsed > 1) {
          throw new Error("--scale 必须是 0.25–1 的数字");
        }
        options.scale = parsed;
        break;
      }
      default:
        throw new Error(`未知参数：${arg}（--help 查看用法）`);
    }
  }
  if (options.realMedia && !outProvided) {
    options.outDir = DEFAULT_REAL_OUT;
  }
  if (options.realMedia && options.audioPath) {
    throw new Error("--real-media 与 --audio 不能同时使用（真实模式会自己跑 TTS）");
  }
  return options;
}

function usage(): string {
  return [
    "m1-e2e.ts — M1 60s 端到端（pipeline-only 音频默认）",
    "",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e.ts --check         只校验配置",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e.ts                 占位音频链路",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e.ts --real-media    真实 TTS + align",
    "",
    "可选：",
    "  --spec <path>    默认 packages/spec/fixtures/valid/spec-scene-60s.json",
    "  --out <dir>      默认 apps/agent/out/m1-e2e（--real-media 时 m1-e2e-real）",
    "  --audio <wav>    真实 32k / mono / 60s 人声；不给则生成占位 wav",
    "  --scale <n>      render.video 入参 scale（当前实现只记录，不改画幅）",
    "  --real-media     调 GSV TTS firefly + align 8787，产出真实 wav/words",
  ].join("\n");
}

function readSpec(path: string): VideoSpec {
  if (!existsSync(path)) {
    throw new Error(`Spec 不存在：${path}`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  return parseSpec(raw);
}

function loadAssetsManifest(): Record<string, string> {
  if (!existsSync(DEFAULT_ASSETS_MANIFEST)) return {};
  const raw = JSON.parse(readFileSync(DEFAULT_ASSETS_MANIFEST, "utf8")) as unknown;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string") out[key] = value;
  }
  return out;
}

function publicRelative(publicDir: string, file: string): string {
  return relative(resolve(publicDir), resolve(file)).replace(/\\/g, "/");
}

/**
 * 所有素材都必须落在 publicDir 内：AssetResolver 的 src 是 `staticFile()` 相对路径，
 * ffmpeg 又能直接用 file 绝对路径。外部真实音频先复制进来，避免路径越界。
 */
function publishAsset(publicDir: string, source: string, name: string): string {
  const target = join(publicDir, "assets", name);
  if (resolve(source) !== resolve(target)) {
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
  }
  return target;
}

function makeAssetResolver(map: Map<string, ResolvedAsset>): AssetResolver {
  return (assetId: string) => {
    const resolved = map.get(assetId);
    if (!resolved) {
      throw new Error(`AssetResolver 没有 ${assetId} 的映射（不允许猜路径）`);
    }
    return resolved;
  };
}

function writeSineWav(file: string, sampleRate: number, samples: number, kind: "voice" | "bgm"): void {
  const pcm = new Int16Array(samples);
  if (kind === "voice") {
    // 低电平 220Hz 占位音，带 1Hz 包络；只为了有可测音频，不是配音。
    for (let index = 0; index < samples; index += 1) {
      const t = index / sampleRate;
      const envelope = 0.55 - 0.45 * Math.cos(2 * Math.PI * 1 * t);
      const value = 0.045 * Math.sin(2 * Math.PI * 220 * t) * envelope;
      pcm[index] = Math.round(value * 32_767);
    }
  }
  mkdirSync(dirname(file), { recursive: true });
  writeWav(file, pcm, sampleRate, 1);
}

/* ------------------------------------------------------------------ *
 * 最小 PNG 生成（占位 logo，避免额外依赖）
 * ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function writePlaceholderLogo(file: string): void {
  const width = 240;
  const height = 64;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(6, 9); // RGBA
  ihdr.writeUInt8(0, 10);
  ihdr.writeUInt8(0, 11);
  ihdr.writeUInt8(0, 12);

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (stride + 1);
    raw[row] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      raw[offset] = 0xff;
      raw[offset + 1] = 0xb0;
      raw[offset + 2] = 0x20;
      raw[offset + 3] = 0xff;
    }
  }

  const png = Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, png);
}

/* ------------------------------------------------------------------ *
 * 素材计划
 * ------------------------------------------------------------------ */

function prepareAudio(
  options: CliOptions,
  publicDir: string,
  audioAssetId: string,
  sampleRate: number,
  durationSamples: number,
): AudioPlan {
  const manifest = loadAssetsManifest();
  const relative = manifest[audioAssetId];

  if (options.audioPath) {
    if (!existsSync(options.audioPath)) {
      throw new Error(`--audio 文件不存在：${options.audioPath}`);
    }
    const file = publishAsset(publicDir, options.audioPath, "voice-60s.wav");
    return {
      file,
      relative: publicRelative(publicDir, file),
      placeholder: false,
      source: "cli",
      reason: "显式 --audio",
    };
  }

  if (relative) {
    const source = resolve(REPO_ROOT, "packages", "spec", "fixtures", relative);
    if (existsSync(source)) {
      const file = publishAsset(publicDir, source, "voice-60s.wav");
      return {
        file,
        relative: publicRelative(publicDir, file),
        placeholder: false,
        source: "assets-manifest",
        reason: `packages/spec/fixtures/assets.json → ${relative}`,
      };
    }
  }

  const file = join(publicDir, "assets", PLACEHOLDER_VOICE);
  writeSineWav(file, sampleRate, durationSamples, "voice");
  return {
    file,
    relative: publicRelative(publicDir, file),
    placeholder: true,
    source: "generated",
    reason: `assets.json 没有 ${audioAssetId}；生成 60s PCM16/${sampleRate}Hz/mono 占位 wav`,
  };
}

function prepareBgm(
  spec: VideoSpec,
  publicDir: string,
  sampleRate: number,
  durationSamples: number,
): { assetId: string | null; file: string | null; defaultRelative: string | null; placeholder: boolean } {
  const bgm = spec.audio.bgm;
  if (!bgm) return { assetId: null, file: null, defaultRelative: null, placeholder: false };

  const manifest = loadAssetsManifest();
  const assetRelative = manifest[bgm.assetId];
  if (assetRelative) {
    const source = resolve(REPO_ROOT, "packages", "spec", "fixtures", assetRelative);
    if (existsSync(source)) {
      const file = publishAsset(publicDir, source, "bgm-60s.wav");
      return {
        assetId: bgm.assetId,
        file,
        defaultRelative: publicRelative(publicDir, file),
        placeholder: false,
      };
    }
  }

  const file = join(publicDir, "assets", PLACEHOLDER_BGM);
  writeSineWav(file, sampleRate, durationSamples, "bgm");
  return {
    assetId: bgm.assetId,
    file,
    defaultRelative: publicRelative(publicDir, file),
    placeholder: true,
  };
}

function prepareLogo(spec: VideoSpec, publicDir: string): {
  assetId: string | null;
  defaultRelative: string | null;
  placeholder: boolean;
} {
  const logo = spec.theme.logo;
  if (!logo) return { assetId: null, defaultRelative: null, placeholder: false };

  const manifest = loadAssetsManifest();
  const assetRelative = manifest[logo.assetId];
  if (assetRelative) {
    const source = resolve(REPO_ROOT, "packages", "spec", "fixtures", assetRelative);
    if (existsSync(source)) {
      const file = publishAsset(publicDir, source, `logo${extname(source) || ".png"}`);
      return {
        assetId: logo.assetId,
        defaultRelative: publicRelative(publicDir, file),
        placeholder: false,
      };
    }
  }

  const file = join(publicDir, "assets", PLACEHOLDER_LOGO);
  writePlaceholderLogo(file);
  return {
    assetId: logo.assetId,
    defaultRelative: publicRelative(publicDir, file),
    placeholder: true,
  };
}


async function assertAudioMatches(
  file: string,
  sampleRate: number,
  durationSamples: number,
  source: string,
): Promise<void> {
  const info = await probe(file);
  if (info.sampleRate !== sampleRate) {
    throw new Error(
      `音频采样率不一致（${source}）：${info.sampleRate} ≠ spec ${sampleRate}`,
    );
  }
  const expectedSec = durationSamples / sampleRate;
  if (Math.abs(info.durationSeconds - expectedSec) > 0.1) {
    throw new Error(
      `音频时长不一致（${source}）：${info.durationSeconds.toFixed(3)}s ≠ spec ${expectedSec.toFixed(3)}s`,
    );
  }
}

function offlineModel(): ChatModel {
  return {
    id: "offline/m1-e2e",
    complete: async () => {
      throw new Error("M1 E2E 只跑 spec → storyboard → still gate → render，不调用 LLM");
    },
  } as unknown as ChatModel;
}

interface RenderDirs {
  outDir: string;
  storeDir: string;
  publicDir: string;
  storyboardDir: string;
  stillsDir: string;
  cacheDir: string;
  renderDir: string;
}

interface StillGateContent {
  pass?: boolean;
  errors?: unknown[];
  warns?: unknown[];
  acceptedWithWarnings?: boolean;
  metrics?: unknown;
  evidence?: unknown;
}

interface RenderExecution {
  result: DirectorRunResult;
  manifest: StoryboardManifest;
  stillGate: StillGateContent;
  renderManifest: { mp4?: string; frames?: number; status?: string };
  totalWallMs: number;
  storyboardStillWallMs: number;
  renderVideoWallMs: number;
  renderedShots: number | null;
  cachedShots: number | null;
  manifestPath: string;
  verifyStillsPath: string;
  tracePath: string;
  finalPath: string;
  blockDistribution: Record<string, number>;
  anchorPassCount: number;
  anchorPassRate: number;
  anchorMinPct: number | null;
  stillCount: number;
}

function ensureRenderDirs(dirs: RenderDirs): void {
  for (const dir of Object.values(dirs)) {
    mkdirSync(dir, { recursive: true });
  }
}

/**
 * 用真实 Director ports 跑 spec 之后的链路：storyboard → still gate → video。
 * 不查库、不调模型；raw storyboard 不 pass 或 still gate 不通过都不会渲染。
 */
async function executeDirectorRender(input: {
  spec: VideoSpec;
  assets: AssetResolver;
  dirs: RenderDirs;
  scale: number;
  projectId: string;
}): Promise<RenderExecution> {
  const { spec, assets, dirs, scale, projectId } = input;
  ensureRenderDirs(dirs);

  let storyboardStillWallMs = 0;
  let renderVideoWallMs = 0;
  const runResults: RunResult[] = [];

  const ports: DirectorPorts = {
    storyboardRender: {
      assets,
      publicDir: dirs.publicDir,
      stillDir: dirs.stillsDir,
      cacheDir: dirs.cacheDir,
      log: (message) => console.log(`[storyboard] ${message}`),
      renderStill: async (stillInput) => {
        const started = Date.now();
        const output = await renderShotStill(stillInput);
        storyboardStillWallMs += Date.now() - started;
        return output;
      },
    },
    videoRender: {
      assets,
      publicDir: dirs.publicDir,
      outDir: dirs.renderDir,
      cacheDir: dirs.cacheDir,
      log: (message) => console.log(`[video] ${message}`),
      runProject: async (runOptions): Promise<RunResult> => {
        const started = Date.now();
        const result = await runProject(runOptions);
        renderVideoWallMs += Date.now() - started;
        runResults.push(result);
        return result;
      },
    },
  };

  const deps = createAgentDeps({
    model: offlineModel(),
    assetDir: join(dirs.outDir, "agent-assets"),
  });
  const planner = new ScriptedPlanner([
    { tool: "skill.load", input: { name: "video-production" }, rationale: "M1 E2E：加载制作 Skill" },
    { tool: "render.storyboard", input: { expectedRevision: null }, rationale: "先出便宜静帧" },
    { tool: "verify.stills", input: { expectedRevision: null }, rationale: "静帧门" },
    (plannerInput) => {
      const last = plannerInput.observation.lastResult;
      if (!last || last.tool !== "verify.stills" || !last.ok) {
        return null;
      }
      return {
        tool: "render.video",
        input: { expectedRevision: null, scale },
        rationale: "verify.stills 已 pass，才允许渲染成片",
      };
    },
  ]);

  const runtime = createDirectorRuntime({
    deps,
    storeRoot: dirs.storeDir,
    planner,
    ports,
    projectId,
    runId: `m1e2e_${Date.now()}`,
  });

  await runtime.store.write("spec", spec, {
    toolCallId: "seed-m1-e2e-spec",
    expectedRevision: "any",
    summary: `spec ${spec.id} / ${spec.chapters[0]?.shots.length ?? 0} 镜`,
  });

  const startedAt = Date.now();
  const result = await runtime.run({ userInput: "M1 E2E：60s 视频" });
  const totalWallMs = Date.now() - startedAt;

  const storyboardFound = await runtime.store.latest("storyboard");
  const stillsFound = await runtime.store.latest("verifyStills");
  const renderFound = await runtime.store.latest("render");

  const manifest = storyboardFound?.content as StoryboardManifest | undefined;
  const stillGate = stillsFound?.content as StillGateContent | undefined;
  const renderManifest = renderFound?.content as
    | { mp4?: string; frames?: number; status?: string }
    | undefined;

  if (!manifest) {
    throw new Error("render.storyboard 没有产出 storyboard artifact（不伪造 still）");
  }
  if (manifest.pass !== true) {
    throw new Error(
      `storyboard manifest pass=false：${manifest.shots
        .filter((shot) => !shot.pass)
        .map((shot) => `${shot.shotId}: ${shot.errors.map((error) => error.code).join(",")}`)
        .join(" | ")}`,
    );
  }
  if (!stillGate) {
    throw new Error("verify.stills 没有产出 GateResult");
  }
  if (stillGate.pass !== true) {
    throw new Error(
      `verify.stills FAIL：${(stillGate.errors ?? [])
        .map((issue) =>
          typeof issue === "object" && issue && "message" in issue
            ? String(issue.message)
            : String(issue),
        )
        .join(" | ")}`,
    );
  }
  if (!renderManifest?.mp4 || !existsSync(renderManifest.mp4)) {
    throw new Error("render.video 没有产出可读 mp4");
  }

  const manifestPath = join(dirs.storyboardDir, "manifest.json");
  const verifyStillsPath = join(dirs.outDir, "verify-stills.json");
  const tracePath = join(dirs.outDir, "trace.json");
  const finalPath = join(dirs.outDir, "final.mp4");

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(verifyStillsPath, `${JSON.stringify(stillGate, null, 2)}\n`, "utf8");
  writeFileSync(
    tracePath,
    `${JSON.stringify({ runId: result.runId, status: result.status, trace: result.trace }, null, 2)}\n`,
    "utf8",
  );
  copyFileSync(renderManifest.mp4, finalPath);

  const blockDistribution: Record<string, number> = {};
  let anchorPassCount = 0;
  for (const shot of manifest.shots) {
    blockDistribution[shot.block] = (blockDistribution[shot.block] ?? 0) + 1;
    if (shot.anchorPct !== null) anchorPassCount += 1;
  }
  const anchorPcts = manifest.shots
    .map((shot) => shot.anchorPct)
    .filter((value): value is number => typeof value === "number");
  const finishedRun = runResults.at(-1);

  return {
    result,
    manifest,
    stillGate,
    renderManifest,
    totalWallMs,
    storyboardStillWallMs,
    renderVideoWallMs,
    renderedShots: finishedRun
      ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.rendered, 0)
      : null,
    cachedShots: finishedRun
      ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.fromCache, 0)
      : null,
    manifestPath,
    verifyStillsPath,
    tracePath,
    finalPath,
    blockDistribution,
    anchorPassCount,
    anchorPassRate: manifest.shots.length === 0 ? 0 : anchorPassCount / manifest.shots.length,
    anchorMinPct: anchorPcts.length > 0 ? Math.min(...anchorPcts) : null,
    stillCount: manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0),
  };
}

function checkConfig(options: CliOptions): void {
  const spec = readSpec(options.specPath);
  const summary = summarizeSpec(spec);
  const chapter = spec.chapters[0];
  if (!chapter) throw new Error("Spec 没有章节");

  ffmpegPath();
  ffprobePath();

  const durationSec = chapter.measurement.asset.durationSamples / chapter.measurement.asset.sampleRate;
  const blocks: Record<string, number> = {};
  for (const shot of chapter.shots) {
    if (shot.scene) blocks[shot.scene.archetype] = (blocks[shot.scene.archetype] ?? 0) + 1;
  }

  const report = {
    ok: true,
    mode: "check",
    realMedia: options.realMedia,
    ...(options.realMedia
      ? {
          services: {
            tts: process.env["AGENT_TTS_BASE_URL"] ?? DEFAULT_TTS_BASE_URL,
            align: process.env["AGENT_ALIGN_BASE_URL"] ?? DEFAULT_ALIGN_BASE_URL,
            expected: "TTS firefly 32k；align segmentsComplete=true / partial=false",
          },
        }
      : {}),
    spec: {
      path: options.specPath,
      id: spec.id,
      schemaVersion: spec.schemaVersion,
      fps: spec.size.fps,
      durationSec,
      shots: chapter.shots.length,
      blocks,
      summary,
    },
    outDir: options.outDir,
    audio: options.realMedia
      ? { mode: "real-tts+align", note: "运行时调 GSV TTS firefly + align 8787，不使用占位音频" }
      : options.audioPath
        ? { mode: "real", path: options.audioPath }
        : { mode: "placeholder-or-fixture", note: "运行时会优先查 assets.json，再生成 60s 占位 wav" },
    pipelineOnly: !options.realMedia && !options.audioPath,
    pipelineOnlyReason:
      options.realMedia || options.audioPath ? undefined : PLACEHOLDER_WARNING,
    ffmpeg: ffmpegPath(),
    ffprobe: ffprobePath(),
  };
  console.log(JSON.stringify(report, null, 2));
}

function errorCodeOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code: unknown }).code);
  }
  return "MEDIA_ERROR";
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function runRealTts(
  fixture: VideoSpec,
  outDir: string,
): Promise<{
  tts: ChapterSynthesisResult;
  voice: ResolvedVoiceProfile;
  wallMs: number;
  baseUrl: string;
}> {
  const chapter = fixture.chapters[0]!;
  const seed = chapter.voice.seed;
  const baseUrl = process.env["AGENT_TTS_BASE_URL"] ?? DEFAULT_TTS_BASE_URL;
  console.log(`[tts] firefly @ ${baseUrl}（不能重启服务）`);

  try {
    const params = resolveBaseParams({ seed });
    const voice = resolveVoiceProfile(getVoiceProfile("firefly"), params);
    console.log(`[tts] voice ${voice.profileId}@${voice.voiceVersion}`);

    const client = new GsvClient({ baseUrl, expectedSampleRate: 32_000 });
    const started = Date.now();
    const tts = await synthesizeChapter(
      {
        chapterId: chapter.id,
        text: chapter.script.text,
        voice,
        seed,
        sampleRate: 32_000,
        params: { seed },
      },
      {
        client,
        cacheDir: join(outDir, "tts-cache"),
        onProgress: (event) => {
          if (event.type === "chapter-cache-hit") {
            console.log(`[tts] chapter cache hit ${event.chapterKey}`);
          } else if (event.type === "segment-cache-hit") {
            console.log(`[tts] seg ${event.index + 1} cache hit`);
          } else if (event.type === "segment-done") {
            console.log(`[tts] seg ${event.index + 1} done（level ${event.level}）`);
          }
        },
      },
    );
    return { tts, voice, wallMs: Date.now() - started, baseUrl };
  } catch (error) {
    throw new Error(`TTS 失败 [${errorCodeOf(error)}]: ${errorMessageOf(error)}`);
  }
}

async function runRealAlign(
  tts: ChapterSynthesisResult,
): Promise<{ align: AlignResult; wallMs: number; baseUrl: string }> {
  const baseUrl = process.env["AGENT_ALIGN_BASE_URL"] ?? DEFAULT_ALIGN_BASE_URL;
  const tool = new HttpAlignTool({ baseUrl });
  console.log(`[align] ${baseUrl}：${tts.segments.length} 段 / ${tts.durationSamples} 样本`);

  const started = Date.now();
  let align: AlignResult;
  try {
    align = await tool.align({
      wavPath: tts.wavPath,
      sampleRate: tts.sampleRate,
      language: "zh",
      minScore: 0.5,
      segments: tts.segments.map((segment) => ({
        id: segment.id,
        text: segment.text,
        startSample: segment.startSample,
        endSample: segment.endSample,
      })),
    });
  } catch (error) {
    const code = errorCodeOf(error);
    throw new Error(
      `align 请求失败 [${code === "MEDIA_ERROR" ? "ALIGN_REQUEST_FAILED" : code}]: ${errorMessageOf(error)}`,
    );
  }
  const wallMs = Date.now() - started;

  if (!align.ok) {
    throw new Error(`align 失败 [ALIGN_FAILED]: ${align.errors.join(" | ") || "ok=false"}`);
  }
  if (align.partial) {
    throw new Error(
      `align partial [ALIGN_PARTIAL]，failedSegments=${align.checks.failedSegments.join(",") || "?"}`,
    );
  }
  if (!align.checks.segmentsComplete) {
    throw new Error(
      `align [ALIGN_SEGMENTS_INCOMPLETE] segmentsComplete=false，requested=${align.checks.requestedSegments} failed=${align.checks.failedSegments.join(",") || "?"}`,
    );
  }
  if (align.words.length === 0) {
    throw new Error("align [ALIGN_EMPTY_WORDS] 返回 0 words（不伪造 words）");
  }
  if (align.durationSamples !== tts.durationSamples) {
    throw new Error(
      `align [ALIGN_DURATION_MISMATCH] ${align.durationSamples} ≠ TTS ${tts.durationSamples}（音频账本不一致）`,
    );
  }

  const wordSegments = new Set(align.words.map((word) => word.segId));
  const missing = tts.segments.filter((segment) => !wordSegments.has(segment.id));
  if (missing.length > 0) {
    throw new Error(
      `align [ALIGN_SEGMENT_WORDS_MISSING] 缺少段 [${missing.map((segment) => segment.id).join(",")}] 的 words`,
    );
  }

  console.log(
    `[align] ok=${align.ok} partial=${align.partial} segmentsComplete=${align.checks.segmentsComplete} words=${align.words.length} · ${wallMs}ms`,
  );
  return { align, wallMs, baseUrl };
}

function lowerBoundWordStart(words: readonly { startSample: number }[], targetSample: number): number {
  let low = 0;
  let high = words.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (words[mid]!.startSample < targetSample) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * 用真实词流重新分配 21 镜的词区间：
 * - 以旧 spec 每镜首字的时间占比找新词流边界，保留节奏；
 * - 边界只保证非空，不 clamp scene atWord。
 */
function allocateShotWordRanges(
  oldShots: readonly Shot[],
  oldWords: readonly { startSample: number }[],
  oldDurationSamples: number,
  newWords: readonly { startSample: number }[],
  newDurationSamples: number,
): number[] {
  if (newWords.length < oldShots.length) {
    throw new Error(
      `真实词数 ${newWords.length} 少于镜头数 ${oldShots.length}，无法每镜至少 1 词`,
    );
  }
  const bounds = new Array<number>(oldShots.length + 1).fill(0);
  bounds[0] = 0;
  bounds[oldShots.length] = newWords.length;

  for (let index = 1; index < oldShots.length; index += 1) {
    const shot = oldShots[index]!;
    const oldWord = oldWords[shot.fromWord];
    if (!oldWord) throw new Error(`旧 spec 缺少镜头 ${shot.id} 的 fromWord 词`);
    const fraction = oldWord.startSample / oldDurationSamples;
    const target = Math.round(fraction * newDurationSamples);
    const candidate = lowerBoundWordStart(newWords, target);
    const min = bounds[index - 1]! + 1;
    const max = newWords.length - (oldShots.length - index);
    if (min > max) throw new Error(`词流不足以分配给 ${oldShots.length} 个镜头`);
    bounds[index] = Math.min(max, Math.max(min, candidate));
  }
  return bounds;
}

function remapScene(scene: Scene, mapWord: (atWord: number) => number): Scene {
  const next = structuredClone(scene);
  for (const layer of next.layers) {
    if (layer.motion.atWord !== undefined) {
      layer.motion.atWord = mapWord(layer.motion.atWord);
    }
    if (layer.motion.emphasis) {
      layer.motion.emphasis.atWord = mapWord(layer.motion.emphasis.atWord);
    }
  }
  return next;
}

/**
 * 真媒体 → timed Spec：保留 fixture 的 21 镜 / 6 block 视觉计划，
 * 用真实 words 重新分配 shot 词区间，并把 scene/cue 的 atWord 线性重投影。
 * 最后 parseSpec + render preflight 双重校验；越界直接失败，不硬 clamp。
 */
function buildRealTimedSpec(
  fixture: VideoSpec,
  tts: ChapterSynthesisResult,
  align: AlignResult,
  voice: ResolvedVoiceProfile,
  seed: number,
): VideoSpec {
  const next = structuredClone(fixture) as VideoSpec;
  const oldChapter = fixture.chapters[0]!;
  const chapter = next.chapters[0]!;

  if (next.chapters.length !== 1) {
    throw new Error(`--real-media 只支持单章，实际 ${next.chapters.length} 章`);
  }

  const oldShots = oldChapter.shots;
  const oldWords = oldChapter.measurement.words;
  const bounds = allocateShotWordRanges(
    oldShots,
    oldWords,
    oldChapter.measurement.asset.durationSamples,
    align.words,
    tts.durationSamples,
  );

  const shots: Shot[] = oldShots.map((oldShot, index) => {
    const newFrom = bounds[index]!;
    const newTo = bounds[index + 1]! - 1;
    const oldLen = oldShot.toWord - oldShot.fromWord + 1;
    const newLen = newTo - newFrom + 1;
    if (newLen < 1) throw new Error(`镜头 ${oldShot.id} 分配到的词区间为空`);

    const mapWord = (atWord: number): number => {
      if (atWord < oldShot.fromWord || atWord > oldShot.toWord) {
        throw new Error(
          `镜头 ${oldShot.id} 的 atWord ${atWord} 不在旧词区间 [${oldShot.fromWord}, ${oldShot.toWord}]`,
        );
      }
      if (newLen === 1 || oldLen === 1) return newFrom;
      const mapped =
        newFrom + Math.round(((atWord - oldShot.fromWord) / (oldLen - 1)) * (newLen - 1));
      if (mapped < newFrom || mapped > newTo) {
        throw new Error(`镜头 ${oldShot.id} 的 atWord ${atWord} 重投影越界：${mapped}`);
      }
      return mapped;
    };

    const { scene: oldScene, cues: oldCues, ...rest } = oldShot;
    const mappedCues = oldCues?.map((cue) => ({ ...cue, atWord: mapWord(cue.atWord) }));

    return {
      ...rest,
      fromWord: newFrom,
      toWord: newTo,
      startFrame: 0,
      durationInFrames: 0,
      ...(oldScene ? { scene: remapScene(oldScene, mapWord) } : {}),
      ...(mappedCues ? { cues: mappedCues } : {}),
    };
  });

  chapter.script = { text: oldChapter.script.text, segments: tts.segments };
  chapter.voice = {
    profileId: voice.profileId,
    version: voice.voiceVersion,
    seed,
  };
  chapter.measurement = {
    asset: {
      id: tts.chapterKey,
      sampleRate: tts.sampleRate,
      channels: 1,
      durationSamples: tts.durationSamples,
    },
    words: align.words,
  };
  chapter.shots = shots;

  const resolved = resolveChapterShots(chapter, fixture.size.fps);
  if (!resolved.ok) {
    throw new Error(
      `真实 spec resolve 失败：${resolved.issues
        .map((issue) => `${issue.code}@${issue.jsonPath}: ${issue.message}`)
        .join(" | ")}`,
    );
  }
  chapter.shots = resolved.shots;

  // 移除占位 BGM / logo：real-media 不混占位音频与素材（bgm 字段必须显式为 null）。
  const audio: VideoSpec["audio"] = { bgm: null, targetLufs: next.audio.targetLufs };
  next.audio = audio;
  const { logo: _placeholderLogo, ...themeWithoutLogo } = next.theme;
  next.theme = themeWithoutLogo;

  try {
    return parseSpec(next);
  } catch (error) {
    const issues =
      typeof error === "object" && error !== null && "issues" in error
        ? (error as { issues: Array<{ code: string; jsonPath: string; message: string }> }).issues
        : [];
    throw new Error(
      `真实 timed Spec 校验失败：${issues.length > 0 ? issues.map((issue) => `${issue.code}@${issue.jsonPath}: ${issue.message}`).join(" | ") : errorMessageOf(error)}`,
    );
  }
}

async function runRealMedia(options: CliOptions): Promise<void> {
  const runStartedAt = Date.now();
  const fixture = readSpec(options.specPath);
  const fixtureChapter = fixture.chapters[0];
  if (!fixtureChapter) throw new Error("Spec 没有章节");
  if (fixture.chapters.length !== 1) {
    throw new Error(`--real-media 只支持单章，实际 ${fixture.chapters.length} 章`);
  }

  const outDir = options.outDir;
  const dirs: RenderDirs = {
    outDir,
    storeDir: join(outDir, "store"),
    publicDir: join(outDir, "public"),
    storyboardDir: join(outDir, "storyboard"),
    stillsDir: join(outDir, "stills"),
    cacheDir: join(outDir, "cache"),
    renderDir: join(outDir, "render"),
  };
  for (const dir of [outDir, ...Object.values(dirs)]) {
    mkdirSync(dir, { recursive: true });
  }

  /* 1. 真实 TTS：fixture 稿子 → 整轨 wav + 真实 segments。 */
  const ttsRun = await runRealTts(fixture, outDir);

  /* 2. 真实 align：整轨 wav + segments → words。 */
  const alignRun = await runRealAlign(ttsRun.tts);

  /* 3. 真实 words/audio → timed Spec（保留 6 block 视觉计划）。 */
  const spec = buildRealTimedSpec(
    fixture,
    ttsRun.tts,
    alignRun.align,
    ttsRun.voice,
    fixtureChapter.voice.seed,
  );
  const chapter = spec.chapters[0]!;
  const sampleRate = chapter.measurement.asset.sampleRate;
  const durationSamples = chapter.measurement.asset.durationSamples;
  const durationSec = durationSamples / sampleRate;
  const fps = spec.size.fps;
  const expectedFrames = Math.round((durationSamples / sampleRate) * fps);

  /* 4. 输出真实媒体：voice.wav / words.json / spec.json。 */
  const voicePath = join(outDir, "voice.wav");
  copyFileSync(ttsRun.tts.wavPath, voicePath);
  const publicVoiceDir = join(dirs.publicDir, "assets");
  mkdirSync(publicVoiceDir, { recursive: true });
  copyFileSync(voicePath, join(publicVoiceDir, "voice.wav"));

  const wordsPath = join(outDir, "words.json");
  writeFileSync(
    wordsPath,
    `${JSON.stringify(
      {
        source: "align",
        sampleRate: alignRun.align.sampleRate,
        durationSamples: alignRun.align.durationSamples,
        checks: alignRun.align.checks,
        warnings: alignRun.align.warnings,
        errors: alignRun.align.errors,
        segments: ttsRun.tts.segments,
        words: alignRun.align.words,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const specPath = join(outDir, "spec.json");
  writeFileSync(specPath, `${JSON.stringify(spec, null, 2)}\n`, "utf8");

  /* 5. AssetResolver 只用真实 voice；BGM / logo 已从 spec 移除。 */
  const audioAssetId = chapter.measurement.asset.id;
  const assets = makeAssetResolver(
    new Map<string, ResolvedAsset>([[audioAssetId, { src: "assets/voice.wav", file: voicePath }]]),
  );

  /* 6. 预检：specToProps + raw storyboard manifest 必须直接 pass。 */
  const props = specToProps(spec, chapter, { assets });
  if (props.shots.length !== chapter.shots.length) {
    throw new Error(`specToProps 镜头数不一致：${props.shots.length} ≠ ${chapter.shots.length}`);
  }
  if (props.durationInFrames !== expectedFrames) {
    throw new Error(`specToProps 帧数不一致：${props.durationInFrames} ≠ ${expectedFrames}`);
  }
  const preflight = buildStoryboardManifest(props, { chapterId: chapter.id });
  if (!preflight.pass) {
    throw new Error(
      `真实 spec storyboard 预检失败：${preflight.shots
        .filter((shot) => !shot.pass)
        .map((shot) => `${shot.shotId}: ${shot.errors.map((error) => error.code).join(",")}`)
        .join(" | ")}`,
    );
  }

  /* 7. 真实渲染：storyboard → still gate → video。 */
  const execution = await executeDirectorRender({
    spec,
    assets,
    dirs,
    scale: options.scale,
    projectId: "p_m1_e2e_real",
  });

  const metricsPath = join(outDir, "metrics.json");
  const metrics: E2EMetrics = {
    ok: true,
    generatedAt: new Date().toISOString(),
    pipelineOnly: false,
    pipelineOnlyReason: "",
    spec: {
      path: specPath,
      id: spec.id,
      schemaVersion: spec.schemaVersion,
      revision: spec.revision,
      hash: contentHash(spec),
      fps,
      durationInFrames: expectedFrames,
      durationSec,
      chapters: spec.chapters.length,
      shots: chapter.shots.length,
      summary: summarizeSpec(spec),
    },
    audio: {
      assetId: audioAssetId,
      path: voicePath,
      relative: "assets/voice.wav",
      placeholder: false,
      source: "tts",
      reason: "real TTS firefly + align",
      sampleRate,
      samples: durationSamples,
      durationSec,
    },
    assets: {
      publicDir: dirs.publicDir,
      audioAssetId,
      bgmAssetId: null,
      logoAssetId: null,
      bgmPlaceholder: false,
      logoPlaceholder: false,
    },
    storyboard: {
      pass: execution.manifest.pass,
      shots: execution.manifest.shots.length,
      stills: execution.stillCount,
      blockDistribution: execution.blockDistribution,
      anchorPassCount: execution.anchorPassCount,
      anchorPassRate: execution.anchorPassRate,
      anchorMinPct: execution.anchorMinPct,
      manifestPath: execution.manifestPath,
      stillsDir: dirs.stillsDir,
    },
    verifyStills: {
      pass: execution.stillGate.pass === true,
      errors: (execution.stillGate.errors ?? []).length,
      warns: (execution.stillGate.warns ?? []).length,
      acceptedWithWarnings: execution.stillGate.acceptedWithWarnings === true,
      gatePath: execution.verifyStillsPath,
      metrics: execution.stillGate.metrics ?? null,
    },
    render: {
      ok: execution.renderManifest.status === "done",
      requested: execution.result.trace.some((event) => event.tool === "render.video"),
      frames: execution.renderManifest.frames ?? expectedFrames,
      wallMs: execution.renderVideoWallMs,
      renderedShots: execution.renderedShots,
      cachedShots: execution.cachedShots,
      mp4Source: execution.renderManifest.mp4 ?? null,
      finalPath: execution.finalPath,
    },
    timing: {
      totalWallMs: Date.now() - runStartedAt,
      storyboardStillWallMs: execution.storyboardStillWallMs,
      renderVideoWallMs: execution.renderVideoWallMs,
    },
    director: {
      runId: execution.result.runId,
      status: execution.result.status,
      stopReason: execution.result.stopReason,
      toolCalls: execution.result.budget.toolCalls,
      steps: execution.result.budget.steps,
      tracePath: execution.tracePath,
      tools: execution.result.trace
        .filter((event) => event.tool !== null)
        .map((event) => event.tool as string),
    },
    paths: {
      outDir,
      storeDir: dirs.storeDir,
      storyboardDir: dirs.storyboardDir,
      stillsDir: dirs.stillsDir,
      verifyStills: execution.verifyStillsPath,
      finalMp4: execution.finalPath,
      metrics: metricsPath,
    },
    realMedia: {
      tts: {
        wallMs: ttsRun.wallMs,
        elapsedMs: ttsRun.tts.elapsedMs,
        synthElapsedMs: ttsRun.tts.synthElapsedMs,
        synthCalls: ttsRun.tts.synthCalls,
        segmentCacheHits: ttsRun.tts.segmentCacheHits,
        httpCalls: ttsRun.tts.httpCalls,
        wavPath: voicePath,
        sampleRate,
        durationSamples,
        durationSec,
        segments: ttsRun.tts.segments.length,
        chapterKey: ttsRun.tts.chapterKey,
        voiceProfileId: ttsRun.voice.profileId,
        voiceVersion: ttsRun.voice.voiceVersion,
      },
      align: {
        wallMs: alignRun.wallMs,
        words: alignRun.align.words.length,
        segments: ttsRun.tts.segments.length,
        checks: alignRun.align.checks,
        partial: alignRun.align.partial,
        warnings: alignRun.align.warnings,
        errors: alignRun.align.errors,
      },
      specPath,
    },
  };

  writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  printSummary(metrics);
}

async function run(options: CliOptions): Promise<void> {
  const spec = readSpec(options.specPath);
  const summary = summarizeSpec(spec);
  const chapter = spec.chapters[0];
  if (!chapter) throw new Error("Spec 没有章节");
  if (spec.chapters.length !== 1) {
    throw new Error(`M1 E2E 只支持单章，实际 ${spec.chapters.length} 章`);
  }

  const sampleRate = chapter.measurement.asset.sampleRate;
  const durationSamples = chapter.measurement.asset.durationSamples;
  const durationSec = durationSamples / sampleRate;
  const fps = spec.size.fps;
  const expectedFrames = Math.round((durationSamples / sampleRate) * fps);

  const outDir = options.outDir;
  const storeDir = join(outDir, "store");
  const publicDir = join(outDir, "public");
  const storyboardDir = join(outDir, "storyboard");
  const stillsDir = join(outDir, "stills");
  const cacheDir = join(outDir, "cache");
  const renderDir = join(outDir, "render");

  for (const dir of [outDir, storeDir, publicDir, storyboardDir, stillsDir, cacheDir, renderDir]) {
    mkdirSync(dir, { recursive: true });
  }

  /* 1. 素材：AssetResolver 必须显式；缺文件不猜路径。 */
  const audioAssetId = chapter.measurement.asset.id;
  const audio = prepareAudio(options, publicDir, audioAssetId, sampleRate, durationSamples);
  if (!audio.placeholder && audio.source === "cli") {
    await assertAudioMatches(audio.file, sampleRate, durationSamples, "cli");
  }
  const bgm = prepareBgm(spec, publicDir, sampleRate, durationSamples);
  const logo = prepareLogo(spec, publicDir);

  const resolverMap = new Map<string, ResolvedAsset>();
  resolverMap.set(audioAssetId, {
    src: audio.placeholder ? publicRelative(publicDir, audio.file) : audio.relative,
    file: audio.file,
  });
  if (bgm.assetId && bgm.defaultRelative && bgm.file) {
    resolverMap.set(bgm.assetId, { src: bgm.defaultRelative, file: bgm.file });
  }
  if (logo.assetId && logo.defaultRelative) {
    resolverMap.set(logo.assetId, { src: logo.defaultRelative });
  }
  const assets = makeAssetResolver(resolverMap);

  /* 2. 预检：specToProps 必须走 AssetResolver，并产出与 spec 一致的镜数/帧数。
   *    这里不修 scene：raw fixture 必须自己通过 render block manifest / still gate。 */
  const props = specToProps(spec, chapter, { assets });
  if (props.shots.length !== chapter.shots.length) {
    throw new Error(`specToProps 镜头数不一致：${props.shots.length} ≠ ${chapter.shots.length}`);
  }
  if (props.durationInFrames !== expectedFrames) {
    throw new Error(`specToProps 帧数不一致：${props.durationInFrames} ≠ ${expectedFrames}`);
  }
  const propsHash = contentHash(props);

  /* 3. 装配 Director ports（真实 render / verify）。 */
  let storyboardStillWallMs = 0;
  let renderVideoWallMs = 0;
  const runResults: RunResult[] = [];

  const ports: DirectorPorts = {
    storyboardRender: {
      assets,
      publicDir,
      stillDir: stillsDir,
      cacheDir,
      log: (message) => console.log(`[storyboard] ${message}`),
      renderStill: async (input) => {
        const started = Date.now();
        const output = await renderShotStill(input);
        storyboardStillWallMs += Date.now() - started;
        return output;
      },
    },
    videoRender: {
      assets,
      publicDir,
      outDir: renderDir,
      cacheDir,
      log: (message) => console.log(`[video] ${message}`),
      runProject: async (runOptions): Promise<RunResult> => {
        const started = Date.now();
        const result = await runProject(runOptions);
        renderVideoWallMs += Date.now() - started;
        runResults.push(result);
        return result;
      },
    },
  };

  /* 4. Director runtime：只跑 spec 之后的三个 port，不重跑 TTS/align。 */
  const deps = createAgentDeps({ model: offlineModel(), assetDir: join(outDir, "agent-assets") });
  const planner = new ScriptedPlanner([
    { tool: "skill.load", input: { name: "video-production" }, rationale: "M1 E2E：加载制作 Skill" },
    { tool: "render.storyboard", input: { expectedRevision: null }, rationale: "先出便宜静帧" },
    { tool: "verify.stills", input: { expectedRevision: null }, rationale: "静帧门" },
    (input) => {
      const last = input.observation.lastResult;
      if (!last || last.tool !== "verify.stills" || !last.ok) {
        return null;
      }
      return {
        tool: "render.video",
        input: { expectedRevision: null, scale: options.scale },
        rationale: "verify.stills 已 pass，才允许渲染成片",
      };
    },
  ]);

  const runtime = createDirectorRuntime({
    deps,
    storeRoot: storeDir,
    planner,
    ports,
    projectId: "p_m1_e2e",
    runId: `m1e2e_${Date.now()}`,
  });

  /* 5. 种入 fixture spec；raw scene 必须自己通过 storyboard / still gate，本脚本不做修复。 */
  await runtime.store.write("spec", spec, {
    toolCallId: "seed-m1-e2e-spec",
    // 允许同一个 out 目录重复跑：新 revision 覆盖为“最新 spec”。
    expectedRevision: "any",
    summary: `fixture ${spec.id} / ${chapter.shots.length} 镜`,
  });

  const startedAt = Date.now();
  const result: DirectorRunResult = await runtime.run({ userInput: "M1 E2E：60s 视频" });
  const totalWallMs = Date.now() - startedAt;

  /* 6. 读产物；任何一项不满足都不往后走。 */
  const storyboardFound = await runtime.store.latest("storyboard");
  const stillsFound = await runtime.store.latest("verifyStills");
  const renderFound = await runtime.store.latest("render");

  const manifest = storyboardFound?.content as StoryboardManifest | undefined;
  const stillGate = stillsFound?.content as
    | {
        pass?: boolean;
        errors?: unknown[];
        warns?: unknown[];
        acceptedWithWarnings?: boolean;
        metrics?: unknown;
        evidence?: unknown;
      }
    | undefined;
  const renderManifest = renderFound?.content as
    | { mp4?: string; frames?: number; status?: string }
    | undefined;

  if (!manifest) {
    throw new Error("render.storyboard 没有产出 storyboard artifact（不伪造 still）");
  }
  if (manifest.pass !== true) {
    throw new Error(
      `storyboard manifest pass=false：${manifest.shots
        .filter((shot) => !shot.pass)
        .map((shot) => `${shot.shotId}: ${shot.errors.map((error) => error.code).join(",")}`)
        .join(" | ")}`,
    );
  }
  if (!stillGate) {
    throw new Error("verify.stills 没有产出 GateResult");
  }
  if (stillGate.pass !== true) {
    throw new Error(
      `verify.stills FAIL：${(stillGate.errors ?? [])
        .map((issue) => (typeof issue === "object" && issue && "message" in issue ? String(issue.message) : String(issue)))
        .join(" | ")}`,
    );
  }
  if (!renderManifest?.mp4 || !existsSync(renderManifest.mp4)) {
    throw new Error("render.video 没有产出可读 mp4");
  }

  /* 7. 落输出。 */
  const manifestPath = join(storyboardDir, "manifest.json");
  const verifyStillsPath = join(outDir, "verify-stills.json");
  const tracePath = join(outDir, "trace.json");
  const finalPath = join(outDir, "final.mp4");
  const metricsPath = join(outDir, "metrics.json");

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(verifyStillsPath, `${JSON.stringify(stillGate, null, 2)}\n`, "utf8");
  writeFileSync(
    tracePath,
    `${JSON.stringify({ runId: result.runId, status: result.status, trace: result.trace }, null, 2)}\n`,
    "utf8",
  );
  copyFileSync(renderManifest.mp4, finalPath);

  const blockDistribution: Record<string, number> = {};
  let anchorPassCount = 0;
  for (const shot of manifest.shots) {
    blockDistribution[shot.block] = (blockDistribution[shot.block] ?? 0) + 1;
    if (shot.anchorPct !== null) anchorPassCount += 1;
  }
  const stillCount = manifest.shots.reduce((sum, shot) => sum + shot.stills.length, 0);
  const finishedRun = runResults.at(-1);
  const renderedShots = finishedRun
    ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.rendered, 0)
    : null;
  const cachedShots = finishedRun
    ? finishedRun.chapters.reduce((sum, chapter) => sum + chapter.fromCache, 0)
    : null;
  const anchorPcts = manifest.shots
    .map((shot) => shot.anchorPct)
    .filter((value): value is number => typeof value === "number");

  const metrics: E2EMetrics = {
    ok: true,
    generatedAt: new Date().toISOString(),
    pipelineOnly: audio.placeholder || bgm.placeholder || logo.placeholder,
    pipelineOnlyReason: audio.placeholder || bgm.placeholder || logo.placeholder ? PLACEHOLDER_WARNING : "",
    spec: {
      path: options.specPath,
      id: spec.id,
      schemaVersion: spec.schemaVersion,
      revision: spec.revision,
      hash: contentHash(spec),
      fps,
      durationInFrames: expectedFrames,
      durationSec,
      chapters: spec.chapters.length,
      shots: chapter.shots.length,
      summary,
    },
    audio: {
      assetId: audioAssetId,
      path: audio.file,
      relative: audio.relative,
      placeholder: audio.placeholder,
      source: audio.source,
      reason: audio.reason,
      sampleRate,
      samples: durationSamples,
      durationSec,
    },
    assets: {
      publicDir,
      audioAssetId,
      bgmAssetId: bgm.assetId,
      logoAssetId: logo.assetId,
      bgmPlaceholder: bgm.placeholder,
      logoPlaceholder: logo.placeholder,
    },
    storyboard: {
      pass: manifest.pass,
      shots: manifest.shots.length,
      stills: stillCount,
      blockDistribution,
      anchorPassCount,
      anchorPassRate: manifest.shots.length === 0 ? 0 : anchorPassCount / manifest.shots.length,
      anchorMinPct: anchorPcts.length > 0 ? Math.min(...anchorPcts) : null,
      manifestPath,
      stillsDir,
    },
    verifyStills: {
      pass: stillGate.pass,
      errors: (stillGate.errors ?? []).length,
      warns: (stillGate.warns ?? []).length,
      acceptedWithWarnings: stillGate.acceptedWithWarnings === true,
      gatePath: verifyStillsPath,
      metrics: stillGate.metrics ?? null,
    },
    render: {
      ok: renderManifest.status === "done",
      requested: result.trace.some((event) => event.tool === "render.video"),
      frames: renderManifest.frames ?? expectedFrames,
      wallMs: renderVideoWallMs,
      renderedShots,
      cachedShots,
      mp4Source: renderManifest.mp4,
      finalPath,
    },
    timing: {
      totalWallMs,
      storyboardStillWallMs,
      renderVideoWallMs,
    },
    director: {
      runId: result.runId,
      status: result.status,
      stopReason: result.stopReason,
      toolCalls: result.budget.toolCalls,
      steps: result.budget.steps,
      tracePath,
      tools: result.trace
        .filter((event) => event.tool !== null)
        .map((event) => event.tool as string),
    },
    paths: {
      outDir,
      storeDir,
      storyboardDir,
      stillsDir,
      verifyStills: verifyStillsPath,
      finalMp4: finalPath,
      metrics: metricsPath,
    },
  };

  writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  printSummary(metrics);
}

function printSummary(metrics: E2EMetrics): void {
  const lines = [
    "",
    "=== M1 E2E ===",
    `mode        ${metrics.realMedia ? "real-media（真实 TTS + align）" : "pipeline-only"}`,
    `spec        ${metrics.spec.id} (${metrics.spec.shots} 镜 / ${metrics.spec.durationSec.toFixed(3)}s)`,
    `blocks      ${Object.entries(metrics.storyboard.blockDistribution)
      .map(([block, count]) => `${block}:${count}`)
      .join("  ")}`,
    `storyboard  pass=${metrics.storyboard.pass} shots=${metrics.storyboard.shots} stills=${metrics.storyboard.stills}`,
    `anchor      ${metrics.storyboard.anchorPassCount}/${metrics.storyboard.shots} (${(
      metrics.storyboard.anchorPassRate * 100
    ).toFixed(1)}%)`,
    `verify     pass=${metrics.verifyStills.pass} errors=${metrics.verifyStills.errors} warns=${metrics.verifyStills.warns}`,
    ...(metrics.realMedia
      ? [
          `tts         ${(metrics.realMedia.tts.wallMs / 1000).toFixed(1)}s / ${metrics.realMedia.tts.segments} 段 / ${metrics.realMedia.tts.durationSec.toFixed(3)}s / synth=${metrics.realMedia.tts.synthCalls} / http=${metrics.realMedia.tts.httpCalls}`,
          `align       ${(metrics.realMedia.align.wallMs / 1000).toFixed(1)}s / ${metrics.realMedia.align.words} words / segmentsComplete=${String((metrics.realMedia.align.checks as { segmentsComplete?: boolean }).segmentsComplete)} / partial=${metrics.realMedia.align.partial}`,
        ]
      : []),
    `render      ${metrics.render.frames} frames / ${(metrics.timing.renderVideoWallMs / 1000).toFixed(1)}s`,
    `total wall  ${(metrics.timing.totalWallMs / 1000).toFixed(1)}s`,
    `final       ${metrics.paths.finalMp4}`,
    `metrics     ${metrics.paths.metrics}`,
    `pipeline-only ${metrics.pipelineOnly ? "YES — " + metrics.pipelineOnlyReason : "no"}`,
    "",
  ];
  console.log(lines.join("\n"));
}

function writeFailure(error: unknown, options: CliOptions): void {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;
  mkdirSync(options.outDir, { recursive: true });
  const metricsPath = join(options.outDir, "metrics.json");
  const metrics = {
    ok: false,
    generatedAt: new Date().toISOString(),
    mode: options.realMedia ? "real-media" : "pipeline-only",
    pipelineOnly: !options.realMedia,
    pipelineOnlyReason: options.realMedia
      ? "真实 TTS/align 失败：只记录错误，不伪造音频、words 或 verify pass。"
      : PLACEHOLDER_WARNING,
    error: { message, ...(stack ? { stack } : {}) },
  };
  writeFileSync(metricsPath, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");
  console.error(`\nM1 E2E FAILED: ${message}\n`);
  if (stack) console.error(stack);
  console.error(`失败记录：${metricsPath}`);
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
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
      console.error(`配置校验失败：${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
    return;
  }

  try {
    if (options.realMedia) {
      await runRealMedia(options);
    } else {
      await run(options);
    }
  } catch (error) {
    writeFailure(error, options);
    process.exitCode = 1;
  }
}

await main();
