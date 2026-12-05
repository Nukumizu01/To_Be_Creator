---
name: repair
version: 1.0.0
status: active
description: 按具体 Issue 做最小 patch、降级与停止条件
triggers:
  - 有具体 Issue
  - 修复失败
  - 最小 patch
  - 停止重试
stages:
  - shots
  - storyboard
  - verify
  - final
gates:
  - verify.stills
  - verify.video
maxContextTokens: 2200
compatible: spec:0.4.x, visual:1.0.x
owner: apps/agent
updatedAt: 2026-12-05
---

## 目标与非目标

目标：用最小改动消除 error，保留已验证产物；失败两次就换路径或停止。

非目标：不整片重写；不跳过 Gate；不改时间字段；不删除别人的 revision。

## 输入 / 输出

输入：具体 Issue、最小单元（shotId / artifact revision）、当前 Gate 结论。输出：patch 后的新 artifact revision、重跑结果，或停止建议。

## 工作流

入口：存在 error Issue 且路径可定位。出口：同一单元重跑 Gate；通过后继续，连续两次失败则升级。

## 决策表

| 条件 | 动作 | 失败处理 |
|---|---|---|
| Issue 有 shotId | 只修该镜 | 不影响其它镜 |
| Issue 有 json path | 修对应字段 | 不越权改时间字段 |
| 同一失败一次 | 原样修后重试一次 | 第二次仍失败则改路径 |
| 同一失败两次 | 禁止第三次 | ask_user 或 finish |
| 预算不足 | 停在调用前 | 保存 checkpoint |
| 没有可行修复 | finish 失败报告 | 保留 Issue |

## 质量门槛

- 每次 patch 必须基于最新 revision。
- 只改 Issue 指向的最小单元。
- 降级必须写 warning 与 acceptedWithWarnings。
- 重跑 Gate 后才允许继续昂贵动作。

## 反模式

1. 一有 error 就重写整片。
2. 用删除 Issue 代替修复。
3. 在旧 revision 上覆盖写。
4. 连续重试同一入参三次。
5. 静默降级后当作通过。

## 失败 Playbook

- REVISION_CONFLICT：重读最新 revision，再写。
- INPUT_SCHEMA_INVALID：修入参，不换工具。
- STILL_GATE_FAILED：修最小镜，重跑 verify.stills。
- VERIFY_BLOCKED：修最小单元，重跑 verify.video。
- REPEATED_FAILURE：停止原样重试，ask_user 或 finish。
- UNRECOVERABLE：finish 失败报告，附 Issue 与 nextActions。

## 完整示例

静帧门报某镜只有文字。导演只改这一镜：加一个形状组与关键词层级；在最新 shotPlan revision 上写新 revision；只重跑这一镜的 storyboard 与 verify.stills；通过后继续 render.video，不重渲其它镜。

## 工具速查

由 registry 生成。Phase 1 用 artifact.get / shots.plan / render.storyboard / verify.stills；Phase 3 才接 task.run(fixer)。不要手写工具清单。
