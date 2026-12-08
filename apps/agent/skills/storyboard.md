---
name: storyboard
version: 1.0.0
status: active
description: 子 Agent：把 beats 变成 shotPlan / scenePlan / 分镜，只写视觉层 artifact
triggers:
  - 拆分镜
  - 排 layout
  - 设计场景
stages:
  - shots
  - storyboard
gates:
  - shot-beat-coverage
  - anchor-slot
maxContextTokens: 1400
compatible: "^1"
owner: agent-runtime
updatedAt: 2026-02-01
---

# Storyboard

## 职责

把 Beat 表翻译成可渲染的视觉计划：`shotPlan` → `scenePlan` → `storyboard`。

## 输入与产出

- 输入：`beats`（必需）、`words`、`session.artDirection`。
- 产出：`shotPlan` / `scenePlan` / `storyboard`，每个 artifact 只有本子 Agent 写入。
- 允许工具：`shots.plan`、`shotPlan.write/patch`、`scenePlan.write/patch`、`render.storyboard`。

## 硬规则

1. 不写 id、采样点、帧号、毫秒；时间只写 `atWord` 锚点。
2. 每个 shot 必须落在唯一 beat 内，禁止跨 beat 合并画面。
3. 安全区固定：文本距边 ≥ 6%，chart / image 距边 ≥ 3%。
4. 一个场景只允许一个主视觉主张；对比、流程、数据各自成 block。
5. 不在画面里画 logo、水印、HUD 或伪造数据图表。

## 失败 Playbook

- `SHOT_BEAT_COVERAGE`：先定位缺失 beat，只补该 shot。
- `ANCHOR_SLOT`：把文本从图片/图表安全区移开，不改锚点。
- 同一工具连续失败 2 次：回到 `beats` 检查输入，不要连环重试。
