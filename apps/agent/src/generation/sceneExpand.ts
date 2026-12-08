/**
 * 把模型画出来的「自由几何」收敛成参考片式的舞台画面。
 *
 * 模型经常用大矩形/大圆凑锚点，结果像 PPT。这里做确定性重排：
 * - 删除全屏背景块与 >12% 的实心大色块；
 * - 只保留最多 2 个文字层，并把最重要的那条提升为 hero/title；
 * - 按镜头语义注入 stage-stars / stage-moon / stage-orbit / stage-halo /
 *   stage-figure / stage-hud；
 * - 最终统一交给 ArtDirection 决定 backdrop / camera / 首镜 fade。
 *
 * 这不是「让模型更好看」，而是把「骨架」从模型手里拿回来；模型只负责
 * 文案与语义，构图和光影由代码展开。
 */

import type { Scene, SceneLayer, TextLayer } from "@video/spec";
import {
  applyArtDirectionToScene,
  type ArtDirection,
} from "./artDirection.js";

interface ExpandInput {
  scene: Scene;
  index: number;
  total: number;
  direction: ArtDirection;
  /** 本镜字幕原文；用于避免画面标题复读整句字幕。 */
  narration?: string;
  /** 已用过的标题；相邻镜头不复读同一个词。 */
  avoid?: ReadonlySet<string>;
}

function normalize(value: string): string {
  return value.replace(/\s/gu, "");
}

/**
 * 画面标题 = 短标签，不是字幕。
 *
 * 旧 Spec 的 text 层经常是整句（“只过三关”“别背地图”），直接当标题会和
 * 字幕复读。这里按优先级选：
 * 1. 2–3 字的现成关键词（如“门诊”“叫号”“身份证”）；
 * 2. scene.label（如“总览”“第二关”），且不在字幕里；
 * 3. 章节号（01/02…），保证至少有一个非字幕标题。
 */
function chooseTitle(
  scene: Scene,
  index: number,
  narration: string,
  avoid: ReadonlySet<string>,
): string {
  const texts = scene.layers
    .flatMap((layer) => (layer.kind === "text" ? [normalize(layer.text)] : []))
    .filter((text) => text.length > 0);
  // 优先 2–3 字关键词；1 字太像编号/噪声，宁可退回 scene.label 或章节号。
  const short = texts.find((text) => {
    const length = Array.from(text).length;
    return length >= 2 && length <= 3 && !avoid.has(text);
  });
  if (short) return short;

  // 整句标题会复读字幕，但“同步沟通是稀缺资源”这类长句也不能直接上屏。
  // 按标点/符号切出 2–4 字的短语（如“会议 / 勤快”“同步沟通”），比
  // 退回章节号更像参考片的短标题。
  const phrase = texts
    .flatMap((text) =>
      text.split(/[，。、：；！？·—…「」『』（）()【】《》/|\\+*≠=→~]/u),
    )
    .map((part) => part.trim())
    .find((part) => {
      const length = Array.from(part).length;
      return (
        length >= 2 &&
        length <= 4 &&
        !narration.includes(part) &&
        !avoid.has(part)
      );
    });
  if (phrase) return phrase;

  const label = normalize(scene.label ?? "");
  if (
    label.length > 0 &&
    Array.from(label).length <= 4 &&
    !narration.includes(label) &&
    !avoid.has(label)
  ) {
    return label;
  }
  const chapter = String(index + 1).padStart(2, "0");
  return avoid.has(chapter) ? `${chapter}·` : chapter;
}

function buildTitle(
  scene: Scene,
  index: number,
  firstY: number,
  narration: string,
  avoid: ReadonlySet<string>,
): TextLayer {
  const text = chooseTitle(scene, index, narration, avoid);
  const hero = Array.from(text).length <= 5;
  return {
    id: "",
    kind: "text",
    slot: "free-title",
    region: [0.08, firstY, 0.84, hero ? 0.1 : 0.14],
    text,
    size: hero ? "hero" : "title",
    color: "fg",
    weight: "black",
    maxLines: hero ? 1 : 2,
    motion: {
      preset: "rise",
      speed: "normal",
      stagger: { unit: "char" },
    },
  };
}

function stage(
  slot: string,
  region: [number, number, number, number],
  shape: "rect" | "circle" | "ring" | "line",
  motionPreset: "fade" | "scale-in" | "pop" = "fade",
): SceneLayer {
  return {
    id: "",
    kind: "shape",
    slot,
    region,
    shape,
    fill: "none",
    ...(shape === "ring" || shape === "line" ? { stroke: "accent" as const } : {}),
    motion: { preset: motionPreset, speed: "slow" },
  };
}

export function expandCinematicScene(input: ExpandInput): Scene {
  const { scene, index, total, direction } = input;
  const dark = direction.mood !== "parchment-ink";
  const narration = normalize(input.narration ?? "");

  // 自由画面里的 shape 是「凑锚点」的重灾区：大色块、灰椭圆、装饰条。
  // 参考片的主视觉由 stage 层承担，旧 shape 全部丢弃；只保留有语义的
  // icon / chart / image（数据、图标、授权图片），且必须有 region，
  // 否则转成 freeform 后 schema 不合法。
  const baseLayers = scene.layers.filter(
    (layer) =>
      (layer.kind === "icon" || layer.kind === "chart" || layer.kind === "image") &&
      Array.isArray(layer.region),
  );

  // 舞台轮换：月亮 → 聚光灯人物 → 纯光晕文字，避免 11 镜全是同一个人物。
  const stageMode = index % 3;
  const moonShot = dark && stageMode === 0;
  const avoid = input.avoid ?? new Set<string>();
  const title = buildTitle(scene, index, moonShot ? 0.48 : 0.62, narration, avoid);

  const stageLayers: SceneLayer[] = dark
    ? [stage("stage-stars", [0, 0, 1, 1], "rect")]
    : // 浅色舞台也必须至少有一个非文字 anchor；否则模型只画 text 时
      // 展开后是纯文字场景，spec.validate 会直接 SCENE_TEXT_ONLY。
      [stage("stage-orbit", [0.16, 0.1, 0.68, 0.26], "ring")];

  if (moonShot) {
    stageLayers.push(stage("stage-orbit", [0.18, 0.08, 0.64, 0.24], "ring"));
    stageLayers.push(stage("stage-moon", [0.28, 0.1, 0.44, 0.2475], "circle", "scale-in"));
  } else if (dark) {
    stageLayers.push(stage("stage-halo", [0.3, 0.28, 0.4, 0.34], "circle", "scale-in"));
  }

  if (dark && !moonShot && stageMode === 1) {
    stageLayers.push(stage("stage-figure", [0.435, 0.36, 0.13, 0.18], "rect", "scale-in"));
  }

  if (index === total - 1) {
    stageLayers.push(stage("stage-hud", [0.06, 0.74, 0.88, 0.04], "line"));
  }

  // 顺序：舞台氛围 → 保留的旧几何 → 标题。标题必须在最上层。
  const withText = [...stageLayers, ...baseLayers, title]
    .slice(0, 12)
    .map((layer, layerIndex) => ({
      ...layer,
      id: `l${String(layerIndex + 1).padStart(2, "0")}`,
      // 模板版式的槽位名（headline / chart / item1…）在 freeform 里不合法；
      // 统一补 free- 前缀，保证转成 freeform 后仍能通过 schema。
      slot:
        layer.slot.startsWith("free-") || layer.slot.startsWith("stage-")
          ? layer.slot
          : `free-${layer.slot}`,
    }));

  // 旧 spec 的 ghost 是「大字做背景」，在深色舞台上经常被看成几条灰色横杠
  // （例如 ghost="三" 旋转后就是三根斜条）。参考片的背景字是低对比纹理，
  // 不是场景主体；这里先移除，后续若要保留需单独做 0.04 透明度纹理层。
  const { ghost: _ghost, ...withoutGhost } = scene;
  // 每 3 镜（舞台切换）做一次黑场淡入；同舞台内部保持硬切，避免每镜都闪。
  const transitionIn = index % 3 === 0 ? { preset: "fade" as const } : undefined;
  return applyArtDirectionToScene(
    {
      ...withoutGhost,
      // 舞台层使用 freeform 的 region 坐标；继续声明 hero-statement 等
      // 模板版式会触发 SCENE_SLOT_MISSING（模板版式没有 stage-* 槽位）。
      archetype: "freeform",
      layers: withText,
      ...(transitionIn ? { transitionIn } : {}),
    },
    { index, total, direction },
  );
}
