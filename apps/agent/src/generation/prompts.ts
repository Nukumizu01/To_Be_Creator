/**
 * 三级生成的 prompt。
 *
 * 模块目录直接从 @video/render 的 BLOCKS 生成，避免手写第二份清单。
 * 不把 1.2s / 8s / 20% 等代码门槛写进 prompt；门槛由工具与校验器执行。
 */

import { BLOCKS } from "@video/render";
import type { Beat, ShotPlanShot } from "./types.js";
import { BEAT_BLOCK_MAP } from "./shotPlan.js";
import { artDirectionPrompt, type ArtDirection } from "./artDirection.js";

export const BEATS_SYSTEM = `你是中文口播视频的信息节拍拆解器。

把整章口播词流拆成 8 类节拍之一：hook / claim / evidence / mechanism / contrast / process / example / payoff。
每个 beat 只写：
- fromWord / toWord：章内绝对词下标，toWord 含尾；必须覆盖全部词、相邻连续。
- beatType：上面 8 类之一。
- keyPhrase：这一拍的记忆点，短。
- intent：这一拍在论证里做什么，一句话。
- energy：low / mid / high。

切点必须落在句子或明显停顿上；一拍拍一个信息。不要写 id、帧、毫秒、采样点。`;

export const SHOT_PLAN_SYSTEM = `你是中文口播视频的镜头规划师。

输入是 beats 与 block 目录。每个 beat 恰好对应一个镜头，输出每个镜头的：
- beatId：从输入复制。
- visualClaim：这一镜让观众多知道什么（具体信息，不是「展示标题」）。
- primaryCarrier：shape / icon / chart 之一；text 不算视觉锚点，M1 不用 image。
- block：只能从 M1 的 6 个 block 里选，并遵守 beatType → block 回退表。
- textRole：标签 / 结论 / 出处 / 对比 / 步骤 / 数据 / 强调。
- revealPlan：on-first-word / stagger-lines / build-up / reveal-then-emphasize。
- transitionIntent：cut / fade / mask-wipe / whip-pan / zoom-through / flash。

不要写镜头 id、词区间、帧、毫秒。

block 选择硬规则：
- 先按上面的 beatType → block 回退表；只能选表里列出的 block。
- evidence：稿子里有阿拉伯数字才可用 stat-slam / data-chart；没有数字时用 hero-statement 或 split-compare。
- evidence / claim / contrast / process 都不要用不属于本 beat 回退表的 block；尤其禁止给 evidence 选 list-reveal / title-card。
- 没有真实数字不要用 stat-slam / data-chart；data-chart 至少需要 2 组可追溯数值。`;

export const SCENE_PLAN_SYSTEM = `你是中文口播视频的场景设计师。

输入是 shotPlan、每个 block 的槽位清单和词流。每镜输出：
- shotId：从输入复制。
- label / ghost：可选角标与背景大字，纯装饰。
- backdrop / camera / transitionIn：可选，只用已注册预设。
- layers：每层只写 slot、kind、内容与 motion。
  - text 层写 text；icon 层写 icon；chart 层写 chart 数据。
  - motion 写 preset、可选 atWord、可选 emphasis。
  - shape 层不写形状；代码按槽位决定。

硬规则：
1. 必填槽位不能空；每镜至少一个非文字层。
2. 主视觉锚点必须在前 20% 入场；atWord 必须落在本镜词区间内。
3. 画面文字不是字幕：不要复读整句口播；只放关键词/标签/结论。
4. 图表数字必须来自稿子；没有来源不要画图。
5. 禁止写 id、region、字号、帧、毫秒、easing；这些由代码写。`;

export function wordIndex(words: ReadonlyArray<{ t: string }>): string {
  return words.map((word, index) => `[${index}]${word.t}`).join(" ");
}

export function blockCatalog(): string {
  return BLOCKS.map((block) => {
    const slots = block.slots
      .map((slot) => `\`${slot.name}\`${slot.required ? "(必填)" : ""}[${slot.accepts.join("/")}]`)
      .join("、");
    return `- ${block.id}：${block.when}\n  槽位：${slots}\n  锚点槽位：${block.anchorSlots.join(" / ")}\n  不要：${block.avoids.join("；")}`;
  }).join("\n");
}

export function fallbackTable(): string {
  return Object.entries(BEAT_BLOCK_MAP)
    .map(([beatType, blocks]) => `- ${beatType} → ${blocks.join(" / ")}`)
    .join("\n");
}

export function buildBeatsMessages(input: {
  brief: unknown;
  outline: unknown;
  scriptText: string;
  words: ReadonlyArray<{ t: string }>;
}): Array<{ role: "user"; content: string }> {
  return [
    {
      role: "user",
      content: [
        `Brief：\n${JSON.stringify(input.brief, null, 2)}`,
        `大纲：\n${JSON.stringify(input.outline, null, 2)}`,
        `口播稿：\n${input.scriptText}`,
        `词流（章内绝对下标）：\n${wordIndex(input.words)}`,
        "输出 beats 数组，覆盖全部词。只输出 JSON。",
      ].join("\n\n"),
    },
  ];
}

export function buildShotPlanMessages(input: {
  beats: readonly Beat[];
  words: ReadonlyArray<{ t: string }>;
  scriptText: string;
}): Array<{ role: "user"; content: string }> {
  const beats = input.beats
    .map(
      (beat) =>
        `- ${beat.id} [${beat.fromWord},${beat.toWord}] ${beat.beatType} · ${beat.keyPhrase} · ${beat.intent} · ${beat.energy}`,
    )
    .join("\n");
  return [
    {
      role: "user",
      content: [
        `稿子：\n${input.scriptText}`,
        `词流：\n${wordIndex(input.words)}`,
        `beats：\n${beats}`,
        `beat → block 回退表：\n${fallbackTable()}`,
        `M1 block 目录：\n${blockCatalog()}`,
        "每个 beat 输出一个镜头。只输出 JSON。",
      ].join("\n\n"),
    },
  ];
}

export function buildScenePlanMessages(input: {
  shots: readonly ShotPlanShot[];
  words: ReadonlyArray<{ t: string }>;
  scriptText: string;
  artDirection?: ArtDirection;
}): Array<{ role: "user"; content: string }> {
  const shots = input.shots
    .map(
      (shot) =>
        `- ${shot.id} [${shot.fromWord},${shot.toWord}] ${shot.block} · ${shot.beatType} · ${shot.visualClaim} · ${shot.textRole} · ${shot.revealPlan}`,
    )
    .join("\n");
  return [
    {
      role: "user",
      content: [
        ...(input.artDirection ? [`视觉方向（整片统一）：\n${artDirectionPrompt(input.artDirection)}`] : []),
        `稿子：\n${input.scriptText}`,
        `词流：\n${wordIndex(input.words)}`,
        `shotPlan：\n${shots}`,
        `block 槽位目录：\n${blockCatalog()}`,
        "每个镜头输出一个 scene。只输出 JSON。",
      ].join("\n\n"),
    },
  ];
}

export const FREEFORM_SCENE_SYSTEM = `你是中文口播视频的画面设计师。你要为每个镜头自由设计画面，不使用任何固定版式或槽位模板。

先为整条片子定一个视觉概念：一个母题（例如「一条不断折叠的线」「一束被切开的光」「一张逐步填满的地图」），
每一镜都从这个母题长出来。风格要统一，但构图不能重复。

每镜输出：
- shotId：从输入复制。
- label / ghost：可选角标与背景大字，纯装饰。
- backdrop / camera / transitionIn：可选，只用已注册预设。
- layers：2–12 个图层。每层必须写：
  - region：[x, y, w, h]，归一化 0–1；必须落在安全区内，不要互相完全遮挡。
  - kind：text / shape / icon / chart。
  - text 层写 text、size、可选 color/align/weight/maxLines。
  - shape 层写 shape，可选 fill/alpha/stroke/radius。
  - icon 层写 icon。
  - chart 层写 chart 数据。
  - motion：写 preset、可选 atWord、可选 emphasis。

构图要求（不要退回模板）：
- 不要每镜都用「顶部标题 + 右侧色块」。交替使用：对角线、巨大局部、偏心留白、三分法、尺度对比、重复网格、前后遮挡。
- 用图形关系表达信息：对比用分裂/并置，流程用方向线/阶梯，因果用箭头/嵌套，转折用断裂/重组。
- 每镜 3–8 层；形状承担主要叙事，文字只做关键词、数字或一句结论。
- 同一套颜色语义贯穿全片（accent 只给当前镜最重要的信息），不要每镜换一套配色。
- 用形状的 alpha、z、motion 制造层次；允许大色块压边，但不要遮住文字。
- 第一镜要在开头就有主体和对比，不要从黑场或纯色卡慢慢渐入；最后一镜要停在可截图的主体画面上，不要渐隐到黑。

硬规则：
1. 每镜至少一个非文字层，且必须有一个视觉锚点：chart，或单个与安全区交集 ≥6% 的 shape/icon，或 ≥3 个 shape/icon 合计 ≥6%。纯文字 / 角落小图标都不合格。
   不要用「一个大矩形/大圆」凑 6%：优先用光、发光主体、轨道/箭头结构、数字环等有叙事作用的形状。
   大面积背景块只能用 fill=surface 或 accent，且 alpha 要低；fill=fg 只用于小面积线条/图形，否则同色 fg 文字会被吞掉。
2. 主视觉锚点必须在前 20% 入场；atWord 必须落在本镜词区间内。
3. 画面文字不是字幕：不要复读整句口播；只放关键词/标签/结论/对比。每镜非字幕文本层 ≤2，总字数 ≤24。
4. 图表数字必须来自稿子；没有来源不要画图。
5. 禁止写 id、slot、archetype、帧、毫秒、easing；这些由代码写。
6. 不同镜头要有明显的构图差异，不要所有镜头都用同一种位置关系；整片只用一个母题和一套配色。`;

export function buildFreeformSceneMessages(input: {
  shots: ReadonlyArray<{ id: string; fromWord: number; toWord: number; title?: string }>;
  words: ReadonlyArray<{ t: string }>;
  scriptText: string;
  brief?: unknown;
  outline?: unknown;
  artDirection?: ArtDirection;
  repair?: {
    failures: ReadonlyArray<{ shotId: string; message: string }>;
    previous: unknown;
  };
}): Array<{ role: "user"; content: string }> {
  const parts = [
    ...(input.artDirection
      ? [`视觉方向（整片统一，必须遵守）：\n${artDirectionPrompt(input.artDirection)}`]
      : []),
    ...(input.brief ? [`Brief：\n${JSON.stringify(input.brief, null, 2)}`] : []),
    ...(input.outline ? [`大纲：\n${JSON.stringify(input.outline, null, 2)}`] : []),
    `稿子：\n${input.scriptText}`,
    `词流：\n${wordIndex(input.words)}`,
    `镜头清单（JSON）：\n${JSON.stringify(input.shots)}`,
  ];

  if (input.repair) {
    parts.push(
      `上一轮这些镜头没有通过画面校验：\n${input.repair.failures
        .map((failure) => `- ${failure.shotId}: ${failure.message}`)
        .join("\n")}`,
      `上一轮画面（只作为修改依据，不要原样贴回）：\n${JSON.stringify(input.repair.previous)}`,
      "只重写上面这些镜头。先修掉校验问题，再保留原有的视觉概念和构图差异；不要用模板化的标题+色块交差。",
    );
  }

  parts.push("为每个镜头自由设计画面。只输出 JSON：{ shots: [{ shotId, layers: [...] }] }。");
  return [{ role: "user", content: parts.join("\n\n") }];
}
