import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSpec, type VideoSpec } from "@video/spec";
import { compileStyle, listStylePacks, type StylePack } from "@video/style";
import { specToProps } from "../src/adapters/fromSpec";
import { ensureBundle } from "../src/pipeline/bundle";
import { renderShotStill } from "../src/pipeline/render";
import {
  buildStyleBaseline,
  compareStyleBaseline,
  type StyleBaseline,
} from "../src/styleBaseline";
import { asNumber, asString, parseArgs } from "./args";

/**
 * 三风格抽帧对比（Phase 0 验收）：
 *   pnpm --filter @video/render style:compare
 *
 * 同一份带音频/词流的 timed Spec，只换 Style Pack 的 theme/scene 默认值，
 * 渲染同一镜、同一帧；输出 3 张 PNG + contact-sheet + summary.json。
 * 不调 LLM / TTS / align，验证的是「风格资产 → 渲染」这条链路。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = parseArgs();
const specPath = path.resolve(
  root,
  asString(args.spec, path.join("..", "..", "packages", "spec", "fixtures", "valid", "spec-scene-60s.json")),
);
const audioFile = path.resolve(
  root,
  asString(args.audio, path.join("..", "..", "packages", "spec", "fixtures", "audio", "demo-15s.wav")),
);
const outDir = path.resolve(root, asString(args.out, path.join("out", "style-compare")));
const refsDir = path.resolve(root, "..", "style", "references");
const frame = Math.trunc(asNumber(args.frame, 30));
const writeBaseline = Boolean(args["write-baseline"]);
const checkBaseline = Boolean(args["check"]);
const baselinePath = path.resolve(
  root,
  asString(args.baseline, path.join("fixtures", "style-baseline.json")),
);

const spec = parseSpec(JSON.parse(readFileSync(specPath, "utf8")));
const chapter = spec.chapters[0]!;
const shotId = asString(args.shot, chapter.shots[0]!.id);

function themedSpec(pack: StylePack): VideoSpec {
  const compiled = compileStyle(pack);
  const { logo: _logo, ...theme } = spec.theme;
  return {
    ...spec,
    theme: {
      ...theme,
      palette: compiled.theme.palette,
      font: compiled.theme.font,
      caption: { ...spec.theme.caption, ...compiled.theme.caption },
      motion: compiled.theme.motion,
    },
    // 对比只验证画面；BGM 不参与 still。
    audio: { ...spec.audio, bgm: null },
  };
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** 最小 PNG 解码（8-bit、非交错、RGB/RGBA/灰度），避免依赖 ffmpeg 的扩展滤镜。 */
function decodePngRgb(file: string): { width: number; height: number; pixels: Uint8Array } {
  const buffer = readFileSync(file);
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8] ?? 0;
      colorType = data[9] ?? 0;
      interlace = data[12] ?? 0;
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (bitDepth !== 8 || interlace !== 0 || channels === 0) {
    throw new Error(`不支持的 PNG：bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = new Uint8Array(width * height * 3);
  const previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    const filter = raw[rowStart] ?? 0;
    const current = new Uint8Array(stride);
    for (let x = 0; x < stride; x += 1) {
      const rawValue = raw[rowStart + 1 + x] ?? 0;
      const left = x >= channels ? (current[x - channels] ?? 0) : 0;
      const up = previous[x] ?? 0;
      const upLeft = x >= channels ? (previous[x - channels] ?? 0) : 0;
      let value = rawValue;
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error(`不支持的 PNG 行过滤：${filter}`);
      }
      current[x] = value & 0xff;
    }
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = (y * width + x) * 3;
      if (channels === 1) {
        const gray = current[source] ?? 0;
        pixels[target] = gray;
        pixels[target + 1] = gray;
        pixels[target + 2] = gray;
      } else {
        pixels[target] = current[source] ?? 0;
        pixels[target + 1] = current[source + 1] ?? 0;
        pixels[target + 2] = current[source + 2] ?? 0;
      }
    }
    previous.set(current);
  }
  return { width, height, pixels };
}

function averageRgb(image: { width: number; height: number; pixels: Uint8Array }): [number, number, number] {
  const count = image.width * image.height;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < image.pixels.length; i += 3) {
    r += image.pixels[i] ?? 0;
    g += image.pixels[i + 1] ?? 0;
    b += image.pixels[i + 2] ?? 0;
  }
  return [Math.round(r / count), Math.round(g / count), Math.round(b / count)];
}

/** 8×8 缩略图的 RGB 平均差；0 表示像素完全一致。 */
function imageDistance(
  left: { width: number; height: number; pixels: Uint8Array },
  right: { width: number; height: number; pixels: Uint8Array },
): number {
  let total = 0;
  let count = 0;
  const stepX = Math.max(1, Math.floor(left.width / 8));
  const stepY = Math.max(1, Math.floor(left.height / 8));
  for (let y = 0; y < left.height; y += stepY) {
    for (let x = 0; x < left.width; x += stepX) {
      const li = (y * left.width + x) * 3;
      const ri = (y * right.width + x) * 3;
      total += Math.abs((left.pixels[li] ?? 0) - (right.pixels[ri] ?? 0));
      total += Math.abs((left.pixels[li + 1] ?? 0) - (right.pixels[ri + 1] ?? 0));
      total += Math.abs((left.pixels[li + 2] ?? 0) - (right.pixels[ri + 2] ?? 0));
      count += 3;
    }
  }
  return total / Math.max(1, count);
}

mkdirSync(outDir, { recursive: true });
const bundle = await ensureBundle({
  root,
  cacheDir: path.join(root, "out", ".cache"),
});

const results: Array<{
  id: string;
  label: string;
  file: string;
  bytes: number;
  sha256: string;
  averageRgb: [number, number, number];
  font: string;
  motion: string;
  palette: [string, string, string];
}> = [];
const images: Array<{ width: number; height: number; pixels: Uint8Array }> = [];

for (const pack of listStylePacks()) {
  const themed = themedSpec(pack);
  const props = specToProps(themed, themed.chapters[0]!, {
    assets: () => ({ src: "assets/demo-15s.wav", file: audioFile }),
  });
  const shot = props.shots.find((item) => item.id === shotId) ?? props.shots[0]!;
  const output = path.join(outDir, `${pack.id}.png`);
  await renderShotStill({
    serveUrl: bundle.serveUrl,
    publicDir: bundle.publicDir,
    props,
    shot,
    frame: Math.max(0, Math.min(frame, shot.durationInFrames - 1)),
    output,
  });
  if (writeBaseline) {
    const referenceProps = specToProps(themed, themed.chapters[0]!, {
      assets: () => ({ src: "assets/demo-15s.wav", file: audioFile }),
      size: { width: 360, height: 640 },
    });
    const referenceShot =
      referenceProps.shots.find((item) => item.id === shotId) ?? referenceProps.shots[0]!;
    mkdirSync(refsDir, { recursive: true });
    await renderShotStill({
      serveUrl: bundle.serveUrl,
      publicDir: bundle.publicDir,
      props: referenceProps,
      shot: referenceShot,
      frame: Math.max(0, Math.min(frame, referenceShot.durationInFrames - 1)),
      output: path.join(refsDir, `${pack.id}.png`),
    });
  }
  const compiled = compileStyle(pack);
  const image = decodePngRgb(output);
  images.push(image);
  results.push({
    id: pack.id,
    label: pack.label,
    file: path.relative(root, output),
    bytes: readFileSync(output).byteLength,
    sha256: sha256(output),
    averageRgb: averageRgb(image),
    font: compiled.theme.font,
    motion: compiled.theme.motion,
    palette: compiled.theme.palette,
  });
}

const hashes = new Set(results.map((item) => item.sha256));
const fonts = new Set(results.map((item) => item.font));
const motions = new Set(results.map((item) => item.motion));
const distances: number[] = [];
for (let i = 0; i < images.length; i += 1) {
  for (let j = i + 1; j < images.length; j += 1) {
    distances.push(imageDistance(images[i]!, images[j]!));
  }
}

const summary = {
  spec: path.relative(root, specPath),
  shotId,
  frame,
  generatedAt: new Date().toISOString(),
  results,
  checks: {
    uniqueImages: hashes.size === results.length,
    distinctFonts: fonts.size >= 2,
    distinctMotions: motions.size === results.length,
    allPairsDiffer: distances.every((value) => value > 1),
    minImageDistance: Math.min(...distances),
  },
};
writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");

// 同尺寸三张图并排成一个 HTML 接触表，方便直接打开肉眼验收。
const sheet = path.join(outDir, "contact-sheet.html");
writeFileSync(
  sheet,
  `<!doctype html>
<meta charset="utf-8">
<title>Style Pack compare</title>
<style>
  body { margin: 0; background: #111; color: #eee; font: 13px/1.5 system-ui; }
  .row { display: flex; gap: 12px; padding: 12px; align-items: flex-start; }
  figure { margin: 0; flex: 1; }
  img { width: 100%; display: block; border: 1px solid #333; }
  figcaption { padding: 6px 2px; color: #bbb; }
</style>
<div class="row">
${results
  .map(
    (item) => `<figure><img src="./${item.id}.png"><figcaption>${item.id} · ${item.label} · ${item.font} · ${item.motion}</figcaption></figure>`,
  )
  .join("\n")}
</div>
`,
  "utf8",
);

console.log(
  results
    .map(
      (item) =>
        `${item.id.padEnd(20)} ${item.sha256.slice(0, 12)}  avg=${item.averageRgb.join(",")}  font=${item.font}  motion=${item.motion}`,
    )
    .join("\n"),
);
console.log(`checks: ${JSON.stringify(summary.checks)}`);
console.log(`out: ${path.relative(root, outDir)}`);

if (
  !summary.checks.uniqueImages ||
  !summary.checks.distinctFonts ||
  !summary.checks.distinctMotions ||
  !summary.checks.allPairsDiffer
) {
  throw new Error(`三风格验收失败：${JSON.stringify(summary.checks)}`);
}

const baselinePacks = results.map(({ id, sha256, bytes, averageRgb, font, motion, palette }) => ({
  id,
  sha256,
  bytes,
  averageRgb,
  font,
  motion,
  palette,
}));
const baselineMeta = { spec: path.relative(root, specPath), shotId, frame };

if (writeBaseline) {
  const baseline = buildStyleBaseline({ ...baselineMeta, results: baselinePacks });
  mkdirSync(path.dirname(baselinePath), { recursive: true });
  writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
  console.log(`baseline written: ${path.relative(root, baselinePath)}`);
  console.log(`references written: ${path.relative(root, refsDir)}`);
}

if (checkBaseline) {
  if (!existsSync(baselinePath)) {
    throw new Error(`基线不存在：${path.relative(root, baselinePath)}（先运行 style:baseline）`);
  }
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as StyleBaseline;
  const compared = compareStyleBaseline(baseline, baselinePacks, baselineMeta);
  console.log(`baseline check: ${compared.ok ? "PASS" : "FAIL"}`);
  if (!compared.ok) {
    console.error(compared.diffs.join("\n"));
    throw new Error(`golden still 基线不一致：${compared.diffs.length} 处`);
  }
}
