# Spec fixtures

Spec 样本由 `scripts/gen-fixtures.ts` 生成（确定性 PRNG，同 seed 同字节）；
音频样本由 `scripts/gen-audio-fixtures.ts` 生成（确定性合成，同输入同字节）。
重新生成：`pnpm --filter @video/spec fixtures:gen` 与 `fixtures:audio`；体检报告：`pnpm --filter @video/spec fixtures:report`。

生成器在落盘前会自检：

- 合法样本必须通过 `parseSpec`（五条恒等式全绿）
- 坏样本必须**只**违反一条恒等式（`Set(identity).size === 1`），且产生预期的机器码

所以 fixtures 本身就是一份可执行的契约测试。

---

## 1. 合法样本（`valid/`）

| 文件 | 章节 | 段 | 字 | 镜头 | 时长 | 帧 | contentHash |
|---|---|---|---|---|---|---|---|
| `spec-1ch-60s.json` | 1 | 14 | 241 | 21 | 60,000ms | 1,800 | `sha256:f512a4c914d9b676…` |
| `spec-3ch-3min.json` | 3 | 44 | 764 | 64 | 180,000ms | 5,400 | `sha256:d8ead7c090db6e62…` |
| `spec-8ch-10min.json` | 8 | 136 | 2379 | 213 | 600,000ms | 18,000 | `sha256:e3a738a5d03a1229…` |
| `spec-scene-60s.json` | 1 | 14 | 241 | 21 | 60,000ms | 1,800 | `sha256:dd114915a6af1f11…` |

共同假设：32kHz 单声道、30fps、1080×1920、`status: "timed"`、采样点全为整数、`schemaVersion: "0.4.0"`。

用途：

- **60s / 1 章**：模板冒烟、单章端到端（M1）
- **3min / 3 章**：跨章一致性、章节独立缓存
- **10min / 8 章**：预算上限（213 镜 ≤ 240）、长视频渲染
- **Scene 60s / 1 章**：`shots[].scene` 冒烟，覆盖 M1 6 个 block（`hero-statement` / `stat-slam` / `split-compare` / `list-reveal` / `data-chart` / `title-card`）与 4 个生成元数据字段；无 scene 的三个旧样本继续验证 legacy 路径。

## 2. 坏样本（`invalid/`）

每个都是 `spec-1ch-60s.json` 的深拷贝（体积小、好读），只做一处最小改动。
「只违反一条恒等式」由生成器断言，测试再验一次。

| 文件 | 恒等式 | 改了什么 | 观察到的错误 |
|---|---|---|---|
| `identity-1-sample-sum.json` | 1 | `segments[1].startSample -= 1`（段间 1 样本空洞） | `IDENTITY_1_SEGMENT_CHAIN` @ `$.chapters[0].script.segments[1].startSample`<br>`IDENTITY_1_SAMPLE_SUM` @ `$.chapters[0].measurement.asset.durationSamples` |
| `identity-2-word-overlap.json` | 2 | `words[1].startSample = words[0].endSample - 200` | `IDENTITY_2_WORD_OVERLAP` @ `$.chapters[0].measurement.words[1].startSample` |
| `identity-2-word-tail.json` | 2 | 末字 `endSample -= 500` | `IDENTITY_2_WORD_TAIL` @ `$.chapters[0].measurement.words[240].endSample` |
| `identity-3-frame-sum.json` | 3 | 首章末镜 `durationInFrames += 12` | `IDENTITY_3_FRAME_SUM` @ `$.chapters[0].shots` |
| `identity-4-shot-gap.json` | 4 | `shots[1].durationInFrames -= 15`、`shots[2].durationInFrames += 15`（Σ 帧不变） | `IDENTITY_4_SHOT_GAP` @ `$.chapters[0].shots[2].startFrame`、`$.chapters[0].shots[3].startFrame` |
| `identity-5-shot-start-off-word.json` | 5 | `shots[0].durationInFrames += 1`、`shots[1].startFrame += 1`、`shots[1].durationInFrames -= 1`（Σ 帧、相邻关系都不变） | `IDENTITY_5_SHOT_NOT_ON_WORD` @ `$.chapters[0].shots[1].startFrame` |

### 2.1 Scene 坏样本（结构规则，不属于五条恒等式）

从 `spec-scene-60s.json` 深拷贝，只改一处。

| 文件 | 规则 | 改了什么 | 观察到的错误 |
|---|---|---|---|
| `scene-text-only.json` | 至少 1 个非文字层 | 把首镜 scene 换成单个 text 层 | `SCENE_TEXT_ONLY` @ `$.chapters[0].shots[0].scene.layers` |
| `scene-atword-out-of-range.json` | `atWord` 落在本镜词区间 | `scene.layers[0].motion.atWord = toWord + 1` | `SCENE_ATWORD_OUT_OF_RANGE` @ `...scene.layers[0].motion.atWord` |
| `scene-unknown-archetype.json` | 10 个 block 枚举 | `scene.archetype = "timeline"` | `SCHEMA_INVALID_VALUE` @ `$.chapters[0].shots[0].scene.archetype` |

> Spec 只做结构校验：text-only 与 atWord 越界。面积 ≥6% 的合格锚点由 Agent / Render / Verify 执行。

### 为什么这些改法不会连带触发别的恒等式

| 文件 | 说明 |
|---|---|
| identity-1 | 只动段起点，词流、帧号、镜头都不变；两条错误都属于恒等式 1（账本闭合 + 段间连续） |
| identity-2 overlap | 选的是镜头内部第 2 个字，不是镜头边界，所以不会连带破坏恒等式 5 |
| identity-2 tail | 末字只提前结束，仍在所属段窗口内，不动帧号 |
| identity-3 | 只加末镜时长：无「下一镜」可比，相邻关系不变；Σ 帧多 12 |
| identity-4 | 一镜少 15 帧、下一镜多 15 帧：Σ 帧闭合、所有起点仍是字的起始帧，只剩接缝不连续（一处空档 + 一处重叠） |
| identity-5 | 起点后移 1 帧，同时上一镜拉长 1 帧、本镜缩短 1 帧：Σ 帧与相邻关系都保持，只有「起点不在字上」 |

## 3. 音频 fixtures（`audio/` + `assets.json`）

渲染 demo 需要一条**入库的真实音轨**，不能在运行时合成占位音频。

| 文件 | 格式 | 样本数 | sha256 |
|---|---|---|---|
| `audio/demo-15s.wav` | 32kHz / mono / 16bit PCM | 480,000 | `sha256:2793f1f88be633eb1badd5346b1affbcace0d6e9b3d1ba5921238b65485824d1` |
| `audio/demo-bgm-15s.wav` | 32kHz / mono / 16bit PCM | 480,000 | `sha256:2f5410505c615956b41c9b1c990dba5ac76a02764336bb68b99605f1eb6f5879` |

- 15s = 450 帧 @ 30fps；`480000 = 450 × 32000 / 30`，整数采样点，无浮点秒。
- 这是 demo 用的 15s 切片，**不是** `valid/spec-1ch-60s.json` 的整章音轨；不要用它替换 `measurement.asset.id`。
- 人声轨按 `valid/spec-1ch-60s.json` 前 450 帧的词流逐字生成短音；BGM 是 15s 整数周期铺底，循环无爆音。
- `assets.json` 是 **fixture/demo 专用映射**：结构固定为扁平的 `sha256:<hex> → 相对路径`，路径相对本目录；**不是**生产 resolver 契约，不塞 `kind` / `sampleRate` / `samples` 等元数据。
- 未来需要元数据时新增 `assets.v2.json`，不要原地改结构。demo 只做清单查找 + 哈希校验；生产素材解析以 infra 的 `resolveAsset` 为准（见 `packages/render/ISSUE.md` #3）。

重新生成（确定性，同输入同字节）：

```bash
pnpm --filter @video/spec fixtures:audio
```

## 4. 约束

- 不要手改 fixtures；改生成器再重跑，否则 hash 与文档会漂。
- 新增坏样本时必须：只违反一条恒等式 + 断言机器码 + 错误带 `jsonPath`。
- 音频 fixture 只允许改 `scripts/audio-fixtures.ts` 后重跑 `fixtures:audio`；测试会逐字节比对。
- `docs/` 与 `fixtures/` 对其它 Agent 只读；改动请找地基 Agent。
