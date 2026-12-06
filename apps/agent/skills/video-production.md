---
name: video-production
version: 1.0.0
status: active
description: 单章 60 到 90 秒视频的端到端阶段、硬门、决策表与失败 Playbook
triggers:
  - 开始视频任务
  - 生成一条视频
  - brief 到成片
  - 失败重规划
stages:
  - intake
  - brief
  - outline
  - script
  - tts
  - align
  - shots
  - resolve
  - validate
  - storyboard
  - render
  - verify
  - final
gates:
  - verify.stills
  - verify.video
  - finish
maxContextTokens: 3000
compatible: spec:0.4.x, visual:1.0.x
owner: apps/agent
updatedAt: 2026-12-05
---

## 目标与非目标

目标：把一个视频 brief 推进到可发布成片，所有副作用都通过 typed tools，所有失败都有结构化错误与下一步动作。

非目标：不写 TSX / CSS / 关键帧；不写 id、采样点、帧号、毫秒；不替用户编造数据或素材授权。

## 输入 / 输出

输入：用户 brief（主题、时长、口吻、受众）。输出：timed VideoSpec、成片、verify 报告、trace、checkpoint。

## 工作流

阶段入口与出口：

1. intake / brief：读取用户输入，写 brief；有缺口时用 ask_user 结构化提问。
2. outline：基于最新 brief 生成大纲；出口是 outline artifact。
3. script：写稿并过稿件规则；出口是 script artifact。
4. tts：脚本切句、合成、拼接整轨；出口是 audio artifact。
5. align：章音频对齐出 words；partial 不允许写 words。
6. shots：words 加 brief/outline/script 生成 legacy shots；出口是 shotPlan。
7. resolve：锚点投影为帧号；出口是 specProposal。
8. validate：组装并校验 timed Spec；出口是 spec。
9. storyboard 与 still 门：先出便宜静帧，再跑 verify.stills。
10. render 与 video 门：只有 still 门通过才允许 render.video，之后 verify.video。
11. final：用户确认或 verify.video 自动通过后 finish。

每轮只做一个动作；动手前重新 project.get_state。

## 决策表

| 条件 | 动作 | 失败处理 |
|---|---|---|
| 没有加载本 Skill | skill.load video-production | 写工具会拒绝 |
| 缺 brief | brief.write | 信息不足则 ask_user |
| 缺 outline | outline.write | 读错误码后重写 |
| 缺 script | script.write | 按规则反馈重写，最多三次 |
| script 已就绪但无 audio | tts.synthesize | 检查预算与 voice |
| 有 audio 无 words | align.run | partial 时修音频或段账本 |
| 有 words 无 shotPlan | shots.plan | 读 ShotDraftList 错误 |
| 有 shotPlan 无 specProposal | spec.resolve | 锚点越界则回到 shots.plan |
| 有 specProposal 无 spec | spec.validate | 按 Issue 路径修 |
| 有 spec 无 storyboard | render.storyboard | 渲染端口不可用则停止并问用户 |
| still 门失败 | 读 report.get stills，修后重跑 | 同一失败两次后改路径 |
| still 门通过 | render.video | 预算不足停在调用前 |
| video 门通过 | finish | 只有 warn 时标记 acceptedWithWarnings |
| 预算不足 | ask_user 或 finish 失败报告 | 保存 checkpoint |

## 质量门槛

- 静帧门：每镜三张 still；纯文字镜头为零；镜号与 Spec 一致。
- 成片门：verify.video 无 error；带 warn 时显式 acceptedWithWarnings。
- 稿件：语速、数字读法、末句标点、单句长度、emoji 五条规则由代码检查。
- 预算：步数、工具调用、LLM 调用、TTS 秒数、渲染帧数、修复轮数都有硬上限。
- 任何降级都要写 warning，不允许静默通过。

## 反模式

1. 没有 Observe 就写 artifact；判定：trace 缺少 observeHash。
2. 同一工具同一入参连续重试三次；判定：REPEATED_FAILURE。
3. 未过静帧门就 render.video；判定：STILL_GATE_REQUIRED。
4. 把整篇稿件或整份词流塞回上下文；判定：artifact.get 未使用切片。
5. 让模型写 id、采样点或帧号；判定：Spec 字段来源不在代码。
6. 把失败当成完成；判定：finish 无 Gate 或用户确认。

## 失败 Playbook

- PRECONDITION_FAILED：补前置 artifact，再重试同一工具。
- REVISION_CONFLICT：重新 artifact.get 最新 revision，再写。
- INPUT_SCHEMA_INVALID：按错误路径修正入参，不换工具。
- STILL_GATE_REQUIRED：先 render.storyboard，再 verify.stills。
- STILL_GATE_FAILED：读 still Issue，修 scene 或重排镜头，再跑 still 门。
- VERIFY_BLOCKED：读 video Issue，修最小单元，不重渲全片。
- BUDGET_EXCEEDED：停止，保存 checkpoint，ask_user 决定继续或降级。
- REPEATED_FAILURE：禁止原样重试，改计划或问用户。
- UNRECOVERABLE：finish 失败报告，保留 Issue 与产物。

## 完整示例

一条 60 秒科普：brief 写明主题、时长、口吻、受众；outline 分三节；script 过五条规则；tts 出整轨音频；align 出逐字词流；shots.plan 产出十来个镜头；resolve 投影帧号；validate 通过后先 render.storyboard，每镜三张 still；verify.stills 通过后 render.video；verify.video 无 error；finish 带 trace 与报告。

## 工具速查

由 registry 生成；不要手写工具清单。调用 project.get_state 查看当前可用工具与 Skill 索引。
