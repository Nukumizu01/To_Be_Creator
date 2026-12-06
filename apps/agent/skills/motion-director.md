---
name: motion-director
version: 1.1.0
status: active
description: Beat → ShotPlan → ScenePlan：把词流变成一镜一主张、带合格视觉锚点的 M1 Scene
triggers:
  - 进入视觉计划
  - 分镜与锚点
  - 镜头太空
  - 纯文字镜头
  - beat 拆并
stages:
  - beats
  - shotPlan
  - scenePlan
  - resolve
  - storyboard
gates:
  - verify.stills
maxContextTokens: 2600
compatible: spec:0.4.x, visual:1.0.x
owner: apps/agent
updatedAt: 2026-12-05
---

## 目标与非目标

目标：把口播词流拆成 8 类 Beat，再把每个主 beat 变成一个镜头、一个可判定的视觉主张、一张有合格锚点的 M1 Scene。

非目标：不直接写 TSX / CSS / 像素 / 关键帧；不发明 M2 才有的 block；不写帧号、毫秒、采样点或 layer id。

## 输入 / 输出

输入：`words`、`brief`、`outline`、`script`。

输出三级 artifact：

1. `beats`：8 类 beat + 词区间 + keyPhrase / intent / energy。
2. `shotPlan`：每镜 primaryBeat / visualClaim / primaryCarrier / block / textRole / revealPlan / transitionIntent。
3. `scenePlan`：每镜 block + 槽位图层 + 运动预设 + atWord + 强调锚点；代码展开布局。

## 工作流

1. `beats.write`：模型只写节拍语义；代码负责首尾覆盖、切点吸附句子/停顿、短拍合并、长拍拆分。
2. `shotPlan.write`：严格 1 主 beat = 1 镜；block 只能从 M1 的 6 个里选。
3. `scenePlan.write`：模型只填槽位文本、图标/图表数据、运动预设、atWord、强调锚点；id / z / 字号 / 布局由代码写。
4. `spec.resolve` → `spec.validate` → `render.storyboard` → `verify.stills`。

有 Issue 时先用 `beats.patch` / `shotPlan.patch` / `scenePlan.patch` 改最小单元，不要整章重写。

## 决策表

### Beat → block 回退（M1）

| beatType | M1 可用 block | 说明 |
|---|---|---|
| `hook` | `hero-statement` / `title-card` | 有数字可 stat；章节开场用 title-card |
| `claim` | `hero-statement` / `split-compare` | 有对立面用左右对比 |
| `evidence` | `stat-slam` / `data-chart` / `hero-statement` / `split-compare` | 有数字用 stat/chart；无数字落到 hero/split，禁止 list-reveal |
| `mechanism` | `split-compare` / `stat-slam` | `process` 在 M2；M1 用对比/数字降级 |
| `contrast` | `split-compare` | 两侧必须对等 |
| `process` | `list-reveal` | **M1 回退**；有顺序/箭头留 M2 `process` |
| `example` | `hero-statement` | 单例用 hero；`image-focus` / `quote` 在 M2 |
| `payoff` | `hero-statement` / `title-card` | 收束金句 hero；章节收尾 title-card |

M1 只有 6 个 block：`hero-statement` / `stat-slam` / `split-compare` / `list-reveal` / `data-chart` / `title-card`。未知 block / slot / preset 直接失败，不静默降级。

## 质量门槛

- 词流 100% 覆盖；切点落在句子或停顿上；每拍 1.2–8s。
- 1 主 beat = 1 镜；每镜必须写 `visualClaim` 与 `textRole`。
- 每镜至少 1 个非文字层；纯文字 0 容忍。
- 合格锚点：单层 ≥6% 安全区，或 chart，或 ≥3 形状/箭头合计 ≥6%；1px 线、背景、单独 logo、ghost/label 不算。
- 主视觉必须在前 20% 入场；每镜最多 1 次强调；loop 只给背景/装饰。
- 同 block 连续 ≤2；≥10 镜至少 3 种 block。
- `data-chart` 只在稿子有 ≥2 组真实数字时使用；图表值必须能回到稿子。没有来源不画图。
- M1 不使用图片：`image-focus` 与 image 图层都拒绝；禁止编图。

## 反模式

1. 把一段话直接当 headline 复读整句字幕。
2. 用 1px 下划线、背景、字幕或单独 logo 充当锚点。
3. 一个镜头塞两个主张，或一镜两个主数字。
4. `process` beat 硬用 `hero-statement`，或机制镜硬塞 `data-chart`。
5. 用不存在的 block / slot / preset 名称。
6. 模型写 `atFrame` / `startFrame` / 毫秒 / 采样点 / layer id。
7. 为了多样性硬塞不匹配的 block。

## 完整示例

60s 科普「为什么天空是蓝色」：

| beat | 词区间 | block | 视觉主张 | 主视觉 |
|---|---|---|---|---|
| hook | 0–7 | `hero-statement` | 天空不是反射海洋 | 大圆环 + 金句 |
| claim | 8–13 | `split-compare` | 反射 vs 瑞利散射 | 两侧色块 + 中缝线 |
| evidence | 14–25 | `stat-slam` | 蓝光散射更强（3 倍） | counter 数字 + 角标环 |
| process（M1 回退） | 26–33 | `list-reveal` | 三步解释颜色 | 编号圆点 + 进度轨 |

每镜只推进一步；画面文字放关键词，不复制字幕；所有时间仍由代码按 atWord 派生。

## 失败 Playbook

- `SCENE_PURE_TEXT`：加 shape / icon / chart；仍不成立则拆分或换 block。
- `SCENE_NO_ANCHOR`：换有主体的 block，补 ≥6% 圆环/色块/图表。
- `SCENE_ANCHOR_LATE`：把锚点层 atWord 提前到镜头开头。
- `SCENE_ATWORD_OUT_OF_RANGE`：atWord 必须落在本镜词区间。
- `SCENE_UNKNOWN_BLOCK` / `SCENE_UNKNOWN_SLOT` / `SCENE_UNKNOWN_PRESET`：只用 M1 注册表里的名字。
- `DATA_UNVERIFIED`：补真实来源，或改成无数据 block。
- `SHOT_BLOCK_INVALID`：按 beat → block 回退表重选。
- `STILL_GATE_FAILED`：先修问题最多的一镜，不要整片重排。

## 工具速查

由 registry 生成，不手写清单。beats 链路使用：

`beats.write` / `beats.patch` / `shotPlan.write` / `shotPlan.patch` / `scenePlan.write` / `scenePlan.patch` / `spec.resolve` / `spec.validate` / `render.storyboard` / `verify.stills`。

`AGENT_GENERATION=beats` 打开新链路；默认仍是 `shots.plan` fallback。
