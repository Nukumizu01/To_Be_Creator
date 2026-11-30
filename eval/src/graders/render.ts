/**
 * 渲染探针：真实跑一遍 Remotion 合成链，量三个数字。
 *
 * 口径（报告里会原样写出来，不冒充满片耗时）：
 * - 预览耗时：`preview.frames` 帧 @ 0.5 分辨率，含逐镜头渲染 + concat + mux + 终混
 * - 渲染耗时：`render.frames` 帧 @ 0.5 分辨率，同上（不含 bundle，bundle 预热过）
 * - 同 spec 一致性：同 props 再渲一遍，抽样 5 帧比 PNG 字节 + 总帧数
 *
 * 为什么只渲前几秒：20 条 × 60s 全片在 CI 上不可行；探针固定工作量，
 * 既能卡住「退化」，又不把机器差异放大成假红。
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chapterTotalFrames, roundDiv, type VideoSpec } from "@video/spec";
import {
  AssetResolverError,
  assertPhysicalProps,
  ensureBundle,
  layoutCaption,
  probe,
  runFfmpeg,
  runProject,
  specToProps,
  withSize,
  type AssetResolver,
  type Props,
} from "@video/render";
import type { RenderProbe } from "../types.js";
import { synthVoice, writeLogo, writeWav } from "../render/wav.js";

export interface RenderProbeConfig {
  previewFrames: number;
  renderFrames: number;
  /** 0.5 = 半分辨率（design §9.4 预览口径）。 */
  scale: number;
  log: (message: string) => void;
}

export interface ProbeAssetIds {
  /** 人声：章节整轨音频的 assetId。 */
  audio: string;
  /** Logo：`spec.theme.logo.assetId`（可选）。 */
  logo?: string;
  /** BGM：eval 离线 stub 不产出，出现即显式拒绝。 */
  bgm?: string;
}

export interface ProbeAssetTargets {
  audio: { src: string; file?: string };
  logo?: { src: string };
}

/**
 * eval 自己的 AssetResolver：
 * 只解析「本探针刚写进 eval publicDir 的」人声与 Logo。
 * - 未知 assetId：抛 AssetResolverError，绝不猜 `public/assets` 路径；
 * - BGM：离线 stub 没有素材，出现即显式拒绝（不静默降级成静音）。
 */
export function createProbeAssetResolver(
  ids: ProbeAssetIds,
  targets: ProbeAssetTargets,
): AssetResolver {
  return (assetId: string) => {
    if (assetId === ids.audio) {
      return { ...targets.audio };
    }
    if (ids.logo !== undefined && assetId === ids.logo) {
      if (!targets.logo) {
        throw new AssetResolverError(
          "ASSET_NOT_RESOLVED",
          `Logo assetId ${assetId} 没有对应的 public 文件；eval 不会猜测 public/assets 路径`,
          { assetId },
        );
      }
      return { src: targets.logo.src };
    }
    if (ids.bgm !== undefined && assetId === ids.bgm) {
      throw new AssetResolverError(
        "ASSET_NOT_RESOLVED",
        `eval offline-stub 不提供 BGM 素材（assetId ${assetId}）；M1 探针只验证人声 + Logo`,
        { assetId },
      );
    }
    throw new AssetResolverError(
      "ASSET_NOT_RESOLVED",
      `未知 assetId ${assetId}：eval 只解析探针写入 publicDir 的人声/Logo，不回退 public/assets 猜测`,
      { assetId },
    );
  };
}

const SAMPLE_FRACTIONS = [0, 0.25, 0.5, 0.75, 1] as const;

function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function silent(): (message: string) => void {
  return () => undefined;
}

async function extractFrames(file: string, frames: readonly number[], dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const out: string[] = [];
  for (const frame of frames) {
    const target = path.join(dir, `frame-${frame}.png`);
    await runFfmpeg([
      "-y",
      "-i",
      file,
      "-vf",
      `trim=start_frame=${frame}:end_frame=${frame + 1}`,
      "-vsync",
      "0",
      "-frames:v",
      "1",
      target,
    ]);
    out.push(target);
  }
  return out;
}

function buildProps(
  spec: VideoSpec,
  frames: number,
  assets: AssetResolver,
  scale: number,
): Props {
  const chapter = spec.chapters[0]!;
  const base = specToProps(spec, chapter, { maxFrames: frames, assets });
  const size = {
    width: Math.max(2, Math.round(spec.size.width * scale)),
    height: Math.max(2, Math.round(spec.size.height * scale)),
  };
  return assertPhysicalProps(withSize(base, size));
}

export async function runRenderProbe(
  spec: VideoSpec,
  caseId: string,
  outDir: string,
  config: RenderProbeConfig,
): Promise<RenderProbe> {
  const log = config.log;
  const chapter = spec.chapters[0]!;
  const fps = spec.size.fps;
  const chapterFrames = chapterTotalFrames(chapter, fps);
  const previewFrames = Math.max(2, Math.min(config.previewFrames, chapterFrames));
  const renderFrames = Math.max(2, Math.min(config.renderFrames, chapterFrames));

  const cacheDir = path.join(outDir, "..", ".cache");
  const silentLog = silent();

  // eval 专用 publicDir：不再读写 packages/render/public。
  const publicDir = path.join(outDir, "public");
  const assetsDir = path.join(publicDir, "assets");
  mkdirSync(assetsDir, { recursive: true });

  const token = `eval-${caseId}`;
  const previewAudio = `${token}-preview.wav`;
  const renderAudio = `${token}-render.wav`;
  const logoName = `${token}-logo.svg`;

  const sampleRate = chapter.measurement.asset.sampleRate;
  const previewSamples = roundDiv(previewFrames * sampleRate, fps);
  const renderSamples = roundDiv(renderFrames * sampleRate, fps);
  writeWav(path.join(assetsDir, previewAudio), synthVoice(chapter, previewSamples, sampleRate), sampleRate);
  writeWav(path.join(assetsDir, renderAudio), synthVoice(chapter, renderSamples, sampleRate), sampleRate);
  writeLogo(path.join(assetsDir, logoName), spec.theme.palette[2] ?? "#FFB020");

  const audioAssetId = chapter.measurement.asset.id;
  const logoAssetId = spec.theme.logo?.assetId;
  const bgmAssetId = spec.audio.bgm?.assetId;
  const assetIds: ProbeAssetIds = {
    audio: audioAssetId,
    ...(logoAssetId ? { logo: logoAssetId } : {}),
    ...(bgmAssetId ? { bgm: bgmAssetId } : {}),
  };

  // bundle 预热：不计入预览/渲染耗时。publicDir 的指纹参与缓存键（D 的新契约），
  // 换 case 素材即自动换 bundle，不会读到旧资源。
  const bundle = await ensureBundle({ cacheDir, publicDir, log: silentLog });

  const previewProps = buildProps(
    spec,
    previewFrames,
    createProbeAssetResolver(assetIds, {
      audio: { src: `assets/${previewAudio}`, file: path.join(assetsDir, previewAudio) },
      ...(logoAssetId ? { logo: { src: `assets/${logoName}` } } : {}),
    }),
    config.scale,
  );
  const renderProps = buildProps(
    spec,
    renderFrames,
    createProbeAssetResolver(assetIds, {
      audio: { src: `assets/${renderAudio}`, file: path.join(assetsDir, renderAudio) },
      ...(logoAssetId ? { logo: { src: `assets/${logoName}` } } : {}),
    }),
    config.scale,
  );

  log(`  预览 ${previewFrames} 帧 @ ${previewProps.size.width}×${previewProps.size.height}`);
  const previewStarted = Date.now();
  await runProject({
    name: `${caseId}-preview`,
    chapters: [previewProps],
    outDir: path.join(outDir, "preview"),
    cacheDir,
    publicDir,
    force: true,
    log: silentLog,
  });
  const previewMs = Date.now() - previewStarted;

  log(`  渲染 ${renderFrames} 帧（bundle ${bundle.cached ? "cached" : bundle.key.slice(0, 8)}）`);
  const renderStarted = Date.now();
  const first = await runProject({
    name: `${caseId}-render`,
    chapters: [renderProps],
    outDir: path.join(outDir, "render"),
    cacheDir,
    publicDir,
    force: true,
    log: silentLog,
  });
  const renderMs = Date.now() - renderStarted;

  const repeat = await runProject({
    name: `${caseId}-repeat`,
    chapters: [renderProps],
    outDir: path.join(outDir, "repeat"),
    cacheDir,
    publicDir,
    force: true,
    log: silentLog,
  });

  /* ---------- 一致性：总帧数 + 抽样 5 帧 PNG 字节 ---------- */
  const totalFrames = renderProps.durationInFrames;
  const sampleFrames = SAMPLE_FRACTIONS.map((fraction) =>
    Math.min(totalFrames - 1, Math.round(fraction * (totalFrames - 1))),
  );
  const uniqueFrames = [...new Set(sampleFrames)];
  const firstDir = path.join(outDir, "frames-first");
  const repeatDir = path.join(outDir, "frames-repeat");
  const firstFrames = await extractFrames(first.finalFile, uniqueFrames, firstDir);
  const repeatFrames = await extractFrames(repeat.finalFile, uniqueFrames, repeatDir);

  let matched = 0;
  firstFrames.forEach((file, index) => {
    if (sha256File(file) === sha256File(repeatFrames[index]!)) matched += 1;
  });

  const firstInfo = await probe(first.finalFile);
  const repeatInfo = await probe(repeat.finalFile);
  const mp4FramesEqual =
    firstInfo.videoFrames !== null &&
    repeatInfo.videoFrames !== null &&
    firstInfo.videoFrames === repeatInfo.videoFrames;

  const propsHashOf = (result: typeof first): string | null => {
    const video = result.manifest["video"] as { chapters?: Array<{ propsHash?: string }> } | undefined;
    return video?.chapters?.[0]?.propsHash ?? null;
  };
  const shotKeysStable = propsHashOf(first) !== null && propsHashOf(first) === propsHashOf(repeat);

  /* ---------- 字幕结构（不遮挡 / 可断行） ---------- */
  const captionFailures: string[] = [];
  let pages = 0;
  const caption = previewProps.theme.caption;
  for (const shot of previewProps.shots) {
    const layout = layoutCaption(shot.words, {
      maxCharsPerLine: caption.maxCharsPerLine,
      maxLines: caption.maxLines,
    });
    pages += layout.pages.length;
    for (const page of layout.pages) {
      if (page.lines.length > caption.maxLines) {
        captionFailures.push(`${shot.id} 字幕 ${page.lines.length} 行 > ${caption.maxLines}`);
      }
      for (const line of page.lines) {
        if (line.units > caption.maxCharsPerLine) {
          captionFailures.push(`${shot.id} 单行 ${line.units.toFixed(1)} 字宽 > ${caption.maxCharsPerLine}`);
        }
      }
    }
  }

  const loudness = first.mix.loudness
    ? { lufs: first.mix.loudness.measuredLufs, truePeakDb: first.mix.loudness.truePeakDb }
    : null;

  return {
    caseId,
    chapterId: chapter.id,
    scale: config.scale,
    size: previewProps.size,
    frames: { preview: previewFrames, render: renderFrames },
    previewMs,
    renderMs,
    consistency: {
      framesCompared: uniqueFrames.length,
      framesMatched: matched,
      ratio: uniqueFrames.length > 0 ? matched / uniqueFrames.length : 0,
      shotKeysStable,
      mp4FramesEqual,
    },
    loudness,
    captions: { pages, ok: captionFailures.length === 0, failures: captionFailures.slice(0, 5) },
    renderError: null,
  };
}
