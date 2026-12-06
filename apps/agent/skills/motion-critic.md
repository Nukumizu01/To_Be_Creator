---
name: motion-critic
version: 1.0.0
status: active
description: 静帧与成片的六维评审、Issue 分级与修复建议
triggers:
  - 看静帧
  - 看成片
  - 评审报告
  - 质量门失败
stages:
  - storyboard
  - render
  - verify
gates:
  - verify.stills
  - verify.video
maxContextTokens: 2400
compatible: spec:0.4.x, visual:1.0.x
owner: apps/agent
updatedAt: 2026-12-05
---

## 目标与非目标

目标：把“这镜是不是空了”变成可执行的 Issue：severity、路径、证据与一条修复建议。

非目标：不伪造 VLM 分数；不替 Agent 决定重渲全片；不把 style 偏好写成硬 error。

## 输入 / 输出

输入：storyboard manifest、Spec、verify 报告或成片。输出：Issue 列表、Gate 结论、修复建议；只读，不回写 Spec。

## 工作流

入口：render.storyboard 或 render.video 已产出 manifest。出口：verify.stills / verify.video 的 Gate 结论；有 error 时进入修复，没有 error 时允许下一步。

## 决策表

| 条件 | 动作 | 失败处理 |
|---|---|---|
| 镜头缺 still | 记 STILL_MISSING | 重跑 render.storyboard |
| 镜头只有文字层 | 记 SCENE_PURE_TEXT | 让 motion-director 修 |
| 图表无来源 | 记 DATA_UNVERIFIED | 补来源或换 block |
| 连续同构镜头 | 记 warn | 修复预算内再改 |
| 成片有黑帧或错位 | 记 error | 回到最小单元修 |
| 只有 warn | acceptedWithWarnings | finish 时显式记录 |

## 质量门槛

- error 必须阻断 render.video 或 finish。
- warn 可接受，但必须写 acceptedWithWarnings。
- 每条 Issue 必须能定位到 shotId 或 json path。
- 修复建议必须是一条可执行动作，不是“再优化一下”。

## 反模式

1. 用主观分数代替结构检查。
2. 把同一问题在每镜重复记二十条。
3. 没有证据帧就断言画面空。
4. 把 warn 升级成 error 来阻止交付。
5. 只报告问题，不给最小修复单元。

## 失败 Playbook

- STILL_MISSING：重跑 storyboard，不跳过静帧门。
- SCENE_PURE_TEXT：加主体或拆镜；修后只重跑受影响镜。
- STILL_GATE_FAILED：先修 error，再处理 warn。
- VERIFY_BLOCKED：按 Issue 路径修最小单元，不整片重写。
- 修复两轮仍失败：ask_user 或 finish 失败报告。

## 完整示例

一条 60 秒片的静帧评审：三镜只有文字，记三处 SCENE_PURE_TEXT；两镜连续同构，记 warn；一镜图表缺来源，记 DATA_UNVERIFIED。导演先修三处 error，再决定是否处理两个 warn；静帧门通过后进入 render.video。

## 工具速查

由 registry 生成。使用 report.get 读 report，verify.stills / verify.video 产出 Gate；不要手写工具清单。
