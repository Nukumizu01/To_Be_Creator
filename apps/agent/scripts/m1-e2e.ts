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
 */

import { existsSync, mkdirSync, readFileSync, copyFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import {
  contentHash,
  parseSpec,
  sampleToFrame,
  summarizeSpec,
  type Region,
  type SceneLayer,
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
  type Props,
  type ResolvedAsset,
  type RunResult,
  type StoryboardManifest,
} from "@video/render";
import {
  createAgentDeps,
  createDirectorRuntime,
  ScriptedPlanner,
  writeWav,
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

const PLACEHOLDER_SAMPLE_RATE = 32_000;
const PLACEHOLDER_VOICE = "placeholder-voice-60s.wav";
const PLACEHOLDER_BGM = "placeholder-bgm-60s.wav";
const PLACEHOLDER_LOGO = "placeholder-logo.png";

interface CliOptions {
  check: boolean;
  help: boolean;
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
  fixtureCompat: {
    rawStoryboardPass: boolean;
    repaired: boolean;
    repairs: FixtureRepair[];
    rawManifestPath: string | null;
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
  error?: { message: string; stack?: string };
}

const PLACEHOLDER_WARNING =
  "AUDIO/ASSET PLACEHOLDER：人声、BGM、logo 均为脚本生成的占位素材（pipeline-only），" +
  "只验证 Director ports → storyboard → still gate → render 链路，不代表真实配音/对齐质量。";

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    check: false,
    help: false,
    specPath: DEFAULT_SPEC,
    outDir: DEFAULT_OUT,
    scale: 1,
  };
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
  return options;
}

function usage(): string {
  return [
    "m1-e2e.ts — M1 60s 端到端（pipeline-only 音频默认）",
    "",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e.ts --check   只校验配置，不写产物",
    "  pnpm --filter @video/agent tsx scripts/m1-e2e.ts           跑完整链路",
    "",
    "可选：",
    "  --spec <path>    默认 packages/spec/fixtures/valid/spec-scene-60s.json",
    "  --out <dir>      默认 apps/agent/out/m1-e2e",
    "  --audio <wav>    真实 32k / mono / 60s 人声；不给则生成占位 wav",
    "  --scale <n>      render.video 入参 scale（当前实现只记录，不改画幅）",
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

interface FixtureRepair {
  shotId: string;
  block: string;
  errors: string[];
  actions: string[];
}

interface FixtureCompat {
  inputSpec: VideoSpec;
  renderedSpec: VideoSpec;
  rawManifest: StoryboardManifest;
  renderedManifest: StoryboardManifest;
  repairs: FixtureRepair[];
}

function nextLayerId(scene: { layers: SceneLayer[] }): string {
  let max = 0;
  for (const layer of scene.layers) {
    const match = /^l(\d{2})$/u.exec(layer.id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `l${String(max + 1).padStart(2, "0")}`;
}

function anchorShape(
  id: string,
  slot: string,
  options: {
    shape?: "rect" | "circle";
    fill?: "accent" | "surface" | "fg" | "none";
    opacity?: number;
    region?: Region;
    atWord: number;
  },
): SceneLayer {
  return {
    id,
    kind: "shape",
    slot,
    shape: options.shape ?? "rect",
    fill: options.fill ?? "surface",
    opacity: options.opacity ?? 0.24,
    ...(options.region ? { region: options.region } : {}),
    motion: { preset: "fade", atWord: options.atWord },
  };
}

/**
 * 地基 fixture 的 scene 槽位/锚点落后于当前 render block manifest：
 * - stat-slam 只有小角标 icon（<6%），无合格锚点；
 * - split-compare 只有中缝细线 + 小 icon，没有左右面板；
 * - list-reveal 用 item1..3 代替 num1..3，缺必填编号，也没有 ≥6% 锚点。
 *
 * 这是跨目录契约漂移。E2E 不修改 packages/spec / packages/render，而是在**渲染前**
 * 做一次确定性兼容修复（只 patch scene 白名单字段：layers），并把修复项写进 metrics。
 * 修复后仍由真实 buildStoryboardManifest / verify.stills 判定；不通过就不渲染。
 */
function applyFixtureCompat(
  spec: VideoSpec,
  failing: Map<string, string[]>,
  rawManifest: StoryboardManifest,
): FixtureRepair[] {
  const repairs: FixtureRepair[] = [];
  const byShotId = new Map(rawManifest.shots.map((shot) => [shot.shotId, shot]));
  const sampleRate = spec.chapters[0]!.measurement.asset.sampleRate;
  const fps = spec.size.fps;

  for (const chapter of spec.chapters) {
    const words = chapter.measurement.words;
    for (const shot of chapter.shots) {
      if (!shot.scene) continue;
      const scene = shot.scene;
      const errors = failing.get(shot.id) ?? [];
      const actions: string[] = [];

      if (errors.length > 0) {
        if (scene.archetype === "stat-slam") {
          if (!scene.layers.some((layer) => layer.slot === "corner" && layer.kind === "shape")) {
            scene.layers.push(
              anchorShape(nextLayerId(scene), "corner", {
                region: [0.52, 0.09, 0.42, 0.14],
                fill: "surface",
                opacity: 0.24,
                atWord: shot.fromWord,
              }),
            );
            actions.push("add stat-slam corner shape anchor (region ≥6% safe area)");
          }
        } else if (scene.archetype === "split-compare") {
          if (!scene.layers.some((layer) => layer.slot === "leftPanel")) {
            scene.layers.push(
              anchorShape(nextLayerId(scene), "leftPanel", {
                fill: "surface",
                opacity: 0.22,
                atWord: shot.fromWord,
              }),
            );
            actions.push("add split-compare leftPanel shape anchor");
          }
        } else if (scene.archetype === "list-reveal") {
          for (const slot of ["num1", "num2", "num3"] as const) {
            if (!scene.layers.some((layer) => layer.slot === slot)) {
              scene.layers.push(
                anchorShape(nextLayerId(scene), slot, {
                  shape: "circle",
                  fill: "surface",
                  opacity: 0.4,
                  atWord: shot.fromWord,
                }),
              );
              actions.push(`add list-reveal required slot ${slot}`);
            }
          }
          if (!scene.layers.some((layer) => layer.slot === "rail")) {
            scene.layers.push(
              anchorShape(nextLayerId(scene), "rail", {
                region: [0.07, 0.32, 0.11, 0.405],
                fill: "accent",
                opacity: 0.18,
                atWord: shot.fromWord,
              }),
            );
            actions.push("add list-reveal rail shape anchor (region ≥6% safe area)");
          }
        }
      }

      // verify.stills data-integrity：data-chart 必须有「来源：」文本。
      if (scene.archetype === "data-chart") {
        const hasSource = scene.layers.some(
          (layer) =>
            layer.kind === "text" &&
            (layer.slot.includes("source") || /来源|source/iu.test(layer.text)),
        );
        if (!hasSource) {
          scene.layers.push({
            id: nextLayerId(scene),
            kind: "text",
            slot: "source",
            text: "来源：瑞利散射（fixture 示例）",
            size: "label",
            color: "muted",
            motion: { preset: "fade", atWord: shot.fromWord },
          });
          actions.push("add data-chart source text");
        }
      }

      // verify.stills anchor-timing：主视觉必须在前 20% 入场（S1 10% 帧可见）。
      const manifestShot = byShotId.get(shot.id);
      if (manifestShot && manifestShot.anchorLayers.length > 0) {
        const limit = Math.floor(shot.durationInFrames * 0.2);
        for (const layerId of manifestShot.anchorLayers) {
          const layer = scene.layers.find((item) => item.id === layerId);
          if (!layer || layer.motion.atWord === undefined) continue;
          const word = words[layer.motion.atWord];
          if (!word) continue;
          const atFrame = sampleToFrame(word.startSample, sampleRate, fps) - shot.startFrame;
          if (atFrame > limit) {
            const before = layer.motion.atWord;
            layer.motion = { ...layer.motion, atWord: shot.fromWord };
            actions.push(
              `move anchor ${layerId} atWord ${before}→${shot.fromWord} (atFrame ${atFrame} > ${limit})`,
            );
          }
        }
      }

      if (actions.length > 0) {
        repairs.push({ shotId: shot.id, block: scene.archetype, errors, actions });
      }
    }
  }
  return repairs;
}

function compatibilityCheck(spec: VideoSpec, chapterId: string, assets: AssetResolver): FixtureCompat {
  const inputProps = specToProps(spec, spec.chapters[0]!, { assets });
  const rawManifest = buildStoryboardManifest(inputProps, { chapterId });
  if (rawManifest.pass) {
    return {
      inputSpec: spec,
      renderedSpec: spec,
      rawManifest,
      renderedManifest: rawManifest,
      repairs: [],
    };
  }

  const failing = new Map(
    rawManifest.shots
      .filter((shot) => !shot.pass)
      .map((shot) => [shot.shotId, shot.errors.map((error) => error.code)] as const),
  );
  const renderedSpec = structuredClone(spec);
  const repairs = applyFixtureCompat(renderedSpec, failing, rawManifest);
  const repairedProps = specToProps(renderedSpec, renderedSpec.chapters[0]!, { assets });
  const renderedManifest = buildStoryboardManifest(repairedProps, { chapterId });

  if (!renderedManifest.pass) {
    throw new Error(
      `fixture 兼容修复后 storyboard 仍不通过：${renderedManifest.shots
        .filter((shot) => !shot.pass)
        .map((shot) => `${shot.shotId}: ${shot.errors.map((error) => error.code).join(",")}`)
        .join(" | ")}`,
    );
  }

  return { inputSpec: spec, renderedSpec, rawManifest, renderedManifest, repairs };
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
    audio: options.audioPath
      ? { mode: "real", path: options.audioPath }
      : { mode: "placeholder-or-fixture", note: "运行时会优先查 assets.json，再生成 60s 占位 wav" },
    pipelineOnly: !options.audioPath,
    pipelineOnlyReason: options.audioPath ? undefined : PLACEHOLDER_WARNING,
    ffmpeg: ffmpegPath(),
    ffprobe: ffprobePath(),
  };
  console.log(JSON.stringify(report, null, 2));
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

  /* 2. 预检：specToProps 必须走 AssetResolver，并产出与 spec 一致的镜数/帧数。 */
  const compat = compatibilityCheck(spec, chapter.id, assets);
  const renderedSpec = compat.renderedSpec;
  const renderedChapter = renderedSpec.chapters[0]!;
  const props: Props = specToProps(renderedSpec, renderedChapter, { assets });
  if (props.shots.length !== renderedChapter.shots.length) {
    throw new Error(
      `specToProps 镜头数不一致：${props.shots.length} ≠ ${renderedChapter.shots.length}`,
    );
  }
  if (props.durationInFrames !== expectedFrames) {
    throw new Error(`specToProps 帧数不一致：${props.durationInFrames} ≠ ${expectedFrames}`);
  }
  const propsHash = contentHash(props);
  if (compat.repairs.length > 0) {
    console.warn(
      `[fixture] raw storyboard pass=false；已做 ${compat.repairs.length} 镜兼容修复（详见 storyboard/raw-preflight.json 与 metrics.json）`,
    );
  }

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

  /* 5. 种入 fixture spec（如需要先做确定性 scene 兼容修复；不伪造 validate 结果）。 */
  await runtime.store.write("spec", renderedSpec, {
    toolCallId: "seed-m1-e2e-spec",
    // 允许同一个 out 目录重复跑：新 revision 覆盖为“最新 spec”。
    expectedRevision: "any",
    summary: `fixture ${renderedSpec.id} / ${renderedChapter.shots.length} 镜`,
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

  const rawManifestPath = join(storyboardDir, "raw-preflight.json");
  writeFileSync(
    rawManifestPath,
    `${JSON.stringify(
      {
        fixture: options.specPath,
        rawPass: compat.rawManifest.pass,
        repairs: compat.repairs,
        rawShots: compat.rawManifest.shots.map((shot) => ({
          shotId: shot.shotId,
          block: shot.block,
          pass: shot.pass,
          errors: shot.errors,
        })),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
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
      id: renderedSpec.id,
      schemaVersion: renderedSpec.schemaVersion,
      revision: renderedSpec.revision,
      hash: contentHash(renderedSpec),
      fps,
      durationInFrames: expectedFrames,
      durationSec,
      chapters: renderedSpec.chapters.length,
      shots: renderedChapter.shots.length,
      summary,
    },
    fixtureCompat: {
      rawStoryboardPass: compat.rawManifest.pass,
      repaired: compat.repairs.length > 0,
      repairs: compat.repairs,
      rawManifestPath: compat.repairs.length > 0 ? rawManifestPath : null,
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
    `spec        ${metrics.spec.id} (${metrics.spec.shots} 镜 / ${metrics.spec.durationSec}s)`,
    `blocks      ${Object.entries(metrics.storyboard.blockDistribution)
      .map(([block, count]) => `${block}:${count}`)
      .join("  ")}`,
    `storyboard  pass=${metrics.storyboard.pass} shots=${metrics.storyboard.shots} stills=${metrics.storyboard.stills}`,
    `anchor      ${metrics.storyboard.anchorPassCount}/${metrics.storyboard.shots} (${(
      metrics.storyboard.anchorPassRate * 100
    ).toFixed(1)}%)`,
    `verify     pass=${metrics.verifyStills.pass} errors=${metrics.verifyStills.errors} warns=${metrics.verifyStills.warns}`,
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
    pipelineOnly: true,
    pipelineOnlyReason: PLACEHOLDER_WARNING,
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
    await run(options);
  } catch (error) {
    writeFailure(error, options);
    process.exitCode = 1;
  }
}

await main();
