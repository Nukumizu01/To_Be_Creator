# ISSUE（跨目录变更申请）

> 规则：只改自己目录；跨目录改动先写 ISSUE.md。本文件由对齐 Agent 提出，等待对应 owner 处理。

## 1. 根 README 需要登记 `services/align`

**原因**：AGENTS.md 铁律 7「新增依赖必须写进 README，并说明为什么标准库不够」。
`services/align` 新增了 Python 3.11 sidecar（whisperx / torch CPU / soundfile / fastapi），
根 README 目前只有 Node 侧依赖表。

**建议改动**（owner 自行决定措辞）：

- `README.md` §2 目录树增加：

```
├─ services/
│  └─ align/                 # 对齐 Agent：整轨 wav + 已知文本 → 逐字采样点（WhisperX, CPU）
```

- `README.md` §6 依赖表增加：

```
| Python 3.11 + whisperx + torch(CPU) | services/align | 强制对齐需要 wav2vec2 声学模型与 CTC 对齐解码，标准库无法完成；独立 venv，模型缓存 D:\cache |
```

**影响面**：无代码耦合。`services/align` 只读 wav、输出 JSON；`packages/spec` 消费 `measurement.words[]`。

## 2. 文档口径确认（已按 design-v1.0 §6.2 执行）

`docs/GPT-SoVITS-时间戳与视频构建流程.md` §4.2 的示例写的是 `device="cpu"`，
`docs/design-v1.0.md` §6.2 的代码块写的是 `device="cuda"`，但同节文字明确
「**本机跑在 CPU**（`device="cpu"`）：8GB 显存要留给 GPT-SoVITS」。
本服务按 **CPU** 实现。两份文档的代码块可以统一为 `device="cpu"`（docs 只读，未改）。
