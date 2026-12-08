/**
 * 把一份既有 timed Spec 重新套上 v1.1 ArtDirection。
 *
 * 用途：
 * - 不依赖 LLM / TTS / align，就能预览「新视觉规格 + 新渲染层」的效果；
 * - 输出仍是一份合法 Spec，交给 `@video/render` 的 demo/still/video 复用。
 *
 * 这不是生产生成路径；生产路径由 scenes 节点 / scenePlan 工具直接写 ArtDirection。
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { parseSpec, type Scene, type Shot, type VideoSpec } from "@video/spec";
import {
  applyArtDirectionToTheme,
  chooseMood,
  deriveArtDirection,
  type ArtDirectionMood,
} from "../src/generation/artDirection.js";
import { expandCinematicScene } from "../src/generation/sceneExpand.js";

function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

const specPath = path.resolve(arg("spec", "out/final/spec.json"));
const outPath = path.resolve(arg("out", "out/visual-v1.1-example/spec.json"));
const moodArg = arg("mood", "");

const spec = parseSpec(JSON.parse(readFileSync(specPath, "utf8")));
const text = spec.chapters
  .map((chapter) => chapter.script.text)
  .join("\n");
const mood: ArtDirectionMood | undefined =
  moodArg === "void-spotlight" ||
  moodArg === "night-gold" ||
  moodArg === "parchment-ink" ||
  moodArg === "dusk-chronicle"
    ? moodArg
    : undefined;
const direction = deriveArtDirection({ scriptText: text, ...(mood ? { mood } : {}) });

const next: VideoSpec = structuredClone(spec);
next.theme = applyArtDirectionToTheme(next.theme, direction);

for (const chapter of next.chapters) {
  const usedTitles = new Set<string>();
  chapter.shots.forEach((shot: Shot, index: number) => {
    if (!shot.scene) return;
    // 旧片子可能被代码强制过 flash；重套视觉规格时清掉，避免继续骗像素切镜。
    const { transitionIn: _oldTransition, ...sceneWithoutTransition } = shot.scene;
    const base: Scene = index === 0
      ? { ...sceneWithoutTransition, transitionIn: { preset: "fade" } }
      : sceneWithoutTransition;
    const expanded = expandCinematicScene({
      scene: base,
      index,
      total: chapter.shots.length,
      direction,
      narration: chapter.measurement.words
        .slice(shot.fromWord, shot.toWord + 1)
        .map((word) => word.t)
        .join(""),
      avoid: usedTitles,
    });
    shot.scene = expanded;
    const title = expanded.layers.find((layer) => layer.kind === "text");
    if (title?.kind === "text") usedTitles.add(title.text);
  });
}

mkdirSync(path.dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");

console.log(`mood: ${direction.mood}${mood ? " (explicit)" : ` (auto: ${chooseMood({ scriptText: text })})`}`);
console.log(`theme: ${next.theme.palette.join(" / ")} · caption ${next.theme.caption.style}`);
console.log(`spec: ${outPath}`);
