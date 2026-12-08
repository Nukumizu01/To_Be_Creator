/**
 * Motion Kit CLI —— Agent 的「视觉能力」入口。
 *
 *   pnpm --filter @video/render kit -- list
 *   pnpm --filter @video/render kit -- describe stat-slam
 *   pnpm --filter @video/render kit -- validate
 *   pnpm --filter @video/render kit -- storyboard     # M1 六镜 × 3 still + manifest
 *   pnpm --filter @video/render kit -- video          # 只读通过 stills 的章
 *   pnpm --filter @video/render kit -- skill
 *   pnpm --filter @video/render kit -- stills
 *   pnpm --filter @video/render kit -- video --film   # 旧 32s 样片
 *   pnpm --filter @video/render kit -- caption
 *
 * list/describe 读注册表；validate 走同一份 scene + 锚点校验；
 * storyboard 出 3 still/镜并写 manifest；video 以 manifest 为硬门。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPhysicalProps } from "../src/props";
import { ensureBundle } from "../src/pipeline/bundle";
import { renderChapter, renderShotStill } from "../src/pipeline/render";
import { isRenderAbortError, throwIfAborted } from "../src/pipeline/abort";
import {
  buildStoryboardManifest,
  renderStoryboard,
  verifyStoryboard,
  type StoryboardManifest,
} from "../src/pipeline/storyboard";
import { CAPTION_HIGHLIGHT_MODES, type CaptionHighlightMode, type Props } from "../src/types";
import { buildKitDemo, buildKitFilm } from "../src/kit/demo";
import {
  buildChronicleFilm,
  buildParchmentFilm,
  buildReferenceFilm,
} from "../src/kit/reference";
import { buildM1Props } from "../src/kit/examples";
import {
  listModules,
  describeModule,
  validateScene,
  skillMarkdown,
} from "../src/kit/registry";
import { asNumber, asString, parseArgs } from "./args";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const first = argv[0];
const command = first && !first.startsWith("--") ? first : "list";
const args = parseArgs();
const film = Boolean(args.film);
const demo = Boolean(args.demo);
const reference = Boolean(args.reference);
const paper = Boolean(args["reference-paper"]);
const chronicle = Boolean(args["reference-chronicle"]);
const outRoot = path.resolve(root, asString(args.out, path.join("out", "kit")));

const highlightArg = asString(args.highlight, "");

/**
 * `--timeout-ms 120000` 或 `--timeout 120`（秒）。
 * 超时通过 AbortSignal.timeout() 触发，reason.name = TimeoutError。
 */
function commandSignal(): AbortSignal | undefined {
  const explicitMs = asNumber(args["timeout-ms"], 0);
  const seconds = asNumber(args.timeout, 0);
  const ms = explicitMs > 0 ? explicitMs : seconds > 0 ? Math.round(seconds * 1000) : 0;
  return ms > 0 ? AbortSignal.timeout(ms) : undefined;
}

function withHighlight(props: Props): Props {
  if (!highlightArg) return props;
  if (!(CAPTION_HIGHLIGHT_MODES as readonly string[]).includes(highlightArg)) {
    throw new Error(`--highlight 只能是 ${CAPTION_HIGHLIGHT_MODES.join(" / ")}`);
  }
  return {
    ...props,
    theme: {
      ...props.theme,
      caption: {
        ...props.theme.caption,
        highlight: highlightArg as CaptionHighlightMode,
      },
    },
  };
}

function currentProps() {
  const base = paper
    ? buildParchmentFilm()
    : chronicle
      ? buildChronicleFilm()
      : reference
        ? buildReferenceFilm()
        : film
          ? buildKitFilm()
          : demo
            ? buildKitDemo()
            : buildM1Props();
  return assertPhysicalProps(withHighlight(base));
}

function currentLabel(): string {
  return paper
    ? "reference-paper"
    : chronicle
      ? "reference-chronicle"
      : reference
        ? "reference"
        : film
          ? "film"
          : demo
            ? "demo"
            : "m1";
}

function list(): void {
  const groups: Array<["block" | "motion" | "transition" | "backdrop", string]> = [
    ["block", "版式 blocks"],
    ["motion", "运动 motion"],
    ["transition", "转场 transition"],
    ["backdrop", "背景 backdrop"],
  ];
  for (const [tier, title] of groups) {
    console.log(`\n${title}`);
    for (const module of listModules(tier)) {
      console.log(`  ${module.id.padEnd(16)} ${module.name}  —  ${module.when}`);
    }
  }
}

function describe(id: string | undefined): void {
  if (!id) throw new Error("用法：kit describe <id>");
  const module = describeModule(id);
  if (!module) throw new Error(`注册表里没有模块 ${id}`);
  console.log(JSON.stringify(module, null, 2));
}

function validate(): void {
  const props = currentProps();
  let failures = 0;
  for (const shot of props.shots) {
    if (!shot.scene) {
      console.error(`${shot.id}: 缺少 scene`);
      failures += 1;
      continue;
    }
    const result = validateScene(shot.scene, {
      durationInFrames: shot.durationInFrames,
      words: shot.words,
    });
    if (!result.ok) {
      failures += 1;
      for (const error of result.errors) {
        console.error(`${shot.id} ${error.code} ${error.path}: ${error.message}`);
      }
    }
    for (const warning of result.warnings) console.warn(`${shot.id} WARN ${warning}`);
    if (result.ok) {
      const anchor = result.anchor
        ? `${result.anchor.path} ${result.anchor.areaPct.toFixed(1)}%`
        : "no-anchor";
      console.log(
        `${shot.id} OK  ${shot.scene.archetype}  ${shot.scene.layers.length} layers  anchor=${anchor}`,
      );
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} 个镜头未通过 scene / 锚点校验`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n全部 ${props.shots.length} 个镜头通过 scene + 锚点校验`);
}

function skill(): void {
  const file = path.resolve(root, asString(args.file, path.join(outRoot, "SKILL.md")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, skillMarkdown(), "utf8");
  console.log(path.relative(root, file));
}

function storyboardPaths() {
  const dir = path.join(outRoot, "storyboard");
  return {
    dir,
    stills: path.join(dir, "stills"),
    manifest: path.join(dir, "storyboard.json"),
  };
}

async function storyboard(): Promise<void> {
  const props = currentProps();
  const paths = storyboardPaths();
  const signal = commandSignal();
  const manifest = buildStoryboardManifest(props, {
    chapterId: currentLabel(),
    stillPath: (shot, still) =>
      path
        .relative(
          root,
          path.join(paths.stills, `${shot.id}-f${String(still.frame).padStart(4, "0")}.png`),
        )
        .replace(/\\/g, "/"),
  });

  if (!manifest.pass) {
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    for (const shot of manifest.shots) {
      for (const error of shot.errors) {
        console.error(`${shot.shotId} ${error.code} ${error.path}: ${error.message}`);
      }
    }
    console.error(`\nstoryboard 未通过；manifest → ${path.relative(root, paths.manifest)}`);
    process.exitCode = 1;
    return;
  }

  // 先删旧 manifest：即使 bundle / 首张 still 阶段超时，也不会留下上一轮的 pass=true。
  rmSync(paths.manifest, { force: true });

  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });
  throwIfAborted(signal, { stage: "storyboard:bundle" });

  const result = await renderStoryboard(manifest, props, {
    ...(signal ? { signal } : {}),
    renderStill: async (shot, still) => {
      const output = path.resolve(root, still.file);
      await renderShotStill({
        serveUrl: bundle.serveUrl,
        publicDir: bundle.publicDir,
        props,
        shot,
        frame: still.frame,
        output,
        ...(signal ? { signal } : {}),
      });
    },
    writeManifest: (value) => {
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(paths.manifest, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    },
    removeManifest: () => rmSync(paths.manifest, { force: true }),
    removeFile: (file) => rmSync(path.resolve(root, file), { force: true }),
    log: (message) => console.log(message),
  });

  console.log(
    `\n${result.rendered} 张 still / ${manifest.shots.length} 镜 → ${path.relative(root, paths.stills)}`,
  );
  console.log(`manifest → ${path.relative(root, paths.manifest)}`);
}

function readManifest(): StoryboardManifest | null {
  const paths = storyboardPaths();
  const file = path.resolve(root, asString(args.manifest, path.relative(root, paths.manifest)));
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as StoryboardManifest;
}

async function stills(): Promise<void> {
  const props = currentProps();
  const fractions = asString(args.frames, "0.1,0.5,0.85")
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item >= 0 && item < 1);
  const frames = fractions.length > 0 ? fractions : [0.1, 0.5, 0.85];

  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });

  const dir = path.join(
    outRoot,
    paper
      ? "reference-paper/stills"
      : chronicle
        ? "reference-chronicle/stills"
        : reference
          ? "reference/stills"
          : film
            ? "film/stills"
            : demo
              ? "demo/stills"
              : "stills",
  );
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];

  for (const shot of props.shots) {
    if (!shot.scene) throw new Error(`${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, {
      durationInFrames: shot.durationInFrames,
      words: shot.words,
    });
    if (!result.ok) {
      throw new Error(
        `${shot.id} scene 非法：${result.errors.map((issue) => issue.message).join("; ")}`,
      );
    }
    for (const fraction of frames) {
      const frame = Math.min(
        shot.durationInFrames - 1,
        Math.max(0, Math.round(shot.durationInFrames * fraction)),
      );
      const output = path.join(dir, `${shot.id}-f${String(frame).padStart(4, "0")}.png`);
      await renderShotStill({
        serveUrl: bundle.serveUrl,
        publicDir: bundle.publicDir,
        props,
        shot,
        frame,
        output,
      });
      written.push(output);
      console.log(`still ${path.relative(root, output)}`);
    }
  }

  console.log(`\n${written.length} 张 still → ${path.relative(root, dir)}`);
}

/** 同一帧、同一句，四种高亮粒度各出一张，便于肉眼对比。 */
async function captionDemo(): Promise<void> {
  const base = buildKitDemo();
  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });
  const dir = path.join(outRoot, "caption");
  mkdirSync(dir, { recursive: true });

  for (const mode of CAPTION_HIGHLIGHT_MODES) {
    const props = assertPhysicalProps({
      ...base,
      theme: {
        ...base.theme,
        caption: { ...base.theme.caption, highlight: mode },
      },
    });
    const shot = props.shots[0]!;
    const output = path.join(dir, `caption-${mode}.png`);
    await renderShotStill({
      serveUrl: bundle.serveUrl,
      publicDir: bundle.publicDir,
      props,
      shot,
      frame: 66,
      output,
    });
    console.log(`caption ${mode} → ${path.relative(root, output)}`);
  }
}

async function video(): Promise<void> {
  const props = currentProps();
  const signal = commandSignal();
  const manifest = readManifest();
  const verification = verifyStoryboard(manifest, props, {
    fileExists: (file) => existsSync(path.resolve(root, file)),
  });
  if (!verification.ok) {
    for (const error of verification.errors) console.error(`GATE ${error}`);
    console.error("\nkit -- video 被拒绝：先跑 kit -- storyboard，并确保全部镜头 pass");
    process.exitCode = 1;
    return;
  }

  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });
  throwIfAborted(signal, { stage: "video:bundle" });

  const dir = path.join(
    outRoot,
    paper
      ? "reference-paper/video"
      : chronicle
        ? "reference-chronicle/video"
        : reference
          ? "reference/video"
          : film
            ? "film/video"
            : demo
              ? "demo/video"
              : "video",
  );
  const result = await renderChapter({
    serveUrl: bundle.serveUrl,
    props,
    outDir: dir,
    label: paper
      ? "kit-reference-paper"
      : chronicle
        ? "kit-reference-chronicle"
        : reference
          ? "kit-reference"
          : film
            ? "kit-film"
            : demo
              ? "kit-demo"
              : "kit-m1",
    publicDir: bundle.publicDir,
    force: Boolean(args.force),
    log: (message) => console.log(message),
    ...(signal ? { signal } : {}),
  });
  console.log(
    `\n成片 ${path.relative(root, result.chapterFile)}  ${result.rendered} 镜新渲 / ${result.fromCache} 镜命中缓存  ${(
      result.ms / 1000
    ).toFixed(1)}s`,
  );
}

try {
  switch (command) {
    case "list":
      list();
      break;
    case "describe":
      describe(typeof args.describe === "string" ? args.describe : argv[1]);
      break;
    case "validate":
      validate();
      break;
    case "storyboard":
      await storyboard();
      break;
    case "skill":
      skill();
      break;
    case "stills":
      await stills();
      break;
    case "caption":
      await captionDemo();
      break;
    case "video":
      await video();
      break;
    default:
      console.error(
        `未知命令 ${command}；可用：list / describe / validate / storyboard / skill / stills / video / caption`,
      );
      process.exitCode = 1;
  }
} catch (error) {
  if (isRenderAbortError(error)) {
    const payload = error.toJSON();
    console.error(`[${payload.code}] ${payload.message}`);
    console.error(JSON.stringify(payload, null, 2));
    process.exitCode = payload.code === "TIMEOUT" ? 124 : 130;
  } else {
    throw error;
  }
}
