# 视觉系统 v1.0

> 本文是 `docs/design-v1.0.md` v1.5 §9 的展开，回答“这一镜讲什么、用什么画面讲、怎么验收”。
> 运行时（工具 / Skill / Artifact / Gate / trace）见 `docs/agent-runtime-v1.0.md`；Spec 字段以设计文档 §5 为准。
> 本文不写实现代码；所有规则都落到 `scenePlan` lint、`spec.validate`、`verify.stills`、`verify.video` 四个检查点。
> 阈值后标「M1 实测后校准」的，先按本文默认值执行，M1 跑完 3 条 60–90s 片后只调数值、不换结构。

| 项 | 内容 |
|---|---|
| 版本 | v1.0 |
| 日期 | 2026-12-05 |
| 归属 | `packages/render`（视觉引擎与 block 库） |
| 关系 | 展开 `design-v1.0.md` v1.5 §4.5 / §9；被 `agent-runtime-v1.0.md` 引用 |
| 状态 | 设计基线；M1 实现依据 |
| 一句话 | **Beat 决定讲什么，Shot 决定让观众多知道什么，Scene 决定长什么样；每镜必须有合格视觉锚点。** |

---

## 0. 质量定义与反模式

### 0.1 质量定义

一条合格镜头不是“有字、有背景”，而是同时满足以下五项：

| 维度 | 定义 | 可测判定 |
|---|---|---|
| 信息 | 这一镜让观众多知道一件事 | `visualClaim` 非空且与上一镜不同 |
| 视觉 | 有一个能承载信息的非文字锚点 | 锚点规则通过（见 §3） |
| 节奏 | 入场、强调、停留有层次 | 主视觉前 20% 入场；每镜 ≤1 次强调 |
| 一致 | 同 block、同主题、同运动语汇 | 不连续 >2 次同 block；主色 ≤3 |
| 可信 | 数据/图片有来源 | `data-chart` 有 source；图片有授权 |

### 0.2 反模式

| 反模式 | 定义 | 检测点 | 级别 | 修复 |
|---|---|---|---|---|
| **空镜** | 没有任何合格非文字锚点，或锚点被背景吞掉 | `scenePlan` lint / `spec.validate` / `verify.stills` | error | 加锚点或换 block |
| **纯文字** | 所有可见层都是 text；字幕不算视觉层 | 同上 | error，0 容忍 | 加形状/图标/数字/图表 |
| **复读字幕** | 画面标题/大字与字幕高度相似 | `verify.stills` 文本相似度 | error（长句）/ warn（短标签） | 改写成标签/结论/出处 |
| **切点乱** | 镜头起点不在字起始采样点、时长短于 0.8s、切在词中间 | `spec.validate` 五条恒等式 | error | 回到词锚点重切 |
| **模板单一** | 同 block 连续 >2；10 镜少于 3 种 block | `scenePlan` lint / `verify.video` | error（<2 种）/ warn（连续 3） | 换 block 或拆 beat |
| **动效生硬** | 主视觉 50% 后才入场、每层同一预设、文字循环、多次强调 | `verify.stills` 运动计划检查 | error / warn | 按 §4 重排 |
| **死帧** | 连续 >2.5s 无**非字幕**视觉变化 | `verify.video` 采样 | error（>2.5s）/ warn（>1.5s） | 加入场/强调/转场 |
| **数据造假** | 图表数值与稿子/用户数据不一致 | `spec.validate` / `verify.stills` | error | 补来源或删图表 |
| **图片越权** | 使用未授权/AI 生成图片 | `spec.validate` / `verify.stills` | error | 换授权素材或移除 |

### 0.3 质量底线

| 指标 | M1 底线 | 说明 |
|---|---|---|
| 纯文字镜头 | 0 | 任意一条出现即不可交付 |
| 空镜 | 0 | 无合格锚点即空镜 |
| 复读 | 0 | 整句复读 error；0.6–0.8 warn |
| block 多样性 | ≥3 种 / 10 镜 | 60–90s 片至少 3 种 |
| 静帧门首次通过率 | ≥80% | 红线 <60%（M1 实测后校准） |
| 动效覆盖 | ≥90% 镜头 | 有非字幕变化 |

---

## 1. Beat → Shot → Scene

### 1.1 三层

| 层 | 单位 | 回答的问题 | 写入者 | 进 Spec 吗 |
|---|---|---|---|---|
| **Beat** | 信息节拍 | 这一拍在论证里是什么 | LLM | ❌ Agent artifact |
| **Shot** | 镜头 | 这一镜让观众多知道什么；用什么载体 | LLM | ✅ 元数据 |
| **Scene** | 场景图 | 长什么样：block + 槽位 + 图层 + 运动 | LLM 填语义，代码展开 | ✅ `shots[].scene` |

### 1.2 8 类 beat

| beatType | 定义 | 观众的问题 | 默认时长 | M1 首选 block | 禁止 |
|---|---|---|---|---|---|
| `hook` | 钩子：反常识/冲突/问题 | 为什么我要看？ | 1.5–3s | `hero-statement` / `stat-slam` | 铺垫过长、无信息 |
| `claim` | 主张：核心结论 | 你到底想说什么？ | 2–4s | `hero-statement` / `split-compare` | 一句话塞多个结论 |
| `evidence` | 证据：数字/研究/事实 | 凭什么？ | 2–5s | `stat-slam` / `data-chart` | 无来源数字 |
| `mechanism` | 机制：怎么发生 | 为什么会这样？ | 3–6s | `process` | 步骤超过 5 |
| `contrast` | 对比：误解 vs 真相/前后 | 差别在哪？ | 2–5s | `split-compare` | 两侧字数失衡 |
| `process` | 流程：3–5 步 | 我该怎么做？ | 3–6s | `process` | 步骤重叠、无箭头 |
| `example` | 例子：具体案例 | 有例子吗？ | 2–4s | `list-reveal`（M2 可 `image-focus`） | 例子无细节 |
| `payoff` | 收束：结论/行动 | 所以我该记住什么？ | 2–4s | `hero-statement` / `stat-slam` | 引入新信息 |

### 1.3 1 主 beat = 1 镜

| # | 规则 | 判定 |
|---|---|---|
| B1 | 每个镜头恰好 1 个主 beat | `shotPlan` 中 `primaryBeatId` 唯一 |
| B2 | 每个主 beat 至少 1 个镜头 | `beats` 覆盖率 100% |
| B3 | 镜头边界落在句子/停顿上 | `fromWord` 是该字起始采样点 |
| B4 | 不把两个主 beat 塞进一镜 | 一镜只有一个 `beatType` |
| B5 | 镜头必须写 `visualClaim` | 非空，且不是“展示标题”这类空话 |
| B6 | 镜头必须写 `textRole` | 标签/结论/出处/对比/步骤/数据/强调 之一 |
| B7 | 镜头必须有合格锚点 | §3 通过 |

### 1.4 拆子拍

长 beat 可以拆，但必须仍然“一镜一主张”。

| 条件 | 拆法 | 上限 |
|---|---|---|
| beat 预计 >8s（口播 >12s） | 拆 2–3 个镜头，每镜 2–6s | 3 镜/beat |
| 一个 beat 有 2 个视觉主张 | 每个主张 1 镜 | 2 镜 |
| 对比 + 机制同时出现 | 先对比，再机制 | 2 镜 |
| 例子有 2 个具体对象 | 每个对象 1 镜，或合并为 list | 2 镜 |
| 数据 + 解释 | 先 stat/chart，再 process/hero | 2 镜 |

规则：

| # | 规则 |
|---|---|
| S1 | 子拍继承父 beat 类型；若语义明显不同，写新类型并标 `parentBeatId` |
| S2 | 子拍不得改变父 beat 的结论 |
| S3 | 拆拍后每镜仍 ≥0.8s；不得为凑时长硬拆 |
| S4 | 拆拍后的镜头仍落在词锚点上 |

### 1.5 合并

短 beat 可以合并，但不得跨过停顿。

| 条件 | 合并方式 | 限制 |
|---|---|---|
| beat <1.2s 且与相邻同主张 | 合并为 1 镜 | 合并后 ≤8s |
| 同一句内、无 >600ms 停顿 | 合并 | 不跨句号/问号 |
| 两个短例证 | 合并为 `list-reveal` | 3–4 条 |
| hook <1.5s | 可与 claim 合并，但 hook 信息必须在前 1.5s 出现 | 不得丢 hook |

禁止：

| # | 禁止 |
|---|---|
| M1 | 跨 >600ms 停顿合并（会破坏切点） |
| M2 | 把 hook 合并到后面导致首 1.5s 无主题 |
| M3 | 合并后一镜出现两个 `visualClaim` |
| M4 | 为减少镜头数把 8 类 beat 压成 3 类 |

### 1.6 Shot 字段

| 字段 | 必填 | 写入者 | 约束 |
|---|---|---|---|
| `id` | 是 | 代码 | `sh01` 形式；不可模型写 |
| `fromWord / toWord` | 是 | LLM | 章内词下标；连续、不重叠 |
| `intent` | 是 | LLM | 一句话，≤40 字 |
| `beatType` | 是 | LLM | 8 类之一 |
| `visualClaim` | 是 | LLM | 这一镜让观众多知道什么 |
| `textRole` | 是 | LLM | 标签/结论/出处/对比/步骤/数据/强调 |
| `scene` | 是 | LLM 填语义 | §1.7；代码展开布局 |
| `startFrame / durationInFrames` | 是 | 代码派生 | 禁止模型写 |
| `recipe` | 否 | 兼容 | 仅 legacy 标签；`scene` 存在时忽略 |

### 1.7 Scene 字段

| 字段 | 必填 | 含义 | 约束 |
|---|---|---|---|
| `archetype` | 是 | block 名 | 10 个之一；未知直接失败 |
| `layers[]` | 是 | 图层 | 至少 1 个非文字层；≤12 层 |
| `camera` | 否 | 镜头运动 | 1 个预设；强度 subtle/normal |
| `transitionIn` | 否 | 入场转场 | M1 只做镜头内模拟 |
| `backdrop` | 否 | 背景变体 | rings/grid/bands/halo |
| `label` | 否 | 角标 | 纯装饰，不算锚点 |
| `ghost` | 否 | 背景大字 | 纯装饰，不算锚点 |

图层字段：

| 字段 | 必填 | 约束 |
|---|---|---|
| `id` | 是 | 镜内唯一；不可模型写随机值 |
| `kind` | 是 | text / shape / icon / chart / image |
| `slot` | 是 | 必须命中 block manifest 的槽位 |
| `motion.preset` | 是 | 12 个入场预设之一 |
| `motion.atWord` | 否 | 镜内词锚点；禁用 `atFrame` |
| `motion.loop` | 否 | 只允许背景/装饰 |
| `region` | 否 | 仅装饰微调；主内容必须用槽位 |

---

## 2. Beat → block 映射

### 2.1 映射表

| beatType | 主选（M1） | 备选（M1） | M2 新增 | 选择条件 |
|---|---|---|---|---|
| `hook` | `hero-statement` | `title-card` | — | 有数字用 stat；无数字用 hero；章节开场用 title-card |
| `claim` | `hero-statement` | `split-compare` | — | 有对立面用 split |
| `evidence` | `stat-slam` | `data-chart` | — | 单数字用 stat；多值用 chart |
| `mechanism` | `split-compare` | `stat-slam` | `process` / `diagram` | 线性步骤 M2 用 process；关系 M2 用 diagram；M1 用对比/数字降级 |
| `contrast` | `split-compare` | — | — | 两侧必须对等 |
| `process` | `list-reveal` | `hero-statement` | `process` | 有顺序/箭头 M2 用 process；M1 用 list 降级 |
| `example` | `hero-statement` | `list-reveal` | `image-focus` / `quote` | 多例用 list；单例用 hero |
| `payoff` | `hero-statement` | `title-card` | — | 收束金句用 hero；章节收尾用 title-card |

### 2.2 选择决策表

| 条件 | 选 | 不选 |
|---|---|---|
| 有一句话结论，且 ≤2 行 | `hero-statement` | `list-reveal` |
| 有一个核心数字/百分比 | `stat-slam` | `data-chart`（单值不需要图） |
| 有 ≥2 组真实数据 | `data-chart` | `stat-slam` |
| 有 A vs B / 误解 vs 真相 | `split-compare` | `hero-statement` |
| 有 3–4 条并列要点 | `list-reveal` | M2 `process`（有顺序时） |
| 有 3–5 步顺序 | **M2 `process`** | M1 用 `list-reveal` 降级 |
| 有因果/关系网 | M2 `diagram` | M1 用 `split-compare` / `stat-slam` 降级 |
| 有用户授权图片 | M2 `image-focus` | M1 不用图 |
| 有引用/出处 | M2 `quote` | M1 用 `hero-statement` + 出处 |
| 章节标题/转场 | **M1 `title-card`** | M1 用 `hero-statement` 兜底 |

### 2.3 10 个 block

> 每个 block manifest 必须包含：`slots / minNonTextLayers=1 / anchorSlots / recommends / avoids / example`。下表是 v1.0 冻结口径。

| block | 阶段 | 用途 | 主要槽位 | 锚点槽位 | 推荐运动 | 避免 |
|---|---|---|---|---|---|---|
| `hero-statement` | M1 | 金句/反常识/转折 | kicker / headline / rule / footnote / decoration | decoration / rule+number / icon | mask-reveal / rise / blur-in | 只放一条 1px 下划线；标题 >2 行 |
| `stat-slam` | M1 | 数字冲击 | stat / label / footnote / corner | stat counter + ring/bar/icon | count-up / scale-in | 一镜多个主数字；无单位/来源 |
| `split-compare` | M1 | 左右对比 | leftTitle / leftBody / divider / rightTitle / rightBody / decoration | divider + 两侧色块/图标 | slide-left / slide-right | 两侧字数失衡；出现第三列 |
| `list-reveal` | M1 | 3–4 条清单 | heading / rule / item1–4 / decoration | 编号圆点 / 进度轨 / 图标组 | rise / fade / type-on | >4 条；每条 >14 字 |
| `data-chart` | M1 | 柱/线/饼 | heading / chart / unit / source / decoration | chart 本身 | draw-path / rise | 无来源；伪造数据；3D/装饰化 |
| `process` | M2 | 3–5 步流程 | heading / step1–5 / connector1–4 / footnote | 节点 + 连接线/箭头 | draw-path / rise | >5 步；无箭头；循环流程 |
| `diagram` | M2 | 关系/因果 | heading / node1–6 / edge1–4 / legend | 形状 + 箭头 | draw-path / pop | 节点 >6；箭头交叉成网 |
| `image-focus` | M2 | 图片主视觉 | image / caption / frame / annotation | 用户图片 | scale-in / mask-reveal | 未授权图；AI 生图 |
| `quote` | M2 | 引用 + 出处 | quoteMark / quoteText / source / decoration | 引号形状 + 出处线 | blur-in / mask-reveal | 引用 >3 行；无出处 |
| `title-card` | M1 | 章节标题/转场 | chapterNo / title / subtitle / block / logo | 章节数字 / 色块（logo 仅补充） | pop / mask-reveal | 只放 logo；标题过长 |

### 2.4 block 内容规则

| block | 规则 |
|---|---|
| `hero-statement` | 1 个 headline；≤2 行；锚点不能是 1px 细线；`ghost`/`label` 不算锚点 |
| `stat-slam` | 1 个主数字；必须有单位或语境；数字来自稿子/用户数据；count-up 只播 1 次 |
| `split-compare` | 恰好 2 侧；每侧 ≤14 字；中缝线 ≥2px 或色块 ≥6%；不出现第三观点 |
| `list-reveal` | 3–4 条；每条一个信息；每条 ≤14 字；编号/图标必须可见 |
| `data-chart` | ≤5 个系列；有 `source`；数值与稿子/用户数据一致；不用 3D/阴影装饰 |
| `process` | 3–5 步；有方向箭头；每步 ≤8 字；步骤不重叠；循环关系放 M2 diagram |
| `diagram` | 3–6 节点；边有方向/标签；不允许无标签的蜘蛛网 |
| `image-focus` | 只用授权图片；有边框/蒙版/标注之一；图片不遮字幕 |
| `quote` | 引用 ≤3 行；有出处；引号形状必须可见 |
| `title-card` | 章节数字或色块必须 ≥6%；logo 不能是唯一锚点；停留 ≤2.5s |

### 2.5 多样性

| # | 规则 | 级别 |
|---|---|---|
| D1 | 同 block 连续 ≤2 | warn（连续 3 → error） |
| D2 | 10 镜至少 3 种 block | error（<2 种）/ warn（2 种） |
| D3 | 60–90s 片至少使用 3 种 M1 block | error |
| D4 | `data-chart` 只在有真实数字时使用 | error（无来源） |
| D5 | 不得为了多样性硬塞不匹配的 block | warn（VLM/人工） |
| D6 | 同一视觉主张不得用两个 block 重复讲 | error（复读） |

---

## 3. 视觉锚点

### 3.1 安全区

以 9:16 / 1080×1920 为基准：

| 边界 | 值 | 说明 |
|---|---|---|
| 左/右 | 6% | 留边，避免平台裁切 |
| 上 | 8% | 避开状态栏/标题 |
| 下 | 12.5%（240px） | 字幕安全区 |
| 安全区 | x ∈ [6%, 94%]，y ∈ [8%, 87.5%] | 面积约整帧 70% |

16:9（M2）暂定：x ∈ [5%, 95%]，y ∈ [8%, 88%]；M2 实测后校准。

**锚点面积分母 = 安全区面积**，不是整帧面积。6% 安全区 ≈ 整帧 4.2%。

### 3.2 合格锚点的三条路径

满足任意一条即可：

| 路径 | 条件 | 例子 |
|---|---|---|
| A. 单层大面积 | 单个非文字层 bbox 与安全区交集面积 ≥6% | 大圆环、色块、大数字、图表 |
| B. chart / image | 可见 chart 或授权 image | `data-chart` 的图、`image-focus` 的图 |
| C. 形状组 | ≥3 个独立形状/箭头，各自 ≥0.3% 安全区，联合 bbox ≥6% | `process` 的节点+箭头、`list-reveal` 的编号圆点+进度轨 |

### 3.3 计数规则

| 对象 | 算锚点吗 | 说明 |
|---|---|---|
| text 图层 | ❌ | 文字不算视觉锚点 |
| 字幕 | ❌ | 字幕是口播的从属层 |
| logo | ❌（单独） | 品牌 logo 不能成为“文字卡”的借口；只能补充 |
| 全屏背景/backdrop | ❌ | 背景是底色，不是信息锚点 |
| ghost / label | ❌ | 纯装饰 |
| 1px 线 / 细边 | ❌ | 最小边 <8px 或面积 <0.3% 安全区不算 |
| 粗线/圆环 | ✅ | 线宽 ≥6px 且 bbox ≥6%，或参与 ≥3 形状组 |
| 大数字（`stat-slam` / `chart` 层） | ✅ | 由 stat/chart 承载时算；普通 text 数字不算 |
| icon | ✅（有条件） | bbox ≥6%，或参与 ≥3 形状组 |
| chart | ✅ | 可见、非装饰、数据真实 |
| image | ✅ | 用户授权、非 AI 生成 |

> 关键：`hero-statement` 的一条 1px 下划线**不算**锚点；必须用粗环、大色块、大数字/图表、图标组或 ≥3 形状组。

### 3.4 测量方法

| 项 | 方法 |
|---|---|
| 测量帧 | 每镜 3 still 中的 50% 帧为主，10% / 85% 复核 |
| bbox | 渲染后图层边界框，裁剪到安全区 |
| 面积 | `area(bbox ∩ safeArea) / area(safeArea)` |
| 形状组 | 独立图层 id 数 ≥3；联合 bbox；至少 2 种形状或箭头 |
| 可见性 | 锚点在 ≥2/3 still 中可见；入场中可暂时不可见，但 50% 帧必须可见 |
| 遮挡 | 被 caption/其他层遮挡 >30% 时按剩余面积算 |

### 3.5 各 block 的锚点

| block | 合格锚点 | 不合格 |
|---|---|---|
| `hero-statement` | 粗环/大色块/大数字/图标 ≥6%，或 ≥3 形状组 | 1px 下划线、ghost 大字、纯标题 |
| `stat-slam` | 数字 counter + 环/柱/图标 | 只有数字文本 |
| `split-compare` | 中缝线（≥2px）+ 两侧色块/图标 | 只有一条 1px 分割线 |
| `list-reveal` | 编号圆点/进度轨/图标组 | 只有文字列表 |
| `data-chart` | 图表本身 | 只有标题+数字 |
| `process` | 节点 + 连接线/箭头（≥3 节点） | 只有步骤文字 |
| `diagram` | 形状 + 箭头结构 | 只有关系文字 |
| `image-focus` | 授权图片 | 占位图/未授权图 |
| `quote` | 引号形状 + 出处线 | 只有引用文字 |
| `title-card` | 章节数字/色块 | 只有 logo + 标题 |

### 3.6 纯文字 0 容忍

| # | 规则 | 检查点 | 级别 |
|---|---|---|---|
| P1 | 每个 scene 至少 1 个合格非文字锚点 | `scenePlan` lint | error |
| P2 | 所有层都是 text → 纯文字 | `spec.validate` | error |
| P3 | 非文字层全部不达标 → 空镜 | `verify.stills` | error |
| P4 | `hero-statement` / `quote` 也必须带形状/图标/数字/图片 | `scenePlan` lint | error |
| P5 | 品牌套件不能成为“只放 logo 的文字卡”的借口 | `verify.stills` | error |
| P6 | 不得用背景渐变/噪点冒充锚点 | `verify.stills` | error |

### 3.7 数据与图片真实性

| # | 规则 |
|---|---|
| V1 | `data-chart` 只在稿子有数字或用户提供数据时使用 |
| V2 | 图表必须有 `source`（稿子/用户/公开来源） |
| V3 | 图表数值必须与来源一致；不得四舍五入到失真 |
| V4 | `image-focus` 只使用用户上传/授权素材；M1 不启用 |
| V5 | 禁止 AI 生图、禁止用装饰图形伪造数据趋势 |
| V6 | 无来源 → `DATA_UNVERIFIED`；未授权 → `ASSET_NOT_AUTHORIZED` |

---

## 4. 运动语法

### 4.1 12 个入场预设

| preset | 效果 | 适合 | 默认帧（30fps） | 限制 |
|---|---|---|---|---|
| `fade` | 透明度 0→1 | 通用、克制 | 8 / 12 / 18 | 不用作主视觉唯一运动 |
| `rise` | 上移 + 淡入 | 标题、要点 | 10 / 16 / 22 | 位移 ≤4% 画面高 |
| `drop` | 下移 + 淡入 | 上方压下的信息 | 10 / 16 / 22 | 同上 |
| `slide-left` | 从右向左 | 对比右侧、后续项 | 12 / 18 / 24 | 不超安全区 |
| `slide-right` | 从左向右 | 对比左侧、前项 | 12 / 18 / 24 | 同上 |
| `scale-in` | 0.86→1 + 淡入 | 图形、图片、图表 | 10 / 16 / 22 | 不用于长文本 |
| `mask-reveal` | 遮罩揭示 | 金句、章节标题 | 14 / 20 / 28 | 主视觉优先 |
| `blur-in` | 模糊→清晰 | 强调、结论 | 8 / 12 / 18 | 模糊半径 ≤12px |
| `type-on` | 逐字出现 | 短句、代码、引用 | 1–2 帧/字 | 只用于 ≤14 字 |
| `count-up` | 数字递增 | stat-slam | 20 / 30 / 45 | 只播 1 次 |
| `draw-path` | 路径描边 | 流程、图表、关系 | 18 / 26 / 36 | 路径必须闭合/有端点 |
| `pop` | 0.8→1.05→1 | 图标、节点 | 8 / 12 / 16 | 幅度 ≤8% |

> fast / normal / slow 三档按镜头时长选；默认 normal。M1 实测后校准帧数。

### 4.2 时间预算

| 项 | 规则 | 判定 |
|---|---|---|
| 主视觉入场 | 入场完成于镜头前 20%；<1.5s 镜头允许 0–2 帧入场 | `motion.atFrame / duration` |
| 辅助层 | 可在前 35% 内错峰；不得晚于主视觉太久 | stagger ≤ 6 帧 |
| 强调 | 每镜 ≤1 次；只作用于 1 个层；落在语义词 | `emphasis` 计数 |
| 循环 | 只允许背景/装饰；周期 2–4s；幅度 subtle | `loop` 白名单 |
| 出场 | 可选；不得吃掉下一镜入场的 20% | `exitAtFrame` |
| 停留 | 主视觉入场后至少停留 40% 镜头时长 | 计算 |

### 4.3 各 block 的运动

| block | 主视觉入场 | 强调 | 循环 | 避免 |
|---|---|---|---|---|
| `hero-statement` | mask-reveal / blur-in | underline/glow 1 次 | 装饰 float | 全文逐字 type-on |
| `stat-slam` | count-up + scale-in | 数字 pop 1 次 | 环 pulse | 多次 count-up |
| `split-compare` | 左右 slide + divider draw | 胜方 1 次 glow | 无 | 两侧同时大幅移动 |
| `list-reveal` | 逐条 rise（stagger） | 最后一条 underline | 进度轨 | 4 条同时弹入 |
| `data-chart` | draw-path / rise | 峰值 1 次 glow | 无 | 柱子循环跳动 |
| `process` | 节点 pop + 箭头 draw-path | 关键步 1 次 | 无 | 箭头无限流动 |
| `diagram` | 节点 pop + 边 draw-path | 中心节点 1 次 | 无 | 全图旋转 |
| `image-focus` | scale-in / mask-reveal | 标注线 1 次 | 轻微 Ken Burns | 图片旋转 |
| `quote` | blur-in | 引号 1 次 | 无 | 逐字打字 |
| `title-card` | mask-reveal / pop | 章节数字 1 次 | 色块 drift | 长文逐字 |

### 4.4 死帧

| 条件 | 级别 | 动作 |
|---|---|---|
| 连续 >2.5s 无**非字幕**视觉变化 | error | 加入场/强调/转场或拆镜 |
| 连续 >1.5s 无变化 | warn | 记录，M1 校准 |
| 镜头 <1.5s | 不检查 | 短镜头允许静止 |
| 只有字幕在变 | 仍算死帧 | 字幕不算视觉变化 |

判定：在镜头内按 0.25s 采样，比较非字幕层的 bbox/透明度/颜色/位置；变化低于阈值即静止。阈值 M1 实测后校准。

### 4.5 转场

| 阶段 | 做法 | 约束 |
|---|---|---|
| M1 | 镜头内入场模拟：cut / fade / mask-wipe | 不改总帧数；不用 CSS 模拟 |
| M2 | 真 bridge：whip-pan / zoom-through / flash | 不改变总帧数；前后镜 props 仍闭合 |
| 禁止 | 跨镜头叠化导致时间轴漂移 | 违反五条恒等式 |

### 4.6 确定性

| # | 规则 |
|---|---|
| T1 | 相位由 `shot.id` / `layer.id` 哈希派生 |
| T2 | 禁止 `Math.random` / `Date.now` / CSS animation |
| T3 | 同 Spec + 同音频 + 同渲染版本 → 同帧 |
| T4 | 运动预设参数只来自枚举/强度，不写任意贝塞尔 |
| T5 | 预览与出片使用同一实现 |

### 4.7 动效反模式

| 反模式 | 判定 | 修复 |
|---|---|---|
| 全场同一预设 | >70% 层用同一 preset | 主/辅分层 |
| 过动 | 每层都 loop + 强调 | 只保留主视觉 1 个强调 |
| 文字循环 | text 层 `loop` | 移除 |
| 迟到的入场 | 主视觉 >20% 才出现 | 提前到前 20% |
| 多次强调 | 一镜 >1 emphasis | 只留语义最强 1 次 |
| 无限流动 | 箭头/进度轨无限 loop | 改为一次性 draw |

---

## 5. 分镜静帧门

### 5.1 流程

```text
scenePlan
  → spec.resolve
  → spec.validate
  → render.storyboard（每镜 3 still）
  → verify.stills（硬规则 + VLM）
      ├─ pass → render.video
      └─ fail → critic Issue[] → fixer 最小 patch
                 → 重跑 still（≤2 轮）
```

### 5.2 每镜 3 still

| 序号 | 采样点 | 目的 |
|---|---|---|
| S1 | 10% | 看入场是否及时、首帧是否空 |
| S2 | 50% | 看主视觉是否成立、锚点面积、图文关系 |
| S3 | 85% | 看结尾是否仍有锚点、是否被字幕遮挡 |

帧号 = `max(0, round(durationInFrames × p))`；p 取 0.10 / 0.50 / 0.85。M1 实测后校准。

### 5.3 检查矩阵

| 检查 | 规则 | 级别 | 失败动作 |
|---|---|---|---|
| block/slot/preset 合法 | 未知直接失败 | error | 拒绝渲染 |
| 纯文字 | 全 text | error | 加锚点 |
| 空镜 | 无合格锚点 | error | 换 block / 加锚点 |
| 锚点面积 | 50% 帧 ≥6% 安全区；≥2/3 still 可见 | error | patch scene |
| 锚点边界 | 6–8% | warn | 记录 |
| 图层数 | 1–12 | error | 精简 |
| 文本溢出 | 任何文本超槽位 | error | 改文案/字号 |
| 字幕遮挡 | 主体被字幕遮 >30% | error | 上移主体 |
| 复读 | 整句复读或长句相似度 ≥0.8 | error | 改写 |
| 疑似复读 | 长句 0.6–0.8，或短标签 4–7 字 ≥0.6 | warn | 人工复核/改写 |
| 数据来源 | chart 无 source / 不一致 | error | 补来源/改数据 |
| 图片授权 | 未授权/AI 图 | error | 移除 |
| 死帧计划 | 静态 >2.5s | error | 加运动 |
| 确定性 | 使用随机/时间 | error | 改哈希 |
| 主色 | >3 色 | error | 收敛 |
| 对比度 | 文本/背景对比不足 | warn | 调色 |
| 层级 | 主次不清 | warn（VLM） | 调字号/位置 |
| 留白 | 过挤/过空 | warn（VLM） | 调布局 |
| 图文互补 | 画面只是字幕复读 | warn/error | 改 textRole |
| 连续性 | 相邻镜风格跳变 | warn | 统一主题/运动 |

### 5.4 error / warn 策略

| 级别 | 含义 | 行为 |
|---|---|---|
| `error` | 违反硬规则 | 阻断 `render.video`；必须修或降级 |
| `warn` | 质量建议/边界值 | 记录；可继续；进 `acceptedWithWarnings` |
| `info` | 统计 | 只进 report |

规则：

| # | 规则 |
|---|---|
| G1 | 只要任一 `error`，该章不得 `render.video` |
| G2 | `warn` 不阻断，但必须写 report |
| G3 | 不允许把 `error` 静默降级为 `warn` |
| G4 | 降级必须写 `acceptedWithWarnings` + 原因 |
| G5 | VLM 分数只做参考，不做硬门槛 |

### 5.5 修复循环

| 轮次 | 动作 | 上限 |
|---|---|---|
| 第 1 轮 | `task.run(fixer)` 最小 patch：改一个层/槽位/文案 | 1 次/镜 |
| 第 2 轮 | 再 patch，或换 block | 1 次/镜 |
| 第 3 轮（降级，不计修复轮） | 降级到安全 block | 1 次/镜 |
| 仍失败 | 该章失败，交用户 | — |

规则：

| # | 规则 |
|---|---|
| F1 | 修复只改 Issue 指向的最小单元（一句/一层/一镜） |
| F2 | 同一镜最多 2 轮 patch；第 3 轮只能降级 |
| F3 | 降级 block 必须与 beat 语义兼容（见 §5.6） |
| F4 | 降级后重跑 3 still；仍 error 则章失败 |
| F5 | 所有轮次写 trace：`repairRound / issueIds / patch` |

### 5.6 安全 block 降级

| 原 block | 安全降级 | 条件 |
|---|---|---|
| `split-compare` | `hero-statement` | 对比无法成立时，改为结论 + 锚点 |
| `list-reveal` | `hero-statement` | 条目过多/过短 |
| `data-chart` | `stat-slam` | 只有 1 个关键数字；否则 `hero-statement` |
| `process` | `list-reveal` | 步骤无方向/不可画；M1 默认用 list |
| `title-card` | `hero-statement` | 章节号/色块不可用 |
| `hero-statement` | `stat-slam` | 有数字；否则保留并加形状组 |
| M2 `diagram` | M1 `split-compare` / `stat-slam` | M2 未启用或关系过复杂 |
| M2 `image-focus` | M1 `hero-statement` | 图片未授权/不可用 |

降级禁止：把 `data-chart` 降成无来源的假图；把 `image-focus` 降成 AI 图；把任何 block 降成纯文字。

### 5.7 Gate 报告

| 字段 | 含义 |
|---|---|
| `gateId` | `verify.stills` |
| `chapterId / shotId` | 定位 |
| `block` | 当前 block |
| `stills[]` | 3 个路径 + 帧号 |
| `anchorArea` | 50% 帧锚点面积占比 |
| `errors[] / warns[]` | Issue |
| `repairRound` | 0–2 |
| `fallback` | 是否降级、从哪个 block 到哪个 |
| `acceptedWithWarnings` | 是否带警告接受 |
| `pass` | 无 error |

### 5.8 通过标准

| 条件 | 要求 |
|---|---|
| 每镜 still 数 | 恰好 3 |
| error | 0 |
| 锚点 | 每镜 ≥6% 或 chart/image/≥3 组 |
| 纯文字 | 0 |
| 数据/图片 | 100% 有来源/授权 |
| 降级 | 有 `acceptedWithWarnings` |
| 章级 | 所有镜头 pass 才允许 `render.video` |

---

## 6. 渲染与预览一致性

### 6.1 原则

> **同一个 `SceneRenderer`，同一份物理 props，同一套主题/字体/资产解析。预览不是另一套实现。**

### 6.2 数据流

```text
Spec（shots[].scene）
  → spec.resolve（atWord → atFrame）
  → 物理 props（fps / frames / words / cues / scene）
  → SceneRenderer
      ├─ 预览：服务器 still / 同一 React 组件
      └─ 出片：Remotion render
```

### 6.3 禁止

| # | 禁止 | 原因 |
|---|---|---|
| C1 | 前端用 CSS 重新拼版式（如 `StageView` 自写标题/列表） | 预览与出片必然漂移 |
| C2 | 维护第二份 recipe → 模板映射 | 出现“预览 keyword、出片 talking-card” |
| C3 | 硬编码颜色/字体/字号 | 品牌套件失效 |
| C4 | 预览用 CSS animation 模拟 Remotion 帧 | 时间轴不一致 |
| C5 | 预览用不同字号/安全区 | 静帧门结论不可信 |
| C6 | 出片绕过 `SceneRenderer` 走 legacy recipe | 两套视觉语义 |

### 6.4 一致性测试

| 测试 | 方法 | 通过标准 |
|---|---|---|
| Golden still | 6 个 M1 block × 3 帧 | 与基线像素差 ≤0.5% 像素（M1 实测后校准） |
| 预览/出片同帧 | 同 Spec、同帧、同尺寸、同 DSF | 最大通道差 ≤8；差异像素 ≤0.5% |
| 字体 | 未加载字体时拒绝渲染 | `FontGate` 生效 |
| 资产 | 缺失 asset 直接失败 | 不猜测路径 |
| 主题 | 同 theme 下 token 一致 | 颜色/字号/间距一致 |
| 运动 | 同 preset + 同 seed | 帧序列一致 |

### 6.5 预览模式

| 时长 | 预览 |
|---|---|
| ≤60s | 服务器渲染 still 序列 / 0.5 分辨率全片 |
| 60s–3min | 0.5 分辨率全片（限时） |
| >3min | 首 20s 动态 + 每 5s 一帧故事板 |

M1 只做 60–90s：storyboard 用 `render.storyboard` 的 3 still/镜；交互预览若做，必须复用 `SceneRenderer`。

### 6.6 版本钉死

| 版本 | 记录位置 | 不一致时 |
|---|---|---|
| `rendererVersion` | render manifest | 预览/出片不一致 → 拒绝 |
| `blockManifestVersion` | scenePlan / render manifest | 未知 block → 失败 |
| `themeVersion` | Spec / props | 重算 token |
| `fontVersion` | 渲染镜像 | 字体缺失 → 失败 |

---

## 7. 验收指标

### 7.1 指标表

| 指标 | 定义/公式 | M1 目标 | 红线 | 测量点 |
|---|---|---|---|---|
| 纯文字率 | 纯文字镜头 / 总镜头 | 0 | 任意 >0 | `spec.validate` + `verify.stills` |
| 空镜率 | 无合格锚点镜头 / 总镜头 | 0 | >2% | `verify.stills` |
| 复读率 | 长句复读镜头 / 总镜头 | 0 | >3% | `verify.stills` |
| block 多样性 | 不同 block 数 / 10 镜 | ≥3 | <2 | `scenePlan` lint |
| 静帧门首次通过率 | 首轮 pass 镜头 / 总镜头 | ≥80% | <60% | `verify.stills` |
| 动效覆盖率 | 有非字幕变化的镜头 / 总镜头 | ≥90% | <75% | `verify.video` |
| 死帧 error 率 | 死帧 error 镜头 / 总镜头 | 0 | >0 | `verify.video` |
| 锚点面积 p10 | 50% 帧锚点面积第 10 百分位 | ≥6% | <4% | `verify.stills` |
| 数据真实率 | 有来源 chart / 总 chart | 100% | <100% | `spec.validate` |
| 平均修复轮数 | 总修复轮 / 修复镜头 | ≤1.5 | >2.5 | trace |
| 单镜最大修复轮 | 单镜修复轮最大值 | ≤2 | >2 | trace |
| 渲染耗时（60s） | 墙钟 | ≤4min | >8min | render manifest |
| 预览耗时（60s） | 墙钟 | ≤60s | >120s | render manifest |
| 预览/出片一致 | 同帧像素差 | 100% 通过 | 任意漂移 | 一致性测试 |
| 镜头时长 | 0.8–8s（口播 ≤12s） | 100% | 越界 | `spec.validate` |
| 主色数 | 主色 ≤3 | 100% | >3 | `verify.video` |
| 首 1.5s 出主题 | hook 命中 | 100% | 无 | `verify.video` |
| 结尾 3s 可截图 | 有清晰帧 | 100% | 无 | `verify.video` |
| 字幕溢出 | 溢出镜头 | 0 | >0 | `verify.stills/video` |
| 工具调用/60s | trace 计数 | ≤25 | >40 | trace |

> 所有阈值 M1 实测后校准；结构不变，只调数值。

### 7.2 测量点

| 阶段 | 测什么 |
|---|---|
| `scenePlan` lint | block/slot/preset 合法、锚点预估、多样性、纯文字 |
| `spec.validate` | 五条恒等式、镜头时长、数据来源、scene schema |
| `verify.stills` | 3 still、锚点面积、复读、遮挡、对比度、VLM |
| `verify.video` | 死帧、动效覆盖、主色、首尾、字幕、响度 |
| render manifest | 帧数、耗时、缓存命中、版本 |

### 7.3 M1 测试集

| 用例 | 时长 | 重点 | 期望 |
|---|---|---|---|
| T1 反常识解释 | 60s | hook + claim + mechanism + payoff | 6–10 镜，≥3 block |
| T2 前后对比 | 75s | contrast + evidence + process | split/stat/process |
| T3 步骤教程 | 90s | process + list + payoff | process/list/hero |
| T4 静帧校准 | 10 still/block | 阈值校准 | error/warn 比例可解释 |
| T5 端到端 | 1 条 | 全链路 | 纯文字 0、静帧门通过 |

---

## 8. M1 / M2 范围边界

### 8.1 范围

| 项 | M1 | M2 | M3 |
|---|---|---|---|
| 画幅 | **9:16 × 1080p** | **9:16 + 16:9** | 10min 多章 + 1:1 / 1440p |
| 时长 | 60–90s 单章 | 60–120s | 10min 多章 |
| block | **6 个** | **10 个** | 10 个 + 稳定性 |
| 图片 | ❌ | ✅ 用户授权 | ✅ |
| BGM | ❌ | ✅ | ✅ |
| 品牌套件 | 固定主题 | ✅ | ✅ |
| 静帧门 | 硬规则 | 硬规则 + VLM | 全量 |
| VLM | 参考/可选 | 常规 | 全量 |
| 多章并行 | ❌ | ❌ | ✅ |
| AI 生图 | ❌ | ❌ | ❌ |
| 自由 TSX | ❌ | ❌ | ❌ |
| 子 Agent 群聊 | ❌ | ❌ | ❌ |

### 8.2 block 矩阵

| block | M1 | M2 | 备注 |
|---|---|---|---|
| `hero-statement` | ✅ | ✅ | 必须带锚点 |
| `stat-slam` | ✅ | ✅ | 真实数字 |
| `split-compare` | ✅ | ✅ | 两侧对等 |
| `list-reveal` | ✅ | ✅ | 3–4 条 |
| `data-chart` | ✅ | ✅ | 仅真实数据 |
| `process` | ❌ | ✅ | 3–5 步；M1 用 list-reveal 降级 |
| `diagram` | ❌ | ✅ | 关系/因果；M1 用 split/stat 降级 |
| `image-focus` | ❌ | ✅ | 授权图片 |
| `quote` | ❌ | ✅ | 引用+出处；M1 用 hero 兜底 |
| `title-card` | ✅ | ✅ | 章节/转场；M1 已可用 |
| `timeline` | ❌ | ❌ | v1.1 |
| `code-walk` | ❌ | ❌ | v1.1 |

### 8.3 里程碑口径（已冻结，决策 1A）

> 2026-12-05 决策：16:9 放 M2；`docs/design-v1.0.md` §14 / §18 已同步。本文按冻结口径执行，不再保留待统一表述。

| 里程碑 | 画幅 | block | 其他 |
|---|---|---|---|
| M1 | 9:16 × 1080p | 6 个 | 单章 60–90s；静帧硬规则 |
| M2 | 9:16 + 16:9 | 10 个 | 静帧 VLM；图片/BGM/品牌 |
| M3 | 10min 多章 + 1:1 / 1440p | 10 个 | 章节并行；稳定性 |

### 8.4 M1 退出标准

| # | 条件 |
|---|---|
| E1 | 1 条 60–90s 片：brief→稿→配音→对齐→beats→shotPlan→scene→still→render→export 全自动 |
| E2 | 纯文字 0；空镜 0 |
| E3 | 每镜 3 still；`verify.stills` 先于 `render.video` |
| E4 | 6 个 M1 block 至少各跑通 1 次 |
| E5 | 静帧门首次通过率 ≥80%（M1 实测后校准） |
| E6 | 预览/出片同帧一致 |
| E7 | 所有 error 可定位到镜头/图层/字段 |

### 8.5 不在 M1

| 项 | 原因 | 去向 |
|---|---|---|
| 10 分钟 / 多章 | 单章先跑通 | M3 |
| 16:9 | 先保 9:16 | M2（已冻结，见 §8.3） |
| AI 生图 | 不可控/版权 | 不做 |
| 自由 TSX | 不可复现 | 不做 |
| 子 Agent 群聊 | 复杂度 | v2 |
| `timeline` / `code-walk` | block 稳定性 | v1.1 |
| BGM / 品牌 / 图片 | 聚焦核心 | M2 |

---

## 附：命名对照

| 类别 | 合法值 |
|---|---|
| beatType | `hook` / `claim` / `evidence` / `mechanism` / `contrast` / `process` / `example` / `payoff` |
| M1 block | `hero-statement` / `stat-slam` / `split-compare` / `list-reveal` / `data-chart` / `title-card` |
| M2 block | `process` / `diagram` / `image-focus` / `quote` |
| 入场预设 | `fade` / `rise` / `drop` / `slide-left` / `slide-right` / `scale-in` / `mask-reveal` / `blur-in` / `type-on` / `count-up` / `draw-path` / `pop` |
| 循环 | `float` / `pulse` / `drift` |
| 强调 | `pop` / `shake` / `glow` / `underline` |
| 转场 | `cut` / `fade` / `mask-wipe` / `whip-pan` / `zoom-through` / `flash` |
| 镜头运动 | `none` / `push-in` / `pull-out` / `pan-left` / `pan-right` |
| 背景 | `rings` / `grid` / `bands` / `halo` |
| textRole | 标签 / 结论 / 出处 / 对比 / 步骤 / 数据 / 强调 |
