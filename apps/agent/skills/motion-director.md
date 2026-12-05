---
name: motion-director
version: 1.0.0
status: active
description: 把词流与既定镜头计划转成可审计的视觉意图、锚点规则与反模式
triggers:
  - 进入视觉计划
  - 分镜与锚点
  - 镜头太空
  - 纯文字镜头
stages:
  - shots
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

目标：让每个镜头都有可判定的视觉主体与清晰的文字层级；把 beat 级意图映射到 scene 或 legacy recipe。

非目标：不直接写 TSX、CSS、颜色细值或关键帧；不发明 M2 才有的 block；不写时间字段。

## 输入 / 输出

输入：words、brief、outline、script，以及既有 shotPlan。输出：镜头视觉意图、锚点说明、问题清单；Phase 1 由 shots.plan 写 shotPlan，Phase 2 再拆 beats / scenePlan。

## 工作流

入口：words 已通过 Five invariants 且 brief/outline/script 可读。出口：每镜有视觉主体、文字角色、运动意图；进入 spec.resolve 前镜号连续、无空镜。

不要写固定边；根据当前 artifact 与 Issue 决定是继续切镜、回到 shots.plan，还是先修稿件。

## 决策表

| 条件 | 动作 | 失败处理 |
|---|---|---|
| 镜头只有文字 | 加 shape / icon / chart / image 层 | 仍无主体则拆镜 |
| 一镜承载多个主张 | 拆成两镜 | 保持词区间连续 |
| 连续两镜同构 | 换载体或换层级 | 检查锚点是否重复 |
| 图表无来源 | 改为无数据 block 或补来源 | 不允许编造数字 |
| 锚点越界 | 回到 shots.plan 重排 | 读 resolve 的 Issue |
| 词区间有 gap | 代码抹平 | 不手写帧号 |

## 质量门槛

- 每镜至少一个非文字视觉主体，或明确的图表/图片主体。
- 文字层只承担标题、关键词、字幕三类角色之一。
- 同一章内连续镜头不得完全同构。
- 锚点必须落在词区间内；时间字段由代码派生。

## 反模式

1. 用装饰线、背景、字幕或单独 logo 充当视觉锚点。
2. 一镜塞入三个以上同级信息。
3. 先写帧号再倒推词区间。
4. 连续五镜都是同一种卡片。
5. 用不存在的 block 或 preset 名称。

## 失败 Playbook

- SCENE_PURE_TEXT：加非文字层；仍不成立则拆镜。
- SCENE_NO_ANCHOR：换成有主体的 recipe 或 scene block。
- SCENE_UNKNOWN_BLOCK：改回 M1 已注册 block。
- STILL_GATE_FAILED：先修问题最多的一镜，不要整片重排。
- 预算不足：停在 render.video 前，保存 checkpoint。

## 完整示例

一段讲瑞利散射的词流：开场用大号结论加圆环锚点；机制段用一个流程示意；对比段用两组形状；收尾回到结论卡。每镜只推进一步，字幕与关键词分层，所有时间仍由代码派生。

## 工具速查

由 registry 生成。当前 Phase 1 使用 shots.plan / spec.resolve / render.storyboard / verify.stills；不要手写工具清单。
