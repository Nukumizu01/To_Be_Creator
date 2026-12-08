# 设计总览 v1.5

| 项 | 内容 |
|---|---|
| 版本 | v1.5（Agentic + Visual System） |
| 日期 | 2026-12-04 |
| 状态 | 设计基线；**Agent 控制面与视觉系统已重定稿** |
| 作用 | 汇总产品、模型、架构、契约、TTS、Agent、视觉生成、渲染、评审、部署 |
| 效力 | **与 `PRD-v0.1.md` 冲突时以本文为准**；细节以子文档为准 |
| 相对 v1.4 | Agent 从固定 LangGraph 节点改为 **Director loop + typed tools + skills**；镜头从"标题 + bullets"改为 **Beat → Shot → Scene**；新增静帧门与 10 个视觉 block |

## 0. 文档地图

| 文档 | 管什么 |
|---|---|
| **本文** | 全局：决策、模型、架构、边界、里程碑 |
| `docs/PRD-v0.1.md` | 问题背景、用户、数据依据 |
| `docs/spec-contract-v0.2.md` | 旧契约（已被本文 §5 的 0.4.0 取代；待重写为 v0.4） |
| `docs/agent-design-v0.1.md` | 旧 Agent 分层（已被本文 §8 取代） |
| `docs/visual-generation-v1.1.md` | **视觉生成逻辑 v1.1**：ArtDirection → 舞台语法 → 语义 Scene → L0–L6 → 静帧闭环；修正 AI 生图为 P3 阶段能力 |
| `docs/parallel-dev-plan-v0.1.md` | 八条并行线、依赖、排期 |
| `docs/GPT-SoVITS-长文本重复与停顿处理.md` | 切句 / 停顿 / 采样点 |
| `packages/render/docs/visual-modules-v0.2.md` | 视觉模块原型（已被本文 §9 的视觉系统 v1.0 取代） |
| `C:\Users\ASUS\Documents\deepseek-harness\default-workspace\GPT-SoVITS-时间戳与视频构建流程.md` | **时间戳三层 / 镜头锚点 / 五条恒等式（外部文档，本文的核心依据）** |

---

## 1. 产品定义与范围

### 1.1 一句话

用户说一句话，Agent 确认需求、写稿、配音、分镜，用 **GPT-SoVITS + Remotion** 产出一条可直接发布的视频。每一帧由代码决定，可改、可复现、有质量下限。

### 1.2 用户与价值

- 主用户：知识科普创作者（会写稿，不会剪辑/动效）
- 次用户：中小企业内容营销 / 教程团队
- 承诺：可控（每个镜头每句字幕可改）、可复现（同 spec 同音频同帧）、有下限（机检卡缺陷）、快

### 1.3 v1 范围

**做：**

1. **Agent 自主规划**：按需澄清（≤3 问）→ 大纲 → 稿件 → 视觉计划 → 静帧 → 成片；Agent 自己决定调哪个工具、何时回退
2. **10 个视觉 block**：金句 / 数字 / 对比 / 清单 / 图表 / 流程 / 关系图 / 图片 / 引用 / 章节卡（通用，不绑垂类）
3. GPT-SoVITS 配音 + 字级对齐 + 强制字幕
4. **整轨音频**：切句合成、拼接记账、逐段对齐
5. **镜头上限 10 分钟**，时长由配音决定；用户可给软目标
6. 用户上传图片（Agent 判断用作"参考"或"插图"）
7. 用户导入 BGM
8. 品牌套件（logo / 字体 / 配色 / 字幕样式 / 动效语汇）
9. 画幅与分辨率可选（9:16 / 16:9 / 1:1，档位见 §14）
10. **机检 13 条 + 静帧 VLM + 最小 patch（≤2 轮）**；没有合格视觉锚点不得渲染
11. 账号、token→积分、历史、trace、Agent 回放

**不做：**

- 真人出镜、数字人
- 实拍剪辑、混剪
- AI 生成画面（**不是永久不做**：v1 的 P0/P1/P2 不启用，P3 以 L1 主视觉/封面接入；仍禁止 AI 数据/文字/HUD；见 `docs/visual-generation-v1.1.md`）
- 手机 App、多人协作、开放 API
- 多语言（v1 只中文）

### 1.4 北极星

每周"发布级成片"数（导出并发布），不是生成数。

---

## 2. 决策记录

| # | 决策 | 结论 | 状态 |
|---|---|---|---|
| D1 | 渲染基座 | Remotion | 已定 |
| D2 | Agent 框架 | **Director loop + typed tools + skills**；LangGraph 仅作迁移期工具实现 | 已定 |
| D3 | TTS | 本机 GPT-SoVITS v2Pro | 已定 |
| D4 | 契约 | Spec 唯一真相源 | 已定 |
| D5 | 首发地区 | 大陆 + 海外双线 | 已定 |
| D6 | 垂类 | Agent 通用 | 已定 |
| D7 | 计费 | **token → 积分**（不是按条） | 已定 |
| D8 | 素材 | 允许图片；Agent 决定"参考/插图" | 已定 |
| D9 | 时长 | **音频驱动，15s–600s**；可给软目标 | 已定 |
| D10 | LLM | 配置化，多来源可切 | 已定 |
| D11 | 音色 | 流萤 / 银狼（灰度）；后期换授权音色 | 已定 |
| D12 | 字级对齐 | **WhisperX 强制对齐（逐段）**，ASR 反推兜底 | 已定 |
| D13 | 三个脚本 | **从零写 TS 版**，Python 版作对照 | 已定 |
| D14 | 运行环境 | 先 Windows 本机，后 Linux 容器/云 | 已定 |
| D15 | 画幅 | 用户可选比例与分辨率 | 已定 |
| D16 | BGM | v1 支持用户导入 | 已定 |
| D17 | 品牌套件 | v1 支持，且联动动画与字幕 | 已定 |
| D18 | 长视频 | **内部章节，60–120s/章**，用户看到一条片 | 已定 |
| D19 | 画幅矩阵 v1 | **9:16 + 16:9 @1080p**；1:1/1440p 放 M3 | 已定 |
| D20 | 计费口径 | **只对 LLM token 计费**；TTS/渲染只记录用量 | 已定 |
| D21 | 引擎版本 | 钉 `20250606v2pro`（commit d7c2210）；本地构建为 20250604 | 已定 |
| D22 | 图片入画 | 用户明确要求"加到视频"才入画，否则默认作参考 | 已定 |
| D23 | 本机并行 | WhisperX 走 CPU；Remotion `concurrency=2`；TTS 与渲染不并发 | 建议 |
| D24 | 计费时机 | **开始对话即计费**，每次 LLM 调用完成即扣，不等导出 | 已定 |
| D25 | 稿件规则 | 五条规则 + 字幕用中文数字 | 已定 |
| D26 | 图片入画 | 用户指定位置优先；只说"加进去"由 Agent 选并在预览可改；说"参考"则不入画 | 已定 |
| D27 | Agent 控制面 | **LLM 自己规划、自己选工具**；旧节点降级为能力工具 | 已定 |
| D28 | 工作流载体 | **Skill（Markdown playbook）**，不是新 DAG；阶段 + 门槛 + 决策表 | 已定 |
| D29 | 视觉生成 | **Beat → Shot → Scene**；Beat 不进 Spec | 已定 |
| D30 | 纯文字 | **完全禁止**；每镜必须有合格视觉锚点 | 已定 |
| D31 | 质量门 | **分镜静帧先审**；`verify.stills` 通过才允许 `render.video` | 已定 |
| D32 | v1 视觉模块 | **10 个 block**；`timeline` / `code-walk` 放 v1.1 | 已定 |
| D33 | 工具边界 | 按**能力**切，不按旧节点 1:1 包 | 已定 |

---

## 2.1 硬件基线（2026-11-29）

| 项 | 值 | 影响 |
|---|---|---|
| CPU | Ryzen 9 7940H（8C/16T） | WhisperX 对齐全走 CPU 可行 |
| GPU | RTX 4060 Laptop **8GB**（sm_89） | GPT-SoVITS 可用；不要再并行第二个 GPU 任务 |
| 内存 | 16GB（15.2 可用） | Remotion 并发 ≤2；不要 TTS 与渲染同时跑 |
| 磁盘 | C: 22GB 空闲 / D: 176GB 空闲 | **中间产物必须清理**；缓存指向 D |
| Python | 3.9.13，torch 2.7.0+cu128，CUDA 12.8 | 已验证 `torch.cuda.is_available()=True` |

**由此确定的四条工程约束：**

1. **WhisperX 独立 venv + CPU torch**：不复制第二份 CUDA，不抢 8GB 显存；对齐 90s 音频约 20–40s，可接受。
2. **渲染并发 = 2**：每个 Chromium 实例约 0.5–1GB 内存，16GB 内存下 4 并发会 swap。
3. **TTS 与渲染串行**：同一时段只用一个重负载。
4. **中间产物 7 天清理**：只保留 `final.mp4`、章音频、`words.json`、章节 mp4；逐镜头 mp4 用完即删。

---

## 3. 系统架构

```
┌──────────┐   ┌─────────────────────────────────────────────┐
│ Web/App  │──▶│ API（会话 / 上传 / 导出 / worker 回调）        │
└──────────┘   └──────────────┬──────────────────────────────┘
                              │
               ┌──────────────▼───────────────┐
               │ Director Agent（LLM loop）    │
               │ Observe → Plan → Act → Observe│
               │ 自己选工具、自己重规划          │
               └───┬───────────┬──────────────┘
                   │           │
      ┌────────────▼──┐   ┌────▼────────────────┐
      │ Skill Registry │   │ Plan / Trace / Budget │
      │ 工作流知识      │   │ 计划 / 回放 / 成本     │
      └───────────────┘   └──────────────────────┘
                              │
               ┌──────────────▼───────────────┐
               │ Typed Tools（能力层）          │
               │ read / write / compute        │
               │ delegate / interact           │
               └──────────────┬───────────────┘
                              │
      ┌───────────────────────▼───────────────────────┐
      │ Artifact Store（不可变 revision）              │
      │ brief / script / words / beats / shotPlan     │
      │ scene / spec / render / verify                │
      └───────────────────────┬───────────────────────┘
                              │
      ┌───────────────────────▼───────────────────────┐
      │ Worker：TTS → align → storyboard → render     │
      │ Verify：机检 + VLM → Issue[]                  │
      └───────────────────────┬───────────────────────┘
                              │
              Gate：静帧通过才允许渲染成片
              Fix：只 patch 最小单元 → 回到受影响工具
```

**边界：**

1. Agent 只通过 typed tools 碰外部系统；不直接写文件、不直接调 Remotion
2. 渲染只吃"物理层"（帧号、音频、scene props），不读语义
3. 评审只产出 Issue，不改 Spec
4. Skill 只提供知识与决策表，不执行代码；硬规则放工具与 Gate
5. 同一字段只有一个写入者；时间字段只由代码派生

---

## 4. 核心模型：一条音频、一条词流、一组镜头、三层生成

> 这是 v1.1 最大的变化。旧模型是"每个 scene 自带 tts"，新模型是"整章一条音频，镜头是词流上的区间"。

### 4.1 为什么必须这样

如果每个镜头各自配音、各自计时，10 分钟会变成 100 条独立音轨，任何一句改稿都要重排后面所有镜头。
正确做法是：**音频只有一条，时间戳自己记账，镜头挂在这条词流上。**

```
稿子 ──切句──▶ 段 ──逐段合成──▶ 段音频 ──拼接──▶ 整轨音频（采样点账本）
                                                    │
                                              强制对齐
                                                    ▼
                                               词流（每字 s/e）
                                                    │
                                     LLM 写 Beat → Shot → Scene 语义
                                                    ▼
                                            镜头（帧号由代码派生）
```

### 4.2 三层时间

| 层 | 内容 | 谁写 | 稳定吗 |
|---|---|---|---|
| **测量层** `words[]` | 每个字/词的起止采样点 | 对齐器 | 只对当前音频有效 |
| **编排层** `shots[].anchor` | `fromWord` / `toWord` | LLM | **稳定，重配不用改** |
| **投影层** `startFrame` / `durationInFrames` | 帧号 | 代码重算 | 派生量，绝不手写 |

### 4.3 三条铁律

1. 采样点是唯一真相；毫秒/帧是派生量
2. 帧号必须落盘（渲染器不许现算）
3. 镜头起点必须落在某个字的起始采样点上——**停顿归前一镜，下一个字一响才切**

### 4.4 章节（长视频的隔离单元）

10 分钟不能做成"一条 18000 帧的一次性任务"。以 **60–120 秒为一章**，每章独立：

```
Video = [Chapter 1, Chapter 2, …]
Chapter = { script, segments, audio, words, shots }
```

- 重配一句只影响**本段所在章**，其他章零成本
- 每章可独立渲染、独立缓存、独立并行
- 章节边界天然落在停顿上，避免音频爆音
- 用户看到的是**一条成片**，章节是内部结构

| 成片时长 | 章节数 |
|---|---|
| ≤120s | 1 |
| 2–5min | 2–3 |
| 5–10min | 4–8 |

### 4.5 生成层：Beat → Shot → Scene

时间层解决"什么时候切"，生成层解决"这一镜讲什么、用什么画面讲"。

| 层 | 单位 | 回答的问题 | 写入者 | 进 Spec 吗 |
|---|---|---|---|---|
| **Beat** | 信息节拍 | 这一拍在论证里是什么（hook / claim / evidence / mechanism / contrast / process / example / payoff） | LLM | ❌ Agent artifact |
| **Shot** | 镜头 | 这一镜让观众多知道什么；视觉载体、block、文字角色、atWord | LLM | ✅ 元数据 |
| **Scene** | 场景图 | 长什么样：block + 槽位 + 图层 + 运动预设 + atWord | LLM 填语义，代码展开 | ✅ `shots[].scene` |

规则：

- **1 个主 beat = 1 个镜头**；长 beat 可拆子拍，短 beat 可合并，边界仍落在句子/停顿上。
- 每个镜头必须写 `visualClaim`（观众多知道什么）和 `textRole`（标签/结论/出处）。
- 每个镜头必须有**合格视觉锚点**：单层非文字面积 ≥6% 安全区，或 chart/image，或 ≥3 个形状/箭头合计 ≥6%。
- 纯文字镜头 **0 容忍**；`hero-statement` / `quote` 也必须带形状、图标、数字或图片。
- Beat 是 Agent 的生成中间产物，不进 Spec；Spec 只存 `shots[].scene` 和可选 `intent / beatType / visualClaim / textRole`。

---

## 5. Spec 契约（v0.4 目标形态）

> 旧 `scene.tts` 模型作废；以本节 0.4.0 为准，`spec-contract-v0.2.md` 待重写为 v0.4。

```json
{
  "schemaVersion": "0.4.0",
  "id": "sp_xxx",
  "revision": 5,
  "status": "timed",
  "size": { "width": 1080, "height": 1920, "fps": 30 },
  "theme": {
    "palette": ["#0E1116", "#F5F7FA", "#FFB020"],
    "font": "Noto Sans SC",
    "logo": { "assetId": "sha256:…", "placement": "outro", "opacity": 0.9 },
    "caption": { "maxCharsPerLine": 12, "maxLines": 2, "safeBottomPx": 240,
                 "style": "brand", "highlight": "phrase" }
  },
  "audio": {
    "bgm": { "assetId": "sha256:…", "gainDb": -18, "loop": true, "duckingDb": -8 },
    "targetLufs": -14
  },
  "chapters": [
    {
      "id": "ch01",
      "title": "开场",
      "script": {
        "text": "为什么天空是蓝的？不是因为反射海洋。",
        "segments": [
          { "id": "s001", "text": "为什么天空是蓝的？", "pauseAfterMs": 450, "pauseKind": "？",
            "startSample": 0, "endSample": 86400, "pauseSamples": 14400 },
          { "id": "s002", "text": "不是因为反射海洋。", "pauseAfterMs": 0, "pauseKind": "。",
            "startSample": 100800, "endSample": 194400, "pauseSamples": 0 }
        ]
      },
      "voice": { "profileId": "vp_firefly", "version": "2026-11-20", "seed": 20261129 },
      "measurement": {
        "asset": { "id": "sha256:…", "sampleRate": 32000, "durationSamples": 194400 },
        "words": [
          { "t": "为", "segId": "s001", "startSample": 0, "endSample": 16800, "score": 0.93 },
          { "t": "什", "segId": "s001", "startSample": 16800, "endSample": 33600, "score": 0.9 }
        ]
      },
      "shots": [
        {
          "id": "sh01", "fromWord": 0, "toWord": 12,
          "recipe": "talking-card",
          "intent": "反常识开场",
          "beatType": "hook",
          "visualClaim": "天空不是反射海洋，而是散射",
          "textRole": "结论",
          "startFrame": 0, "durationInFrames": 59,
          "scene": {
            "archetype": "split-compare",
            "label": "01 · 反常识",
            "ghost": "VS",
            "backdrop": { "variant": "rings", "intensity": 0.8 },
            "camera": { "preset": "push-in", "intensity": "subtle" },
            "layers": [
              { "id": "l01", "kind": "text", "slot": "leftTitle", "text": "反射海洋",
                "size": "title", "color": "muted",
                "motion": { "preset": "fade", "atWord": 0 } },
              { "id": "l02", "kind": "text", "slot": "rightTitle", "text": "瑞利散射",
                "size": "title", "color": "accent",
                "motion": { "preset": "rise", "atWord": 5 } },
              { "id": "l03", "kind": "shape", "slot": "divider", "shape": "line",
                "fill": "accent", "motion": { "preset": "draw-path", "atWord": 3 } },
              { "id": "l04", "kind": "shape", "slot": "decoration", "shape": "ring",
                "stroke": "accent",
                "motion": { "preset": "scale-in", "atWord": 2, "loop": "float" } }
            ]
          }
        }
      ]
    }
  ]
}
```

- `scene` 无语义、无帧号；`motion.atWord` 由适配器换算成 `atFrame`，渲染层只见帧。
- `recipe` 仅作 legacy 标签/统计；`scene` 存在时以 `scene` 为准。
- `intent / beatType / visualClaim / textRole` 是生成元数据，渲染器忽略，评审/回放使用。

### 5.1 字段所有权

| 字段 | 写入者 | 只读者 |
|---|---|---|
| `script.text / segments` | Agent（script 工具） | 切句器 |
| `segments[].start/end/pauseSamples` | 拼接器 | 对齐器 / validate |
| `voice` | 用户 / Agent | 合成器 |
| `measurement.asset` | 拼接器 | 渲染 / 评审 |
| `measurement.words[]` | 对齐器 | 分镜 / 渲染 / 评审 |
| `shots[].fromWord/toWord` | LLM | 解析器 |
| `shots[].intent / beatType / visualClaim / textRole` | LLM | 评审 / 回放 |
| `shots[].scene` 语义字段 | LLM 填槽位；代码展开布局 | 渲染 |
| `shots[].startFrame/durationInFrames` | 解析器（派生） | 渲染 |
| `theme / audio / size` | 用户 / 品牌套件 | 渲染 |

### 5.2 不可 patch 的字段

`segment.id / startSample / endSample / pauseSamples / words / startFrame / durationInFrames` 全部由代码派生，AI 一律不许写。

Scene 内只允许写 `atWord`；`atFrame / startFrame / durationInFrames / ms / samples` 一律禁止。

### 5.3 视觉硬规则

1. **纯文字 0 容忍**：每个 scene 至少 1 个非文字层。
2. **合格锚点**：单层面积 ≥6% 安全区，或 chart/image，或 ≥3 个形状/箭头合计 ≥6%；1px 装饰不算。
3. **不伪造数据**：`data-chart` 只在稿子有数字或用户提供数据时使用。
4. **不伪造图片**：`image-focus` 只使用用户上传/授权素材。
5. **未知 block / slot / preset 直接失败**，不静默降级。

### 5.4 失败半径

| 改动 | 受影响 | 成本 |
|---|---|---|
| 改一句台词 | 该段 → 整章重拼/重对齐 → 该章镜头重算帧 | 1 段合成 + 1 章对齐 |
| 改 beat | 该 beat 所在镜头 / 相邻镜头 | 1 次 shotPlan + 1 章静帧 |
| 改一个镜头 scene | 该镜头 | 1 次 still + 1 次视频 |
| 改主题/配色 | 全片 | 全量重渲 |
| 改 BGM | 混音 | 1 次终混 |

---

## 6. 时间戳：三层怎么拿

> 依据：`GPT-SoVITS-时间戳与视频构建流程.md`

### 6.1 段级：免费且精确

```
切句（标点 + 32 字上限）
 → 逐句合成：cut0 / fragment_interval=0 / batch_size=1
 → 断言 n_frag == 1（否则立刻报错）
 → 拼接：int16 采样点累加，最后一段 pause=0
```

停顿表：

| 标点 | 静音 |
|---|---|
| 。！ | 600ms |
| ？ | 450ms |
| ； | 350ms |
| ： | 200ms |
| ， | 180ms |
| 、 | 150ms |

实测基准：55 段 → 3157120 样本，闭合误差 **0 样本**。

### 6.2 字级：WhisperX 强制对齐（路线 B）

```python
align_model, meta = whisperx.load_align_model(language_code="zh", device="cuda")
res = whisperx.align(
    segments=[{"start": seg.start_ms/1000 - 0.06,
               "end":   seg.end_ms/1000 + 0.06,
               "text":  seg.text}],
    model=align_model, metadata=meta,
    audio=seg_wav, device="cuda",
    return_char_alignments=True,
)
```

规则：

- **逐段对齐，不整篇对齐**：只在段窗口 ±60ms 内找字，误差不跨段累积
- `score < 0.5` 的字标 `estimated`，用相邻实测时长插值
- 对不齐的段降级到路线 C（faster-whisper + LCS 锚定 + 残余配对 + 插值）
- 精度目标：±20–50ms（强制对齐）；兜底 ±50–100ms
- **本机跑在 CPU**（`device="cpu"`）：8GB 显存要留给 GPT-SoVITS，WhisperX 在 Ryzen 9 上对齐 90s 音频约 20–40s，可接受

### 6.3 五条恒等式（每次生成必须全绿）

1. `Σ(段样本 + 停顿样本) == 整轨样本`
2. `words` 单调不重叠、首字从 0、末字到结尾
3. `Σ 帧 == round(总毫秒 × fps / 1000)`
4. 相邻镜头 `endFrame == next.startFrame`
5. 每个镜头起点落在某个字的起始采样点上

外加校验器：镜头 <800ms / >8000ms（口播可 12s）、cue 越界、词区间重叠，全部拦下。

---

## 7. TTS 管线

```
script.text
 → 规范化（2026→二零二六、AI→诶爱；禁阿拉伯数字）
 → split：标点断句，>32 汉字强制断
 → synth：逐段，cut0 / fragment_interval=0 / repetition_penalty=1.35
        （断言 1 fragment）
 → trim：VAD 裁句首尾 100–300ms 拖音
 → concat：int16 采样累加 + 停顿表
 → align：逐段 WhisperX → words[]
```

### 7.1 已有音色（`D:\Soft\GPT-SoVITS`）

| profile | 角色 | GPT | SoVITS | 参考音频 | 状态 |
|---|---|---|---|---|---|
| `vp_firefly` | 流萤 | `GPT_weights/Firefly-e15.ckpt` | `SoVITS_weights/Firefly_e12_s1404.pth` | `流萤/参考音频/*.wav`（9 段，5.7s/32kHz） | 灰度可用 |
| `vp_silverwolf` | 银狼 | `GPT_weights_v2Pro/SliverWolf-e15.ckpt` | `SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth` | `DATA/SliverWolf/slicer_opt/*.wav`（29 段，26 条转录） | 灰度可用 |

**两个必须处理的问题：**

1. `weight.json` 当前是**跨角色错配**（GPT Firefly + SoVITS SliverWolf），启动时必须校验同角色
2. 二创音色仅限本地灰度，**不要公开发布**；商用前换授权音色

### 7.2 可复现性

GPT-SoVITS `deterministic=false`：同一句两次生成长度可能不同。因此：

- **音频一旦生成即内容寻址存盘**，渲染永不重新合成
- 验收口径必须是"同 spec + 同音频资产"，不是"同稿子重新生成也一致"
- `voiceVersion = sha256(refAudio + promptText + 参数 + 权重文件)`
- **引擎版本钉死**：`engineVersion = "20250606v2pro@d7c2210"`（本地构建 20250604，升级需先跑同句 A/B）；权重、代码、参数任一变化都升 `voiceVersion`
- 重配一句必须重跑该章对齐（不能乘系数）

### 7.3 缓存

```
segmentKey = sha256(text + voiceVersion + 参数 + trimPolicy)
chapterKey = sha256(segmentKeys + PAUSE_TABLE_VERSION)
```

改一句 = 1 次 GPU + 1 章对齐；其余段全命中。

---

## 8. Agent：Director + Tools + Skills

> 旧 LangGraph 节点保留为**迁移期工具实现**；控制权交给 Director Agent。

### 8.1 为什么不再用固定图

固定图适合确定性流水线，不适合创作与修复：

- LLM 只在节点里填表，不能选工具、不能跳步、不能回退
- 看不到 still，无法判断"这镜是不是空了"
- 出错只能 abort，不能读 issue 再修
- 每加一个能力就要改节点和边

新模型：

> **一个 Director loop + 一组 typed tools + 一组可版本化 Skill + 硬 Gate。**

### 8.2 主循环

```
Observe → Plan → Act → Observe → Replan → …
```

1. **Observe**：`project.get_state()` 拿紧凑状态、缺口、Issue、预算。
2. **Plan**：`plan.update(todos)` 写 3–8 步计划，用户可见。
3. **Act**：自己选一个工具调用。
4. **Observe**：读 `summary / issues / metrics / nextActions / cost`。
5. **Replan**：过门继续；没过读 failure playbook，修、重试或问用户。

关键约束：

- 每轮只做一个动作，方便 trace 与重试。
- 每轮重新看 state，不假设上一步成功。
- 同一工具同一入参连续失败 2 次 → 停止重试，重规划或问用户。
- `render.video` 是昂贵动作，必须先过 `verify.stills`。

### 8.3 工具层

旧节点按**能力**映射，不 1:1 包：

| 旧节点 | 新工具 | 说明 |
|---|---|---|
| intake | `brief.write` + `ask_user` | 写 artifact 与问用户分开 |
| outline | `outline.write` | 独立 artifact |
| script | `script.write` | 独立 artifact |
| split + synth + concat | `tts.synthesize` | 合并为一个能力 |
| align | `align.run` | 逐段 WhisperX |
| shots | `beats.write` / `shotPlan.write` / `scenePlan.write` | 拆成三层 artifact |
| resolve | `spec.resolve` | 锚点 → 帧 |
| validate | `spec.validate` | 五条恒等式 + schema |
| render | `render.storyboard` / `render.video` | 便宜静帧 / 昂贵成片 |
| critique | `verify.stills` / `verify.video` + `task.run(critic)` | 机检 + VLM |
| fix | `task.run(fixer)` + `artifact.patch` | 最小 patch |
| confirm | `ask_user` + Gate | 不再固定 interrupt |

工具分类：

| 类别 | 例子 | 规则 |
|---|---|---|
| read | `project.get_state` / `artifact.get` / `spec.get` / `report.get` / `skill.load` | 默认放行；返回摘要或切片 |
| write | `brief.write` / `script.write` / `beats.write` / `scenePlan.write` | 只写自己 artifact；创建新 revision |
| compute | `tts.synthesize` / `align.run` / `spec.resolve` / `render.storyboard` / `render.video` | 幂等、缓存、成本可见 |
| delegate | `task.run(writer/storyboard/critic/fixer)` | 子 Agent 返回 artifact / Issue |
| interact | `plan.update` / `ask_user` / `finish` | 结构化，最多 3 问/阶段 |

每个工具必须声明：`inputSchema / outputSchema / preconditions / sideEffects / cost / idempotency / permissions / timeout`。

### 8.4 Skill 层

Skill 是 Markdown playbook，不是代码，也不是新 DAG。

| Skill | 触发 | 内容 |
|---|---|---|
| `video-production` | 任何视频任务 | 端到端阶段、门槛、决策表、失败 Playbook |
| `motion-director` | 进入视觉计划 | Beat→Shot→Scene、10 个 block、锚点规则、反模式 |
| `motion-critic` | 看 still / 看成片 | 六维评审、Issue 分级、修复建议 |
| `repair` | 有具体 Issue | 最小 patch 规则 |
| `render-ops` | 渲染/混音 | 缓存、concat、故障排查 |
| `script-room` | 复杂稿 | 字数、口播节奏、数字读法 |
| `reference-lab` | P2 | 参考视频拆解、模块缺口 |

Skill 结构：

```text
1. 目标与非目标
2. 输入 / 输出
3. 工作流：阶段 + 入口 + 出口 + 门槛
4. 决策表
5. 质量门槛
6. 反模式
7. 失败 Playbook
8. 完整示例
9. 工具速查（由 registry 生成，不手写）
```

加载策略：

- 系统提示只要求：开始视频任务前加载 `video-production`。
- `skill.list()` 返回一行描述；Agent 自己决定加载哪个。
- 同一时间最多 2 个 Skill 在 context；细节用 `skill.read(name, section)`。
- 子 Agent 加载自己的 Skill，不共享 Director 全部上下文。

**Skill 不能写成新 DAG**：只写阶段、门槛、决策表；Agent 可以跳步、回退、重做。

### 8.5 Artifact 与上下文

| Artifact | 内容 | 进 Spec |
|---|---|---|
| `brief / outline / script` | 需求、大纲、稿件 | 部分 |
| `words` | 段账本 + 词流 | ✅ measurement |
| `beats` | 8 类 beat + 词区间 | ❌ |
| `shotPlan` | 视觉载体 / block / textRole / atWord | 元数据 |
| `scenePlan` | block + 槽位 + 图层 + 运动预设 | ✅ `shots[].scene` |
| `spec` | 唯一渲染契约 | ✅ |
| `render` | 逐镜头/章/成片 manifest | 只读 |
| `verify` | Issue[] + 指标 | 只读 |
| `plan / trace` | 计划、工具调用、成本 | 回放 |

规则：

- Artifact 不可变；每次写入产生新 revision。
- 工具返回 `summary + artifacts + issues + metrics + nextActions`，默认不返回大文本。
- 需要细节时 `artifact.get(kind, id, revision, slice)`。
- 10 分钟视频按章切片，不整篇塞进 context。

### 8.6 质量门与确认点

硬门：

| 动作 | 前置 |
|---|---|
| `tts.synthesize` | script artifact |
| `align.run` | 章音频 |
| `beats.write` | words |
| `shotPlan.write` | beats |
| `scenePlan.write` | shotPlan |
| `spec.validate` | scenePlan + resolve |
| `render.video` | `verify.stills` 通过 |
| `mix.final` | 所有章 `render.video` + `verify.video` |
| `finish` | 用户确认或自动验收通过 |

用户确认点（Agent 可判断是否跳过，但 Gate 保留）：

| 点 | 用户看到 |
|---|---|
| ① brief | 摘要 + 时长/口吻/受众 |
| ② outline | 章节 + 要点 |
| ③ storyboard | 每镜 3 张静帧 + Issue |
| ④ final | 预览 + 评审结论 |

`ask_user` 必须结构化：问题 + 2 个具体选项 + 默认建议；每阶段 ≤3 问。

### 8.7 预算与停止条件

```ts
LIMITS = {
  maxSteps: 80,
  maxToolCalls: 120,
  maxLlmCalls: 160,
  maxTtsSeconds: 700,
  maxRenderFrames: 20000,
  maxFixes: 3,
  maxWallTimeMin: 45,
};
```

- 预算不足：停在**下一个工具调用之前**，保存 checkpoint，提示充值/续跑。
- 不做无界重试；同一失败 2 次即升级。
- 系统重试不计费，记 `platformCost`。

### 8.8 失败处理

工具错误统一结构：

```json
{
  "ok": false,
  "code": "SCENE_NO_ANCHOR",
  "message": "sh07 没有合格视觉锚点",
  "path": "chapters[0].shots[6].scene",
  "expected": "至少 1 个非文字层，面积 ≥ 6%",
  "actual": "只有 text 图层",
  "retryable": false,
  "suggestion": "加 diagram 或 hero anchor",
  "nextActions": ["patch scene sh07", "rerun spec.validate"]
}
```

Agent 的动作优先级：

1. 能 patch → 调 `artifact.patch` / `task.run(fixer)`
2. 缺前置 → 补前置工具
3. 预算/权限 → `ask_user`
4. 不可恢复 → `finish` 带失败报告，不静默降级

### 8.9 迁移路径

| 阶段 | 做什么 |
|---|---|
| Phase 1 | 旧节点包成能力工具；加 Director loop；写 `video-production` Skill |
| Phase 2 | 拆 `shots` → `beats / shotPlan / scenePlan`；加 `render.storyboard` + `verify.stills` |
| Phase 3 | 加 `writer / storyboard / critic / fixer` 子 Agent 与 Skill |
| Phase 4 | memory、golden tasks、Skill A/B、章节并行 |

---

## 9. 视觉系统 v1.0 与渲染

### 9.1 生成层与渲染层的边界

- **生成层**：Beat → Shot → Scene，负责"讲什么、怎么讲"。
- **渲染层**：只吃物理 props，负责"长什么样"。
- **Spec**：`shots[].scene` 是唯一视觉契约；`recipe` 仅作 legacy 标签。
- **纯文字 0 容忍**：scene 必须含合格视觉锚点；否则 `spec.validate` 失败。

### 9.2 输入只有物理层

```ts
{ fps, durationInFrames, audio,
  shots: [{ id, from, durationInFrames, scene,
            words: [{ t, f, n }],        // f = 镜内相对帧
            cues: [{ atFrame, action }] }] }
```

- `scene`：archetype + layers + camera + transitionIn + backdrop + label + ghost。
- 没有毫秒、没有稿件、没有 `fromWord/toWord`；适配器把 `atWord` 换算成 `atFrame`。
- 旧 Spec 无 `scene` 时走 legacy recipe；新 Spec 默认必须有 `scene`。

### 9.3 10 个 block

| block | 用途 | 必选视觉锚点 |
|---|---|---|
| `hero-statement` | 金句 / 反常识 / 章节转折 | 下划线 / 圆环 / 大号数字 / 图标 |
| `stat-slam` | 数字冲击 | 数字 counter + 环 / 柱 / 图标 |
| `split-compare` | 左右对比 | 中缝线 + 两侧色块 / 图标 |
| `list-reveal` | 3–4 条清单 | 编号圆点 / 进度轨 / 图标 |
| `data-chart` | 柱 / 线 / 饼 | 图表本身（真实数据） |
| `process` | 3–5 步流程 | 节点 + 连接线 / 箭头 |
| `diagram` | 关系 / 因果 | 形状 + 箭头组成的结构 |
| `image-focus` | 图片主视觉 | 用户图片 + 边框 / 蒙版 / 标注线 |
| `quote` | 引用 + 出处 | 引号形状 + 出处线 |
| `title-card` | 章节标题 / 转场卡 | 章节数字 / 色块 / logo |

| 阶段 | blocks |
|---|---|
| **M1** | `hero-statement` / `stat-slam` / `split-compare` / `list-reveal` / `data-chart` / `title-card` |
| **M2** | `process` / `diagram` / `image-focus` / `quote` |

- 每个 block manifest 必须有：`slots / minNonTextLayers=1 / anchorSlots / recommends / avoids / example`。
- **视觉锚点**：非文字层单层面积 ≥6% 安全区，或 chart/image，或 ≥3 个形状/箭头合计 ≥6%；1px 装饰不算。
- M1 的 beat → block 回退：`process` → `list-reveal`；`mechanism` → `split-compare` / `stat-slam`；`example` / `quote` → `hero-statement`。M2 再切到专用 block。
- `timeline` / `code-walk` 放 v1.1；v1 不实现。

### 9.4 运动语法

- 12 个入场预设：`fade / rise / drop / slide-left / slide-right / scale-in / mask-reveal / blur-in / type-on / count-up / draw-path / pop`。
- 主视觉必须在镜头前 20% 入场；每镜最多 1 次强调；loop 只允许背景/装饰。
- 连续 >2.5s 无**非字幕**视觉变化 → 视为死帧，Review 报 Issue。
- 相位由 `shot.id` / `layer.id` 哈希派生，确定性；禁止 `Math.random` / `Date.now` / CSS animation。
- 转场：M1 做镜头内入场模拟；M2 做真 bridge（不改变总帧数）；预览与出片同引擎，不用 CSS 模拟。

### 9.5 分镜静帧门

```
scenePlan
  → spec.resolve
  → spec.validate
  → render.storyboard（每镜 3 still）
  → verify.stills（硬规则 + VLM）
      ├─ pass → render.video
      └─ fail → critic Issue[] → fixer 最小 patch
                 → 重跑 still（≤2 轮）
```

- `error` 阻断渲染；`warn` 记录但可继续。
- 同一镜修 2 轮仍失败 → 降级到安全 block，记 warning，不死循环。
- 没有通过 `verify.stills` 的章，`render.video` 直接拒绝。

### 9.6 合成链

```
每镜头渲 video-only（缓存键 = 镜头 props hash）
 → 章内 concat -c copy
 → 章音频 mux（AAC 48k）
 → 章与章 concat
 → 终混：-c:v copy -af loudnorm=I=-14:TP=-1.5
```

- 章边界必须落在 ≥600ms 停顿上，避免爆音。
- BGM 在终混阶段铺底，按 `duckingDb` 自动避让人声。

### 9.7 帧换算

```ts
const startFrame = (ms: number) => Math.round(ms * fps / 1000);
const durationFrames = (endMs: number, startMs: number) =>
  Math.round(endMs * fps / 1000) - Math.round(startMs * fps / 1000);
```

用 `round` 不用 `floor`；Σ帧必须闭合。

### 9.8 预览

| 时长 | 预览 |
|---|---|
| ≤60s | 0.5 分辨率全片 |
| 60s–3min | 0.5 分辨率全片（限时） |
| >3min | 首 20s 动态 + 全片故事板（每 5s 一帧） |

Storyboard 视图：每镜 3 still + Issue 标记，用户可在渲染前看到问题。

### 9.9 Windows → Linux

字体、Chromium、ffmpeg 全部烘进镜像；做不到文件哈希一致时按**逐帧比对**验收。

---

## 10. 评审

### 10.1 机检 13 条（8 条通用 + 5 条视觉）

1. 镜头 0.8–8s（口播可 12s）
2. 每 1.5–3s 一个信息增量
3. 字幕不溢出、不遮挡主体
4. 无黑帧、无静音 >0.5s
5. 音量 −14 LUFS
6. 首 1.5s 出主题
7. 结尾 3s 有可截图帧
8. 主色 ≤3
9. **视觉锚点**：每镜至少 1 个合格非文字锚点；纯文字 = error
10. **复读字幕**：整句复读或相似度 ≥0.8 = error；0.6–0.8 = warn；短标签 4–7 字 ≥0.6 = warn
11. **版式连续**：同 block 连续 ≤2；10 镜至少 3 种 block
12. **死帧**：连续 >2.5s 无非字幕视觉变化 = error；>1.5s = warn
13. **数据真实**：`data-chart` 数值必须来自稿子或用户数据

> 10 分钟的 2 条会产生 200–400 个窗口，必须自动采样。

### 10.2 两阶段评审

| 阶段 | 输入 | 检查 | 后果 |
|---|---|---|---|
| **still** | 每镜 3 帧 | 13 条中的视觉项 + VLM | `error` 阻断 `render.video` |
| **video** | 成片 | 13 条 + 响度/黑帧/静音 | `error` 进入修复或拒绝交付 |

VLM 六维：选题 / 动效 / 质感 / 风格 / 创意 / 排版，各 5 分；静帧额外看主体、层级、留白、图文互补、连续性。
**分数只做参考，机检与静帧门做硬门槛。**

### 10.3 Issue

```ts
Issue = {
  id, chapterId, shotId, layerId?, stage: "still" | "video",
  timeMs, severity, rule, evidenceFrame, suggestion
}
```

- 修复只改 issue 指向的最小单元（一句台词 / 一个镜头 / 一个 layer）。
- 同一镜最多 2 轮；仍失败则降级到安全 block，记 warning，不死循环。
- 不允许静默降级；降级必须写 `acceptedWithWarnings` 并进 trace。

---

## 11. 时长与稿件规则

| 规则 | 值 |
|---|---|
| 模式 | 音频驱动；用户可给软目标 |
| 硬下限 | 15s |
| 硬上限 | 600s |
| 软目标 | "大概 1 分钟"→ Agent 按 4.2 字/秒规划 |
| 允许区间 | 汉字数 ∈ 目标秒数 × 3.9 ~ 6.0 |
| 10 分钟 | 约 2350–3600 字 |
| 章节 | 每 60–120s 一章 |
| 校验 | 字数、禁阿拉伯数字、末句标点、镜头时长 |

> **已确认**：五条规则全部采纳；字幕与朗读统一用中文数字（"二零二六年"），不做显示/朗读双文本映射。

**软目标不满足时**：Agent 先调整稿件篇幅（增删要点），再调整分镜密度；**绝不裁剪或加速音频**。

---

## 12. 素材：图片与 BGM

### 12.1 图片

用户上传后，Agent 判断用途：

| 用途 | 含义 | 落法 |
|---|---|---|
| **参考** | 提取配色/构图/风格，不直接出现在画面 | `theme.palette` 更新 + `referenceAssets[]` |
| **插图** | 作为镜头内的视觉元素 | `shots[].image { assetId, fit, focalPoint }` |

- 格式 jpg/png/webp，单张 ≤10MB，单条 ≤20 张
- 内容寻址存 `assets/images/{sha256}.{ext}`
- 上传需勾选"我有使用权"
- 参考图参与主色提取（机检第 8 条）

> **已确认**：用户明确说"加到视频/放开头/第 2 段/结尾"→ 入画；只说"加进去"→ Agent 选镜头并在预览标出、可拖拽修改；说"参考"→ 不入画，只提配色与构图。

### 12.2 BGM

```ts
bgm: { assetId, gainDb: -18, loop: true, duckingDb: -8 }
```

- 支持 mp3/wav/m4a，≤20MB
- 自动循环到片长，人声段自动 ducking
- 与配音一起做 −14 LUFS 终混
- 用户需声明有权使用

---

## 13. 品牌套件

| 元素 | 字段 | 联动 |
|---|---|---|
| 配色 | `theme.palette`（2–3 色） | block 强调色、字幕高亮、图表色 |
| 字体 | `theme.font` | 标题、字幕、数字 |
| Logo | `theme.logo { assetId, placement, opacity }` | 片头 / 片尾 / 常驻水印 |
| 字幕样式 | `theme.caption.style` | 字体、描边、底板、入出场动画 |
| 字幕高亮 | `theme.caption.highlight` | `char` / `phrase` / `line` / `none` |
| 动效语汇 | `theme.motion` + block presets | 入场 / 强调 / 循环 / 转场 |
| 视觉锚点 | block manifest | 每镜至少 1 个非文字锚点 |

**规则**：

- 品牌套件优先于 block 默认值；block 不得自带硬编码颜色/字体。
- 纯文字 0 容忍；品牌套件不能成为“只放 logo 的文字卡”的借口。
- 字幕高亮默认 `phrase`，教学类可 `char`，画面优先可 `none`。

---

## 14. 画幅与分辨率

用户在设置中选择：

| 比例 | 尺寸（1080 档） | 场景 |
|---|---|---|
| 9:16 | 1080×1920 | 抖音 / 视频号 / Shorts / Reels |
| 16:9 | 1920×1080 | B 站 / YouTube |
| 1:1 | 1080×1080 | 信息流 |

分辨率档位：720p / 1080p / 1440p（v1 建议只开放 720p、1080p）。

**模板必须响应式**：安全区、字号、栅格全部用相对单位，不能写死像素。

**v1 已确认矩阵**：`9:16` 与 `16:9` × `1080p` 两套；10 个 block 最终要在双画幅下成立（20 个组合）。**M1 只做 9:16**（6 个核心 block）；**M2 补 16:9**并扩到 10 blocks；`1:1`、`1440p` 放 M3，避免 block 与 QA 爆炸。

---

## 15. 计费：token → 积分（对话即计费）

| 项 | 规则 |
|---|---|
| 计量 | 每次 LLM 调用的 input + output tokens |
| 时机 | **调用完成即扣**，不等导出；用户开口就进入计费 |
| 换算 | `积分 = in_tokens × Cin(model) + out_tokens × Cout(model)`，系数可配 |
| 预检 | 每次调用前检查余额 ≥ 预估上限；不足则停在安全边界 |
| TTS | 本地不计费，记录 GPU 秒数（上云后折算） |
| 渲染 | 本地不计费，记录帧数与耗时 |
| 导出 | **不额外收费** |
| 余额 | 不允许透支；最低为 0 |

### 15.1 三个必须解决的技术点

**① 幂等扣费（最容易出事）**

Agent loop 会重试同一工具，也会从 checkpoint resume。如果工具里"调模型 + 扣积分"，重试就会扣两次。做法：

```ts
const callId = sha256(projectId + stepId + tool + inputHash);
await ledger.chargeOnce(callId, tokens, cost);   // callId 唯一键，重复即忽略
```

**② 余额不足时停在哪**

只在"下一个 LLM 工具调用之前"停，保存 checkpoint（plan + artifacts + 最近工具结果），提示充值后继续。**不允许**在工具中途断，否则状态半新半旧。

**③ 并发一致性**

扣减用数据库事务 + 原子更新，余额列加 `CHECK (balance >= 0)`。同一用户多端登录也只能扣到 0。

### 15.2 记录结构

```ts
UsageEvent = {
  id, projectId, stepId, tool, callId,
  model, tokensIn, tokensOut,
  credits,          // 本次扣减
  balanceAfter,
  reason: "llm" | "refund" | "grant" | "platform",
  createdAt,
}
```

TTS/渲染单列 `compute_events`（GPU 秒、帧数），不参与 v1 结算，但保证上云后能直接折算。

### 15.3 已确认规则

| 项 | 规则 |
|---|---|
| 系统重试 | **不计费**，平台承担；计入 `platformCost` 供内部核算 |
| 取消 / 关页 | 已消耗 **不退**，但展示明细 |
| 余额不足 | 停在**下一个 LLM 工具调用之前**，草稿与 plan 保留，充值后 `resume` |
| 试用额度 | 新用户送 **1 次 60s 项目额度**（实现为封顶券，M1 实测后校准） |
| 计价粒度 | 按模型分别 `Cin / Cout`；**1 积分 = 1000 tokens** |
| 预估与上限 | 每个确认点显示预估消耗；用户可设单次上限 |

### 15.4 实现细节

- 积分内部保留 4 位小数，展示 1 位；最小扣费单位 0.0001
- 余额低于 20% 提示；到 0 只停新调用，**不删历史、不影响已渲染成片下载**
- 每条消息展示 token 与积分
- 试用额度用 `grant` + 封顶券实现，**不引入负余额**
- 系统重试记 `reason: "platform"`，`credits = 0`，`platformCost > 0`

---

## 16. 双线部署

| 维度 | 大陆 | 海外 |
|---|---|---|
| 存储 | OSS | Cloudflare R2 |
| 数据库 | 阿里云 Postgres | Supabase |
| 合规 | ICP + 生成式 AI 备案 + 深度合成标识 | GDPR + 数据出境评估 |
| 计费 | 人民币 | 美元 |

同一份 Spec、同一套渲染镜像，只换存储与凭据。

---

## 17. 质量门槛

| 指标 | 目标 | 红线 |
|---|---|---|
| 一次通过率 | ≥50% | 连续两周 <40% |
| 评审中位数 | ≥22/30 | <20 |
| 平均修复轮数 | ≤1.5 | >2.5 |
| 预览（60s 片） | ≤60s | >120s |
| 渲染（60s 片） | ≤4min | >8min |
| 渲染（10min 片） | ≤30min | >60min |
| 单分钟 token 成本 | 待定 | — |
| 任务失败率 | <5% | >15% |
| 同 spec + 同音频 一致性 | 100% | 出现不可复现 |
| **纯文字镜头** | **0** | 任意一条出现 |
| **空镜率**（无有效视觉锚点） | **0** | >2% |
| **复读率**（标题≈字幕） | **0** | >3% |
| **block 多样性** | ≥3 种 / 10 镜 | <2 种 |
| **静帧门首次通过率** | ≥80% | <60% |
| **动效覆盖**（有非字幕变化） | ≥90% 镜头 | <75% |
| **Agent 首次规划通过率** | ≥60% | <40% |
| **工具调用 / 60s 片** | ≤25 次 | >40 次 |

---

## 18. 里程碑

| 阶段 | 交付 | 退出标准 |
|---|---|---|
| M0 | 本文 v1.5 + Spec 0.4 + Agent/Skill 设计 | 决策表全绿；工具/Skill 清单冻结 |
| M1 | Director loop + 单章端到端 + 6 blocks（hero/stat/split/list/data-chart/title-card） | 1 条 60–90s：Agent 自主完成稿→配音→对齐→分镜→静帧→渲染→导出；纯文字 0 |
| M2 | 10 blocks（+ process/diagram/image-focus/quote）+ 16:9 + 静帧 VLM + 图/BGM/品牌 | 10 条输入自动出片；9:16 与 16:9 双画幅；静帧门首次通过率 ≥80% |
| M3 | 10 分钟（多章）+ 画幅扩展 | 1 条 10min 成片；1:1 / 1440p 按需补齐 |
| M4 | 10 人内测 | 达到 §17 |

---

## 19. 风险

| 风险 | 等级 | 对策 |
|---|---|---|
| 二创音色仅限灰度 | 高 | 不公开发布；商用换授权音色 |
| 重配一句导致整章重对齐 | 中 | 章节隔离；段级缓存 |
| 10 分钟渲染耗时 | 中 | 逐镜头并行 + 章节并行 |
| 对齐精度不足 | 中 | WhisperX + 逐段窗口；兜底短句 |
| 跨 OS 渲染不一致 | 中 | 尽早 Docker；逐帧比对 |
| 多画幅导致模板爆炸 | 中 | v1 只保 9:16/16:9 × 1080p |
| `weight.json` 错配 | 中 | 启动校验同角色 |
| 8GB 显存 / 16GB 内存 | 中 | 对齐走 CPU；渲染并发 2；TTS 与渲染串行 |
| 磁盘仅 176GB 空闲 | 中 | 逐镜头产物用完即删；7 天清理；缓存指 D 盘 |
| 对话即计费被重放重复扣费 | 高 | `callId` 幂等 + ledger 唯一键 + 事务扣减 |
| Agent 乱序调用 / 工具误用 | 高 | 工具前置条件 + Gate + `nextActions`；不靠 prompt 自觉 |
| Agent 路径不可复现 | 中 | artifact revision + trace + pin；渲染仍由 spec + 音频决定 |
| 成本失控 | 高 | `maxSteps / maxToolCalls / maxRenderFrames`；先静帧后视频 |
| 上下文爆炸 | 中 | artifact 摘要 + 切片 + 子 Agent 隔离；10min 按章处理 |
| Skill 写成新 DAG / 漂移 | 中 | 阶段 + 决策表；工具速查由 registry 生成；lint + golden tasks |
| 旧节点 1:1 包成工具 | 中 | 按能力切；shots 拆三层，split/synth/concat 合并 |
| 静帧门误杀 / 漏杀 | 中 | 硬规则 + VLM 分级；`error` 阻断，`warn` 记录；M1 校准阈值 |

---

## 20. 未决问题

> **P0 已全部关闭，没有阻塞设计或编码的问题。**

### 需要落盘的三个动作

| # | 动作 | 说明 |
|---|---|---|
| 1 | 写 `docs/agent-runtime-v1.0.md` | 工具 / Skill / Artifact / Gate / Trace 细节；已加入 `.gitignore` 例外 |
| 2 | 写 `packages/render/docs/visual-system-v1.0.md` | Beat→Shot→Scene、10 blocks、运动语法、静帧门 |
| 3 | Spec 0.4 + 静帧门 fixtures | 地基 Agent 与评审 Agent 同步落地 |

> 决策 2A（v1.5 修订）：`.gitignore` 增加 `!/docs/agent-runtime-v1.0.md` 例外，保留「docs 默认不公开」的规则；不再使用 `git add -f`。

### M1 实测后才能定的参数（不需要现在拍板）

| # | 参数 | 怎么定 |
|---|---|---|
| 4 | 静帧门阈值 | 跑 10 条 still，校准 error / warn 比例 |
| 5 | Agent 预算 | 60s / 90s 各跑 3 条，取 P90 工具调用与 token |
| 6 | block 使用分布 | 看 10 条片子，决定 v1.1 是否补 timeline / code-walk |
| 7 | 10 分钟渲染耗时 | 本机跑一条实测 |

### 已按默认执行（未反对即生效，不再询问）

| # | 项 | 默认 |
|---|---|---|
| 8 | 音色 | 流萤 / 银狼两个 profile 可选 |
| 9 | SRT / 封面 | v1 导出封面帧；SRT 放 M3 |
| 10 | 产物保留 | 成片 90 天、中间 7 天 |
| 11 | 并发 | 1 生成 + 1 预览，串行 |
| 12 | 草稿恢复 | 支持 |
| 13 | 语速 | 固定 1.0 |
| 14 | 多角色 | v2 |
| 15 | 水印 | 右下角固定，品牌 logo 让位 |
| 16 | 章节标题 | 可编辑 |
| 17 | 字体上传 | 不允许，只用内置授权字体 |
| 18 | 封面 / 标题 / 简介 | 封面自动，标题简介 Agent 生成 |
| 19 | 账号 | 邮箱 / 手机号都支持，一套账号按地区路由 |
| 20 | 企业席位 | v2 |
| 21 | 暂停生成 | 停在**工具边界**，不在工具中途断 |
| 22 | Skill 数量 | v1 先 4 个：`video-production / motion-director / motion-critic / repair` |
| 23 | 工具粒度 | 按能力切，不按旧节点 1:1 |
| 24 | 静帧数量 | 每镜 3 帧；10min 按章抽样 |
| 25 | 用户确认点 | brief / outline / storyboard / final，可配置跳过 |

---

## 附：对既有文档的影响

| 文档 | 影响 |
|---|---|
| `spec-contract-v0.2.md` | scene/tts 模型作废；重写为 v0.4（章节 + 词流 + 镜头锚点 + `shots[].scene` + 元数据） |
| `agent-design-v0.1.md` | 已被本文 §8 取代；节点列表作废，改为工具 / Skill / Artifact / Gate |
| `parallel-dev-plan-v0.1.md` | 新增 L0 Agent runtime；L2 改为 storyboard 门 + 镜头级渲染；L6 改 token + 工具调用计费 |
| `packages/render/docs/visual-modules-v0.2.md` | 已被本文 §9 与 `visual-system-v1.0.md` 取代 |
| `PRD-v0.1.md` | §13 全部有答案；§7.4/7.5 以本文 §6/§9 为准 |
| **待写 `docs/agent-runtime-v1.0.md`** | Director loop、工具注册表、Skill 加载、Artifact 存储、Gate、Trace |
| **待写 `packages/render/docs/visual-system-v1.0.md`** | Beat→Shot→Scene、10 blocks、运动语法、静帧门、验收 |
