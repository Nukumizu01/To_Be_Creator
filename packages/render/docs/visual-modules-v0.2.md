# 视觉模块化 v0.2：Kit + Tools + Skills

> ⚠️ **已被 `docs/design-v1.0.md` v1.5 §9 与 `visual-system-v1.0.md` 取代。**
> 本文保留作为原型记录：4 版式 / 12 运动 / 4 背景 / 5 入镜转场 / 注册表 / CLI 仍可参考，
> 但“模块目录 = 设计”的定位已过时；新主线是 **Beat → Shot → Scene**、10 个 block、纯文字 0 容忍、静帧门。

| 项 | 内容 |
|---|---|
| 版本 | v0.2（设计 + 可运行原型） |
| 日期 | 2026-12-04 |
| 归属 | `packages/render`（视觉引擎与模块库） |
| 关系 | 在 `visual-dsl-v0.1.md`（场景图）之上，补齐「模块怎么打包、Agent 怎么调用、知识怎么维护」 |
| 状态 | 原型已落地：4 版式 / 12 运动 / 4 背景 / 5 入镜转场 / 注册表 / CLI / 测试 |
| 一句话 | **让 Agent 不写 TSX，而是用一套可发现、可校验、可验收的视觉模块来“导演”。** |

---

## 0. 先说结论

现在“单调的背景 + 文字”不是模型不够聪明，而是**能力面太窄**：

- 渲染层只有 2 个 recipe（`talking-card` / `keyword`）；
- 动画只有入场，没有图层、镜头运动、转场、图表、图标；
- Spec 里已经有 `chart / code / image`，渲染层直接丢弃；
- `theme.motion` 是字符串，没有任何组件读它。

v0.1 已经把“一个镜头 = 场景图”定义清楚了。v0.2 解决的是**怎么把场景图变成 Agent 可用的产品能力**：

```
契约层  Spec（唯一真相源，只写 atWord / 槽位 / 预设名）
模块层  Kit（版式 / 图层 / 运动 / 转场 / 背景，每个模块可插拔）
能力层  Tools（list / describe / validate / still / preview / measure ...）
知识层  Skills（导演方法、评审标准、模块作者手册，目录由注册表生成）
```

四条硬边界：

1. **模块是唯一实现单位**：新增视觉 = 新增模块，不改 Agent 主流程。
2. **注册表是唯一真相源**：工具、Skill 目录、校验、文档都从注册表生成，禁止手写第二份清单。
3. **模型只写语义与锚点**：`atWord`、槽位、预设名；帧 / 缓动 / 像素全部由代码派生。
4. **代码生成是最后手段**：先生成“模块”，通过 golden 与逐帧一致性后再晋级；不在运行时自由跑模型写的 TSX。

---

## 1. 参考视频拆解：它们到底比我们多了什么

以用户给的 4 条视频为例，把“看起来高级”拆成可实现的部件：

| 参考视频里的手法 | 对应模块 | 我们 v0.1 有没有 |
|---|---|---|
| 全屏大字 / 金句 / 反常识结论 | `hero-statement` + `mask-reveal` / `blur-in` | 有版式，无遮罩/图层 |
| 数字冲击（3%、一亿、第 10 年） | `stat-slam` + `count-up` + `glow` | ❌ |
| 左右对撞（误区 vs 真相） | `split-compare` + 左右滑入 | ❌ |
| 3–4 条方法清单逐条揭示 | `list-reveal` + stagger | 只有 bullet 列表 |
| 数据图增长 / 趋势 | `data-chart` + `draw-path` | Spec 有字段，渲染丢弃 |
| 代码演示逐行高亮 | `code-walk` + `type-on` | Spec 有字段，渲染丢弃 |
| 历史时间线 | `timeline` + `draw-path` | ❌ |
| 推镜 / 甩镜 / 遮罩转场 | `camera.*` + `transition.*` | 只有硬切 |
| 纸张 / 颗粒 / 网格质感 | `backdrop.*` + `Grain` | 只有一条渐变 |
| 章节母题（同一视觉语言贯穿） | `style pack` + `scene.ghost` | ❌ |

结论：差距不是“模型不会写文案”，而是**缺少 20–30 个可组合的视觉部件 + 一套选择与验收方法**。

---

## 2. 设计原则

| # | 原则 | 具体做法 |
|---|---|---|
| P1 | 模块即产品 | 每个模块独立 manifest + 实现 + golden；可单独上线、下线、替换 |
| P2 | 单一真相源 | `registry.ts` 生成 Agent 工具描述与 Skill 目录；不允许 prompt 里手写模块清单 |
| P3 | 槽位优先，自由布局是例外 | 模型只填槽位；`region` 覆盖仅用于装饰微调，且要有 warning |
| P4 | 时间只有锚点 | 模型写 `atWord`；`resolve` 派生帧；渲染层只见 `atFrame` |
| P5 | 失败显式 | 未知 archetype / preset / slot / icon 直接抛错，不静默降级 |
| P6 | 视觉可验收 | 每个模块有 3 张 golden still + 像素差检查；评审只指向最小单元 |
| P7 | 代码生成走孵化器 | 模型可写新模块，但必须通过 lint / golden / 逐帧一致性才可晋级 |

---

## 3. 四层架构

```
┌──────────────────────────────────────────────────────────────┐
│ Skills（知识）                                                │
│ motion-director / motion-critic / module-author              │
│ 由 registry 生成目录，手写部分只保留方法论与反模式             │
└───────────────────────────┬──────────────────────────────────┘
                            │ 调用
┌───────────────────────────▼──────────────────────────────────┐
│ Tools（能力）                                                 │
│ kit.list / kit.describe / scene.validate / still.render ...   │
│ 纯函数实现，返回结构化结果；Agent 不直接碰 Remotion API        │
└───────────────────────────┬──────────────────────────────────┘
                            │ 读写
┌───────────────────────────▼──────────────────────────────────┐
│ Kit（模块）                                                   │
│ blocks / motions / transitions / backdrops / style packs     │
│ 每个模块 = manifest + component + golden + test              │
└───────────────────────────┬──────────────────────────────────┘
                            │ 消费
┌───────────────────────────▼──────────────────────────────────┐
│ Spec（契约）                                                  │
│ chapters[].shots[].scene? + fromWord/toWord + 词流            │
│ 模型只写语义、槽位、预设名、atWord；帧由 resolve 派生          │
└──────────────────────────────────────────────────────────────┘
```

**边界规则（与 `AGENTS.md` 一致）：**

- `packages/spec` 只定义 schema 与派生规则，不知道任何具体版式；
- `packages/render` 的 kit 只吃物理参数（帧、像素、token），不读文案含义；
- `apps/agent` 只通过 tools 调能力，不 `import` 渲染组件；
- `apps/web` 的预览必须复用同一个 `SceneRenderer`，不能自写版式映射；
- `packages/verify` 只产出 Issue，不改 Spec。

---

## 4. 模块规范

### 4.1 一个模块是什么

```
packages/render/src/kit/blocks/stat-slam/
├─ manifest.ts        # id / 槽位 / 推荐运动 / 反模式 / 例子 / 成本
├─ index.tsx          # 组件（只读物理 props）
├─ golden/            # 9:16 / 16:9 × 3 帧，纳入像素差回归
└─ test.ts            # 槽位、溢出、确定性
```

原型阶段为了控制文件数，manifest 集中在 `src/kit/registry.ts`，组件集中在 `layers.tsx` / `SceneRenderer.tsx`。P1 拆分到目录时**接口不变**。

### 4.2 Manifest 字段（Agent 与校验共同消费）

```ts
interface ModuleManifest {
  id: string;                    // 稳定 ID，进 Spec 后不改
  tier: "block" | "motion" | "transition" | "backdrop" | "style";
  name: string;                  // 中文名，给评审看
  when: string;                  // 什么时候用（进 Skill）
  tags: string[];                // 检索
  since: string;                 // 版本
  status?: "draft" | "lab" | "stable" | "deprecated";
}
```

`BlockManifest` 额外有：`slots[]`（`name / required / accepts`）、`recommends: MotionPreset[]`、`avoids: string[]`、`example: string`。

### 4.3 生命周期

| 状态 | 含义 | 谁可以改 | 能否进生产 |
|---|---|---|---|
| `draft` | 设计稿 | 模块作者 | ❌ |
| `lab` | 有实现，golden 未齐 | 模块作者 | 仅 demo/评测 |
| `stable` | 有 golden、测试、跨画幅验收 | 需评审 | ✅ |
| `deprecated` | 保留兼容，不再推荐 | 需评审 | 仅旧 Spec |

**晋级门槛（缺一不可）：**

1. manifest 完整，槽位与 layout 一致；
2. 9:16 与 16:9 各 3 帧 golden still；
3. `verify:frames` 同输入逐帧一致；
4. 文本溢出 0；
5. 单镜渲染耗时不超过基线 +30%；
6. `motion-critic` 六维平均 ≥ 4/5（人工抽检）。

### 4.4 三类模块

| 类型 | 例子 | 组合关系 |
|---|---|---|
| Primitive | `text` / `shape` / `icon` / `chart` / `code` / `image` | 被 Block 使用 |
| Block | `hero-statement` / `stat-slam` / ... | 被 Scene 使用 |
| Style Pack | `tech-dark` / `paper-collage` / `editorial` | 改 theme + backdrop + 默认运动 |

Style Pack 是“整片气质”的开关，P2 再做；v0.2 先用 `backdrop` + `theme` 表达。

---

## 5. 模块目录 v0.2

### 5.1 已实现（原型，stable-lab）

| archetype | 用途 | 必有槽位 | 推荐运动 |
|---|---|---|---|
| `hero-statement` | 金句 / 反常识 / 章节转折 | `headline` | `mask-reveal` / `rise` / `blur-in` |
| `stat-slam` | 数字冲击 | `stat` `label` | `count-up` / `scale-in` |
| `split-compare` | 左右对比 | `leftTitle` `leftBody` `rightTitle` `rightBody` | `slide-left` / `slide-right` |
| `list-reveal` | 3–4 条方法/清单 | `heading` `item1..3` | `rise` + stagger |

### 5.2 P1 扩展（目标 10–12 个 block）

| archetype | 用途 | 依赖 primitive |
|---|---|---|
| `data-chart` | 柱/线/饼 + 结论 | `chart` |
| `quote` | 引用 + 出处 | `text` `shape` |
| `timeline` | 时间线 / 历史 | `shape` `icon` `text` |
| `code-walk` | 代码逐行 | `code` |
| `image-focus` | 图片主视觉 | `image` |
| `title-card` | 章节标题 | `text` `shape` |
| `process` | 3–5 步流程 | `shape` `icon` |
| `diagram` | 简单关系图 | `shape` `text` |

### 5.3 P2（接近参考视频的“质感”）

`map-focus`（地域）、`particle` / `texture`（颗粒、纸张、噪点）、`three-d-card`（伪 3D 卡片）、`chapter-motif`（章节母题贯穿）。

> 原则：**先把“信息型动效”做满，再做“氛围型特效”**。参考视频的高级感，70% 来自版式节奏与图层关系，不是粒子。

---

## 6. 运动 / 转场 / 背景目录

### 6.1 入场（12 个，已实现）

`fade` `rise` `drop` `slide-left` `slide-right` `scale-in` `mask-reveal` `blur-in` `type-on` `count-up` `draw-path` `pop`

- 每个预设的 `fraction / min / max` 是代码常量，模型不写毫秒；
- 支持 `speed: fast | normal | slow`、`stagger: char | line`、`loop: float | pulse | drift`；
- `emphasis: pop | shake | glow | underline` 由 `atFrame` 触发。

### 6.2 出场

`fade-out` / `sink` / `slide-out-*` / `scale-out`（P1）。默认只在无转场承接的末镜使用。

### 6.3 转场

| preset | 帧 @30 | 状态 | 说明 |
|---|---|---|---|
| `cut` | 0 | ✅ | 默认 |
| `fade` | 8 | ✅ 入镜版 | 真正的 bridge 在 P1 |
| `mask-wipe` | 10 | ✅ 入镜版 | 并列结构 |
| `whip-pan` | 8 | ✅ 入镜版 | 节奏切换 |
| `zoom-through` | 12 | ✅ 入镜版 | 章节切换 |
| `flash` | 6 | ✅ 入镜版 | 卡点 |

> 当前原型是**镜头内入场模拟**，不改变总帧数；真正的跨镜头 bridge（A 末帧 + B 头 N 帧）仍在 v0.1 §7 的方案里，P1 实现。

### 6.4 背景母题（4 个，已实现）

`rings`（轨道环） / `halo`（聚光晕） / `bands`（斜切色带） / `grid`（网格）

- 都带缓慢视差、颗粒、暗角；相位由 `shot.id` 哈希，确定性；
- `scene.ghost`（如 “01”“3%”）做低透明度大字，提供“版面记忆点”；
- 同一章建议只用 1–2 种母题，避免杂乱。

### 6.5 字幕高亮粒度

`theme.caption.highlight` 可选，默认 `char`（旧行为不变）：

| 模式 | 效果 | 适用 |
|---|---|---|
| `char` | 当前字变色（卡拉 OK） | 强跟读、教学 |
| `phrase` | 按标点 / 最多 4 字分组，整组变色 | 默认推荐；口播、知识视频 |
| `line` | 当前字幕行整行变色 | 信息密度高、字幕大 |
| `none` | 不高亮 | 画面优先、字幕只做辅助 |

- **不改词流**：分组只发生在显示层（`text/highlight.ts`），`measurement.words[]` 仍是唯一时间真相源；
- 标点优先断开；没有标点时每 4 字一组；末尾孤字从上一组借字；
- 32s 样片默认 `phrase`；`kit -- caption` 可出同帧四模式对比图。

---

## 7. Tools：Agent 的能力面

工具是**薄封装**：实现放在 `packages/render` 的纯函数 / CLI，`apps/agent/src/tools/*` 只做 HTTP 或进程适配。所有工具返回结构化结果，不返回自然语言。

### 7.1 工具清单

| 工具 | 输入 | 输出 | 确定性 | 成本 |
|---|---|---|---|---|
| `kit.list` | `tier?` | `ModuleManifest[]` | ✅ | 0 |
| `kit.describe` | `id` | `ModuleManifest + schema` | ✅ | 0 |
| `scene.validate` | `scene`, `durationInFrames` | `{ok, errors[], warnings[]}` | ✅ | 0 |
| `scene.compile` | `scene[]`, `words`, `fps` | `atFrame` 物理 props | ✅ | 0 |
| `still.render` | `scene`, `frame`, `size` | PNG 路径 | ✅ | 1 帧 |
| `storyboard.render` | `scene[]` | 每镜 3 帧 contact sheet | ✅ | 3×N 帧 |
| `clip.render` | `scene[]`, `audio?` | mp4 | ✅ | 全程 |
| `visual.measure` | PNG[] | 像素差 / 信息量 / 留白率 | ✅ | 0 |
| `visual.diff` | 两次渲染 PNG[] | 逐帧差异 | ✅ | 0 |
| `reference.analyze` | 视频 URL/文件 | 切点 + VLM 标签 + 模块命中率 | ⚠️ VLM | 高 |
| `module.scaffold` | 模块意图 | 新模块目录（draft） | ✅ | 0 |
| `spec.patch` | `patch` | 新 revision | ✅ | 0 |

### 7.2 关键约定

- `scene.validate` 与运行时**同一份实现**（`validateScene`），不允许工具一套、渲染一套；
- `still.render` 必须走 `ensureBundle` + `renderShotStill`，保证与出片同引擎；
- 所有错误带 `code / path / message`，Agent 可以直接把 `errors[]` 回喂给 LLM 修正；
- `visual.measure` 的指标只做“是否变化 / 是否过曝 / 是否留白过多”，不做审美判断；
- VLM 只在 `reference.analyze` 与 `motion-critic` 使用，分数只做参考，机检做硬门槛。

### 7.3 本地等价命令（原型已可用）

```bash
pnpm --filter @video/render kit -- list
pnpm --filter @video/render kit -- describe stat-slam
pnpm --filter @video/render kit -- validate
pnpm --filter @video/render kit -- stills
pnpm --filter @video/render kit -- video
pnpm --filter @video/render kit -- skill
```

这些就是 Agent 工具的本地形态；接 MCP/HTTP 时不改语义，只加传输层。

---

## 8. Skills：Agent 的知识面

工具解决“能做什么”，Skill 解决“什么时候做、做到什么程度”。一个 Skill 是一个 Markdown playbook，包含：**触发条件 / 输入 / 步骤 / 硬规则 / 例子 / 失败模式**。

### 8.1 三个 Skill

| Skill | 触发 | 产出 | 关键内容 |
|---|---|---|---|
| `motion-director` | 写分镜 / 改视觉 | `scene[]` + visual plan | 版式选择、节奏、母题、反模式 |
| `motion-critic` | 看 still / 看片 | `Issue[]` + 分数 | 主体、层级、留白、连续性、信息增量 |
| `module-author` | 模块库不够用 | 新模块草案 | 先写 manifest 与 golden，再写实现 |

### 8.2 目录由注册表生成

`skillMarkdown()` 把 `BLOCKS / MOTIONS / TRANSITIONS` 渲染成目录，避免 prompt 漂移：

```bash
pnpm --filter @video/render kit -- skill   # → out/kit/SKILL.md
```

手写部分只保留方法论：

- 一个镜头只表达一个信息点；
- 同一章同一 archetype 连续 ≤ 3 次；
- 转场只在语义变化时用；
- 先写 6 行 visual plan，再写 scene；
- 先看 still，再渲视频；
- 只改 Issue 指向的最小单元。

### 8.3 加载策略

- **常驻**：一页 `motion-director`（约 600 字）+ 当前章的 visual plan；
- **按需**：`kit.describe` 只取本次要用的 3–6 个模块；
- **不常驻**：完整模块目录（40+ 条）会稀释注意力，只在需要时检索。

---

## 9. Agent 工作流（三遍）

```
Pass A 视觉企划（1 次 LLM，低成本）
  brief + outline + 词流
  → visualPlan: { motif, rhythm, shots: [{ intent, archetype, energy }] }
  → 只写意图，不写图层

Pass B 场景图（1 次 LLM）
  visualPlan + 词流 + kit 目录
  → scene[]（槽位 + atWord + motion preset）
  → scene.validate 自动修可修项（clamp / 去重 / 补默认）
  → 非法值 abort，不静默降级

Pass C 看片（stills → critic → patch，≤ 2 轮）
  storyboard.render → motion-critic
  → Issue[]（主体缺失 / 同构 / 溢出 / 无变化）
  → 只 patch 对应 shot 的 scene
```

**预算：**

| 项 | 值 |
|---|---|
| Pass A LLM | 1 次 |
| Pass B LLM | 1 次（最多 2 次重试） |
| Pass C VLM | 每章 4–6 张 still |
| 单镜 patch | ≤ 2 轮 |
| still 渲染 | 每镜 3 帧，≤ 12 帧/章 |

> 为什么不一次让模型写完 scene：一次输出 10 分钟 × 40 镜的 scene 会超上下文，且错误半径大。分三遍能把“企划错误”和“执行错误”分开修。

---

## 10. 参考视频拆解闭环

这是“越做越像参考视频”的机制，不靠一次性 prompt：

```
参考视频
  → 切点检测（ffmpeg scene detect）
  → 每镜 1 帧 + VLM 标签（版式/运动/母题/信息类型）
  → 映射到现有 block（命中率）
  → 未命中 → gap 列表
  → module-author 提案（manifest + golden）
  → 评审晋级
  → 注册表更新 → 工具与 Skill 自动更新
```

**指标：**

| 指标 | 目标 |
|---|---|
| 参考片段模块命中率 | P1 ≥ 60%，P2 ≥ 80% |
| 未命中片段的重复模式 | 连续 3 条参考都出现 → 立项 |
| 新模块复用率 | 上线 2 周内被 ≥ 3 条片子使用 |

---

## 11. 代码生成逃生舱（module-author）

允许 Agent 写新模块，但**只在孵化器里**：

```
packages/render/src/kit/lab/<module-id>/
├─ manifest.ts
├─ index.tsx          # 只允许 import react / remotion 白名单 / kit 原语
├─ golden/*.png
└─ test.ts
```

硬规则：

1. 禁止 `fetch` / `fs` / `process` / 动态 `eval`；
2. 禁止 `Math.random` / `Date.now` / CSS animation；
3. 必须声明 `manifest` 与 `slots`；
4. 必须通过 `verify:frames`（同输入逐帧一致）；
5. 必须通过 `verify:overflow`；
6. 只能由 CI / 人工把 `status` 从 `lab` 改到 `stable`；
7. 运行时**不加载**未晋级模块。

这样既保留“模型可以造新效果”的进化能力，又不会让不可复现的代码进入生产。

---

## 12. 与 Spec / 渲染的集成

### 12.1 Spec 0.4（待地基 Agent 落地）

```ts
Shot.scene?: {
  archetype: ArchetypeId;
  layers: Layer[];          // 1–12
  camera?: Camera;
  transitionIn?: Transition;
  backdrop?: { variant?: ...; intensity?: number };
  label?: string;
  ghost?: string;
}
```

- `scene` 可选；缺失走 legacy recipe，旧 Spec 不变；
- `atWord` 是章内绝对词下标；`resolveChapterShots` 负责 `atWord → atFrame`；
- `scene` 不参与五条恒等式，时间仍由词流决定；
- `schemaVersion` 升 `0.4.0`，`migrate` 做恒等迁移。

### 12.2 渲染侧原型（已完成）

| 能力 | 位置 | 状态 |
|---|---|---|
| Scene 类型 + zod 校验 | `src/kit/types.ts` / `schema.ts` | ✅ |
| 12 运动 + 循环 + 强调 | `src/kit/motion.ts` | ✅ |
| 4 版式槽位（9:16 + 16:9） | `src/kit/layout.ts` | ✅ |
| 注册表 + 校验 + Skill 生成 | `src/kit/registry.ts` | ✅ |
| 图层渲染（text/shape/icon/chart/image） | `src/kit/layers.tsx` | ✅ |
| 背景母题 + 幽灵字 + 角标 | `src/kit/SceneRenderer.tsx` | ✅ |
| legacy 兼容 | `ShotScene.tsx` 分支 | ✅ |
| 物理 props 校验 | `props.ts` 增加 `scene?` | ✅ |
| CLI（list/describe/validate/skill/stills/video） | `cli/kit.ts` | ✅ |
| 4 镜演示片 | `src/kit/demo.ts` | ✅ |

**尚未完成：**

- spec 层 `scene` schema 与 `atWord → atFrame` 适配（跨目录，已记 `ISSUE.md` #7/#8）；
- Agent 的 `ShotDraftSchema.scene`、prompt、`finalizeScene`；
- 真正的 bridge 转场；
- `packages/verify` 的动效/版式检查；
- `apps/web` 与出片同引擎预览。

---

## 13. 验收

### 13.1 已跑通

```bash
pnpm --filter @video/render typecheck
pnpm --filter @video/render test                 # 50/50 通过
pnpm --filter @video/render kit -- validate      # 4/4 镜头通过
pnpm --filter @video/render kit -- stills        # 12 张 PNG
pnpm --filter @video/render kit -- video         # 20s / 600 帧 / 46.3s

# 32s / 8 镜「预期效果」样片
pnpm --filter @video/render kit -- validate --film
pnpm --filter @video/render kit -- stills --film # 24 张 PNG
pnpm --filter @video/render kit -- video --film  # 980 帧 / 82s
pnpm --filter @video/render kit -- caption       # char / phrase / line / none 同帧对比
```

产物：

- `packages/render/out/kit/stills/sh01..sh04-*.png`
- `packages/render/out/kit/video/kit-demo.mp4`
- `packages/render/out/kit/film/stills/sh01..sh08-*.png`
- `packages/render/out/kit/film/video/kit-film.mp4`（32.7s）
- `packages/render/out/kit/film/storyboard.html`（分镜板，浏览器直接打开）
- `packages/render/out/kit/caption/caption-{char,phrase,line,none}.png`（高亮对比）
- `packages/render/out/kit/SKILL.md`（`kit -- skill` 生成）

### 13.2 上线门槛

| 项 | 目标 |
|---|---|
| 模块 golden 覆盖率 | 100% stable |
| 逐帧一致性 | 100% |
| 文本溢出 | 0 |
| 单镜渲染增幅 | ≤ +30% |
| 版式多样性 | 同章同 archetype 连续 ≤ 3 |
| 参考命中率 | P1 ≥ 60% |
| VLM 动效分 | ≥ 4/5（参考，不作硬门槛） |

---

## 14. 路线图

### P0（已完成，1 周）

- 4 版式 + 12 运动 + 4 背景 + 5 入镜转场；
- 注册表、校验、CLI、Skill 生成；
- 4 镜 demo + 8 镜 32s 预期效果样片（`--film`）+ 测试。

### P1（2–3 周，目标“像动效视频”）

1. Spec 0.4 `scene` + 适配器 + fixtures；
2. Agent `finalizeScene` + prompt + 预算；
3. block 扩到 10 个（data-chart / quote / timeline / code-walk / image-focus / title-card）；
4. bridge 转场（fade / mask-wipe / whip-pan / zoom-through / flash）；
5. `storyboard.render` + `motion-critic` 闭环；
6. 9:16 / 16:9 双画幅 golden。

### P2（3–4 周，目标“有气质”）

- style pack（tech-dark / paper-collage / editorial）；
- 章节母题与 art direction；
- 纹理/颗粒/伪 3D；
- `reference.analyze` 闭环 + 模块缺口看板；
- module-author 孵化器。

---

## 15. 需要决策

| # | 决策 | 选项 | 建议 |
|---|---|---|---|
| 1 | 代码生成边界 | A 纯模块库 / B 模块库 + 沙箱孵化 / C 自由生成 | **A 起步，B 为终点**；C 不可复现，不做 |
| 2 | 先扩版式还是先做转场 | A 版式 / B bridge 转场 | **A**：版式与图层对“单调”的改善远大于转场 |
| 3 | 首个风格包 | A tech-dark / B paper-collage / C editorial | **A**：与现有深色品牌最接近，迁移成本最低 |

---

## 附录 A：一个完整 scene（物理形态）

```json
{
  "archetype": "stat-slam",
  "label": "02 · 证据",
  "ghost": "03",
  "backdrop": { "variant": "halo", "intensity": 0.9 },
  "camera": { "preset": "push-in", "intensity": "subtle" },
  "transitionIn": { "preset": "whip-pan", "direction": "left" },
  "layers": [
    {
      "id": "l01",
      "kind": "shape",
      "slot": "backdrop",
      "region": [0.34, 0.06, 0.8, 0.46],
      "shape": "ring",
      "stroke": "accent",
      "motion": { "preset": "scale-in", "atFrame": 0, "speed": "slow", "loop": "pulse" }
    },
    {
      "id": "l02",
      "kind": "chart",
      "slot": "stat",
      "chart": {
        "type": "counter",
        "unit": "%",
        "series": [{ "label": "占比", "value": 3 }]
      },
      "motion": {
        "preset": "count-up",
        "atFrame": 18,
        "speed": "slow",
        "emphasis": { "preset": "glow", "atFrame": 70 }
      }
    },
    {
      "id": "l03",
      "kind": "text",
      "slot": "label",
      "text": "的人能坚持到第十年",
      "size": "title",
      "weight": "black",
      "motion": { "preset": "rise", "atFrame": 70 }
    }
  ]
}
```

> Spec 里写的是 `atWord`；上面的 `atFrame` 是渲染层物理形态，由适配器派生。

## 附录 B：原型文件

| 文件 | 内容 |
|---|---|
| `src/kit/types.ts` | Scene / Layer / Motion / Transition 类型 |
| `src/kit/schema.ts` | zod strict 校验 |
| `src/kit/motion.ts` | 12 运动 + loop + emphasis + 退出 |
| `src/kit/layout.ts` | 4 版式 × 2 画幅槽位 |
| `src/kit/registry.ts` | manifest / list / describe / validate / skill 生成 |
| `src/kit/icons.tsx` | 22 个内置图标 |
| `src/kit/layers.tsx` | text / shape / icon / chart / image |
| `src/kit/SceneRenderer.tsx` | 背景 / 相机 / 图层 / 字幕 / 角标 |
| `src/kit/demo.ts` | 4 镜演示 |
| `cli/kit.ts` | 工具本地等价命令 |
| `test/kit.test.ts` | 槽位 / 运动 / 校验 / demo |
