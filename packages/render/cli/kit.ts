/**
 * Motion Kit CLI —— Agent 的「视觉能力」入口。
 *
 *   pnpm --filter @video/render kit -- list
 *   pnpm --filter @video/render kit -- describe stat-slam
 *   pnpm --filter @video/render kit -- validate
 *   pnpm --filter @video/render kit -- skill
 *   pnpm --filter @video/render kit -- stills
 *   pnpm --filter @video/render kit -- video
 *   pnpm --filter @video/render kit -- stills --film   # 32s / 8 镜样片
 *   pnpm --filter @video/render kit -- video --film
 *   pnpm --filter @video/render kit -- caption           # 四种字幕高亮粒度对比
 *   pnpm --filter @video/render kit -- video --film --highlight phrase
 *
 * 这些命令是 Agent 工具的本地等价物：list/describe 读注册表，validate 走同一份
 * 校验，stills 出接触表供视觉评审，video 出可播放样片。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertPhysicalProps } from "../src/props";
import { ensureBundle } from "../src/pipeline/bundle";
import { renderChapter, renderShotStill } from "../src/pipeline/render";
import { CAPTION_HIGHLIGHT_MODES, type CaptionHighlightMode, type Props } from "../src/types";
import { buildKitDemo, buildKitFilm } from "../src/kit/demo";
import {
  listModules,
  describeModule,
  validateScene,
  skillMarkdown,
} from "../src/kit/registry";
import { asString, parseArgs } from "./args";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const first = argv[0];
const command = first && !first.startsWith("--") ? first : "list";
const args = parseArgs();
const film = Boolean(args.film);
const outRoot = path.resolve(root, asString(args.out, path.join("out", "kit")));

const highlightArg = asString(args.highlight, "");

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
  return assertPhysicalProps(withHighlight(film ? buildKitFilm() : buildKitDemo()));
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
    const result = validateScene(shot.scene, { durationInFrames: shot.durationInFrames });
    if (!result.ok) {
      failures += 1;
      for (const error of result.errors) {
        console.error(`${shot.id} ${error.code} ${error.path}: ${error.message}`);
      }
    }
    for (const warning of result.warnings) console.warn(`${shot.id} WARN ${warning}`);
    if (result.ok) {
      console.log(`${shot.id} OK  ${shot.scene.archetype}  ${shot.scene.layers.length} layers`);
    }
  }
  if (failures > 0) {
    console.error(`\n${failures} 个镜头未通过 scene 校验`);
    process.exitCode = 1;
    return;
  }
  console.log(`\n全部 ${props.shots.length} 个镜头通过 scene 校验`);
}

function skill(): void {
  const file = path.resolve(root, asString(args.file, path.join(outRoot, "SKILL.md")));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, skillMarkdown(), "utf8");
  console.log(path.relative(root, file));
}

async function stills(): Promise<void> {
  const props = currentProps();
  const fractions = asString(args.frames, "0.2,0.55,0.85")
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((item) => Number.isFinite(item) && item >= 0 && item < 1);
  const frames = fractions.length > 0 ? fractions : [0.2, 0.55, 0.85];

  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });

  const dir = path.join(outRoot, film ? "film/stills" : "stills");
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];

  for (const shot of props.shots) {
    if (!shot.scene) throw new Error(`${shot.id} 缺少 scene`);
    const result = validateScene(shot.scene, { durationInFrames: shot.durationInFrames });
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
      const output = path.join(dir, `${shot.id}-f${String(frame).padStart(3, "0")}.png`);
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
  const bundle = await ensureBundle({
    root,
    cacheDir: path.join(root, "out", ".cache"),
    log: (message) => console.log(message),
  });
  const dir = path.join(outRoot, film ? "film/video" : "video");
  const result = await renderChapter({
    serveUrl: bundle.serveUrl,
    props,
    outDir: dir,
    label: film ? "kit-film" : "kit-demo",
    publicDir: bundle.publicDir,
    force: Boolean(args.force),
    log: (message) => console.log(message),
  });
  console.log(
    `\n成片 ${path.relative(root, result.chapterFile)}  ${result.rendered} 镜新渲 / ${result.fromCache} 镜命中缓存  ${(
      result.ms / 1000
    ).toFixed(1)}s`,
  );
}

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
      `未知命令 ${command}；可用：list / describe / validate / skill / stills / video / caption`,
    );
    process.exitCode = 1;
}
