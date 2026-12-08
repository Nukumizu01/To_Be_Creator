# Agent 运行时 v1.0

> 本文是 `docs/design-v1.0.md` v1.5 §8 的展开，只回答“Director 怎么想、怎么调工具、怎么记事、怎么停”。
> 视觉生成与静帧门的细节见 `packages/render/docs/visual-system-v1.0.md`；Spec 字段以设计文档 §5 为准。
> 本文不写实现代码；所有“必须 / 禁止”都是可被工具、Gate 或 trace 检查的规则。
> 阈值后标「M1 实测后校准」的，先按本文默认值执行，M1 跑完 3 条 60–90s 片后只调数值、不换结构。

| 项 | 内容 |
|---|---|
| 版本 | v1.0 |
| 日期 | 2026-12-05 |
| 归属 | `apps/agent`（运行时设计）；跨目录改动走 `ISSUE.md` |
| 关系 | 展开 `design-v1.0.md` v1.5 §8；被 `visual-system-v1.0.md` 引用 |
| 状态 | 设计基线；M1 实现依据 |
| 一句话 | **一个 Director loop + 一组 typed tools + 一组可版本化 Skill + 硬 Gate + 可回放 trace。** |

---

## 0. 目标与非目标

### 0.1 目标

| # | 目标 | 可测判定 |
|---|---|---|
| G1 | Director 自主完成 60–90s 单章视频 | 从 brief 到 export 全链路无人工改 Spec |
| G2 | LLM 自己选工具、自己重规划 | trace 中至少出现 1 次非脚本顺序的 `nextActions` 选择 |
| G3 | 工具边界可审计 | 每次副作用都有 `toolCallId + artifact revision + cost` |
| G4 | 失败可读、可修、不静默降级 | 所有失败返回统一错误结构；降级写 `acceptedWithWarnings` |
| G5 | 上下文不爆炸 | 任意一轮注入 Director 的 artifact 文本 ≤ 8k tokens（M1 实测后校准） |
| G6 | 预算可控 | 超预算停在“下一个工具调用之前”，checkpoint 可续跑 |
| G7 | 路径可回放 | 给定 trace + artifact revisions + 模型版本，可重建工具序列与 Gate 结论 |
| G8 | 旧 LangGraph 可平滑迁移 | 四阶段中任一阶段可回滚到上一阶段，不丢产物 |

### 0.2 非目标

| # | 非目标 | 原因 / 归属 |
|---|---|---|
| N1 | 多 Agent 群聊、自由辩论 | M1 只做 Director + 受限 delegate；群聊放 v2 |
| N2 | LLM 直接写 TSX / CSS / 关键帧 | 不可复现；渲染只吃 `shots[].scene` |
| N3 | LLM 写 id / 采样点 / 帧号 | 违反铁律 1/3；由代码派生 |
| N4 | 10 分钟、多章并行 | M1 单章 60–90s；多章放 M3 |
| N5 | AI 生图、自由素材搜索 | M1/P0 不用图；M2 只用用户授权素材；AI 生图放 P3（仅 L1/封面，禁止 AI 数据/文字/HUD） |
| N6 | 用 Skill 代替 Gate | Skill 是知识，Gate 是硬约束 |
| N7 | 自动跳过用户确认点 | 可配置跳过，但 Gate 必须保留记录 |
| N8 | 无界重试 / 静默兜底 | 同一失败 2 次即升级或停止 |

### 0.3 不变量

| # | 不变量 | 检查点 |
|---|---|---|
| I1 | Director 只通过 typed tools 碰外部系统 | 工具注册表 + trace；禁止直接 fs / ffmpeg / 模型 SDK |
| I2 | 每轮只做一个动作 | trace 每个 `stepId` 只有一个 `toolCall` |
| I3 | 每轮重新 Observe，不假设上一步成功 | `plan.update` 前必须有一次 `project.get_state` 或工具结果 |
| I4 | 同一字段只有一个写入者 | 工具声明 `writes`；冲突直接 `REVISION_CONFLICT` |
| I5 | Artifact 不可变 | 写入产生新 revision；旧 revision 只读 |
| I6 | 昂贵动作先过前置 Gate | `render.video` 必须读到 `verify.stills.pass` |
| I7 | 错误必须结构化 | 失败返回 `code / message / path / expected / actual / retryable / suggestion / nextActions` |
| I8 | 预算不足停在工具边界 | 不在工具中途断；checkpoint 保存 plan + artifacts + 最近结果 |
| I9 | 所有决策可回放 | trace 记录 observe 摘要哈希、plan revision、工具入参哈希、输出 revision |
| I10 | 降级必须显式 | 降级写 warning + `acceptedWithWarnings`，不删 Issue |

### 0.4 术语

| 术语 | 定义 |
|---|---|
| Director | 唯一控制面 LLM；负责 Observe / Plan / Act / Replan |
| Tool | 有 schema、前置条件、副作用、成本、超时的能力单元 |
| Skill | Markdown playbook；提供阶段、门槛、决策表、失败 Playbook，不执行代码 |
| Artifact | 不可变中间产物；每次写入产生新 revision |
| Gate | 工具或运行时的硬检查；不通过就拒绝动作 |
| Issue | 评审/校验产出的结构化问题；带 `severity / path / suggestion` |
| Checkpoint | 可续跑的运行时快照；含 plan、artifact 指针、预算、最近工具结果 |
| Trace | 一次 run 的完整事件流；用于审计、回放、评测 |

---

## 1. Director 主循环

### 1.1 循环

```text
Observe → Plan → Act → Observe → Replan → …
```

| 阶段 | 输入 | 输出 | 允许的动作 | 失败处理 |
|---|---|---|---|---|
| Observe | `project.get_state()` | 紧凑状态：阶段、缺口、Issue、预算、最近结果 | 只读工具 | 读失败 → `TOOL_INTERNAL_ERROR`，2 次后停止 |
| Plan | 状态 + 当前 Skill | `plan.update(todos)`，3–8 步 | 只能写 plan | 计划不合法 → 运行时拒绝，要求重写 |
| Act | 当前 todo + 状态 | 一次工具调用 | 任意已注册工具，但受前置 Gate / 预算限制 | 返回统一错误结构 |
| Observe | 工具结果 | `summary / issues / metrics / nextActions / cost` | 只读 | 不假设成功，必须重读 |
| Replan | 新状态 | 更新 todo：继续 / 修复 / 回退 / 问用户 / 停止 | `plan.update` | 达到重规划上限 → `finish` 带失败报告 |

### 1.2 每轮约束

| # | 规则 | 判定 |
|---|---|---|
| R1 | 一轮只做一个工具调用 | trace 中 `step.toolCalls.length == 1` |
| R2 | 写动作前必须有一次 Observe | `plan.update` / 写工具前存在 `observe` 事件 |
| R3 | 同一工具 + 同一入参连续失败 2 次，禁止第 3 次重试 | trace 计数；第 3 次直接 `REPEATED_FAILURE` |
| R4 | `render.video` 前必须读到 `verify.stills` 的 `pass` | 运行时 Gate；否则 `STILL_GATE_REQUIRED` |
| R5 | `ask_user` 每阶段 ≤3 问 | 阶段计数器 |
| R6 | 计划最多 8 步、最少 3 步 | `plan.update` schema |
| R7 | 计划中同时只能有 1 个 `in_progress` | `plan.update` schema |
| R8 | 计划不得有环 | 运行时拓扑检查 |
| R9 | 不把大文本塞回上下文 | `project.get_state` 摘要 ≤ 2k tokens；artifact 细节按需切片 |
| R10 | 终止必须显式 | 只有 `finish`、预算停止、不可恢复错误三种终止 |

### 1.3 状态快照（`project.get_state`）

| 字段 | 内容 | 上限 |
|---|---|---|
| `projectId / stage` | 项目标识与当前阶段 | — |
| `artifacts[]` | `kind / latestRevision / status / updatedAt` | 每类 1 行 |
| `openGates[]` | 当前未过的 Gate | ≤ 5 |
| `issues[]` | 未解决 Issue 摘要：`id / severity / path / suggestion` | ≤ 20 条，按 severity 排序 |
| `budget` | 已用 / 上限 / 预估下一步成本 | 1 行 |
| `todos[]` | 当前计划：`id / title / status / gate` | ≤ 8 |
| `lastResult` | 最近工具：`ok / summary / nextActions` | ≤ 300 tokens |
| `capabilities` | 可用工具 / Skill 索引 | 每项 1 行 |

**规则：** 快照只给“决策所需”，不给全文；任何字段超限先截断并返回 `truncated: true` 与展开路径。

### 1.4 决策优先级

当多个 `nextActions` 都可行时，Director 按以下顺序选择：

| 优先级 | 条件 | 动作 |
|---|---|---|
| P0 | 预算/权限不足 | `ask_user` 或 `finish`，不继续烧钱 |
| P1 | 有 `error` 级 Issue 且可 patch | `artifact.patch` 或 `task.run(fixer)` |
| P2 | 缺前置 artifact | 补前置写工具 / compute 工具 |
| P3 | Gate 未过 | 执行 Gate 指定动作 |
| P4 | 用户确认点到期 | `ask_user` |
| P5 | 正常推进 | 当前 todo 的下一个动作 |
| P6 | 目标已达成 | `finish` |

### 1.5 终止条件

| 终止原因 | 触发 | 产物 |
|---|---|---|
| `completed` | `finish` 且 final Gate 通过 | 成片 + report + trace |
| `completed_with_warnings` | `finish` 且只有 warn | 成片 + `acceptedWithWarnings` |
| `budget_exhausted` | 下一动作预估超预算 | checkpoint + 续跑入口 |
| `permission_denied` | 权限/确认被拒 | 失败报告 |
| `unrecoverable` | 同一失败 2 次且无可修补路径 | 失败报告 + Issue 列表 |
| `user_cancelled` | 用户取消 | checkpoint（可恢复） |

---

## 2. 工具系统

### 2.1 分类

| 类别 | 例子 | 规则 |
|---|---|---|
| read | `project.get_state` / `artifact.get` / `spec.get` / `report.get` / `skill.list` / `skill.load` / `skill.read` | 默认放行；返回摘要或切片；不产生 revision |
| write | `brief.write` / `outline.write` / `script.write` / `beats.write` / `shotPlan.write` / `scenePlan.write` / `artifact.patch` | 只写自己 artifact；每次创建新 revision；必须带 `expectedRevision` 或 `parentRevision` |
| compute | `tts.synthesize` / `align.run` / `spec.resolve` / `spec.validate` / `render.storyboard` / `verify.stills` / `render.video` / `verify.video` / `mix.final` | 必须幂等/可缓存；成本可见；受前置 Gate 与预算约束 |
| delegate | `task.run(writer / storyboard / critic / fixer)` | 子 Agent 返回 artifact 或 Issue；不共享 Director 全部上下文；禁止递归 delegate >1 层 |
| interact | `plan.update` / `ask_user` / `finish` | 结构化；`ask_user` 每阶段 ≤3 问；`finish` 终止 run |

### 2.2 M1 工具注册表

> 工具名与 `design-v1.0.md` v1.5 §8.3 一致；`skill.load` 加载整份 Skill，`skill.read` 读取指定 section，`skill.list` 只返回索引。

#### read

| 工具 | 读什么 | 返回 | 成本 | 超时 |
|---|---|---|---|---|
| `project.get_state` | 项目状态、缺口、Issue、预算 | 紧凑快照 | 极低 | 2s |
| `artifact.get` | `kind / id / revision / slice` | 摘要或切片 | 低 | 5s |
| `spec.get` | `specId / revision` | Spec 摘要 + 指定章/镜 | 低 | 5s |
| `report.get` | `render / verify` report | 指标 + Issue 摘要 | 低 | 5s |
| `skill.list` | Skill 索引 | 每项一行描述 | 极低 | 2s |
| `skill.load` | 整份 Skill | Markdown（≤ 3k tokens） | 低 | 5s |
| `skill.read` | 指定 section | Markdown 切片 | 极低 | 2s |

#### write

| 工具 | 写入 | 前置 | 幂等键 | 超时 |
|---|---|---|---|---|
| `brief.write` | `brief` 新 revision | 用户输入或已确认编辑 | `contentHash(brief)` | 10s |
| `outline.write` | `outline` 新 revision | `brief` 最新 revision | `contentHash(outline + briefRev)` | 20s |
| `script.write` | `script` 新 revision | `outline` + `brief` | `contentHash(script + outlineRev)` | 30s |
| `beats.write` | `beats` 新 revision | `words` + `script` | `contentHash(beats + wordsRev)` | 30s |
| `shotPlan.write` | `shotPlan` 新 revision | `beats` | `contentHash(shotPlan + beatsRev)` | 30s |
| `scenePlan.write` | `scenePlan` 新 revision | `shotPlan` | `contentHash(scenePlan + shotPlanRev)` | 40s |
| `artifact.patch` | 目标 artifact 新 revision | `expectedRevision` 匹配、路径在白名单 | `contentHash(patch + baseRev)` | 15s |

#### compute

| 工具 | 输入 | 输出 | 前置 Gate | 幂等/缓存 | 超时 |
|---|---|---|---|---|---|
| `tts.synthesize` | `script` + `voice` | 章音频 + `segments` | script artifact | `segmentKey = sha256(text + voiceVersion + 参数)` | 300s |
| `align.run` | 章音频 + `segments` | `words[]` | 章音频 + segments | 同一音频 + 文本 → 同结果 | 300s |
| `spec.resolve` | `scenePlan` + `words` | 帧号投影 | scenePlan + words | 纯函数 | 10s |
| `spec.validate` | Spec | `Issue[]` + 是否可渲染 | Spec 存在 | 纯函数 | 10s |
| `render.storyboard` | 已验证 Spec | 每镜 3 still + manifest | `spec.validate` pass | `propsHash` 缓存 | 120s |
| `verify.stills` | storyboard manifest | `VerifyReport(stage=still)` | still manifest | `stillsHash` | 120s |
| `render.video` | 通过静帧门的 Spec | 逐镜/章 mp4 | `verify.stills` pass | `shotPropsHash` | 600s |
| `verify.video` | 章成片 | `VerifyReport(stage=video)` | render manifest | `videoHash` | 300s |
| `mix.final` | 所有章成片 + BGM | `final.mp4` | 所有章 render + verify | `chaptersHash + audioHash` | 180s |

#### delegate / interact

| 工具 | 参数 | 返回 | 前置 | 超时 |
|---|---|---|---|---|
| `task.run(writer)` | brief/outline 切片 | `script` 候选 artifact | `video-production` 已加载 | 120s |
| `task.run(storyboard)` | beats + shotPlan 切片 | `scenePlan` 候选 | `motion-director` 已加载 | 120s |
| `task.run(critic)` | stills / video + 规则 | `Issue[]` | `motion-critic` 已加载 | 120s |
| `task.run(fixer)` | Issue + 最小单元 | patch 候选 | `repair` 已加载 | 120s |
| `plan.update` | 3–8 个 todo | 新 plan revision | 最近一次 Observe | 5s |
| `ask_user` | 问题 + 2 选项 + 建议 | 用户选择 | 当前阶段问题数 <3 | 阻塞（默认 24h） |
| `finish` | 结论 + 产物 + warnings | 终止 run | final Gate 通过或显式失败 | 5s |

### 2.3 工具契约

每个工具必须在注册表中声明以下字段；缺一即 `TOOL_CONTRACT_INVALID`，不允许上线。

| 字段 | 必填 | 含义 | 检查 |
|---|---|---|---|
| `inputSchema` | 是 | 入参结构；strict，未知字段拒绝 | 运行时校验；失败 `INPUT_SCHEMA_INVALID` |
| `outputSchema` | 是 | 成功返回结构 | 运行时校验；失败 `OUTPUT_SCHEMA_INVALID` |
| `preconditions` | 是 | 需要的 artifact / Gate / 权限 / revision | 调用前检查；失败 `PRECONDITION_FAILED` |
| `sideEffects` | 是 | 写哪些 artifact / 文件 / 外部状态 | 必须与 `writes` 一致 |
| `cost` | 是 | `llmTokens / gpuSeconds / frames / wallMs` 预估值 | 调用前预算检查 |
| `idempotency` | 是 | 幂等键与缓存策略 | 同键重复调用不产生第二次副作用/扣费 |
| `permissions` | 是 | 所需角色/确认/额度 | 不足 `PERMISSION_DENIED` |
| `timeout` | 是 | 软超时与硬超时 | 超时 `TIMEOUT`，可重试标记按工具定 |

补充约束：

| # | 规则 | 判定 |
|---|---|---|
| T1 | 写工具必须声明唯一 `writes` 路径 | 两个工具写同一路径 → 注册失败 |
| T2 | 写工具必须带 `expectedRevision` 或 `parentRevision` | 防止覆盖别人新 revision |
| T3 | compute 工具必须声明缓存键 | 无缓存键 → 不允许进 M1 |
| T4 | 昂贵工具必须声明 `cost.reservation` | 预算不足在调用前拒绝 |
| T5 | 工具不得返回整篇大文本 | 返回 `summary + artifacts + nextActions`；细节走 `artifact.get` |
| T6 | 工具不得修改其他工具产物 | 跨 artifact 写入 → `PERMISSION_DENIED` |
| T7 | 工具错误不得吞异常 | 必须返回统一错误结构或抛出可映射异常 |

### 2.4 统一返回

成功返回：

| 字段 | 含义 | 必填 |
|---|---|---|
| `ok` | `true` | 是 |
| `summary` | ≤ 300 tokens 的人读摘要 | 是 |
| `artifacts` | `kind / id / revision / hash` | 是（compute 可空） |
| `issues` | 本次产生或仍然存在的 Issue | 否 |
| `metrics` | 成本、耗时、帧数、token 等 | 是 |
| `nextActions` | 建议的下一步工具与理由 | 是 |
| `warnings` | 非阻断问题 | 否 |
| `acceptedWithWarnings` | 是否带警告接受 | 否 |

### 2.5 错误结构

失败返回必须包含以下 8 个字段：

| 字段 | 类型 | 含义 | 示例 |
|---|---|---|---|
| `code` | string | 机器可读错误码，大写下划线 | `SCENE_NO_ANCHOR` |
| `message` | string | 人读一句话 | `sh07 没有合格视觉锚点` |
| `path` | string | 最小定位路径 | `chapters[0].shots[6].scene` |
| `expected` | string | 期望值/规则 | `至少 1 个非文字层，面积 ≥ 6% 安全区` |
| `actual` | string | 实际值 | `只有 text 图层` |
| `retryable` | boolean | 原样重试是否有意义 | `false` |
| `suggestion` | string | 一条可执行修复建议 | `加 ≥3 个形状组或 diagram 锚点` |
| `nextActions` | string[] | 建议的工具动作，按优先级 | `["patch scene sh07", "rerun spec.validate"]` |

示例：

```json
{
  "ok": false,
  "code": "SCENE_NO_ANCHOR",
  "message": "sh07 没有合格视觉锚点",
  "path": "chapters[0].shots[6].scene",
  "expected": "至少 1 个非文字层，面积 ≥ 6% 安全区",
  "actual": "只有 text 图层",
  "retryable": false,
  "suggestion": "加 process 的节点+箭头，或 hero-statement 的圆环/大号数字",
  "nextActions": ["patch scene sh07", "rerun spec.validate"]
}
```

#### 错误码目录（M1）

| code | 含义 | retryable | 典型 nextActions |
|---|---|---|---|
| `INPUT_SCHEMA_INVALID` | 入参不符合 schema | 否 | 修正入参 |
| `OUTPUT_SCHEMA_INVALID` | 工具输出不符合 schema | 是（1 次） | 重试 / 报工具缺陷 |
| `PRECONDITION_FAILED` | 缺 artifact / Gate 未过 | 否 | 补前置 |
| `PERMISSION_DENIED` | 权限/确认/预算不足 | 否 | `ask_user` |
| `REVISION_CONFLICT` | 基于旧 revision 写入 | 是 | 重新读取后重试 |
| `BUDGET_EXCEEDED` | 预估超预算 | 否 | 停止 + checkpoint |
| `TIMEOUT` | 超过硬超时 | 视工具 | 重试或降级 |
| `TOOL_INTERNAL_ERROR` | 工具内部异常 | 是（1 次） | 重试 / 报缺陷 |
| `REPEATED_FAILURE` | 同工具同入参连续失败 2 次 | 否 | 重规划 / 问用户 |
| `SCENE_NO_ANCHOR` | 镜头无合格视觉锚点 | 否 | patch scene |
| `SCENE_UNKNOWN_BLOCK` | 未知 block | 否 | 改用 M1 block |
| `SCENE_UNKNOWN_SLOT` | 未知槽位 | 否 | 查 block manifest |
| `SCENE_UNKNOWN_PRESET` | 未知运动/转场预设 | 否 | 改用已注册预设 |
| `SCENE_PURE_TEXT` | 纯文字镜头 | 否 | 加非文字层 |
| `STILL_GATE_REQUIRED` | 未过静帧门就渲染 | 否 | 先 `verify.stills` |
| `STILL_GATE_FAILED` | 静帧门 error | 否 | 修 / 降级 |
| `VERIFY_BLOCKED` | 成片评审 error | 否 | 修 / 拒绝交付 |
| `DATA_UNVERIFIED` | 图表数据无来源 | 否 | 补来源或改 block |
| `ASSET_NOT_AUTHORIZED` | 图片/BGM 未授权 | 否 | 换素材或移除 |
| `UNRECOVERABLE` | 无可行修复路径 | 否 | `finish` 失败报告 |

### 2.6 权限与确认

| 动作 | 默认权限 | 需要确认 |
|---|---|---|
| read | 自动 | 否 |
| write 自己的 artifact | 自动 | 否 |
| write 其他 artifact | 禁止 | 需 owner 工具 |
| `tts.synthesize` / `align.run` | 自动（在预算内） | 否 |
| `render.storyboard` / `verify.stills` | 自动（在预算内） | 否 |
| `render.video` | 前置 Gate + 预算 | 首次或超单次上限时确认 |
| `mix.final` / 导出 | 前置 Gate | final 确认点 |
| `ask_user` | 自动 | 每阶段 ≤3 问 |
| `finish` | 自动 | final 确认点可配置 |

---

## 3. Skill 系统

### 3.1 Skill 是什么 / 不是什么

| 是 | 不是 |
|---|---|
| Markdown playbook：阶段、门槛、决策表、失败 Playbook | 代码 / 可执行脚本 |
| 可版本化、可 lint、可评测的知识包 | 新 DAG / 固定节点图 |
| 由 registry 生成“工具速查 / block 目录” | 手写第二份工具或 block 清单 |
| 告诉 Agent“何时该看什么” | 替 Agent 做决定 |

### 3.2 M1 四个 Skill

| Skill | 触发 | 输入 | 输出/作用 | 关键 section |
|---|---|---|---|---|
| `video-production` | 任何视频任务开始 | 用户 brief | 端到端阶段、Gate、决策表、失败 Playbook | stages / gates / failure-playbook |
| `motion-director` | 进入视觉计划 | words + beats + shotPlan | Beat→Shot→Scene、6 个 M1 block、锚点规则、反模式 | beats / blocks / anchors / anti-patterns |
| `motion-critic` | 看 still / 看成片 | stills / video + 规则 | 六维评审、Issue 分级、修复建议 | still-checks / video-checks / severity |
| `repair` | 有具体 Issue | Issue + 最小单元 | 最小 patch 规则、降级策略 | patch-rules / fallback / stop |

> `render-ops` / `script-room` / `reference-lab` 不在 M1 默认加载；需要时由 `skill.list` 发现，M2 再评估是否纳入常驻。

### 3.3 frontmatter

每份 Skill 开头必须是 YAML frontmatter；缺字段 lint 失败。

| 字段 | 必填 | 含义 | 约束 |
|---|---|---|---|
| `name` | 是 | Skill 名，与目录一致 | `kebab-case`；M1 四选一 |
| `version` | 是 | 语义版本 | `MAJOR.MINOR.PATCH` |
| `status` | 是 | `draft / active / deprecated` | M1 只用 `active` |
| `description` | 是 | 一行描述，进 `skill.list` | ≤ 80 字 |
| `triggers` | 是 | 何时加载 | 3–8 个短语 |
| `requires` | 否 | 依赖的 Skill / artifact / 工具 | 不得形成环 |
| `stages` | 是 | 覆盖阶段 | 与 `video-production` 阶段名一致 |
| `gates` | 是 | 本 Skill 涉及的 Gate | 只能引用已注册 Gate |
| `maxContextTokens` | 是 | 整份加载上限 | 默认 3000；M1 实测后校准 |
| `compatible` | 是 | 兼容的 spec / visual 版本 | 如 `spec:0.4.x`、`visual:1.0.x` |
| `owner` | 是 | 维护者 | 目录 owner |
| `updatedAt` | 是 | 最后更新日 | `YYYY-MM-DD` |

### 3.4 加载策略

| 级别 | 内容 | 何时加载 | 预算 |
|---|---|---|---|
| L0 索引 | `skill.list`：name + description + triggers | 每轮可见 | 每项 ≤ 20 tokens |
| L1 全文 | `skill.load(name)` | 开始该阶段时 | ≤ 3k tokens（M1 实测后校准） |
| L2 切片 | `skill.read(name, section)` | 需要细节时 | ≤ 800 tokens |
| L3 示例 | `skill.read(name, "examples")` | 需要模仿或排障时 | ≤ 1.2k tokens |

规则：

| # | 规则 | 判定 |
|---|---|---|
| S1 | 系统提示只强制要求“开始视频任务前加载 `video-production`” | 系统提示文本检查 |
| S2 | 同一时间最多 2 个 Skill 在 context | trace 记录 activeSkills |
| S3 | 子 Agent 只加载自己的 Skill，不继承 Director 全文 | delegate 输入检查 |
| S4 | 细节优先 `skill.read`，不整份反复加载 | trace 中 `skill.load` 次数 ≤ 阶段数 |
| S5 | Skill 不得写死工具清单 | lint：工具速查 section 必须标“由 registry 生成” |
| S6 | Skill 不得写帧号/毫秒/采样点 | lint：禁止 `\d+ms`、`frame \d+` 等模式（示例除外） |
| S7 | Skill 不得写成 DAG | lint：禁止 `edge:` / `next_node:` / 固定节点表 |

### 3.5 Skill 结构

| # | section | 必填 | 内容 |
|---|---|---|---|
| 1 | 目标与非目标 | 是 | 这个 Skill 解决什么、不解决什么 |
| 2 | 输入 / 输出 | 是 | 需要哪些 artifact，产出什么 |
| 3 | 工作流 | 是 | 阶段 + 入口 + 出口 + 门槛；**不写固定边** |
| 4 | 决策表 | 是 | 条件 → 动作 → 失败处理 |
| 5 | 质量门槛 | 是 | 可测阈值；引用 Gate ID |
| 6 | 反模式 | 是 | 至少 5 条，带判定方法 |
| 7 | 失败 Playbook | 是 | 错误码 → 修复动作 → 停止条件 |
| 8 | 完整示例 | 是 | 一条 60–90s 的走查 |
| 9 | 工具速查 | 是 | 由 registry 生成，不手写 |

### 3.6 lint

| ID | 规则 | 级别 |
|---|---|---|
| SKILL-01 | frontmatter 字段齐全且类型正确 | error |
| SKILL-02 | `name` 与目录/索引一致 | error |
| SKILL-03 | `version` 合法且单调 | error |
| SKILL-04 | 必填 9 个 section 齐全 | error |
| SKILL-05 | 不含固定 DAG 边/节点表 | error |
| SKILL-06 | 工具速查标注“registry 生成” | error |
| SKILL-07 | 不含未注册工具 / block / Gate 名 | error |
| SKILL-08 | 阈值与 `visual-system-v1.0.md` 一致 | error |
| SKILL-09 | 不含帧号、毫秒、采样点写入指令 | error |
| SKILL-10 | 决策表至少 1 张，失败 Playbook 至少 5 条 | warn |
| SKILL-11 | 完整示例覆盖 60–90s | warn |
| SKILL-12 | 全文 ≤ `maxContextTokens` | error |

### 3.7 版本与评测

| 项 | 规则 |
|---|---|
| 版本 | `MAJOR` 改阶段/Gate/不兼容决策；`MINOR` 加决策表/反模式；`PATCH` 改措辞 |
| 兼容 | frontmatter `compatible` 必须覆盖当前 spec / visual 版本 |
| 固定 | trace 记录 `skillName@version`；回放用同一版本 |
| 弃用 | `status: deprecated` + 迁移说明；不删除旧文件 |
| 评测 | 每个 Skill 至少 3 个 golden task；A/B 比首次通过率、工具调用数、成本 |
| 回归 | 新版本在 golden task 上不得让通过率下降 >5 个百分点（M1 实测后校准） |

---

## 4. Artifact 与上下文

### 4.1 Artifact 清单

| Artifact | 内容 | 写入者 | 进 Spec | 默认保留 |
|---|---|---|---|---|
| `brief` | 需求、时长、口吻、受众 | `brief.write` / `ask_user` | 部分 | 90 天 |
| `outline` | 章节与要点 | `outline.write` | 否 | 90 天 |
| `script` | 稿件、段 | `script.write` | ✅ `chapters[].script` | 90 天 |
| `words` | 段账本 + 词流 | `align.run` | ✅ `measurement` | 90 天 |
| `beats` | 8 类 beat + 词区间 | `beats.write` | ❌ | 90 天 |
| `shotPlan` | 视觉载体 / block / textRole / atWord | `shotPlan.write` | 元数据 | 90 天 |
| `scenePlan` | block + 槽位 + 图层 + 运动预设 | `scenePlan.write` | ✅ `shots[].scene` | 90 天 |
| `spec` | 唯一渲染契约 | `spec.resolve` / `artifact.patch` | ✅ | 90 天 |
| `render` | 逐镜/章/成片 manifest | `render.*` / `mix.final` | 只读 | 7 天（成片 90 天） |
| `verify` | Issue[] + 指标 | `verify.*` | 只读 | 90 天 |
| `plan` | todo 历史 | `plan.update` | 回放 | 90 天 |
| `trace` | 工具调用、成本、Gate | 运行时 | 回放 | 90 天 |

### 4.2 revision 规则

| # | 规则 | 判定 |
|---|---|---|
| A1 | Artifact 不可变；写入产生新 revision | 旧 revision hash 不变 |
| A2 | revision 单调递增，从 1 开始 | `r(n+1) > r(n)` |
| A3 | 每次 revision 带 `parentRevision`、`contentHash`、`toolCallId`、`createdAt` | schema 校验 |
| A4 | 写入必须带 `expectedRevision` 或 `parentRevision` | 不匹配 → `REVISION_CONFLICT` |
| A5 | 同一字段只有一个写入者 | 工具 `writes` 唯一 |
| A6 | 删除只做 tombstone，不物理删 | 保留审计链 |
| A7 | Spec revision 与源 artifact revision 可追溯 | trace 记录来源 |

### 4.3 摘要与切片

| 场景 | 默认返回 | 展开方式 |
|---|---|---|
| 状态 | `project.get_state` 紧凑快照 | 按 gate / artifact 展开 |
| 稿件 | 前 3 段 + 总字数 + 段数 | `artifact.get(script, slice)` |
| 词流 | 章首/章尾 + 词数 + 异常字 | `artifact.get(words, shotRange)` |
| beats | 每 beat 1 行：`type / wordRange / claim` | `artifact.get(beats, chapter)` |
| shotPlan | 每镜 1 行：`id / block / textRole / atWord` | 按 shotId 展开 |
| scenePlan | 每镜 1 行：`archetype / layers / anchor` | 按 shotId 展开 |
| Spec | 摘要 + 校验结论 | `spec.get(slice)` |
| Issue | 只给 `error` + 前 10 条 `warn` | 按 severity / path 展开 |

### 4.4 上下文装配优先级

| 优先级 | 内容 | 预算 |
|---|---|---|
| P0 | 系统规则 + 当前阶段 Gate | 固定 |
| P1 | 当前 Skill 的 L1/L2 | ≤ 2k tokens |
| P2 | `project.get_state` 快照 | ≤ 2k tokens |
| P3 | 当前 artifact 切片 | ≤ 1.5k tokens |
| P4 | 未解决 Issue 摘要 | ≤ 500 tokens |
| P5 | 最近工具结果 | ≤ 500 tokens |
| P6 | 示例 / 历史（仅在需要时） | ≤ 1k tokens |

规则：

| # | 规则 |
|---|---|
| C1 | 10 分钟视频按章切片，禁止整篇注入 |
| C2 | 大文本先摘要，再按需展开；摘要必须可定位到 revision |
| C3 | 同一内容不重复注入；用 `revision + slice` 去重 |
| C4 | 超预算先丢 P6，再丢 P5，不丢 P0–P2 |
| C5 | 子 Agent 只拿任务切片，不拿 Director 全文 |

---

## 5. 计划与重规划

### 5.1 todo schema

| 字段 | 必填 | 含义 | 约束 |
|---|---|---|---|
| `id` | 是 | 稳定 id | `t01`… |
| `title` | 是 | 用户可见的一步 | ≤ 40 字 |
| `status` | 是 | `pending / in_progress / done / blocked / dropped` | 同时 1 个 `in_progress` |
| `dependsOn` | 否 | 前置 todo id | 不得成环 |
| `gate` | 否 | 完成前必须过的 Gate | 已注册 Gate |
| `artifact` | 否 | 产出/修改的 artifact | 合法 kind |
| `acceptance` | 是 | 可测完成条件 | 一句话 + 判定方式 |
| `attempts` | 是 | 已尝试次数 | 默认 0；≤2 |
| `maxAttempts` | 是 | 最大尝试 | 默认 2 |

### 5.2 计划规则

| # | 规则 | 判定 |
|---|---|---|
| PL1 | 每次 `plan.update` 3–8 步 | schema |
| PL2 | 只允许一个 `in_progress` | schema |
| PL3 | 不得有环、不得有悬空 `dependsOn` | 运行时检查 |
| PL4 | 计划变更只做 diff，不重写已完成项 | trace 对比 |
| PL5 | 每个 todo 必须有 `acceptance` | schema |
| PL6 | 同一 todo 最多 2 次尝试 | 计数器 |
| PL7 | 计划不能替代 Gate | Gate 仍由运行时检查 |

### 5.3 重规划触发

| 触发 | 条件 | 默认动作 |
|---|---|---|
| 新 `error` Issue | `verify.stills` / `spec.validate` 返回 error | 插入修复 todo |
| Gate 失败 | 前置不满足 | 补前置或改计划 |
| 同一失败 2 次 | `REPEATED_FAILURE` | 停止重试，改路径或 `ask_user` |
| 用户编辑 | brief/outline/storyboard 被改 | 标记受影响 artifact 为 stale |
| 预算变化 | 剩余预算 < 下一步预估 | 降级/停止/问用户 |
| 新信息 | 用户补充数据/图片 | 更新 brief，重算受影响范围 |
| 计划漂移 | 实际步骤与计划偏差 >2 步 | 重写剩余 todo |

### 5.4 重规划上限

| 项 | 默认 | 说明 |
|---|---|---|
| 最大重规划次数 | 6（M1 实测后校准） | 超过则 `finish` 带失败报告 |
| 最大步数 | 80 | 与设计 §8.7 一致 |
| 最大工具调用 | 120 | 含重试 |
| 最大 LLM 调用 | 160 | 含子 Agent |
| 最大修复轮数 | 3 | 全片；单镜 ≤2 |

---

## 6. 质量门与确认点

### 6.1 硬 Gate

| 动作 | 前置 Gate | 失败码 |
|---|---|---|
| `tts.synthesize` | `script` artifact 存在且通过字数/数字规则 | `PRECONDITION_FAILED` |
| `align.run` | 章音频 + segments 完整 | `PRECONDITION_FAILED` |
| `beats.write` | `words` 存在且五条恒等式绿 | `PRECONDITION_FAILED` |
| `shotPlan.write` | `beats` 存在且每 beat 有 `visualClaim` | `PRECONDITION_FAILED` |
| `scenePlan.write` | `shotPlan` 存在且 1 主 beat = 1 镜 | `PRECONDITION_FAILED` |
| `spec.validate` | `scenePlan` + `spec.resolve` 完成 | `SCENE_*` |
| `render.storyboard` | `spec.validate` 无 error | `PRECONDITION_FAILED` |
| `verify.stills` | storyboard manifest 完整（每镜 3 still） | `PRECONDITION_FAILED` |
| `render.video` | `verify.stills` 全部 pass（或仅 warn） | `STILL_GATE_REQUIRED` |
| `mix.final` | 所有章 `render.video` + `verify.video` | `VERIFY_BLOCKED` |
| `finish` | final 确认或自动验收通过 | `PRECONDITION_FAILED` |

### 6.2 用户确认点

| 点 | 用户看到 | 可跳过 | 默认问题数 |
|---|---|---|---|
| ① brief | 摘要 + 时长/口吻/受众 + 2 个选项 | 可配置 | ≤3 |
| ② outline | 章节 + 要点 + 时长分配 | 可配置 | ≤3 |
| ③ storyboard | 每镜 3 张静帧 + Issue + 预计渲染成本 | 不建议跳过 | ≤3 |
| ④ final | 预览 + 评审结论 + 下载 | 可配置 | ≤3 |

### 6.3 `ask_user` 结构

| 字段 | 必填 | 约束 |
|---|---|---|
| `question` | 是 | 一句话，≤ 80 字 |
| `options` | 是 | 恰好 2 个具体选项；不含“你定” |
| `default` | 是 | 必须是 2 个选项之一 |
| `impact` | 是 | 选择影响哪些 artifact / 成本 |
| `stage` | 是 | brief / outline / storyboard / final |
| `allowFreeform` | 否 | 默认 true |

规则：每阶段 ≤3 问；用户不答则用 `default`，并在 trace 记 `answeredBy: default`；不得用开放问题代替结构化选项。

### 6.4 Gate 结果对象

| 字段 | 含义 |
|---|---|
| `gateId` | Gate 标识 |
| `stage` | still / video / final |
| `pass` | 是否通过 |
| `errors[]` | 阻断项 |
| `warns[]` | 记录项 |
| `acceptedWithWarnings` | 是否带警告接受 |
| `evidence` | still/video 路径、指标、Issue id |
| `nextActions` | 通过后/失败后的建议动作 |

---

## 7. 预算、停止、trace、回放

### 7.1 预算

与设计 §8.7 一致：

| 维度 | 上限 |
|---|---|
| `maxSteps` | 80 |
| `maxToolCalls` | 120 |
| `maxLlmCalls` | 160 |
| `maxTtsSeconds` | 700 |
| `maxRenderFrames` | 20000 |
| `maxFixes` | 3 |
| `maxWallTimeMin` | 45 |

规则：

| # | 规则 |
|---|---|
| B1 | 每次工具调用前做预算预检；预估超限则不调用 |
| B2 | 预算不足停在“下一个工具调用之前”，保存 checkpoint |
| B3 | 系统重试不计费，记 `platformCost` |
| B4 | 每个确认点显示预估消耗与剩余额度 |
| B5 | 单次用户可设上限；超上限需确认 |
| B6 | TTS / 渲染记录 GPU 秒与帧数，不参与 token 计费 |

### 7.2 停止条件

| 停止 | 判定 | 产物 |
|---|---|---|
| 正常完成 | final Gate pass | 成片 + report |
| 带警告完成 | 只有 warn | 成片 + `acceptedWithWarnings` |
| 预算停止 | 下一动作预估超限 | checkpoint + 续跑入口 |
| 重复失败 | 同工具同入参 2 次 | 失败报告 + nextActions |
| 权限/确认拒绝 | 用户拒绝 | 失败报告 |
| 超时 | `maxWallTimeMin` | checkpoint |
| 不可恢复 | 无可行修复 | 失败报告 |

### 7.3 trace 记录

每个 step 至少记录：

| 字段 | 含义 |
|---|---|
| `traceId / runId / stepId` | 定位 |
| `loopIndex` | 第几轮 Observe→Replan |
| `observeHash` | 状态快照哈希 |
| `planRevision` | 当前计划 revision |
| `tool` | 工具名 |
| `inputHash` | 入参哈希（不存敏感全文） |
| `preconditions` | 前置检查结果 |
| `result` | `ok / errorCode` |
| `artifacts` | 产生的 revision |
| `cost` | tokens / gpu / frames / wallMs |
| `gate` | 涉及的 Gate 与结论 |
| `model / skillVersions` | 模型与 Skill 版本 |
| `timestamp` | 时间 |

### 7.4 回放

| 模式 | 用途 | 输入 | 保证 |
|---|---|---|---|
| audit | 审计一次 run | trace + artifact revisions | 重建工具序列、成本、Gate 结论 |
| fork | 从某步换路径 | trace 到 step + 新指令 | 保留之前产物，之后重跑 |
| regression | 回归评测 | golden task + 固定版本 | 比较通过率/成本/Issue 数 |

回放边界：

| 能复现 | 不能复现 |
|---|---|
| 工具序列、入参、Gate 结论 | LLM 逐字输出（除非固定 seed/模型） |
| artifact 内容（按 revision 读） | 用户实时交互 |
| 成片（同 Spec + 同音频 + 同渲染版本） | 不同渲染版本下的像素级一致（需逐帧比对） |

---

## 8. 从 LangGraph 迁移的四阶段

| 阶段 | 做什么 | 入口 | 出口 | 回滚 |
|---|---|---|---|---|
| Phase 1 | 旧节点包成能力工具；加 Director loop；写 `video-production` | 现有 14 节点图可跑 | Director 能按工具完成一次 intake→script | 关闭 loop，走旧图 |
| Phase 2 | 拆 `shots` → `beats / shotPlan / scenePlan`；加 `render.storyboard` + `verify.stills` | Phase 1 稳定 | 一次单章走到静帧门 | 回退到旧 `shots` 节点 |
| Phase 3 | 加 `writer / storyboard / critic / fixer` 子 Agent 与 Skill | Phase 2 静帧门可用 | 子 Agent 能产出 artifact / Issue | 关闭 delegate，Director 自己调工具 |
| Phase 4 | memory、golden tasks、Skill A/B、章节并行 | Phase 3 稳定 | 评测与并行上线 | 关闭 memory / 并行开关 |

### 8.1 旧节点 → 新工具映射

| 旧节点 | 新工具 | 迁移注意 |
|---|---|---|
| `intake` | `brief.write` + `ask_user` | 写 artifact 与问用户分开 |
| `confirmBrief` | `ask_user` + Gate | 不再固定 interrupt |
| `outline` | `outline.write` | 独立 artifact |
| `confirmOutline` | `ask_user` + Gate | 同上 |
| `script` | `script.write` | 独立 artifact |
| `split` + `synth` + `concat` | `tts.synthesize` | 合并为一个能力，内部记账 |
| `align` | `align.run` | 逐段 WhisperX；`partial` 直接失败 |
| `shots` | `beats.write` / `shotPlan.write` / `scenePlan.write` | 拆三层，不 1:1 包 |
| `resolve` | `spec.resolve` | 锚点 → 帧 |
| `validate` | `spec.validate` | 五条恒等式 + schema |
| `render` | `render.storyboard` / `render.video` | 便宜静帧 / 昂贵成片分开 |
| `critique` | `verify.stills` / `verify.video` + `task.run(critic)` | 机检 + VLM |
| `fix` | `task.run(fixer)` + `artifact.patch` | 最小 patch |
| `confirm` | `ask_user` + Gate | 不再固定 interrupt |

### 8.2 迁移规则

| # | 规则 |
|---|---|
| M1 | 旧图保留为 fallback，不删除；新 loop 通过 feature flag 切换 |
| M2 | 双跑期只允许一个写入者；shadow 模式只读旧图结果，不写 artifact |
| M3 | 每次迁移阶段先跑 golden tasks，再切默认 |
| M4 | 旧节点输出必须映射到统一返回结构，不允许两套错误格式 |
| M5 | 迁移不改变 Spec 语义；字段/版本变更单独走 Spec 迁移 |

---

## 9. M1 验收清单

| # | 验收项 | 测试方法 | 通过标准 | 证据 |
|---|---|---|---|---|
| A-01 | 端到端单章 | 一条 60–90s brief 跑完 | brief→export 全链路完成 | trace + final.mp4 |
| A-02 | 纯文字 0 | `verify.stills` + `verify.video` | 纯文字镜头数 = 0 | report |
| A-03 | 静帧门 | 每镜 3 still | `verify.stills` 先于 `render.video` | trace 顺序 |
| A-04 | 静帧门首次通过率 | 3 条片统计 | ≥ 80%；红线 < 60%（M1 实测后校准） | report |
| A-05 | 修复上限 | 注入 1 个无锚点镜头 | ≤2 轮修复或安全 block 降级 | trace |
| A-06 | 工具契约 | 注册表逐项检查 | 8 字段齐全；无缺失 | registry 导出 |
| A-07 | 错误结构 | 触发 3 类错误 | 8 字段齐全、`nextActions` 可执行 | 测试记录 |
| A-08 | Artifact 不可变 | 连续写同一 artifact | 旧 revision hash 不变 | artifact store |
| A-09 | 单写入者 | 两个工具写同一路径 | 注册失败 / 冲突拒绝 | 注册表测试 |
| A-10 | 预算停止 | 人为压低预算 | 停在工具前，checkpoint 可续跑 | trace |
| A-11 | 重复失败 | 同一失败注入 2 次 | 第 3 次不重试，转重规划 | trace |
| A-12 | 确认点 | 走 brief/outline/storyboard/final | 每点结构化、≤3 问 | 会话记录 |
| A-13 | Skill lint | 跑 4 个 Skill | 12 条 lint 全绿 | lint 报告 |
| A-14 | Skill 渐进披露 | 统计 context | 同时 ≤2 个；细节走 `skill.read` | trace |
| A-15 | trace 完整 | 检查一步 | 含 observe/plan/tool/cost/gate | trace |
| A-16 | 回放 audit | 用 trace 重放 | 工具序列与 Gate 结论一致 | 回放报告 |
| A-17 | 迁移回滚 | 关闭新 loop | 旧图仍能跑通 intake→script | 回归记录 |
| A-18 | 工具调用数 | 60s 片统计 | ≤25 次（M1 实测后校准） | trace |
| A-19 | 上下文上限 | 统计注入 | 每轮 ≤8k tokens（M1 实测后校准） | trace |
| A-20 | 降级显式 | 触发安全 block | 写 warning + `acceptedWithWarnings` | report |

---

## 10. M1 契约冻结清单

> 2026-12-05 决策：16:9 放 M2（决策 1A）；`docs/agent-runtime-v1.0.md` 纳入 `.gitignore` 例外（决策 2A），不再使用 `git add -f`。
> 以下 5 个契约在 M1 期间冻结；跨 worktree 任何一方要改，必须先改设计文档 + 本文 + `ISSUE.md`，不允许私改。

| # | 契约 | 冻结内容 | 唯一来源 | Owner | 验收 |
|---|---|---|---|---|---|
| F1 | SpecPatch 白名单 | 允许 `shots[].scene.*` + `intent / beatType / visualClaim / textRole`；仍禁止帧号、毫秒、samples、`startFrame / durationInFrames` | `packages/spec/src/patch.ts` | 地基 Agent | patch 测试：允许路径通过，时间字段拒绝 |
| F2 | Scene archetype 枚举 | 10 个 block：M1 渲染 6 个（hero / stat / split / list / data-chart / title-card），M2 再加 4 个（process / diagram / image-focus / quote）；未知 block 直接失败 | `packages/render/src/kit/types.ts` + registry | 渲染 Agent | manifest 含 `anchorSlots`；6 block golden |
| F3 | 视觉锚点规则 | 单层 ≥6% 安全区，或 chart/image，或 ≥3 形状/箭头合计 ≥6%；1px 装饰、背景、字幕、单独 logo 不算 | `packages/render/docs/visual-system-v1.0.md` §3 | 渲染 + 评审 | `verify.stills` 硬规则 |
| F4 | Issue Schema | `stage: "still" 或 "video"`；`layerId?`；保留 `shotId / timeMs / severity / rule / suggestion / evidenceFrame` | `packages/verify/src/types.ts` | 评审 Agent | 类型测试 + still 报告 |
| F5 | 工具 / Artifact 名称 | `beats.write` / `shotPlan.write` / `scenePlan.write` / `render.storyboard` / `verify.stills`；Artifact `beats / shotPlan / scenePlan` | `docs/agent-runtime-v1.0.md` §2 / §4 | Agent Runtime | registry + Skill lint 名称一致 |

> 依赖顺序：F1/F2/F5 先冻结，F3/F4 随静帧门一起验收；任何名称变更都必须同步 `motion-director` / `motion-critic` / `repair` 三个 Skill。

**执行波次（与冲突清单一致）：**

| Wave | 内容 | 关键路径 |
|---|---|---|
| Wave 1 | Spec 0.4（冲突 1–3） | `version.ts` + `chapter.ts` + `patch.ts` + 迁移测试 |
| Wave 2 | Agent Runtime（冲突 8）+ 渲染 scene 链路（4–6）+ 评审规则骨架（10 前半） | Spec → `specToProps(scene)` → 6 block golden |
| Wave 3 | Agent Generation（9）+ `verify.stills`（10）+ 前端（11） | beats / shotPlan / scenePlan → still gate → 同一 `SceneRenderer` |
| Wave 4 | 评测 + 集成回归 | golden tasks + 端到端 60–90s |

> 关键路径：**Spec 0.4 → Runtime → Generation → Eval**；渲染 6 blocks → `verify.stills` 并行汇入 Wave 3。

---

## 附：与现有代码的迁移冲突（摘要）

> 逐条文件与行号见交付说明；这里只列运行时视角的冲突，详细清单以交付回复为准。

| # | 现状 | 目标 | 处理 |
|---|---|---|---|
| X1 | `apps/agent/src/graph.ts` 固定 14 节点 LangGraph | Director loop | Phase 1 包工具，旧图保留 fallback |
| X2 | `apps/agent/src/state.ts` 以 LangGraph Annotation 为状态 | Artifact store + plan + trace | Phase 1 加 artifact 适配层，不直接改节点 |
| X3 | `apps/agent/src/tools/index.ts` 只有 5 个能力接口 | 20+ typed tools + 8 字段契约 | 新增注册表，旧接口降为实现 |
| X4 | `apps/agent/src/nodes/shots.ts` 一次产出 recipe/title/bullets | beats / shotPlan / scenePlan 三层 | Phase 2 拆分 |
| X5 | 无 `verify.stills`、无 still stage | 静帧门先于 render.video | Phase 2 新增 |
| X6 | `packages/spec` 0.3.0，`Shot` 无 `scene` | 0.4.0 + `shots[].scene` | 地基 Agent 先改契约 |
| X7 | `packages/render` 只有 2 recipe / 4 archetype | 6 个 M1 block + SceneRenderer 全量 | 渲染 Agent 扩 block |
| X8 | `apps/web` 用 CSS `StageView` 模拟 | 同一 `SceneRenderer` | 前端改为消费服务器 still / 共享组件 |

> 依赖顺序：X6 先于 X7/X4/X5；X2 先于 X1；X8 与 X7 同步。跨目录改动按 `AGENTS.md` 先写 `ISSUE.md`。
