# 视觉 DSL v0.1（场景图）设计草案

> ⚠️ **已被 `docs/design-v1.0.md` v1.5 §9 与 `visual-system-v1.0.md` 取代。**
> 本文保留作为场景图原型记录，不再作为实现依据；新主线是 **Beat → Shot → Scene + 10 个 block + 纯文字 0 容忍 + 静帧门**。

| 项 | 内容 |
|---|---|
| 版本 | v0.1（草案，待评审） |
| 日期 | 2026-12-04 |
| 归属 | `packages/render`（渲染 Agent） |
| 影响面 | `packages/spec`（schema）、`apps/agent`（shots 输出）、`packages/render`（引擎）、`packages/verify`（检查）、`apps/web`（预览） |
| 设计依据 | `docs/design-v1.0.md` §4 / §8.3 / §9 / §13；`AGENTS.md` 八条铁律 |
| 状态 | **只定义数据与渲染契约，不改任何现有代码** |

---

## 0. 一句话

把「一个镜头 = 标题 + bullets」升级成「一个镜头 = 版式 + 图层 + 运动预设 + 转场」的**声明式场景图**：

- LLM 只写**语义、布局槽位、运动预设名、词锚点**；
- 代码负责**帧号、时长、缓动、像素、溢出裁剪**；
- 同一份 Spec + 同一份音频 → 永远同一帧，继续满足铁律 1/2/3。

**不是**让模型生成 Remotion TSX，也**不是**让模型写关键帧。

---

## 1. 目标与非目标

### 1.1 目标

1. 单镜头可以承载 3–8 个图层：标题、数字、标签、图形、图标、图表、代码、图片。
2. 每个图层有入场 / 出场 / 循环运动，运动由预设驱动，不手写时间。
3. 镜头之间可以有设计过的转场（色块、遮罩、推镜），且**不破坏音频同步**。
4. 版式可枚举、可测试、可回归；同一版式在 9:16 与 16:9 都成立。
5. Agent 能根据内容选版式，而不是只会写两句标题。
6. 现有 `recipe` 路径保留，旧 Spec 不改也能渲染。

### 1.2 非目标

- **不让 LLM 直接写 TSX / CSS / 关键帧**：不可复现、不可测、有安全风险。
- **不做实拍混剪、AI 生图、素材检索**：这些需要外部素材源，不在 DSL 范围。
- **不做任意自由布局**：模型只能在版式槽位 + 有限 region 覆盖内工作，避免每帧都像 PPT 手拖。
- **不做逐帧脚本 / 表达式**：运动只有预设，参数只有枚举与强度。
- **不改变五条恒等式**：采样点仍是唯一真相，帧仍是派生量。

### 1.3 参考视频拆解 → DSL 映射

| 参考视频里的手法 | DSL 对应 |
|---|---|
| 全屏大字 / 金句 | `hero-statement` / `quote` + `mask-reveal` / `type-on` |
| 数字冲击（“3%”） | `stat-slam` + `count-up` |
| 左右对比 | `split-compare` + `slide-stagger` |
| 数据图增长 | `data-chart` + `grow` |
| 历史时间线 | `timeline` + `draw-path`（P1） |
| 代码演示 | `code-walk` + `type-on` + 行高亮 |
| 地图 / 地域 | `map-focus`（P2） |
| 推镜 / 甩镜转场 | `camera.push-in` + `transition.whip-pan` |
| 纸张 / 颗粒质感 | `theme.motion.texture`（P2） |

> 实拍素材、专业插画、人工精修不在此列；DSL 覆盖的是「图形 / 文字 / 数据 / 转场 / 卡点」这部分。

---

## 2. 现状差距（为什么现在只能“背景 + 文字”）

| 现状 | 位置 | 后果 |
|---|---|---|
| 只有 `talking-card` / `keyword` 两套模板 | `packages/render/src/compositions/ShotScene.tsx` | 版式单一 |
| `data-viz` / `code-demo` 抛 `RECIPE_NOT_IMPLEMENTED` | `packages/render/src/adapters/fromSpec.ts` | 数据图、代码演示缺失 |
| Spec / Agent 已有 `image / chart / code`，渲染层丢弃 | `packages/spec/src/chapter.ts`、`apps/agent/src/schemas.ts`、`fromSpec.ts` | 模型写了也白写 |
| 动画只有入场 | `packages/render/src/anim.ts` | 没有出场、弹簧、错峰、镜头运动 |
| `theme.motion` 是 `string`，无人读取 | `types.ts` / `fromSpec.ts` / `defaults.ts` | 动效语汇字段是摆设 |
| 逐镜头渲染 + `concat -c copy` | `pipeline/render.ts` / `run.ts` | 跨镜头转场结构上不可能，只能硬切 |
| 一个镜头只有标题 + 一列 bullet | `recipes/*.tsx` | 没有图层、没有构图、没有背景元素 |

本设计直接针对以上 7 条。

---

## 3. 核心决策

| # | 决策 | 结论 |
|---|---|---|
| D1 | 视觉能力放在哪 | `VideoSpec.chapters[].shots[].scene`，可选字段；`Spec` 仍是唯一真相源 |
| D2 | 谁写时间 | 模型只写 `atWord`（章内绝对词下标）；帧由 `resolveChapterShots` 派生 |
| D3 | 版式怎么来 | `archetype` 枚举 + 槽位（slot）；模型填槽，不自由拖拽 |
| D4 | 运动怎么来 | `motion.preset` 枚举；时长由「镜头帧数 × 预设比例」派生，模型不写毫秒 |
| D5 | 转场怎么来 | `transitionIn` 挂在入镜；渲染成 **bridge 片段**，帧账本不增加总时长 |
| D6 | 旧模板怎么办 | `scene` 缺失时走 legacy recipe 路径，行为不变 |
| D7 | 未知值怎么办 | 未知 archetype / preset / slot / icon 一律报错，不静默降级 |
| D8 | 确定性怎么守 | 禁 `Math.random` / `Date.now` / CSS animation；需要随机用内容哈希种子 |

---

## 4. 数据模型

### 4.1 位置

```ts
Chapter.shots[] = {
  id, fromWord, toWord, recipe,        // 现有字段
  scene?: Scene,                       // 新增，可选
  startFrame, durationInFrames         // 仍由代码写
}
```

- `recipe` 保留：用于统计、预算、legacy 路径；不再决定新版式的布局。
- `scene` 存在时，`recipe` 只作为粗分类标签。
- `cues` 保留兼容；`scene` 里的 `motion.emphasis` 优先。

### 4.2 Scene

```ts
interface Scene {
  archetype: ArchetypeId;              // 版式，决定槽位
  layers: Layer[];                     // 1–12 个，建议 3–6
  camera?: Camera;                     // 可选，默认 none
  transitionIn?: Transition;           // 可选，默认 cut
  sfx?: SfxCue[];                      // P1，可选
}
```

### 4.3 Layer

```ts
interface Layer {
  id: string;                          // l01…，代码补，模型可不写
  kind: "text" | "shape" | "icon" | "chart" | "code" | "image";
  role: "background" | "decoration" | "content";
  slot: SlotId;                        // archetype 定义的槽位
  region?: [number, number, number, number]; // 可选覆盖：[x,y,w,h]，0–1 归一化
  z?: number;                          // 0–9；默认 background=0 / decoration=1 / content=2
  content: LayerContent;               // 按 kind 判别
  style?: LayerStyle;                  // 只允许语义 token
  motion: MotionSpec;
  opacity?: number;                    // 0–1，默认 1
}
```

**坐标规则：**

- `region` 以整帧为基准归一化；省略时使用 archetype 的 slot。
- `role = content` 的图层会被裁剪到安全区；`background / decoration` 可以出血。
- 优先级：`layer.region` > `archetype.slots[slot]` > 报错（槽位不存在）。
- 不允许负宽高；越界会被裁到 `[0,1]`，同时记一条 warning。

### 4.4 内容类型

#### text

```ts
{
  text: string;                        // 1–40 字，按版式再限
  size: "hero" | "stat" | "title" | "body" | "label";
  color?: "fg" | "muted" | "accent";
  align?: "left" | "center" | "right";
  weight?: "regular" | "bold" | "black";
  maxLines?: 1 | 2 | 3;                // 默认由 size 决定
}
```

- 字号只允许语义 token，映射到 `resolveTheme()` 的字号表；不写 px。
- 文本必须走 `fitText`：先换行、再降字号到下限；仍溢出 → 校验失败（不静默截断）。
- 标点、数字、中英文混排沿用现有 `text/fit.ts` 与 `text/caption.ts` 的规则。

#### shape

```ts
{
  shape: "rect" | "circle" | "ring" | "line" | "triangle" | "blob";
  fill: "accent" | "surface" | "fg" | "none";
  alpha?: number;                      // 0–1
  stroke?: "none" | "line" | "accent";
  radius?: "none" | "sm" | "md" | "full";
}
```

#### icon

```ts
{
  name: IconName;                      // 内置白名单，见 §5.3
  style?: "line" | "solid";
}
```

#### chart

```ts
{
  type: "bar" | "line" | "pie" | "counter";
  unit?: string;                       // “%” / “亿” / “人”
  series: Array<{ label: string; value: number }>; // 1–12
}
```

- `counter` 是单值数字滚动，`value` 取 `series[0]`。
- 图表颜色只从 `theme.palette` 取；不写死色值。

#### code

```ts
{
  language: string;                    // “ts” / “python” / “bash”
  snippet: string;                     // ≤ 20 行
  highlightLines?: number[];           // 1 基行号
}
```

- 使用内置轻量 tokenizer，不引入语法高亮大依赖；未知语言按纯文本渲染。

#### image

```ts
{
  assetId: string;                     // sha256:…
  fit: "cover" | "contain";
  focalPoint?: { x: number; y: number }; // 0–1
}
```

- 必须经 `AssetResolver`；解析失败直接报错，不回退。
- 只有用户明确说“加到视频”才允许入画（design D22/D26）。

### 4.5 MotionSpec

```ts
interface MotionSpec {
  preset: MotionPreset;                // 入场，必填
  atWord?: number;                     // 章内绝对词下标；默认 shot.fromWord
  speed?: "fast" | "normal" | "slow";  // 默认 normal
  easing?: "linear" | "out" | "in-out" | "spring-snappy" | "spring-soft";
  stagger?: {
    unit: "char" | "word" | "line" | "layer";
    maxDelay?: "xs" | "sm" | "md";
  };
  exit?: MotionPreset;                 // 出场；默认由 transitionIn 派生
  exitAtWord?: number;                 // 默认镜头末字
  loop?: "float" | "pulse" | "drift" | null;
  emphasis?: "pop" | "shake" | "glow" | "underline"; // 可选，配合 atWord 触发
}
```

**时间换算（全部由代码做）：**

```
atFrame      = sampleToFrame(words[atWord].startSample, sampleRate, fps) - shot.startFrame
enterFrames  = clamp(round(shot.durationInFrames × preset.fraction × speedFactor),
                     preset.minFrames, preset.maxFrames)
progress     = clamp01((frame - atFrame) / enterFrames)
eased        = easing(progress)
```

- 预设的 `fraction / minFrames / maxFrames` 是代码常量，**不进 prompt、不进 Spec**。
- `atWord` 必须落在 `[shot.fromWord, shot.toWord]`；越界由后处理 clamp 并记 warning。
- 禁止 `atFrame` / `startFrame` / `durationInFrames` / 毫秒字段进入 `scene`。

### 4.6 Camera / Transition / Sfx

```ts
interface Camera {
  preset: "none" | "push-in" | "pull-out" | "pan-left" | "pan-right" | "parallax";
  intensity?: "subtle" | "normal" | "strong"; // 默认 subtle
}

interface Transition {
  preset: "cut" | "fade" | "mask-wipe" | "whip-pan" | "zoom-through" | "flash";
  direction?: "left" | "right" | "up" | "down"; // 只对 wipe/pan 有效
}

interface SfxCue {                     // P1
  preset: "whoosh" | "pop" | "impact" | "tick";
  atWord: number;
  gainDb?: number;                     // -24 – 0
}
```

---

## 5. 版式目录 v0.1

### 5.1 槽位表

| archetype | 必有槽位 | 可选槽位 | 说明 |
|---|---|---|---|
| `hero-statement` | `headline` | `kicker`, `rule`, `decoration` | 全屏一句话 |
| `stat-slam` | `stat`, `label` | `footnote`, `backdrop`, `corner` | 数字冲击 |
| `split-compare` | `leftTitle`, `leftBody`, `rightTitle`, `rightBody` | `divider`, `decoration` | 左右对比 |
| `list-reveal` | `heading`, `item1`–`item3` | `item4`–`item5`, `rule` | 列表逐条 |
| `quote` | `quote` | `attribution`, `mark` | 引用 |
| `data-chart` | `chart` | `takeaway`, `source` | 图表 + 结论 |
| `timeline` | `axis`, `event1`–`event3` | `event4`–`event6`, `heading` | 时间线（P1） |
| `code-walk` | `code` | `fileLabel`, `annotation` | 代码演示 |
| `image-focus` | `image` | `label`, `credit` | 图片主视觉 |
| `title-card` | `title` | `chapterNo`, `subtitle` | 章节标题 |

### 5.2 槽位约束

- 每个槽位有 `accepts: LayerKind[]`；放错 kind → 校验失败。
- `content` 类槽位必须至少填一个，否则版式退化为装饰，校验失败。
- 同一槽位最多一个图层；需要多个文本时用 `list-reveal` 的 item 槽位。
- 槽位默认 region 由版式代码定义，9:16 / 16:9 各一套；`region` 覆盖仅作为微调。

### 5.3 图标白名单 v0.1

`arrow-up / arrow-right / arrow-down / check / close / clock / brain / target / spark / book / code / chart / users / warning / lightbulb / heart / globe / play / pause / trend-up / trend-down / link / lock / search`

- 实现建议：内置 SVG 路径表（可参考 ISC 许可的 Lucide），**不引入运行时图标库**。
- 新增图标只改白名单与路径表，不改 DSL。

---

## 6. 运动预设目录 v0.1

### 6.1 入场

| preset | 适用 kind | 效果 | 默认比例 |
|---|---|---|---|
| `fade` | 全部 | 透明度 0→1 | 0.10 |
| `rise` | text / icon / chart | 上移 + 淡入 | 0.12 |
| `drop` | text / icon | 下移 + 淡入 | 0.12 |
| `slide-left` / `slide-right` | text / shape / image | 横向滑入 | 0.12 |
| `scale-in` | shape / image / stat | 0.86 → 1 + 淡入 | 0.10 |
| `mask-reveal` | text / image | 遮罩从左到右揭示 | 0.16 |
| `type-on` | text / code | 逐字/逐行出现 | 0.30 |
| `count-up` | text / chart | 数字从 0 滚到目标 | 0.35 |
| `draw-path` | icon / shape / chart | SVG 路径描边 | 0.30 |
| `blur-in` | text / image | 模糊 → 清晰 | 0.14 |

### 6.2 出场

`fade-out / sink / slide-out-left / slide-out-right / scale-out`

- 默认只在「没有转场承接」的末镜使用；有 `transitionIn` 的下一镜由 bridge 负责。
- 出场时长同样按镜头帧数比例，不写死秒数。

### 6.3 循环

`float`（±4px 上下漂移）、`pulse`（0.98–1.02 呼吸）、`drift`（缓慢平移）

- 幅度按 `minSide` 换算；相位用 `contentHash(layer.id)` 做种子，避免所有元素同步。

### 6.4 强调

`pop / shake / glow / underline`

- 由 `motion.emphasis + atWord` 触发；与现有 `cues` 的 `highlight/zoom/emphasize` 映射。
- 每个图层最多一个 emphasis，避免“全场都在抖”。

---

## 7. 转场与帧账本（关键约束）

逐镜头渲染 + `concat -c copy` 不能做真正的跨镜头混合。直接用「重叠帧」会让视频变短，**音频是整轨的，帧一短字幕和声音就错位**。

### 7.1 方案：bridge 片段，总帧数不变

设镜头 A 时长 `dA`，镜头 B 时长 `dB`，转场长度 `N`（预设常量，6–12 帧）：

```
渲染单元：
  A       : [0, dA)                     完整渲染
  Bridge  : N 帧，画面 = 从 A 的末帧静帧过渡到 B 的 [0, N)
  B-tail  : [N, dB)                     跳过已被 bridge 覆盖的头 N 帧

拼接顺序：A → Bridge → B-tail
总帧数：dA + N + (dB - N) = dA + dB   ✔ 与音频完全对齐
```

- Bridge 需要 A 的**末帧 PNG**：`renderStill(Shot A, frame = dA - 1)`，按 A 的 props 哈希缓存。
- Bridge 同时渲染 B 的**字幕**（B 的 `words` 在 [0,N) 内的部分），避免转场期间字幕消失。
- 为了避免 A 的字幕与 B 的字幕叠加，A 的末帧静帧渲染时关闭字幕（渲染内部 flag，不进 Spec）。
- `dB <= N` 时放弃转场，回退 `cut`，记 warning。

### 7.2 转场预设

| preset | N（帧 @30fps） | 需要 bridge | 说明 |
|---|---|---|---|
| `cut` | 0 | 否 | 默认 |
| `fade` | 8 | 是 | 交叉淡化，最稳 |
| `mask-wipe` | 10 | 是 | 几何遮罩擦除 |
| `whip-pan` | 8 | 是 | 横移 + 方向模糊 |
| `zoom-through` | 12 | 是 | 推近穿出，适合章节切换 |
| `flash` | 6 | 是 | 白/强调色闪白，适合卡点 |

- N 是渲染层常量，模型只选 preset / direction。
- 每章 bridge 数量上限 30；超过则后续转场降级为 cut（记 warning），防止渲染时间失控。

### 7.3 代价

- 每个切点多一次 N 帧的小渲染 + 一次静帧；按 20 个切点 × 10 帧估算，约增加 200 帧，占 60s 片的 7% 左右。
- 逐镜头缓存仍然有效；改一个镜头只影响它自己和相邻的 bridge。

---

## 8. 渲染引擎结构

```
packages/render/src/engine/
├─ SceneRenderer.tsx      # scene → 图层栈 + camera + 转场入场
├─ layout.ts              # archetype slots + region + 安全区裁剪
├─ motion.ts              # preset 注册表，帧 → style 的纯函数
├─ icons.ts               # 内置 SVG 路径白名单
├─ layers/
│  ├─ TextLayer.tsx
│  ├─ ShapeLayer.tsx
│  ├─ IconLayer.tsx
│  ├─ ChartLayer.tsx
│  ├─ CodeLayer.tsx
│  └─ ImageLayer.tsx
└─ transitions/
   ├─ Bridge.tsx          # A 末帧静帧 + B 头 N 帧
   └─ presets.ts
```

### 8.1 组件分发

`ShotScene.tsx` 只做一次判断：

```tsx
if (shot.scene) return <SceneRenderer shot={shot} ... />
return <LegacyRecipe shot={shot} ... />
```

未知 `archetype` / `preset` 在 `specToProps` 阶段就抛错，不进入渲染。

### 8.2 props 边界

**DSL 里的 `atWord` 不允许进渲染层。** `specToProps` 负责：

```
motion.atWord      → motion.atFrame（镜内相对帧）
motion.exitAtWord  → motion.exitAtFrame
transitionIn       → 原样保留 preset/direction（bridge 计划在 pipeline 层）
chart/code/image   → 物理字段 + AssetResolver 结果
```

渲染层只看到 `atFrame`、`region`、枚举 token、像素。`props.ts` 的 `findForbiddenKeys` 增加 `atWord`、`archetype`、`slot`、`fromWord`、`toWord` 的拦截（防止有人把 DSL 直接塞进渲染）。

### 8.3 版式布局

- `layout.ts` 维护每个 archetype 的 slot 表：`{ region9x16, region16x9, accepts, maxLayers }`。
- 所有 region 归一化；运行时乘 `size.width/height`。
- 文本层走 `fitText`，返回 `{ fontSize, lines }`；溢出抛 `LayoutOverflowError`。
- 图表 / 代码区域有最小尺寸；小于阈值直接报错，不压扁。

---

## 9. 确定性规则

1. 禁 `Math.random`、`Date.now`、`performance.now`、CSS `transition/animation`。
2. 需要随机：`mulberry32(hashToInt(contentHash(layer.id + preset)))`，同输入同序列。
3. 所有运动 = `useCurrentFrame()` 的纯函数；组件不持有可变状态。
4. 字体必须过 `FontGate`（`@fontsource/noto-sans-sc`，随 bundle 打包）。
5. 同一 Spec + 同一音频 + 同一 bundle → `verify:frames` 必须 100% 一致。
6. 图片只通过 `staticFile` + `AssetResolver`，不读网络。
7. 图表插值、打字机、数字滚动都按帧取整，避免浮点抖动。

---

## 10. 校验与失败口径

### 10.1 Schema

- `SceneSchema` 用 `z.strictObject`，未知字段直接拒。
- `archetype` / `preset` / `slot` / `icon` / `size` / `color` 全部枚举。
- `layers`：1–12；`chart.series`：1–12；`code.snippet` ≤ 20 行；`text.text` ≤ 40 字。
- `region`：四个 0–1 的数，宽高 > 0。

### 10.2 语义

- 必有槽位缺失 → `SCENE_SLOT_MISSING`。
- 槽位 kind 不匹配 → `SCENE_SLOT_KIND`。
- `atWord` 越界 → 后处理 clamp + warning；如果 clamp 后仍非法 → `SCENE_ANCHOR`。
- 图片 `assetId` 非法或 resolver 失败 → `ASSET_NOT_RESOLVED`。
- 文本溢出安全区 / 最小字号仍放不下 → `LAYOUT_OVERFLOW`。

### 10.3 失败策略

- **未知值一律失败**，不静默降级（与现有 `RecipeNotImplementedError` 一致）。
- `scene` 缺失 → legacy 路径，合法。
- 后处理可以修正的（gap、重叠、atWord 越界、图层顺序）修正并记 warning；不能修正的 abort，不产出 timed Spec。

---

## 11. Agent 接入

### 11.1 shots 节点输出

`ShotDraftSchema` 增加可选 `scene`；prompt 增加三份目录：

1. archetype 目录（名字 + 槽位 + 适用场景）
2. motion preset 目录（名字 + 效果，不写帧数）
3. transition 目录（名字 + 适用场景）

Prompt 约束：

- 一个镜头只表达一个信息点；
- content 图层 1–4 个，总图层 ≤ 8；
- 优先用版式槽位，不要随手写 `region`；
- 转场只在语义需要时用（章节切换、对比、强调），不要每个切点都加；
- 不写帧、毫秒、`atFrame`、`startFrame`。

### 11.2 确定性后处理 `finalizeScene`

- 补 `id`（`l01…`）、补 `z`、补默认 `role`；
- `atWord` clamp 到 `[fromWord, toWord]`；
- 槽位去重、未知槽位丢弃（记 warning）；
- 必有槽位缺失 → 用同 kind 的默认内容补，补不了则 abort；
- 图层数、文本长度、series 数超限 → 截断并记 warning；
- 输出仍是 `ShotDraft`，交给 `resolve` 前的流程不变。

### 11.3 预算

- `maxShots` 不变；`maxLlmCalls` 不变（scene 只增加单次输出 token）。
- 新增 `maxLayersPerShot = 12`、`maxSceneChars = 4000`（防单镜输出爆炸）。
- `fix` 节点白名单增加 `scene.*`，但 `atWord` / 帧号仍不可写。

### 11.4 兼容

- 模型没给 `scene` → 走旧路径。
- 模型给了非法 `scene` → 按 §10.3 处理，不偷偷转成旧版式（避免“看起来成功其实降级”）。

---

## 12. Spec / 迁移 / 兼容

| 项 | 方案 |
|---|---|
| schemaVersion | `0.4.0`（新增可选字段，语义向后兼容） |
| 旧 Spec | `scene` 缺失 → legacy recipe 路径，行为与现在一致 |
| migrate | `0.3.x → 0.4.0` 恒等迁移；不自动生成 scene |
| JSON Schema | 由 zod 生成，`packages/spec/scripts/build-schema.ts` 同步 |
| fixture | 增 1 个含 scene 的 valid fixture；增 2 个 invalid（槽位缺失 / atWord 越界） |
| 五条恒等式 | 不变；scene 不参与时间计算 |
| 字段所有权 | `scene` 由 LLM 写；`startFrame/durationInFrames` 仍由 resolve 写 |

---

## 13. 出片流水线与缓存

### 13.1 渲染计划

`runProject` 从「镜头列表」升级为「渲染单元列表」：

```
for each chapter:
  for each shot:
    emit shot-body [0, dA) 或 [N, dB)
    if shot.scene.transitionIn != cut:
      emit bridge(prev, shot, N)
  concat units → chapter video
  mux chapter audio
concat chapters → final mix
```

### 13.2 缓存键

```
shotKey     = hash(renderVersion, fps, size, theme, shotProps, publicDigest)
bridgeKey   = hash(renderVersion, prevShotHash, shotHash, transitionPreset, N, publicDigest)
stillKey    = hash(prevShotHash, frame, "no-caption")
```

- 改一个镜头：它自己 + 相邻 bridge 重渲。
- 改主题 / 画幅：全部重渲（与现在一致）。
- `force` 仍可跳过缓存。

### 13.3 manifest

增加：

```json
{
  "visual": {
    "archetypes": ["stat-slam", "data-chart"],
    "transitions": [{ "from": "sh02", "to": "sh03", "preset": "whip-pan", "frames": 8 }],
    "layerCount": 27,
    "bridgeMs": 1840
  }
}
```

---

## 14. 质量与评测

| 检查 | 口径 |
|---|---|
| Schema | strict + 枚举 + 边界 |
| 布局 | `verify:overflow` 覆盖所有 text 图层；最紧间距记录 |
| 动效 | 采样像素差，检测「连续 > 2s 无变化」 |
| 节奏 | 镜头时长 0.8–8s（口播 12s）；信息增量 1.5–3s |
| 版式多样性 | 同一章相同 archetype 连续出现 ≤ 3 次 |
| 确定性 | 重渲逐帧比对 100% |
| VLM | 六维评分不变；Issue 指向 `chapterId/shotId/layerId` |

---

## 15. 性能预算

| 项 | 预算 |
|---|---|
| 单镜图层 | ≤ 12，建议 3–6 |
| 单章 bridge | ≤ 30 |
| 单镜文本 | ≤ 40 字/层，总量 ≤ 200 字 |
| 渲染并发 | 仍为 2（16GB 内存） |
| 渲染增幅 | P0 目标 ≤ +30%；bridge ≤ +10% |
| 首次 bundle | 不变（字体已在 bundle 内） |

---

## 16. 分阶段落地

### P0（打通链路，约 3–5 天）

- `scene` schema + `finalizeScene`
- engine 骨架：text / shape / icon + 4 个 archetype（`hero-statement`、`stat-slam`、`split-compare`、`list-reveal`）
- 6 个运动预设：`fade / rise / scale-in / mask-reveal / type-on / count-up`
- 镜头内入场 + 出场；`camera.push-in`
- **先不做 bridge**，转场用 `cut + 镜头内遮罩入场`，验证引擎
- 验收：同一 fixture 出 9:16 / 16:9，逐帧一致，溢出 0

### P1（真正像“动效视频”）

- `chart / code / image` 接入
- bridge 转场：`fade / mask-wipe / whip-pan / zoom-through / flash`
- archetype 扩到 10 个（含 `data-chart`、`quote`、`timeline`、`code-walk`、`image-focus`）
- 图标白名单 + 图表动画 + 代码打字
- `theme.motion` 从 string 升级为对象
- 验收：60s 样片，切点全部有设计；VLM 动效分 ≥ 4

### P2（接近参考视频）

- `map-focus`、`diagram`、粒子/纹理
- 章节级 art direction（先定母题，再逐镜执行）
- SFX 卡点 + BGM 段落
- VLM 评审 → 定点修复动效/构图
- 风格预设：`paper-collage / tech-dark / editorial`

---

## 17. 未决问题

| # | 问题 | 建议 |
|---|---|---|
| 1 | 图标来源与许可 | 内置 Lucide 子集（ISC），或自绘几何图标 |
| 2 | 文本溢出策略 | 先降字号到下限，仍溢出则失败；不静默截断 |
| 3 | `recipe` 是否保留 | 保留为粗分类；新逻辑只看 `archetype` |
| 4 | `cues` 是否废弃 | 保留兼容，新 Spec 用 `motion.emphasis` |
| 5 | 图片入画策略 | 仅用户明确要求；Agent 选位，预览可改（design D22/D26） |
| 6 | SFX 素材来源 | P1 再定；优先自带可商用短音效 |
| 7 | 章节母题归属 | 放 `chapter.visual` 还是 `theme.motion`，P2 决定 |
| 8 | 转场是否允许跨章 | P1 只做章内；跨章用 `cut`，避免章缓存失效 |

---

## 18. 完整示例

`stat-slam` + 推镜 + 甩镜转场：

```json
{
  "id": "sh03",
  "fromWord": 24,
  "toWord": 58,
  "recipe": "data-viz",
  "scene": {
    "archetype": "stat-slam",
    "camera": { "preset": "push-in", "intensity": "subtle" },
    "transitionIn": { "preset": "whip-pan", "direction": "left" },
    "layers": [
      {
        "kind": "shape",
        "role": "decoration",
        "slot": "backdrop",
        "content": { "shape": "ring", "fill": "accent", "alpha": 0.12 },
        "motion": { "preset": "scale-in", "atWord": 24, "speed": "slow" }
      },
      {
        "kind": "text",
        "role": "content",
        "slot": "stat",
        "content": { "text": "3%", "size": "stat", "color": "accent" },
        "motion": { "preset": "count-up", "atWord": 24, "speed": "normal" }
      },
      {
        "kind": "text",
        "role": "content",
        "slot": "label",
        "content": { "text": "的人能坚持到第十年", "size": "title" },
        "motion": {
          "preset": "rise",
          "atWord": 31,
          "stagger": { "unit": "char", "maxDelay": "sm" }
        }
      },
      {
        "kind": "icon",
        "role": "decoration",
        "slot": "corner",
        "content": { "name": "trend-down", "style": "line" },
        "motion": { "preset": "draw-path", "atWord": 36 }
      }
    ]
  },
  "startFrame": 720,
  "durationInFrames": 240
}
```

> `startFrame / durationInFrames` 在 Spec 里存在，但仍是 `resolve` 派生；模型 schema 没有这两个字段。

---

## 附录 A：与现有 recipe 的映射

| 现有 recipe | 新 archetype 建议 |
|---|---|
| `talking-card` | `list-reveal` / `hero-statement` |
| `keyword` | `hero-statement` / `stat-slam` |
| `data-viz` | `data-chart` / `stat-slam` |
| `code-demo` | `code-walk` |
| — | `split-compare` / `quote` / `timeline` / `image-focus` / `title-card` |

M1 的 `m1-demo.ts` 显式降级在 P1 完成后删除；在此之前 legacy 路径继续可用。
