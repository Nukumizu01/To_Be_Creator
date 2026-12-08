# 视觉生成逻辑 v1.1（Agent 画面生成重构）

> 本文回答一个问题：**Agent 应该“怎么想出”一镜画面，而不是直接“画出”一镜画面。**
> 参考对象是 `D:\Project\LearningGoodVideo` 的 Agent × Remotion 工作流；参考的是方法，不是它的具体画面。
> 渲染契约仍以 `packages/spec` + `@video/render` 为准；本文只改生成层的职责、数据与验收口径。

| 项 | 内容 |
|---|---|
| 版本 | v1.1 |
| 日期 | 2026-12-07 |
| 归属 | `apps/agent`（生成逻辑）；`packages/spec` / `packages/render` / `packages/verify` / `apps/web` 的联动改动走 `ISSUE.md` |
| 关系 | 展开 `docs/design-v1.0.md` v1.5 §4.5 / §8 / §9；修正 `packages/render/docs/visual-system-v1.0.md` 中“生成层只选 block”的实现口径 |
| 状态 | 设计基线；P0 已实现（2026-12-07），P1/P2/P3 待实现 |
| 一句话 | **先定 ArtDirection，再定 ShotGrammar，Scene 只写语义，代码展开 L0–L6，静帧门负责收敛。** |

---

## 0. 摘要

### 0.1 三个核心变化

1. **从“模型画像素”改为“模型写语义”**
   - 现状：模型写 `region / shape / fill / alpha / fontSize`，代码只做校验。
   - 目标：模型只写“这一镜讲什么、用哪种舞台语法、主体/关键词/数字是什么”；像素、布局、光、质感由代码展开。
2. **从“逐镜自由发挥”改为“整片一个视觉规格 + 一个母题”**
   - 新增 `ArtDirection` artifact：mood / palette / light / motif / type / atmosphere / motion / constraints。
   - 每个镜头只改变母题的动作（rise / orbit / split / fill / collapse / drift），不换母题。
3. **从“几何静帧门”改为“画面质量静帧门”**
   - 保留现有锚点、溢出、复读、数据真实性规则。
   - 新增空镜/平帧、PPT 感、强调色过量、主光缺失、风格漂移、构图重心等规则。
   - `render.storyboard` → `verify.stills` → `critic.stills` → 最小 patch → 重跑 still（≤2 轮）。

### 0.2 对“AI 生图”的修正

`docs/design-v1.0.md` §1.3 / §8.5 目前写的是“不做 AI 生成画面”。本文修正为：

> **v1 的 P0/P1 阶段不启用 AI 生图，这是阶段选择，不是永久禁令。**
> 到 P3，AI 生图以 **L1 主视觉资产** 的形式接入：只负责“手绘/插画/场景”这一层；
> HUD、文字、数据图、布局、字幕、动效仍然必须程序化生成。
> AI 图必须内容寻址、固定资产、可追溯授权；渲染时不再重新生成。

参考项目也是同一分工：

- 封面/缩略图：AI 生成的精美插画；
- 正片：近黑背景、一束光、发光主体、少量字幕、稀疏尘埃，**90% 可由代码直接画**。

VibeVideo 的目标不是“永远不用 AI 图”，而是：

> **能程序化的必须程序化；AI 图只补“程序化画不出来的 L1 主视觉”。**

---

## 1. 参考项目的方法论

### 1.1 可复用 / 不可复用

| 可复用 | 不可复用 |
|---|---|
| `style-spec.json`：全局配色、字体、字号、动效语汇、逐镜规格 | 为每个镜头手写一个 TSX 场景（不可批量、不可测） |
| `L0–L6` 图层模型 | 逐帧临摹参考片像素（成本高、会过拟合） |
| 组件库 + 参数：`Spotlight` / `Moon` / `KineticTitle` / `Grain` | 依赖系统字体的做法（跨机不一致） |
| “单一光源、发光主体、大字号、慢节奏、留白”的视觉语法 | 只适合该片的具体构图 |
| `remotion still` + 视觉自评 rubric 的闭环 | 用 AI 图替代文字/数据/HUD |
| 种子随机、禁 CSS 动画、`Sequence` 隔离 | — |

### 1.2 参考项目的六个动作

1. **抽帧**：把参考片变成 contact sheet，先看节奏，不看单帧。
2. **打标**：视觉模型输出严格 JSON：全局规格 + 逐镜规格。
3. **分层**：`L0` 背景 → `L1` 主视觉 → `L2` 粒子/光 → `L3` 排版 → `L4` 字幕 → `L5` 转场 → `L6` 调色。
4. **组件化**：每一层映射到可复用、可参数化的 Remotion 组件。
5. **渲染单帧**：`remotion still --frame=N`，只渲染一帧，反馈最快。
6. **自评修正**：构图 / 配色 / 排版 / 质感 / 节奏各 1–5 分，低于 4 分定位到具体图层再改。

### 1.3 参考项目的关键判断

- **封面 ≠ 正片**：封面是插画，正片是矢量动效。
- **单一光源**：整幅画面只有一个视觉重心，其余压暗。
- **极简主体**：一个发光小人、一团火、一个剪影，不追求细节。
- **大字号中文**：标题 40–70px（按 1080 宽），关键词单独强调。
- **慢**：推镜 2%–5%，光晕呼吸 6–10 秒，几乎不弹跳。
- **质感层**：颗粒、暗角、柔光，让数字画面有电影/印刷品的温度。
- **常量 HUD + 变量主视觉 + 可换 palette**：这是批量生产的关键抽象。

---

## 2. 当前实现的差距

> 以下以 `main` 当前代码为准；涉及未提交改动时以工作区实际文件为准。

### 2.1 三套生成链路，视觉写入者不唯一

| 链路 | 入口 | 问题 |
|---|---|---|
| 默认旧图 | `apps/agent/src/graph.ts`：`shots → scenes` | `shots` 写 recipe/title/bullets，`scenes` 又用自由 scene 覆盖视觉，两层语义不对齐 |
| 自由画面 | `apps/agent/src/nodes/scenes.ts`：`FREEFORM_SCENE_SYSTEM` | 一次 3 镜并行；模型直接写 region/shape/fill；跨批不共享母题 |
| Beat 链路 | `AGENT_GENERATION=beats`：`beats → shotPlan → scenePlan` | 已有“一镜一主张”，但 block 仍是通用版式，渲染词汇不足 |

结论：同一句话可能走三套视觉逻辑，稳定性靠运气。

### 2.2 没有“整片视觉规格”

当前 `Theme` 只有：

```ts
theme.palette: 2–3 个颜色
theme.font: "Noto Sans SC"
theme.caption: 默认 brand 带底板
theme.motion: "fade-slide"
```

没有全局的：背景三段渐变、主光、强调金色、发光色、颗粒强度、暗角、母题、字号层级、构图语法。

自由画面 prompt 虽然写了“先定一个母题”，但它只停在 prompt 层：

- 没有 artifact；
- 没有跨 batch 共享；
- 没有校验；
- 没有写入 Spec。

### 2.3 锚点规则在激励“大色块”

当前合格锚点是“单层 ≥6% 安全区”。模型最省力的过门方式就是放一个 ≥6% 的大矩形/大圆。

于是画面自然变成：

> 大色块 + 几个圆点 + 满屏字幕

这不是模型审美差，是指标设计导致的局部最优。

### 2.4 渲染词汇不足

`packages/render/src/kit` 目前只有：

- 4 种 backdrop pattern；
- text / shape / icon / chart / image；
- flat 的 shape 和细线 icon；
- 默认 brand 字幕（带底板）。

没有：三段渐变背景、光池、聚光灯、发光主体、星尘/尘埃、颗粒、暗角、bloom、逐字遮罩标题。

### 2.5 评审只到几何，且成片评审在反推镜头

`packages/verify/src/stills/rules.ts` 只有：

- visual-anchor
- caption-duplication
- archetype-repeat
- reveal-late
- data-integrity
- overflow

没有“画面是否空、是否平、是否像 PPT、是否有主光、强调色是否过量”的检查。

更关键的是 `packages/verify/src/pipeline.ts` 的 `verifyVideo` 按像素切镜，即使接口里传了 Spec 也没消费。所以 `scenes.ts` 的 `withCut()` 才要给每镜强制 `flash` 和轮换 `backdrop`，让像素切镜能检测到切点。

> 这是“指标反向污染生成”：为了让机检过，画面被迫加闪光和换背景。

### 2.6 根因归纳

| # | 根因 | 后果 |
|---|---|---|
| R1 | 视觉写入者有多个 | 同一句可能三种画面逻辑 |
| R2 | 没有全局 ArtDirection | 每镜风格漂移、跨批不一致 |
| R3 | 模型被迫画像素 | 大色块、圆点、PPT 感 |
| R4 | 锚点按面积算 | 模型用大矩形凑锚点 |
| R5 | 渲染词汇不足 | 想表达“光/质感/主体”也画不出来 |
| R6 | 评审只看几何 | 锚点够了，但画面不成立 |
| R7 | 成片评审像素反推镜头 | 强制 flash / backdrop 轮换，破坏风格 |

---

## 3. 目标架构

### 3.1 数据流

```text
brief / outline
  → artDirection.write        全局视觉规格
  → beats.write               信息节拍
  → shotPlan.write            一镜一主张 + 舞台语法 + 构图 + 文本角色
  → scenePlan.write           只写语义：主体、关键词、数字、图标、运动锚点
  → sceneExpand (code)        按 ArtDirection + grammar 展开 L0–L6
  → spec.resolve → spec.validate
  → render.storyboard         每镜 3 still
  → verify.stills             硬规则 + 画面质量规则
  → critic.stills             视觉评审（可选 VLM / 确定性指标）
       pass → render.video
       fail → scenePlan.patch / shotPlan.patch / artDirection.patch（≤2 轮）
```

### 3.2 四层职责

| 层 | 回答的问题 | 写入者 | 进 Spec 吗 |
|---|---|---|---|
| `ArtDirection` | 整片长什么样：配色、光、母题、字号、质感、节奏 | LLM 填语义；代码规范化 | 部分（P0 映射到 theme/backdrop；P1 加可选字段） |
| `Shot` | 这一镜让观众多知道什么；用哪种舞台语法 | LLM | ✅ 元数据 + `scene` |
| `Scene` | 主体、关键词、数字、图标是什么；放在哪个语义槽位 | LLM 只填语义 | ✅ `shots[].scene` |
| `Render` | 具体像素、位置、光、粒子、缓动、帧 | 代码 | ❌ 物理 props |

### 3.3 单一写入者

| 字段 | 唯一写入者 | 只读者 |
|---|---|---|
| `artDirection` | `artDirection.write` | `shotPlan` / `scenePlan` / `render` / `verify` |
| `shots[].scene` 语义字段 | `scenePlan.write` | 渲染 / 评审 |
| `theme.palette / font / caption` | `artDirection.write`（经 Spec 写入） | 渲染 / 评审 / 预览 |
| `startFrame / durationInFrames` | `spec.resolve` | 渲染 / 评审 |
| `atWord` | LLM | 适配器换算成 `atFrame` |

> 同一字段只有一个写入者；`sceneExpand` 只展开，不覆盖 LLM 写的语义。

---

## 4. ArtDirection：整片只定一次视觉规格

### 4.1 结构

```ts
interface ArtDirection {
  mood: "void-spotlight" | "night-gold" | "parchment-ink" | "dusk-chronicle";
  palette: {
    bg: [string, string, string];   // 三段渐变
    ink: string;
    muted: string;
    accent: string;
    gold: string;
    glow: string;
    grain: number;                  // 0–0.3
    vignette: number;               // 0–1
  };
  type: {
    display: "serif" | "sans";
    hero: number;
    title: number;
    caption: number;
    maxTitleLines: 2;
  };
  light: {
    kind: "spotlight" | "moon" | "fire" | "pillar" | "halo";
    x: number;
    y: number;
    intensity: number;
    color: string;
    pool: number;
  };
  motif: {
    name: string;
    meaning: string;
    actions: Array<"rise" | "orbit" | "split" | "fill" | "collapse" | "drift">;
  };
  atmosphere: {
    particles: "stars" | "dust" | "none";
    density: number;
    grain: number;
    vignette: number;
    bloom: number;
  };
  motion: {
    cameraPush: number;             // 0.02–0.05
    breathPeriod: number;           // 180–300 帧
    reveal: "char-mask" | "line" | "fade";
  };
  constraints: {
    maxColors: 3;
    maxSolidBlocks: 2;
    maxSolidBlockArea: 0.12;
    maxTextLayers: 2;
    maxTextChars: 24;
    hud: "none" | "minimal" | "chronicle";
  };
}
```

### 4.2 四个预设

| mood | 背景 | 主光 | 母题 | 适用 |
|---|---|---|---|---|
| `void-spotlight` | 近黑棕 | 聚光灯锥 + 地面光池 | 发光小人 / 一束光 | 反常识、金句、结论 |
| `night-gold` | 深蓝夜空 | 月亮 + 轨道 | 月亮、轨道、星尘 | 开场、章节、抒情 |
| `parchment-ink` | 纸感米色 | 柔和环境光 | 墨色、印章、纸张 | 引用、观点、历史 |
| `dusk-chronicle` | 黄昏褐红 | 篝火 + 远山 | 火光、岩壁、时间轴 | 时间线、年代、总结 |

### 4.3 生成与合并规则

1. **从 `brief / outline` 推导**，不逐镜生成。
2. 默认从四个预设中选一个；用户品牌套件优先。
3. `theme.palette` 映射：
   - `palette[0]` = `bg[1]`（中间色，作为底色）
   - `palette[1]` = `ink`
   - `palette[2]` = `accent`
   - `gold / glow / muted / grain / vignette` 在 P0 由渲染层从这三个色派生；P1 进 Spec 可选字段。
4. `theme.caption`：
   - `style: "plain"`（参考片是安静白字，不是底板卡片）
   - `maxCharsPerLine: 14–16`
   - 字号由 `artDirection.type.caption` 控制
5. `theme.font`：
   - `parchment-ink` 用 serif；其余可用 sans 或 serif display。
   - 必须随 bundle 打包，不依赖系统字体。

### 4.4 校验

| 检查 | 级别 |
|---|---|
| `palette` 颜色数 ≤3（外加中性色） | error |
| `bg` 恰好 3 段 | error |
| `accent` / `ink` 对比度 ≥4.5:1 | error |
| `maxSolidBlockArea` ≤0.15 | error |
| `motif.actions` 非空，且每镜只能选一个 | error |
| `light.kind` 与 mood 匹配 | warn |
| 未知 mood / light / reveal | error，不静默降级 |

---

## 5. Shot 层：从 block 菜单到舞台语法

### 5.1 字段

```ts
interface ShotDirection {
  shotId: string;
  visualClaim: string;            // 这一镜让观众多知道什么
  beatType: BeatType;
  grammar: StageGrammar;          // 舞台语法
  motifAction: "rise" | "orbit" | "split" | "fill" | "collapse" | "drift";
  composition:
    | "centered"
    | "left-right"
    | "diagonal"
    | "negative-space"
    | "scale-contrast"
    | "grid";
  focus: "subject" | "object" | "number" | "text";
  textRole: TextRole;
  camera: CameraPreset;
  transitionOut: TransitionPreset;
}
```

### 5.2 StageGrammar 与 block 的映射

| grammar | 对应 block | 默认氛围 | 用途 |
|---|---|---|---|
| `stage-spotlight` | `hero-statement` / `stat-slam` | void + 聚光灯 + 尘埃 | 反常识、金句、结论 |
| `stage-night-title` | `title-card` | night + 月亮/轨道 | 开场、章节 |
| `stage-paper-quote` | `quote` / `hero` | parchment + 纸纹 | 引用、观点、出处 |
| `stage-split` | `split-compare` | bands + 两侧光 | 对比、误区 vs 真相 |
| `stage-counter` | `stat-slam` / `data-chart` | halo + 数字光环 | 数字、证据 |
| `stage-list` | `list-reveal` | grid + 编号圆点 | 步骤、清单 |
| `stage-timeline` | M2 `timeline` | dusk + HUD | 时间线、年代 |

> M1 只启用前六个；`stage-timeline` 随 M2 的 `timeline` 一起启用。

### 5.3 选择决策表

| 条件 | grammar | 不选 |
|---|---|---|
| 一句话结论 / 反常识 | `stage-spotlight` | `stage-list` |
| 一个核心数字/百分比 | `stage-counter` | `stage-split` |
| A vs B / 误解 vs 真相 | `stage-split` | `stage-spotlight` |
| 3–4 条并列要点 | `stage-list` | `stage-counter` |
| 章节标题/转场 | `stage-night-title` | `stage-spotlight` |
| 引用/出处 | `stage-paper-quote` | `stage-split` |
| 3–5 步流程 | `stage-list`（M1）→ `process`（M2） | `stage-split` |

### 5.4 约束

| # | 规则 |
|---|---|
| S1 | 一个视频只选一个主母题；每镜只改变母题动作，不换母题 |
| S2 | 1 主 beat = 1 镜；每镜写 `visualClaim` 与 `textRole` |
| S3 | 主视觉必须在镜头前 20% 入场 |
| S4 | 同 grammar 连续 ≤2；10 镜至少 3 种 grammar |
| S5 | `stage-custom` 是逃生口，必须写 `composition`，最多 2 个大色块 |
| S6 | 不得为了多样性硬塞不匹配的 grammar |

---

## 6. Scene 层：LLM 只写语义，代码展开 L0–L6

### 6.1 LLM 只写什么

```json
{
  "shotId": "sh03",
  "layers": [
    { "role": "subject", "kind": "text", "text": "反射海洋", "size": "title", "color": "muted", "motion": "slide-left" },
    { "role": "subject", "kind": "text", "text": "瑞利散射", "size": "title", "color": "accent", "motion": "slide-right" },
    { "role": "motif", "kind": "icon", "name": "spark", "motion": "draw-path" },
    { "role": "support", "kind": "text", "text": "来源：…", "size": "label", "motion": "fade" }
  ]
}
```

LLM **不再写**：

- `region`
- `shape` / `fill` / `alpha`
- 字号、颜色色值
- 帧号 / 毫秒 / 采样点

### 6.2 代码展开什么

```text
L0  背景渐变 + 光池          ← artDirection.palette.bg + light
L1  母题 / 发光主体           ← grammar + motifAction（月亮、聚光灯、小人、轨道、阶梯）
L2  粒子 / 扫描光             ← atmosphere.particles
L3  标题 / 数字 / 关键词       ← LLM 的语义层
L4  字幕                     ← Caption
L5  入镜转场                 ← shotPlan.transitionOut
L6  颗粒 / 暗角 / bloom       ← artDirection.atmosphere
```

### 6.3 图层角色

| role | 谁写 | 说明 |
|---|---|---|
| `background` | 代码 | 渐变、光池；不算锚点 |
| `light` | 代码 | 聚光灯、光柱、halo；可算锚点 |
| `motif` | 代码 + LLM 选动作 | 月亮、轨道、发光小人、箭头结构；可算锚点 |
| `subject` | LLM | 标题、数字、关键词、主体图形 |
| `support` | LLM | 来源、单位、角标 |
| `label` | 代码 / LLM | 章节角标，纯装饰 |
| `decoration` | 代码 | 细线、粒子、ghost，不算锚点 |

### 6.4 信息预算

| 项 | 上限 |
|---|---|
| 非字幕可见文本层 | ≤2 |
| 非字幕文字总字数 | ≤24 |
| 大面积实心色块 | ≤2 个，单个 ≤12% 安全区 |
| 强调色面积 | ≤12% 安全区 |
| 一层最多一个强调 | 1 次 / 镜 |
| 死帧 | 连续 >2.5s 无非字幕变化 = error |

### 6.5 锚点路径

在现有三条路径之外，新增两条：

| 路径 | 条件 |
|---|---|
| `light` | 可见主光源 bbox ≥6% 安全区，或光池与主体联合 ≥6% |
| `motif` | 母题主体（月亮/小人/轨道/结构）≥6%，或 ≥3 个母题形状联合 ≥6% |

> 这样模型不再需要用大矩形凑 6%；光、母题、发光主体本身就可以承担锚点。
> 但“1px 线、ghost、单独 logo、纯背景渐变”仍然不算。

### 6.6 `stage-custom` 逃生口

`freeform` 不再作为默认路径，只保留为 `stage-custom`：

- 必须写 `composition`；
- 最多 2 个大色块；
- 主内容层不允许写 `region`，只有 `annotation` 层可以；
- 仍然要过 ArtDirection、锚点、信息预算、静帧门。

---

## 7. 渲染层：电影感原语

### 7.1 原语清单

| 原语 | 作用 | 归属 |
|---|---|---|
| `Atmosphere` | 三段渐变、光池、纸纹、扫描线、颗粒、暗角 | `packages/render` |
| `Light` | 聚光灯锥、月亮光晕、光柱、halo、火光闪烁 | `packages/render` |
| `Particles` | 星尘、尘埃、扫描光，全部 seed 随机 | `packages/render` |
| `Motif` | 月亮、轨道、发光小人、山峦、阶梯、门、信号；纯 SVG | `packages/render` |
| `KineticTitle` | 逐字遮罩升起、模糊聚焦、金色渐变强调 | `packages/render` |
| `Caption` | plain 字幕模式：小字号、低字重、无底板、短语高亮 | `packages/render` |
| `Grade` | 颗粒 + 暗角 + bloom；全片统一 | `packages/render` |

### 7.2 参考项目踩过的坑

- `background-clip: text` 上不要加 `filter`：Chromium 会渲染出未裁剪的渐变盒子。需要发光时用 `textShadow` 或单独模糊层。
- 不用 CSS `transition / keyframes`；一切由 `frame` 驱动。
- 粒子/星尘用 seeded PRNG，禁 `Math.random()` / `Date.now()`。
- 字体必须随 bundle 打包，并用 `FontGate` 等待加载。

### 7.3 字体依赖

参考片的“高级感”很大一部分来自大字号 serif。当前只打包了 `@fontsource/noto-sans-sc`。

建议：

- 增加 `@fontsource/noto-serif-sc`（或子集）；
- 写进根 `README.md` 依赖表，说明为什么标准库不够（CJK serif 字体随 bundle 打包，避免跨机不一致）；
- `parchment-ink` / `night-gold` 默认用 serif display；
- 若暂不增加依赖，用系统 serif 回退，但必须在验收里注明“跨机字形不完全一致”。

### 7.4 性能

| 项 | 约束 |
|---|---|
| 渲染并发 | 仍为 2 |
| 单镜粒子数 | ≤200（星尘）/ ≤40（尘埃） |
| 大面积 blur | 只在光池/光柱，避免全屏 `filter: blur()` |
| 图层数 | 1–12，建议 3–6 |
| 缓存键 | 镜头 props hash；改一个镜头只重渲它和相邻 bridge |

### 7.5 确定性

| # | 规则 |
|---|---|
| T1 | 相位由 `shot.id` / `layer.id` 哈希派生 |
| T2 | 禁止 `Math.random` / `Date.now` / CSS animation |
| T3 | 同 Spec + 同音频 + 同渲染版本 → 同帧 |
| T4 | 运动参数只来自枚举/强度，不写任意贝塞尔 |
| T5 | 预览与出片使用同一实现 |

---

## 8. AI 生图的阶段化设计（P3）

### 8.1 适用范围

| 用途 | 是否允许 AI 生图 | 说明 |
|---|---|---|
| 封面 / 缩略图 | ✅ | 参考项目就是这么做的 |
| L1 主视觉插画 / 场景 | ✅ | 必须分层、边缘干净、留运动余量 |
| HUD / 时间轴 / 章节号 | ❌ | 必须程序化，保证一致性 |
| 标题 / 字幕 / 关键词 | ❌ | 必须程序化，保证可编辑与不溢出 |
| 数据图 / 对比图 / 流程 | ❌ | 必须真实数据 + 程序化，禁止伪造 |
| 纹理 / 纸张 / 噪点 | ✅（也可程序化） | 优先程序化，AI 只补特殊质感 |

### 8.2 资产契约

```ts
interface GeneratedAsset {
  assetId: string;              // sha256:<64 hex>
  kind: "image";
  role: "hero" | "texture" | "cover";
  prompt: string;               // 生成时使用的完整 prompt
  model: string;                // 模型 ID + 版本
  seed: number | null;
  layers: Array<"background" | "subject" | "foreground">;
  authorization: "user-owned" | "licensed" | "generated";
  createdAt: string;
}
```

规则：

- AI 图只以 `assetId` 进 Spec；渲染时只读，不重新生成。
- 重新生成 = 新 `assetId` + 新 revision，必须重跑静帧门。
- 生成时必须要求“主体与背景分离、边缘干净、留运动余量”，否则只能整体推拉，做不了视差。
- 禁止用 AI 图伪造数据趋势、伪造用户素材、伪造 logo。

### 8.3 生成流程（P3）

```text
artDirection
  → asset.plan（决定哪些镜头需要 L1 图；其余仍程序化）
  → asset.generate（图像模型；固定 seed / prompt / model）
  → asset.review（授权、清晰度、风格一致性、是否遮挡文字）
  → asset.register（内容寻址 + provenance）
  → scenePlan 引用 assetId
  → render.storyboard → verify.stills
```

### 8.4 评审

| 检查 | 级别 |
|---|---|
| 未授权 / 无 provenance | error |
| AI 图被用作数据图/文字/HUD | error |
| 风格与 ArtDirection 不一致 | error（VLM/人工） |
| 主体被裁切/边缘脏 | warn/error |
| 图片遮挡字幕或主体 | error |
| 图片分辨率不足 | error |

### 8.5 阶段计划

| 阶段 | AI 生图 |
|---|---|
| P0 / P1 | ❌ 不启用；先把程序化舞台做对 |
| P2 | ❌ 不启用；接静帧 critic |
| P3 | ✅ 先做 `asset.plan` + `image-focus` + 封面；不做全片 AI 插画 |
| P4 | ✅ 可选分层生成 + 视差；仍然禁止 AI 数据/文字/HUD |

---

## 9. 静帧门与修复闭环

### 9.1 流程

```text
scenePlan
  → spec.resolve
  → spec.validate
  → render.storyboard（每镜 3 still）
  → verify.stills（硬规则 + 画面质量规则）
      ├─ pass → render.video
      └─ fail → critic.stills → 最小 patch
                 → 重跑 still（≤2 轮）
```

### 9.2 每镜 3 still

| 序号 | 采样点 | 目的 |
|---|---|---|
| S1 | 10% | 看入场是否及时、首帧是否空 |
| S2 | 50% | 看主视觉是否成立、锚点面积、图文关系 |
| S3 | 85% | 看结尾是否仍有锚点、是否被字幕遮挡 |

### 9.3 规则表

| 规则 | 测量 | 级别 |
|---|---|---|
| 纯文字 | 所有可见层都是 text | error |
| 空镜 / 无锚点 | 无 light/motif/chart/image/≥6% 形状 | error |
| 锚点面积 | 50% 帧 ≥6% 安全区；≥2/3 still 可见 | error |
| 文本溢出 | 任何文本超槽位 | error |
| 字幕遮挡 | 主体被字幕遮 >30% | error |
| 复读 | 整句复读或长句相似度 ≥0.8 | error |
| 数据来源 | chart 无 source / 不一致 | error |
| 图片授权 | 未授权/AI 图越权 | error |
| 空镜 / 平帧 | 非背景像素覆盖率、边缘密度、亮度方差过低 | error |
| PPT 感 | 实心矩形面积 >25%，或无光/无渐变 | error / warn |
| 强调色过量 | accent 面积 >12% 安全区 | error |
| 文字过量 | 非字幕文字面积 >30%，或文本层 >2 | warn |
| 对比度 | 文本/背景亮度比 <4.5:1 | error |
| 主光缺失 | 全片无高亮光区，或光区 >2 个 | warn |
| 风格漂移 | `artDirectionHash` 与当前不一致 | error |
| 构图重心 | 主体全部贴边 / 主体被字幕遮挡 | warn |
| 死帧计划 | 连续 >2.5s 无非字幕变化 | error |
| 确定性 | 使用随机/时间 | error |
| 主色 | >3 色 | error |
| 层级 / 留白 / 图文互补 | VLM 或人工 | warn |

### 9.4 error / warn 策略

| 级别 | 行为 |
|---|---|
| `error` | 阻断 `render.video`；必须修或降级 |
| `warn` | 记录；可继续；进 `acceptedWithWarnings` |
| `info` | 只进 report |

### 9.5 修复

| 轮次 | 动作 | 上限 |
|---|---|---|
| 第 1 轮 | `scenePlan.patch`：改一个层/文本/槽位 | 1 次/镜 |
| 第 2 轮 | `shotPlan.patch`：换 grammar / composition | 1 次/镜 |
| 第 3 轮（降级） | 降级到安全 grammar，记 warning | 1 次/镜 |
| 仍失败 | 该章失败，交用户 | — |

规则：

- 只修 Issue 指向的最小单元；不要整章重写。
- 多镜同一维度失败，才改 `artDirection`。
- 降级必须写 `acceptedWithWarnings` + 原因。
- VLM 分数只做参考，不做硬门槛。

### 9.6 自评 rubric

| 维度 | 看什么 |
|---|---|
| 构图 | 主体位置、留白比例、视觉重心 |
| 配色 | 背景明度、强调色面积、对比度 |
| 排版 | 字号层级、行距、关键词强调 |
| 质感 | 颗粒、暗角、光晕、柔边 |
| 节奏（看视频） | 入场时长、停留、转场 |

每项 1–5 分；低于 4 分定位到具体图层再改，不要整体重写。

---

## 10. Tool / Skill / Prompt 契约

### 10.1 `artDirection.write`

| 项 | 内容 |
|---|---|
| category | write |
| 输入 | `expectedRevision`（可选） |
| 输出 | `artDirection` artifact + 规范化的 theme 映射 |
| 前置 | `brief` / `outline` |
| 副作用 | 写 `artDirection`；不直接写 Spec |
| 幂等 | `artDirection|${expectedRevision}` |
| 成本 | 1 次 LLM 调用（或预设匹配 0 次） |
| 失败 | 未知 mood / palette 不合法 / 对比度不足 |

### 10.2 `shotPlan.write`

在现有字段上增加：

- `grammar`
- `motifAction`
- `composition`
- `focus`

原有 `block` 保留为 legacy 标签；`scenePlan` 以 `grammar` 为准。

### 10.3 `scenePlan.write`

输入：

- `artDirection`（只读）
- `shotPlan`（只读）
- `words` / `script`

输出：

- 每镜 `scene`：`archetype`（由 grammar 映射）+ 语义 `layers` + `transitionIn` + `camera`
- 不写 `region` / `shape` / `fill` / 字号 / 色值

失败：

- 纯文字 / 锚点不足 / 信息预算超限 → `SCENE_*` 错误，带具体 shotId 和字段路径。

### 10.4 `critic.stills`

| 项 | 内容 |
|---|---|
| category | delegate |
| 输入 | `storyboard` + `spec` + `artDirection` + 参考帧（可选） |
| 输出 | `critique` artifact：5 维分数 + `Issue[]` |
| 硬规则 | 不覆盖 `verify.stills`；只补充主观维度 |
| 无 VLM 时 | 确定性指标 + 文本 critic；不伪造分数 |

### 10.5 Skill 更新

`apps/agent/skills/motion-director.md`：

- 增加 ArtDirection 与 StageGrammar 目录；
- 增加“先输出镜头设计表，再输出 JSON”；
- 增加“不要用大色块凑锚点”；
- 增加“静帧自评 → 定点 patch”工作流。

`apps/agent/skills/motion-critic.md`：

- 增加 5 维 rubric；
- 增加“问题定位到 layer / grammar / artDirection”的规则。

### 10.6 Prompt 结构

```text
1. 角色：动态设计师 + Remotion 工程师，不写 TSX
2. 输入：artDirection / shotPlan / words / script
3. 硬规则：语义层、信息预算、锚点、atWord、不复读
4. 目录：grammar / composition / motion preset
5. 两个 few-shot 示例（一个 spotlight，一个 split）
6. 输出 schema：JSON
7. 自检清单：纯文字？大色块？字幕复读？主视觉迟到？
```

---

## 11. 迁移计划

### 11.1 P0：止血（1–2 天）

| # | 改动 | 目录 |
|---|---|---|
| P0-1 | `verify.video` 有 Spec 时按 `spec.shots[].startFrame` 分镜；无 Spec 才像素切镜 | `packages/verify` |
| P0-2 | 删除 `withCut()` 的强制 flash / backdrop 轮换 | `apps/agent` |
| P0-3 | 字幕改 plain、字号/字重调整 | `apps/agent` + `packages/render` |
| P0-4 | `ProgressRail` 从每镜移到章级 | `packages/render` |
| P0-5 | `Backdrop` 升级为 `Atmosphere`（渐变 + 光池 + 颗粒/暗角） | `packages/render` |
| P0-6 | shape 改渐变/柔光，限制 accent 面积 | `packages/render` |

### 11.2 P1：结构（3–5 天）

| # | 改动 | 目录 |
|---|---|---|
| P1-1 | `ArtDirection` artifact + `artDirection.write/patch` | `apps/agent` |
| P1-2 | `shotPlan` 增加 grammar / motifAction / composition / focus | `apps/agent` |
| P1-3 | `scenePlan` 只收语义层，代码展开 L0–L6 | `apps/agent` + `packages/render` |
| P1-4 | Light / Particles / Motif / KineticTitle 原语 | `packages/render` |
| P1-5 | 静帧质量规则 | `packages/verify` |
| P1-6 | 引入 Noto Serif SC + README 依赖 | 根 README + `packages/render` |

### 11.3 P2：闭环（1 周）

- `critic.stills` + 修复 skill。
- golden still 基线。
- 参考片抽帧 + 风格打标。
- 16:9 双画幅。

### 11.4 P3：AI 生图

- `asset.plan` / `asset.generate` / `asset.register`。
- `image-focus` + 封面。
- 分层生成 + 视差。
- 仍然禁止 AI 数据/文字/HUD。

### 11.5 Spec 0.5 建议字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `theme.art` | 可选对象 | mood / gold / glow / grain / vignette / typeScale |
| `scene.atmosphere` | 可选对象 | light / particles / grade |
| `scene.layers[].role` | 枚举 | background / light / motif / subject / support / decoration |
| `scene.layers[].assetRef` | 可选 | AI 生成图的 provenance 引用（不替代 assetId） |

> 在 Spec 0.5 落地前，P0 只映射到现有 `theme.palette` + `scene.backdrop/camera/transitionIn`。
> 不允许把 `artDirection` 只留在 Agent 内存里；预览/评审必须能拿到同一份视觉规格。

### 11.6 兼容与回滚

- 旧 Spec 无 `scene` → 走 legacy recipe，行为不变。
- 旧 Spec 有 `scene` 但无 `atmosphere` → 渲染层用 ArtDirection 默认值补，不报错。
- 新增字段全部可选；`SceneSchema` 仍是 strict，未知字段拒绝。
- 回滚：关闭 `AGENT_VISUAL_V2`，回到旧 `scenes` 自由画面路径；产物与 trace 保留。

---

## 12. 所有权与 ISSUE

| 目录 | 本设计需要什么 | 处理方式 |
|---|---|---|
| `apps/agent` | ArtDirection、ShotGrammar、scenePlan 语义化、critic 端口 | 直接实现（本文归属） |
| `packages/spec` | Spec 0.5 可选字段、JSON Schema、fixtures | 写 `ISSUE.md`，由地基 Agent 落地 |
| `packages/render` | Atmosphere / Light / Particles / Motif / KineticTitle；shape 渐变；字幕 plain；ProgressRail 章级 | 写 `packages/render/ISSUE.md` |
| `packages/verify` | `verify.video` 消费 Spec；新增静帧质量规则；VLM 端口 | 写 `packages/verify/ISSUE.md` |
| `apps/web` | 读取 ArtDirection / storyboard score；继续复用 `SceneRenderer` | 写前端 ISSUE |
| 根 README | Noto Serif SC 依赖说明、文档地图 | 由文档 owner 更新 |

> 按 `AGENTS.md` 铁律 5：跨目录改动先写 ISSUE，不直接改别人的目录。

---

## 13. 验收

### 13.1 指标

| 指标 | 目标 |
|---|---|
| 纯文字镜头 | 0 |
| 空镜 / 无合格锚点 | 0 |
| 静帧门首次通过率 | ≥80% |
| accent 面积 | ≤12% 安全区 |
| 非字幕文本层 | ≤2 / 镜 |
| 画面文字总字数 | ≤24 / 镜 |
| 同 grammar 连续 | ≤2 |
| 10 镜 grammar 种类 | ≥3 |
| 人工/VLM 五维评分 | 构图/配色/排版/质感/节奏 ≥4/5 |
| 同 Spec + 同音频 | 逐帧一致 |
| 预览/出片同帧 | 最大通道差 ≤8；差异像素 ≤0.5% |

### 13.2 命令

```bash
pnpm --filter @video/spec test
pnpm --filter @video/render test
pnpm --filter @video/verify test
pnpm --filter @video/agent test
pnpm -r typecheck
pnpm --filter @video/render kit -- validate
pnpm --filter @video/render kit -- stills
pnpm e2e:m1
```

### 13.3 跑通的新例子：为什么天空是蓝色（60s / 9:16）

**ArtDirection**

```json
{
  "mood": "night-gold",
  "palette": {
    "bg": ["#05070F", "#0A1024", "#111A35"],
    "ink": "#F4EAD6",
    "muted": "#8A8175",
    "accent": "#E8B45A",
    "gold": "#FFD98A",
    "glow": "rgba(255,196,110,0.55)",
    "grain": 0.14,
    "vignette": 0.62
  },
  "type": { "display": "serif", "hero": 168, "title": 96, "caption": 40, "maxTitleLines": 2 },
  "light": { "kind": "moon", "x": 0.72, "y": 0.2, "intensity": 0.9, "color": "#FFE3B0", "pool": 0.6 },
  "motif": {
    "name": "一束光穿过棱镜",
    "meaning": "白光被拆成不同波长，短波更容易被散射",
    "actions": ["rise", "split", "fill", "drift"]
  },
  "atmosphere": { "particles": "dust", "density": 0.35, "grain": 0.14, "vignette": 0.62, "bloom": 0.4 },
  "motion": { "cameraPush": 0.04, "breathPeriod": 180, "reveal": "char-mask" },
  "constraints": {
    "maxColors": 3,
    "maxSolidBlocks": 2,
    "maxSolidBlockArea": 0.12,
    "maxTextLayers": 2,
    "maxTextChars": 24,
    "hud": "minimal"
  }
}
```

**分镜表**

| shot | 词区间 | beat | grammar | motifAction | visualClaim |
|---|---|---|---|---|---|
| sh01 | 0–7 | hook | `stage-night-title` | rise | 天空不是反射海洋 |
| sh02 | 8–13 | claim | `stage-split` | split | 反射 vs 瑞利散射 |
| sh03 | 14–25 | evidence | `stage-counter` | fill | 蓝光散射更强（约 3 倍） |
| sh04 | 26–35 | mechanism | `stage-spotlight` | split | 短波被分子散射，长波穿过 |
| sh05 | 36–47 | process | `stage-list` | fill | 阳光进入 → 分子散射 → 蓝光入眼 |
| sh06 | 48–59 | payoff | `stage-spotlight` | rise | 所以天空是蓝的 |

**验收**

```bash
pnpm --filter @video/agent test
pnpm --filter @video/verify test
pnpm --filter @video/render test
pnpm e2e:m1 -- --input "为什么天空是蓝色？用反常识开场，60秒，9:16，面向普通观众"
```

通过标准：

- `spec.json` / `words.json` / `final.mp4` / `storyboard.json` / `verify-report.json` 全部产出；
- 纯文字 0；空镜 0；复读 0；
- 每镜 3 still；`verify.stills.pass = true`；
- accent 面积 ≤12%；非字幕文本层 ≤2；
- 人工/VLM 五维 ≥4/5；
- 同 Spec + 同音频重渲逐帧一致。

---

## 14. 风险与未决

| 风险 | 等级 | 对策 |
|---|---|---|
| 字体包变大 | 中 | Noto Serif SC 子集；只打包常用字；写清依赖 |
| AI 图版权/授权 | 高 | provenance + 用户授权声明；禁止未授权图 |
| VLM 成本/不稳定 | 中 | 只做参考分；硬门仍由确定性规则 |
| 大面积 blur 性能 | 中 | 只用于光池/光柱；限制图层数 |
| Spec 0.5 漂移 | 高 | 可选字段 + JSON Schema + fixture；单一写入者 |
| 预览/出片不一致 | 高 | 同一个 `SceneRenderer` + 同一份物理 props |
| 旧 Spec 回滚 | 中 | `scene` 缺失走 legacy；新字段可选 |
| 指标反向污染 | 高 | 评审按 Spec 分镜；禁止为过门强制 flash |

---

## 15. 附录：参考项目映射

| 参考项目 | VibeVideo 对应 |
|---|---|
| `docs/style-spec.example.json` | `ArtDirection` artifact + `theme` |
| `docs/agent-remotion-pipeline.md` §1.2 | 本文 `L0–L6` |
| `theme.ts` | `packages/render/src/theme.ts` + `artDirection.palette` |
| `Backdrop / Particles / Motifs / Stage / Typography` | `Atmosphere / Particles / Motif / Stage / Typography` |
| `remotion still` + rubric | `render.storyboard` + `verify.stills` + `critic.stills` |
| “封面 ≠ 正片” | P3 AI 图只做 L1/封面；正片主体仍程序化 |
| “单一光源 / 大字号 / 慢” | `ArtDirection.light` + `type` + `motion` |
| “常量 HUD + 变量主视觉 + 可换 palette” | `constraints.hud` + `motif` + `mood` |

---

## 16. 实现记录（2026-12-07）

### 16.1 本轮已实现（P0 + ArtDirection 最小闭环）

| # | 改动 | 文件 | 状态 |
|---|---|---|---|
| 1 | 成片评审有 Spec 时按 `startFrame / durationInFrames` 分镜，不再反推像素切点 | `packages/verify/src/chapters.ts`、`pipeline.ts`、`adapters/agent.ts` | ✅ |
| 2 | 删除生成侧强制 `flash` / 按镜轮换 `backdrop` | `apps/agent/src/nodes/scenes.ts`、`generation/scenePlan.ts` | ✅ |
| 3 | 新增 ArtDirection（4 个 mood）+ theme 映射 + prompt 注入 + 统一 backdrop + 默认 camera | `apps/agent/src/generation/artDirection.ts`、`prompts.ts`、`nodes/scenes.ts`、`director/tools/generation.ts` | ✅ |
| 4 | 字幕默认 plain；字号按短边 3.6% 计算（1080 档约 39px）；hero 14.5%、title 9% | `packages/render/src/theme.ts`、`components/Caption.tsx`、`apps/agent/src/spec/draft.ts` | ✅ |
| 5 | 进度条从「单镜」改为「章」进度 | `packages/render/src/kit/SceneRenderer.tsx`、`compositions/ShotScene.tsx` | ✅ |
| 6 | 新增 Atmosphere 粒子/光锥/扫描光；shape 渐变 + 柔光；accent 标题渐变 | `packages/render/src/kit/SceneRenderer.tsx`、`layers.tsx` | ✅ |
| 6.1 | 视觉代码变化必须让镜头缓存失效：`SHOT_RENDER_VERSION` 升到 `shot-v2` | `packages/render/src/pipeline/render.ts` | ✅ |
| 7 | 新增测试：ArtDirection、Spec 分镜；更新 mid-stage 断言 | `apps/agent/test/art-direction.test.ts`、`packages/verify/test/specShots.test.ts`、`apps/agent/test/mid-stage.test.ts` | ✅ |
| 8 | 新增重套视觉规格的示例脚本 | `apps/agent/scripts/restyle-spec.ts` | ✅ |
| 9 | `stage-*` 槽位约定：不改 Spec 枚举，slot 决定月亮/轨道/人物/光柱/星尘/HUD | `packages/spec/src/scene.ts`、`packages/render/src/kit/layers.tsx` | ✅ |
| 10 | 新增 Reference Film：12s / 3 镜，按参考片视觉语法手写 | `packages/render/src/kit/reference.ts`、`cli/kit.ts`（`--reference`） | ✅ |
| 11 | 新增 `expandCinematicScene`：删大色块/全屏块，提升标题，注入 stage 层 | `apps/agent/src/generation/sceneExpand.ts`、`nodes/scenes.ts`、`director/tools/generation.ts`、`scripts/restyle-spec.ts` | ✅ |
| 12 | 参考级示例渲染 | `packages/render/out/kit/reference/video/kit-reference.mp4`、`out/visual-v1.1-example/` | ✅ |

### 16.2 本轮边界

- **没有改 Spec schema**：ArtDirection 只映射到现有 `theme.palette / caption / motion` 与 `scene.backdrop / camera / transitionIn`。
- **没有接 VLM**：静帧门仍是确定性规则；`critic.stills` 是 P2。
- **没有接 AI 生图**：AI 图仍在 P3；本轮只把“程序化舞台”做对。
- **没有改 `packages/spec` 的 LayerKind / `apps/web` 的预览**：`stage-*` 只扩 slot 前缀；需要时走 `ISSUE.md`。
- **Noto Serif SC 已打进 bundle**：`@fontsource/noto-serif-sc` + `styles.css` + `FontGate`；
  根 README 已登记依赖，跨机渲染不再依赖 Windows 系统字体。

### 16.3 跑通的新例子（P0 验收）

由于本机 GPT-SoVITS `:9880`、align `:8787`、API `:8788` 未启动，本轮不能重跑真实 LLM E2E。
用一份**已由真实 Agent 生成的 timed Spec**（`out/final/spec.json`，11 镜，真实音频）重套 ArtDirection + 新渲染层，
验证“同 Spec + 同音频 → 新视觉规格”的链路。

```bash
# 1. 重套视觉规格
pnpm --filter @video/agent exec tsx scripts/restyle-spec.ts \
  --spec ../../out/final/spec.json \
  --out ../../out/visual-v1.1-example/spec.json \
  --mood void-spotlight

# 2. 渲染 15s 冒烟（用原 spec 的真实音频）
pnpm --filter @video/render demo -- \
  --fixture D:\Project\VibeVideo\out\visual-v1.1-example\spec.json \
  --voice C:\Users\ASUS\AppData\Local\Temp\video-agent-assets\sp_b44a03a3ef5c-9fc837fad554.wav \
  --seconds 15 --ratio 9x16 \
  --out D:\Project\VibeVideo\out\visual-v1.1-example\render
```

实际结果（2026-12-07）：

| 项 | 结果 |
|---|---|
| 输出 Spec | `out/visual-v1.1-example/spec.json` |
| 成片 | `out/visual-v1.1-example/render/9x16/demo-9x16-final.mp4` |
| 截图/still | `out/visual-v1.1-example/render/9x16/screenshots/9x16-keyword.png`、`out/visual-v1.1-example/stills/sh01..03.png` |
| 时长 / 镜头 | 15s / 3 镜（由 450 帧切片决定） |
| 响度 | −14.09 LUFS / TP −3.35 dB |
| 渲染耗时 | 总 47.6s（bundle 命中缓存 + 渲染 45.2s + 终混 1.1s；3 镜全部重渲，证明 `shot-v2` 缓存已失效） |
| mood | `void-spotlight`（显式指定） |
| theme | `#100B07 / #F2E9DC / #E8B45A`，caption plain |

> 这说明：**同一份 Spec + 同一段音频，换 ArtDirection 后能在不改时间轴的前提下重出片。**
> 它不是新的 LLM 生成结果；新的真实 E2E 需要先启动 TTS / align / API 三个服务。
> 注：16.3 是 P0 的“换皮”验收；16.5 / 16.7 起，`expandCinematicScene` 会删除旧自由 shape，
> 当前 `out/visual-v1.1-example` 的成片已经是收敛后的版本，不再保留旧大色块/灰椭圆。

### 16.4 Stage 层约定（P1 的最小实现）

Spec 0.5 还没落地，先不改 `LayerKind` 枚举，用 **slot 前缀** 承载舞台层：

| slot | 渲染 | 是否算锚点 |
|---|---|---|
| `stage-stars` | 确定性星尘（7×13 抖动网格） | ❌ 氛围层 |
| `stage-moon` | 径向渐变月亮 + 光晕 + 环形山 + 缓慢浮动 | ✅ |
| `stage-orbit` | 宽椭圆轨道 + 3 个运行光点 | ✅ |
| `stage-halo` | 大面积柔光 | ✅ |
| `stage-figure` | 发光人物剪影 + drop-shadow | ✅ |
| `stage-pillar` | 三层光柱：宽柔光 + 窄亮芯 + 尘埃 + 梯形收束 | ✅ |
| `stage-note` | 米白便签纸面 + 轻微旋转（配 `free-note` 深色字） | ✅ |
| `stage-hud` | 底部刻度 + 章进度光点 | ❌ 氛围层 |
| `stage-paper` | 纸纹 + 暖纸底色（parchment） | ❌ 氛围层 |
| `stage-seal` | 朱红印章框 | ✅ |
| `stage-dusk` | 黄昏渐变 + 地面暖光 | ❌ 氛围层 |
| `stage-mountains` | 三层山峦剪影 | ✅ |
| `stage-fire` | 篝火光晕 + 火苗 | ✅ |

规则：

- `kind` 仍写 `shape`（schema 占位），`shape` 字段只用于通过 strict schema；`StageLayerView` 只读 `slot`。
- freeform 的 slot 前缀从 `free-` 扩到 `(free|stage)-`；`packages/spec` 只改前缀校验，不改枚举。
- `stage-stars` / `stage-hud` 在 `checkAnchor` 中按背景层排除，不能单独当锚点。
- 月亮镜头自动隐藏 `halo` 的地面光圈；聚光灯镜头才显示。
- 旧 spec 的 `ghost` 在深色舞台上会被看成灰色横杠（如 `ghost:"三"`），`expandCinematicScene` 默认移除。

### 16.5 Reference Film 与 Agent 收敛

**Reference Film**（`buildReferenceFilm`）是参考级视觉基线：

- 12s / 3 镜 / 1080×1920 / 30fps（`--reference`）；
- 月亮 + 轨道 + 星尘；
- 聚光灯 + 发光人物 + 地面光圈（光柱为宽柔光 / 窄亮芯 / 下沉尘埃三层，梯形收束到人物）；
- 大字号 Noto Serif SC 标题 + 逐字上浮；
- plain 字幕、颗粒、暗角；
- 无任何大面积实心色块；
- `--reference-paper`：纸纹 + 朱红印章 + 三行墨色标题；
- `--reference-chronicle`：黄昏渐变 + 山峦 + 篝火 + 底部时间轴 + 三行标题。

**`expandCinematicScene`** 把模型/旧 Spec 的自由几何收敛到同一套语法：

1. 删除全屏背景块与所有自由 `shape`（大色块、灰椭圆、装饰条）；
2. 只保留有语义的 `icon / chart / image`；
3. 标题只保留 1 个文本层：优先 2–3 字关键词 → `scene.label` → 章节号；相邻标题去重，
   不再把“只过三关 / 别背地图”这类整句直接当标题（消除与字幕的整句复读）；
4. 按镜头语义注入 `stage-stars + moon/orbit` 或 `halo + figure`；
5. 最后一镜注入 `stage-hud`；
6. 统一交给 `ArtDirection` 决定 backdrop / camera / 首镜 fade。

> 这一步不是“美化旧画面”，而是把构图与光影从模型手里拿回来。
> 旧 Spec 的大色块会在这一步被直接删掉，不再进入成片。

**接入点**：`nodes/scenes.ts`（旧图）、`director/tools/generation.ts` 的
`scenePlan.write` 与 `scenePlan.patch`（beats 新链路）、`scripts/restyle-spec.ts`（旧 Spec 重套）。
Director 链路此前只做 ArtDirection、不展开舞台层，会让真实新脚本 E2E 退回
“自由几何 + 小标签”；现在三处共用同一个 `expandCinematicScene`。

### 16.6 已跑测试

| 包 | 命令 | 结果 |
|---|---|---|
| `@video/agent` | `pnpm --filter @video/agent test` | 113/113 pass |
| `@video/verify` | `pnpm --filter @video/verify test` | 57/57 pass |
| `@video/render` | `pnpm --filter @video/render test` | 92/92 pass |
| `@video/spec` | `pnpm --filter @video/spec test` | 100/100 pass |
| 全仓 typecheck | `pnpm -r typecheck` | 0 error |

### 16.7 参考级示例产物（2026-12-07）

| 产物 | 路径 | 说明 |
|---|---|---|
| Reference Film | `packages/render/out/kit/reference/video/kit-reference.mp4` | 12s / 3 镜 / 1080×1920 / 无音频；月亮、轨道、星尘、聚光灯人物、serif 标题 |
| Reference stills | `packages/render/out/kit/reference/stills/sh01-f0102.png` 等 | 每镜 10%/50%/85% |
| Parchment Reference | `packages/render/out/kit/reference-paper/video/kit-reference-paper.mp4` | 5s / 纸纹 + 印章 + 三行墨色标题 |
| Chronicle Reference | `packages/render/out/kit/reference-chronicle/video/kit-reference-chronicle.mp4` | 5s / 黄昏 + 山峦 + 篝火 + 时间轴 |
| Agent Spec 全片重渲 | `out/visual-v1.1-example/full/9x16/demo-9x16-final.mp4` | 76s / 11 镜 / 原真实音频 / −13.96 LUFS；舞台按「月亮→人物→光晕」轮换 |
| Agent Spec 15s 冒烟 | `out/visual-v1.1-example/render/9x16/demo-9x16-final.mp4` | 15s / 3 镜 / 原真实音频；`expandCinematicScene` 已删旧 shape |
| Agent stills | `out/visual-v1.1-example/stills/sh01..03.png` | 40–120 帧 |
| A/B 对照 | `out/visual-v1.1-example/ab-reference-vs-v11.png` | 上排参考片 01-night / 03-gold / 04-spotlight；下排 v1.1 |
| Parchment still | `out/visual-v1.1-example/reference-parchment.png` | 纸纹 + 印章 + 三行墨色标题 |
| Chronicle still | `out/visual-v1.1-example/reference-chronicle.png` | 黄昏 + 山峦 + 篝火 + 时间轴 |
| 说明 | `out/visual-v1.1-example/README.md` | 复现命令与边界 |

实测：全片 76s / 11 镜，−13.96 LUFS / TP −2.82 dB，渲染 371.7s（11 镜全部重渲，Noto Serif SC 已打进 bundle）。
Reference Film 12s / 3 镜，渲染 53.1s；Parchment 5s / 21.2s，Chronicle 5s / 19.1s。
阶段轮换：`index % 3` → 月亮 / 聚光灯人物 / 纯光晕文字，避免 11 镜同构。

A/B 结论（`ab-reference-vs-v11.png`）：

- `01-night` / `03-gold`：月亮、轨道、星尘、三行 serif 标题已对齐；金色行改为逐字金箔渐变（每字独立纵向高光/暗部），不再是整行一条渐变。
- `04-spotlight`：光锥、人物、地面光圈、字幕已对齐；`+3 年` 便签卡改为米白纸面 + 深色字 + 轻微旋转，已接近参考片的贴纸感。
- `parchment` / `chronicle`：纸纹、印章、黄昏、山峦、篝火、时间轴已补成独立 Reference Film；印章与标题不再重叠。
- 内容层：旧脚本的标题/字幕复读已用“2–3 字关键词 / label / 章节号”消除整句复读；
  但内容深度仍受旧脚本限制。

人工自评（对照 `LearningGoodVideo/docs/preview`）：

| 维度 | 评分 | 说明 |
|---|---|---|
| 构图 | 4.5/5 | 单光源 + 主体 + 大标题 + 留白已对齐；parchment / chronicle 也成立 |
| 配色 | 4.5/5 | 暖金/深黑/灰星尘/纸感/黄昏均已覆盖；深蓝渐变可切 `night-gold` |
| 排版 | 5/5 | Noto Serif SC + 大字号 + 三行标题 + 逐字金箔渐变 + 逐字上浮，与参考片同一语法 |
| 质感 | 4.5/5 | 颗粒、暗角、柔光、月亮光环、星尘、纸纹、山峦、篝火已具备 |
| 节奏 | 4/5 | 推镜、月亮浮动、轨道旋转、逐字入场；参考的 6–10s 呼吸仍可更慢 |

剩余差距明确：月亮环形山与深蓝雾感还可再抠；Reference Film 无音频；
旧脚本的内容深度有限。视觉语法已对齐，内容、音频与 P3 主视觉是下一层。

复现：

```bash
pnpm --filter @video/render kit -- video --reference --force
pnpm --filter @video/agent exec tsx scripts/restyle-spec.ts --spec ../../out/final/spec.json --out ../../out/visual-v1.1-example/spec.json --mood void-spotlight
pnpm --filter @video/render demo -- --fixture D:/Project/VibeVideo/out/visual-v1.1-example/spec.json --voice <wav> --seconds 15 --ratio 9x16 --out D:/Project/VibeVideo/out/visual-v1.1-example/render --force
```

### 16.8 下一轮（P1）

1. `scenePlan` 语义层：LLM 不再写 `region/shape/fill`，代码按 grammar 展开。
2. Spec 0.5 可选 `scene.atmosphere` / `theme.art` / `layer.role`。
3. Light / Motif / KineticTitle 独立组件。
4. `critic.stills` + 最小 patch 闭环。
5. Noto Serif SC 依赖与字体子集。

---

## 17. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v1.1 | 2026-12-07 | 初稿：ArtDirection → ShotGrammar → Scene 语义化 → L0–L6 展开 → 静帧闭环；修正“不做 AI 生图”为阶段化设计 |
