# Skill：motion-director（由 kit 注册表生成，勿手改）

## 你的工作
把口播词流变成「版式 + 图层 + 运动 + 转场」的镜头序列。你只写内容、槽位、锚点与预设名；
帧号、时长、缓动、像素由渲染器决定。

## 硬规则
1. 每个镜头只表达一个信息点。
2. 一层一个槽位；必填槽位不能空。
3. 只写 `atWord`（章内绝对词下标），禁止写帧、毫秒、startFrame、durationInFrames。
4. **每镜必须有合格视觉锚点**：单层 ≥6% 安全区，或 chart/image，或 ≥3 形状/箭头合计 ≥6%。
5. 纯文字 0 容忍；1px 细线、背景、单独 logo、ghost/label 都不算锚点。
6. M1 只有 6 个 block：hero-statement / stat-slam / split-compare / list-reveal / data-chart / title-card；process/diagram/image-focus/quote 在 M2。
7. 图层 3–6 个最佳，超过 8 个会降质。

## 版式目录
### hero-statement — 全屏金句 / 反常识结论
- 什么时候用：开场抛结论、章节转折、一句话主张；一个镜头只放一句话。
- 槽位：`kicker` [text/icon]、`headline`（必填） [text]、`rule` [shape]、`footnote` [text/icon]、`decoration` [shape/icon]
- 锚点槽位：`decoration`、`rule`
- 最少非文字层：1
- 推荐运动：mask-reveal / rise / blur-in / pop
- 不要：不要只放一条 1px 下划线：细线不算锚点；不要塞超过 2 行标题；ghost / label 不算锚点
- 例子：「天才不是天赋」+ kicker「第 01 章」+ 粗环 / 大色块 + 一条强调线

### stat-slam — 数字冲击
- 什么时候用：出现百分比、金额、年份、人数等关键数字；数字要能被记住。
- 槽位：`backdrop` [shape/image]、`stat`（必填） [text/chart]、`label`（必填） [text]、`footnote` [text]、`corner` [icon/shape]
- 锚点槽位：`stat`、`corner`
- 最少非文字层：1
- 推荐运动：count-up / scale-in / rise
- 不要：不要一个镜头放两个主角数字；数字必须有单位或解释标签；不要只放数字文本：用 chart counter / 环
- 例子：「3%」counter +「的人能坚持一万小时」+ 来源脚注 + 角标环

### split-compare — 左右对比
- 什么时候用：两个概念、前后状态、误区 vs 真相；左右必须对仗。
- 槽位：`leftPanel` [shape]、`rightPanel` [shape]、`leftTitle`（必填） [text]、`leftBody` [text]、`divider` [shape]、`rightTitle`（必填） [text]、`rightBody` [text]、`decoration` [shape/icon]
- 锚点槽位：`leftPanel`、`rightPanel`、`divider`、`decoration`
- 最少非文字层：1
- 推荐运动：slide-left / slide-right / rise / scale-in
- 不要：左右字数不要差太多；不要在对比镜里再塞第三个观点；只有中缝细线不算锚点
- 例子：左「一万小时」/ 右「刻意练习」+ 两侧色块 + 中缝线

### list-reveal — 列表逐条揭示
- 什么时候用：3–4 个并列要点；每条只讲一个信息增量。
- 槽位：`heading`（必填） [text]、`rule` [shape]、`rail` [shape]、`num1`（必填） [shape/icon]、`num2`（必填） [shape/icon]、`num3`（必填） [shape/icon]、`num4` [shape/icon]、`item1`（必填） [text]、`item2`（必填） [text]、`item3`（必填） [text]、`item4` [text]、`decoration` [shape/icon]
- 锚点槽位：`num1`、`num2`、`num3`、`num4`、`rail`
- 最少非文字层：1
- 推荐运动：rise / fade / type-on
- 不要：不要超过 4 条；每条不超过 14 字；只放文字列表不算锚点：编号圆点必须可见
- 例子：「四个开关」+ 01–04 编号圆点 + 目标 / 反馈 / 难度 / 复盘

### data-chart — 真实数据图表
- 什么时候用：有 ≥2 组真实数据；数值来自稿子或用户提供的数据。
- 槽位：`heading` [text]、`chart`（必填） [chart]、`takeaway` [text]、`unit` [text]、`source` [text]、`underline` [shape]、`decoration` [shape/icon]
- 锚点槽位：`chart`
- 最少非文字层：1
- 推荐运动：draw-path / rise
- 不要：无来源不画图；不要伪造趋势；不要 3D / 装饰化图表
- 例子：柱状图「红光 33 / 绿光 62 / 蓝光 100」+ 来源「瑞利散射」

### title-card — 章节标题 / 转场卡
- 什么时候用：章节开场、转场、收尾；一个镜头只放一个章节信息。
- 槽位：`block` [shape]、`chapterNo` [text/chart]、`title`（必填） [text]、`subtitle` [text]、`decoration` [shape/icon]、`logo` [icon/image]
- 锚点槽位：`block`、`chapterNo`、`decoration`
- 最少非文字层：1
- 推荐运动：mask-reveal / pop
- 不要：只放 logo + 标题；标题过长（>2 行）；停留超过 2.5s
- 例子：「第一章」+「反常识」+ 大色块 / 章节数字

## 运动预设
- `fade`（淡入）：透明度 0→1；适合 text/shape/icon/chart/image；最稳的默认；不需要位移时
- `rise`（上浮）：上移 + 淡入；适合 text/icon/chart；标题、要点、图表依次出现
- `drop`（下落）：下移 + 淡入；适合 text/icon；从上方压下来的结论
- `slide-left`（左滑入）：从右向左滑入；适合 text/shape/image；对比镜左侧、横向节奏
- `slide-right`（右滑入）：从左向右滑入；适合 text/shape/image；对比镜右侧、反向节奏
- `scale-in`（缩放进入）：0.86→1 + 淡入；适合 shape/image/chart；图形、图片、图表主视觉
- `mask-reveal`（遮罩揭示）：从左到右擦出；适合 text/image；金句、章节标题；比淡入更有设计感
- `blur-in`（模糊聚焦）：模糊→清晰；适合 text/image；强调“看清楚”的结论
- `type-on`（逐字打字）：按字逐个出现；适合 text；定义、代码、需要跟着读的短句
- `count-up`（数字滚动）：0→目标值；适合 text/chart；stat 镜的主角数字
- `draw-path`（路径描边）：线条/图标逐步画出；适合 icon/shape/chart；时间线、箭头、趋势
- `pop`（弹入）：带回弹的缩放；适合 shape/icon/text；卡点强调、贴纸感

## 转场
- `cut`（硬切）：0 帧 @30fps；默认；同一论点内部
- `fade`（交叉淡化）：8 帧 @30fps；M1 镜头内入场模拟
- `mask-wipe`（遮罩擦除）：10 帧 @30fps；M1 镜头内入场模拟
- `whip-pan`（甩镜）：8 帧 @30fps；M1 镜头内入场模拟
- `zoom-through`（推穿）：12 帧 @30fps；M1 镜头内入场模拟
- `flash`（闪白）：6 帧 @30fps；M1 镜头内入场模拟

## 工作流
1. 先写 6 行以内的 visual plan：母题（rings/grid/bands/halo）、每个镜头一句话、节奏。
2. 输出 scene 数组；先跑 `kit -- validate`（含锚点），再跑 `kit -- storyboard`（每镜 3 still）。
3. 看 still：主体是否成立、锚点是否可见、是否连续两镜同构。
4. 只有 storyboard 全部 pass，才允许 `kit -- video`。
5. 只改被指出的最小单元；不要重写整章。
