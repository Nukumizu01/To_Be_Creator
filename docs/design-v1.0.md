# 设计总览 v1.1

| 项 | 内容 |
|---|---|
| 版本 | v1.4（汇总版） |
| 日期 | 2026-11-29 |
| 状态 | 设计基线；**P0 已全部关闭**，无阻塞问题 |
| 作用 | 汇总产品、模型、架构、契约、TTS、Agent、渲染、评审、部署 |
| 效力 | **与 `PRD-v0.1.md` 冲突时以本文为准**；细节以子文档为准 |
| 相对 v1.0 | 采纳"全局音频 + 词流 + 镜头锚点 + 章节"模型；对齐方案定为 WhisperX；计费改为 token→积分 |

## 0. 文档地图

| 文档 | 管什么 |
|---|---|
| **本文** | 全局：决策、模型、架构、边界、里程碑 |
| `docs/PRD-v0.1.md` | 问题背景、用户、数据依据 |
| `docs/spec-contract-v0.2.md` | 旧契约（scene/tts 模型，已被本文 §5 取代，待重写为 v0.3） |
| `docs/agent-design-v0.1.md` | Agent 分层与节点细节（节点列表以本文 §8 为准） |
| `docs/parallel-dev-plan-v0.1.md` | 八条并行线、依赖、排期 |
| `docs/GPT-SoVITS-长文本重复与停顿处理.md` | 切句 / 停顿 / 采样点 |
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

1. 对话澄清（≤3 问）→ 大纲 → 稿件 → 预览 → 导出
2. 三个模板：口播卡点 / 数据可视化 / UI·代码演示（通用，不绑垂类）
3. GPT-SoVITS 配音 + 字级对齐 + 强制字幕
4. **整轨音频**：切句合成、拼接记账、逐段对齐
5. **镜头上限 10 分钟**，时长由配音决定；用户可给软目标
6. 用户上传图片（Agent 判断用作"参考"或"插图"）
7. 用户导入 BGM
8. 品牌套件（logo / 字体 / 配色 / 字幕样式）
9. 画幅与分辨率可选（9:16 / 16:9 / 1:1，档位见 §14）
10. 机检 8 条 + VLM 六维 + 单轮定点修复
11. 账号、token→积分、历史、trace

**不做：**

- 真人出镜、数字人
- 实拍剪辑、混剪
- AI 生成画面
- 手机 App、多人协作、开放 API
- 多语言（v1 只中文）

### 1.4 北极星

每周"发布级成片"数（导出并发布），不是生成数。

---

## 2. 决策记录

| # | 决策 | 结论 | 状态 |
|---|---|---|---|
| D1 | 渲染基座 | Remotion | 已定 |
| D2 | Agent 框架 | LangGraph.js | 已定 |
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
               │ Agent（LangGraph）            │
               │ intake→brief→outline→script   │
               │ →split→synth→concat→align     │
               │ →shots→resolve→validate       │
               │ →render→critique→fix→final    │
               └───┬───────────┬──────────────┘
                   │           │
      ┌────────────▼──┐   ┌────▼────────────────┐
      │ LLM 适配器配置 │   │ good-vido MCP（8 工具）│
      └───────────────┘   └─────────────────────┘
                              │
               ┌──────────────▼───────────────┐
               │ Spec Store（不可变 revision）  │
               └──────────────┬───────────────┘
                              │
      ┌───────────────────────▼───────────────────────┐
      │ TTS：split → synth → trim → concat → align     │
      │ 产物：整轨 wav + 段账本 + 词流                  │
      └───────────────────────┬───────────────────────┘
                              │
      ┌───────────────────────▼───────────────────────┐
      │ 渲染：逐镜头 Remotion → 章节拼接 → 终混        │
      └───────────────────────┬───────────────────────┘
                              │
      ┌───────────────────────▼───────────────────────┐
      │ Verify：8 机检 + VLM 六维 → Issue[]            │
      └───────────────────────┬───────────────────────┘
                              │
                    fix（patch）→ 回到受影响的最小单元
```

**边界：**

1. Agent 只通过 `tools/*` 碰外部系统
2. 渲染只吃"物理层"（帧号、音频、镜头 props），不读语义
3. 评审只产出 Issue，不改 Spec

---

## 4. 核心模型：一条音频、一条词流、一组镜头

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
                                          LLM 只写锚点（fromWord/toWord）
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

---

## 5. Spec 契约（v0.3 目标形态）

> 旧的 `scene.tts` 模型作废。以本节为准，`spec-contract-v0.2.md` 待重写。

```json
{
  "schemaVersion": "0.3.0",
  "id": "sp_xxx",
  "revision": 5,
  "status": "timed",
  "size": { "width": 1080, "height": 1920, "fps": 30 },
  "theme": {
    "palette": ["#0E1116", "#F5F7FA", "#FFB020"],
    "font": "Noto Sans SC",
    "logo": { "assetId": "sha256:…", "placement": "outro", "opacity": 0.9 },
    "caption": { "maxCharsPerLine": 12, "maxLines": 2, "safeBottomPx": 240, "style": "brand" }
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
          "title": "天空为什么是蓝的",
          "bullets": ["不是反射海洋", "是瑞利散射"],
          "cues": [{ "atWord": 5, "action": "highlight" }],
          "startFrame": 0, "durationInFrames": 59
        }
      ]
    }
  ]
}
```

### 5.1 字段所有权

| 字段 | 写入者 | 只读者 |
|---|---|---|
| `script.text / segments` | Agent（script 节点） | 切句器 |
| `segments[].start/end/pauseSamples` | 拼接器 | 对齐器 / validate |
| `voice` | 用户 / Agent | 合成器 |
| `measurement.asset` | 拼接器 | 渲染 / 评审 |
| `measurement.words[]` | 对齐器 | 分镜 / 渲染 / 评审 |
| `shots[].fromWord/toWord` | LLM | 解析器 |
| `shots[].recipe + 视觉字段` | LLM | 渲染 |
| `shots[].startFrame/durationInFrames` | 解析器（派生） | 渲染 |
| `theme / audio / size` | 用户 / 品牌套件 | 渲染 |

### 5.2 不可 patch 的字段

`segment.id / startSample / endSample / pauseSamples / words / startFrame / durationInFrames` 全部由代码派生，AI 一律不许写。

### 5.3 失败半径

| 改动 | 受影响 | 成本 |
|---|---|---|
| 改一句台词 | 该段 → 整章重拼/重对齐 → 该章镜头重算帧 | 1 段合成 + 1 章对齐 |
| 改一个镜头视觉 | 该镜头 | 1 次渲染 |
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

## 8. Agent（LangGraph）

### 8.1 图

```
START → intake → confirmBrief ⟲
      → outline ⟲(edit) → confirmOutline ⟲
      → script          （写稿 + 校验字数/禁数字）
      → split           （确定性切句）
      → synth           （逐段合成，只跑 dirty）
      → concat          （记账，得整章音频）
      → align           （逐段 WhisperX）
      → shots           （LLM 只写锚点）
      → resolve         （锚点 → 毫秒 → 帧）
      → validate        （五条恒等式 + schema）
      → render → awaitRender ★
      → critique → fix（patch）→ 最小单元重跑
      → final
```

### 8.2 节点职责

| 节点 | LLM | 关键约束 |
|---|---|---|
| intake | ✅ | ≤3 问，结构化输出 |
| outline | ✅ | 先取 good-vido 创作契约 |
| script | ✅ | 汉字数 ∈ `时长×3.9~6.0`；禁阿拉伯数字；末句有标点 |
| split | ❌ | 标点 + 32 字；末段 pause=0 |
| synth | ❌ | cut0；1 fragment 断言；逐段缓存 |
| concat | ❌ | 采样点累加；六条停顿表 |
| align | ❌ | 逐段 WhisperX；score<0.5 → estimated |
| shots | ✅ | **只输出 fromWord/toWord/recipe/视觉字段**，不写时间 |
| resolve | ❌ | 锚点→毫秒→帧；时长不达标由代码拆/并，不让模型重写 |
| validate | ❌ | 五条恒等式 + 校验器 |
| render | ❌ | 逐镜头入队，带 scale |
| critique | ✅（VLM） | 规则不写进 prompt |
| fix | ✅ | 只输出白名单 patch |

### 8.3 shots 节点的关键设计

模型很会判断"哪里该切"，但算不准毫秒。所以：

```json
{"shots": [{"fromWord": 0, "toWord": 12, "recipe": "keyword",
            "title": "…", "bullets": ["…"]}]}
```

- 镜头区间取 `[本镜首字, 下镜首字)`，**停顿归前一镜**
- 模型给的镜头过短/过长 → 代码在字边界对半拆或并入前一镜
- 模型负责"哪儿切"，代码负责"时长达标"

### 8.4 预算（按 10 分钟）

```ts
LIMITS = {
  maxChapters: 10,
  maxSegments: 400,
  maxShots: 240,
  maxRenders: 240,      // 镜头级
  maxFixes: 3,
  maxSpecAttempts: 2,
  maxTurns: 40,
  maxTtsCalls: 1200,
  maxLlmCalls: 160,
};
```

### 8.5 三个确认点

| 点 | 用户看到 | resume |
|---|---|---|
| ① brief | 摘要 + 时长/口吻/受众 | `{approved, edits}` |
| ② outline | 章节 + 要点 | `{approved, edits}`（拒绝必须回 outline 重生成） |
| ③ render | 预览 + 评审结论 | worker webhook |

resume 带 `idempotencyKey`；interrupt 前不许有副作用。

---

## 9. 渲染

### 9.1 输入只有物理层

```ts
{ fps, durationInFrames, audio,
  shots: [{ id, from, durationInFrames, recipe, title, kicker,
            words: [{ t, f, n }],        // f = 镜内相对帧
            cues: [{ atFrame, action }] }] }
```

没有语义、没有毫秒、没有稿件。换稿只改 props，不改 TSX。

### 9.2 合成链

```
每镜头渲 video-only（缓存键 = 镜头 props hash）
 → 章内 concat -c copy
 → 章音频 mux（AAC 48k）
 → 章与章 concat
 → 终混：-c:v copy -af loudnorm=I=-14:TP=-1.5
```

- 章边界必须落在 ≥600ms 停顿上，避免爆音
- BGM 在终混阶段铺底，按 `duckingDb` 自动避让人声

### 9.3 帧换算

```ts
const startFrame = (ms: number) => Math.round(ms * fps / 1000);
const durationFrames = (endMs: number, startMs: number) =>
  Math.round(endMs * fps / 1000) - Math.round(startMs * fps / 1000);
```

用 `round` 不用 `floor`；Σ帧必须闭合。

### 9.4 预览

| 时长 | 预览 |
|---|---|
| ≤60s | 0.5 分辨率全片 |
| 60s–3min | 0.5 分辨率全片（限时） |
| >3min | 首 20s 动态 + 全片故事板（每 5s 一帧） |

### 9.5 Windows → Linux

字体、Chromium、ffmpeg 全部烘进镜像；做不到文件哈希一致时按**逐帧比对**验收。

---

## 10. 评审

### 10.1 机检 8 条

1. 镜头 0.8–8s（口播可 12s）
2. 每 1.5–3s 一个信息增量
3. 字幕不溢出、不遮挡主体
4. 无黑帧、无静音 >0.5s
5. 音量 −14 LUFS
6. 首 1.5s 出主题
7. 结尾 3s 有可截图帧
8. 主色 ≤3

> 10 分钟的 2 条会产生 200–400 个窗口，必须自动采样。

### 10.2 VLM 六维

选题 / 动效 / 质感 / 风格 / 创意 / 排版，各 5 分，用 good-vido `rubric` 当锚点。
**分数只做参考，机检做硬门槛。**

### 10.3 Issue

```ts
Issue = { id, chapterId, shotId, timeMs, severity, rule, evidenceFrame, suggestion }
```

修复只改 issue 指向的最小单元（一句台词 / 一个镜头）。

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
| 配色 | `theme.palette`（2–3 色） | 模板强调色、字幕高亮、图表色 |
| 字体 | `theme.font` | 标题、字幕、数字 |
| Logo | `theme.logo { assetId, placement, opacity }` | 片头 / 片尾 / 常驻水印 |
| 字幕样式 | `theme.caption.style` | 字体、描边、底板、入出场动画 |
| 动效语汇 | `theme.motion` | 转场、强调、数字滚动 |

**规则**：品牌套件优先于模板默认值；模板不得自带硬编码颜色/字体。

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

**v1 已确认矩阵**：`9:16` 与 `16:9` × `1080p` 两套，共 6 个组合（3 模板 × 2 比例）。`1:1`、`1440p` 放 M3，避免模板与 QA 爆炸。
v1 建议先保证 **9:16 与 16:9 × 1080p** 两套矩阵，1:1 与 1440p 放 M3。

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

LangGraph 的 `interrupt()` 在 resume 时**会重放节点**。如果节点里"调模型 + 扣积分"，重放就会扣两次。做法：

```ts
const callId = sha256(threadId + node + round + inputHash);
await ledger.chargeOnce(callId, tokens, cost);   // callId 唯一键，重复即忽略
```

**② 余额不足时停在哪**

只在"下一个 LLM 调用之前"停，保存 checkpoint，提示充值后继续。**不允许**在节点中途断，否则状态半新半旧。

**③ 并发一致性**

扣减用数据库事务 + 原子更新，余额列加 `CHECK (balance >= 0)`。同一用户多端登录也只能扣到 0。

### 15.2 记录结构

```ts
UsageEvent = {
  id, threadId, node, callId,
  model, tokensIn, tokensOut,
  credits,          // 本次扣减
  balanceAfter,
  reason: "llm" | "refund" | "grant",
  createdAt,
}
```

TTS/渲染单列 `compute_events`（GPU 秒、帧数），不参与 v1 结算，但保证上云后能直接折算。

### 15.3 已确认规则

| 项 | 规则 |
|---|---|
| 系统重试 | **不计费**，平台承担；计入 `platformCost` 供内部核算 |
| 取消 / 关页 | 已消耗 **不退**，但展示明细 |
| 余额不足 | 停在**下一个 LLM 调用之前**，草稿保留，充值后 `resume` |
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

---

## 18. 里程碑

| 阶段 | 交付 | 退出标准 |
|---|---|---|
| M0 | 本文 + 契约 v0.3 | 决策表全绿，§20 的 P0 有答案 |
| M1 | 单章端到端 | 1 条 60–90s：稿→配音→对齐→分镜→渲染→导出 |
| M2 | 三模板 + 评审 + 图/BGM/品牌 | 10 条输入自动出片 |
| M3 | 10 分钟（多章）+ 多画幅 | 1 条 10min 成片；9:16 与 16:9 |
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

---

## 20. 未决问题

> **P0 已全部关闭，没有阻塞设计或编码的问题。**

### 需要点头的两个动作

| # | 动作 | 说明 |
|---|---|---|
| 1 | `git init` + pnpm workspace + 根 `.gitignore` | 半小时；`cookies.txt` 只忽略、不删 |
| 2 | 装 WhisperX 独立 venv（Python 3.11 + CPU torch） | 约 1.5GB，装 D 盘 |

### M1 实测后才能定的参数（不需要现在拍板）

| # | 参数 | 怎么定 |
|---|---|---|
| 3 | 60s 试用额度的具体积分 | 跑 3 条 60s，取 P90 消耗 |
| 4 | 各模型 `Cin / Cout` | 按 provider 价目表配置 |
| 5 | 10 分钟渲染耗时 | 本机跑一条实测 |

### 已按默认执行（未反对即生效，不再询问）

| # | 项 | 默认 |
|---|---|---|
| 6 | 音色 | 流萤 / 银狼两个 profile 可选 |
| 7 | SRT / 封面 | v1 导出封面帧；SRT 放 M3 |
| 8 | 产物保留 | 成片 90 天、中间 7 天 |
| 9 | 并发 | 1 生成 + 1 预览，串行 |
| 10 | 草稿恢复 | 支持 |
| 11 | 语速 | 固定 1.0 |
| 12 | 多角色 | v2 |
| 13 | 水印 | 右下角固定，品牌 logo 让位 |
| 14 | 章节标题 | 可编辑 |
| 15 | 字体上传 | 不允许，只用内置授权字体 |
| 16 | 封面 / 标题 / 简介 | 封面自动，标题简介 Agent 生成 |
| 17 | 账号 | 邮箱 / 手机号都支持，一套账号按地区路由 |
| 18 | 企业席位 | v2 |
| 19 | 暂停生成 | 支持，停在节点边界 |

---

## 附：对既有文档的影响

| 文档 | 影响 |
|---|---|
| `spec-contract-v0.2.md` | scene/tts 模型作废，待重写为 v0.3（章节 + 词流 + 镜头锚点） |
| `agent-design-v0.1.md` | 节点列表新增 script/split/synth/concat/align/shots/resolve |
| `parallel-dev-plan-v0.1.md` | L1 增加对齐；L2 改为镜头级渲染；L6 改 token 计费 |
| `PRD-v0.1.md` | §13 全部有答案；§7.4/7.5 以本文 §6/§9 为准 |
