/**
 * 单条 render job 的真实执行：Spec → 物理 props → runProject → mp4/manifest。
 *
 * 渲染只读 Spec 与 props；这里只做素材落位（人声 wav → public/assets）与
 * 结果路径整理，不回写 Spec、不调模型。
 */

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { probe, runProject, specToProps, type AssetResolver } from "@video/render";
import { copyAssetIntoPublic } from "./assets.js";
import type { VideoSpec } from "@video/spec";
import type { JobResult, JobRow } from "./jobs.js";

export interface RenderJobOptions {
  outRoot?: string;
  cacheDir?: string;
  /** 与 Agent 共享的资产库目录；缺省读 AGENT_ASSET_DIR。 */
  assetDir?: string;
  /** 跨 job 共享的镜头缓存；缺省读 WORKER_SHOT_CACHE。 */
  shotCacheDir?: string;
  log?: (message: string) => void;
  onProgress?: (status: "rendering" | "encoding", progress: number) => void;
}

function audioFileOf(spec: VideoSpec): string {
  const asset = spec.chapters[0]?.measurement.asset;
  if (!asset?.uri) {
    throw new Error("Spec 缺少 chapter.measurement.asset.uri，无法定位人声 wav");
  }
  if (!existsSync(asset.uri)) {
    throw new Error(`人声 wav 不存在：${asset.uri}`);
  }
  return asset.uri;
}

export function timelineOf(spec: VideoSpec): JobResult["timeline"] {
  const chapter = spec.chapters[0]!;
  const words = chapter.measurement.words;
  const total = chapter.measurement.asset.durationSamples;
  return chapter.shots.map((shot, index) => {
    const first = words[shot.fromWord];
    if (!first) throw new Error(`镜头 ${shot.id} 的 fromWord=${shot.fromWord} 越界`);
    const next = chapter.shots[index + 1];
    const nextWord = next ? words[next.fromWord] : undefined;
    const startSample = first.startSample;
    const endSample = nextWord ? nextWord.startSample : total;
    return { shotId: shot.id, startSample, endSample };
  });
}

export async function renderJob(
  job: JobRow,
  options: RenderJobOptions = {},
): Promise<JobResult> {
  const started = Date.now();
  const spec = JSON.parse(job.spec_json) as VideoSpec;
  const chapter = spec.chapters[0];
  if (!chapter) throw new Error("render job 的 Spec 没有 chapter");

  const outRoot = path.resolve(options.outRoot ?? path.join("out", "worker", job.id));
  const renderDir = path.join(outRoot, "render");
  const publicDir = path.join(outRoot, "public");
  const assetsDir = path.join(publicDir, "assets");
  mkdirSync(assetsDir, { recursive: true });

  const voiceSource = audioFileOf(spec);
  const voiceTarget = path.join(assetsDir, "voice.wav");
  copyFileSync(voiceSource, voiceTarget);

  const assets: AssetResolver = (assetId: string) => {
    if (assetId === chapter.measurement.asset.id) {
      return { src: "assets/voice.wav", file: voiceTarget };
    }
    const assetDir =
      options.assetDir ?? process.env["AGENT_ASSET_DIR"] ?? path.join(process.cwd(), ".data", "assets");
    const asset = copyAssetIntoPublic(assetDir, assetId, assetsDir);
    if (asset) return asset;
    throw new Error(
      `worker 没有 assetId ${assetId} 的素材映射（人声 / AGENT_ASSET_DIR=${assetDir}）`,
    );
  };

  const props = specToProps(spec, chapter, { assets });
  const totalShots = props.shots.length || 1;
  let renderedShots = 0;

  const log = (message: string) => {
    options.log?.(message);
    if (/^\s{2}sh\d+\s+\d+f\b/u.test(message)) {
      renderedShots += 1;
      options.onProgress?.("rendering", 0.05 + (renderedShots / totalShots) * 0.8);
    } else if (message.includes("章拼接完成")) {
      options.onProgress?.("encoding", 0.9);
    }
  };

  const result = await runProject({
    name: `job-${job.id}`,
    chapters: [props],
    outDir: renderDir,
    shotCacheDir:
      options.shotCacheDir ??
      process.env["WORKER_SHOT_CACHE"] ??
      path.join(process.cwd(), ".data", "render-cache", "shots"),
    ...(options.cacheDir ? { cacheDir: path.resolve(options.cacheDir) } : {}),
    publicDir,
    log,
  });

  const media = await probe(result.finalFile);
  options.onProgress?.("encoding", 1);

  return {
    mp4: result.finalFile,
    manifest: result.manifestFile,
    timeline: timelineOf(spec),
    width: media.width ?? props.size.width,
    height: media.height ?? props.size.height,
    fps: props.fps,
    durationSamples: chapter.measurement.asset.durationSamples,
    elapsedMs: Date.now() - started,
  };
}
