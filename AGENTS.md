# AGENTS.md

## 项目
一句话 → 结构化 Spec → GPT-SoVITS 配音 → Remotion 逐帧渲染 → 可发布视频。
权威文档：docs/design-v1.0.md。冲突时以它为准；不要自行发明模型。

## 机器
Windows；RTX 4060 Laptop 8GB；16GB RAM；D 盘约 176GB 空闲。
- WhisperX 只走 CPU，独立 venv（Python 3.11）
- Remotion concurrency = 2
- TTS 与渲染不并发
- 中间产物 7 天清理

## 八条铁律
1. 时间只用整数采样点；毫秒/帧是派生量，不许反向换算。
2. 渲染只读 Spec 与物理 props；不查库、不调模型、不回写。
3. AI 只能 patch 白名单字段；id / 采样点 / 帧号一律不许模型写。
4. 一个字段只有一个写入者。
5. 只改自己目录；跨目录改动先写 ISSUE.md，不许直接改。
6. 说"完成"必须带可运行命令与测试结果。
7. 新增依赖必须写进 README，并说明为什么标准库不够。
8. 不删别人的文件；不 force push；不 git clean -fd。

## 目录所有权
packages/spec     → 地基 Agent
packages/tts      → TTS Core Agent
services/align    → 对齐 Agent
packages/render   → 渲染 Agent
packages/style    → 渲染 Agent（Style Pack 视觉规格）
apps/agent        → Agent Agent
infra/            → 基础设施 Agent
apps/web          → 前端 Agent
packages/verify   → 评审 Agent
eval/             → 评测 Agent
docs/ fixtures/   → 只读（fixtures 由地基 Agent 维护）

## 回报格式
1. 完成项（含文件路径）
2. 未完成项（原因）
3. 阻塞（需要谁提供什么）
4. 需要决策（给 2 个选项 + 建议）
5. 测试命令与输出摘要
