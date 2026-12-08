# ISSUE（跨目录变更申请）

> 规则：只改自己目录；跨目录改动先写 ISSUE.md。本文件由各 Agent 追加，等待对应 owner 处理。
> integration/m1 合并时按主题去重，重复条目只保留一处；已解决项在标题后标注状态。

## 对齐 Agent（feat/c-align）

### 1. 根 README 需要登记 `services/align`（已解决）

**状态（integration/m1）**：根 README §2 已登记 `services/align/`，§6 已补 Python 依赖说明。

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

### 2. 文档口径确认（已按 design-v1.0 §6.2 执行）

`docs/GPT-SoVITS-时间戳与视频构建流程.md` §4.2 的示例写的是 `device="cpu"`，
`docs/design-v1.0.md` §6.2 的代码块写的是 `device="cuda"`，但同节文字明确
「**本机跑在 CPU**（`device="cpu"`）：8GB 显存要留给 GPT-SoVITS」。
本服务按 **CPU** 实现。两份文档的代码块可以统一为 `device="cpu"`（docs 只读，未改）。

### 3. `apps/agent` 缺 `AlignTool`，现有 TTS 契约接不上对齐（已解决）

**状态（integration/m1）**：E 已补 `apps/agent/src/tools/align.ts` 与 `src/nodes/align.ts`；
`partial` / `segmentsComplete=false` 直接 abort，不把半份 words 写进 spec。

**现状**（main 同步后）：

- `apps/agent/src/tools/` 只有 `tts / render / verify / goodVido`，没有 align；
  `TtsSynthesizeResult` 只有 `assetId / sampleRate / durationSamples / clauses[]`，
  而 `clauses[]` 只有 `{ text, startSample, endSample, pauseSamples }`，**没有段 id，也没有 wav 路径**。
- `services/align` 的输入是「整轨 `wavPath` + `segments[{id,text,startSample,endSample}]`」，
  `id` 必须是 `s001` 形式（`packages/tts` 的 `concatSegments()` 已经产出 spec `Segment[]`，带 id 与采样点）。
- 因此 `Script → align` 之间还缺一层：split → synth → concat → **写 wav** → align。

**建议改动**（owner 决定）：

1. `apps/agent` 增加 `AlignTool`（HTTP `POST http://127.0.0.1:8787/align` 或 spawn `python -m align.cli`），
   payload 直接用 `concatSegments().segments` 的 `{id,text,startSample,endSample}`（**不需要 startMs/endMs**）。
2. 把 `partial: true` / `checks.segmentsComplete === false` 当失败：这份 `words` 不能写 spec。
3. `TtsSynthesizeResult.clauses[]` 补 `id`（或直接返回 `Segment[]`），并补整轨 wav 落盘路径/asset uri。
4. 图里按 `docs/design-v1.0.md` §8.1 补 `align` 节点；`service/align` 的 10 分钟音频预算约 1.5–2 分钟（CPU），
   HTTP 客户端超时不要低于 5 分钟。

**兼容性证据**：`services/align/out/align.90s.json`（真实音频 93.1s / 15 段 / 291 字）
经 `packages/spec` 的 `safeParseSpec` 校验通过（schema + 五条恒等式 0 issue，estimate 5 个）。

---

## TTS Runtime Agent（feat/b-tts）

### 1. `packages/tts` 已提供唯一的生产用 wav 出口（合并自对齐 Agent #4，已解决）

**状态（integration/m1）**：`packages/render` 与 `eval` 均已依赖 `@video/tts` 并改用 `encodeWav`，
本地手写 RIFF 头已删除。

**背景**：对齐 Agent 的 ISSUE #4 要求“不要复制第三份 wav 头”。
`packages/tts/src/runtime/wav.ts` 现已导出：

```ts
encodeWav(pcm: Int16Array, sampleRate: number): Buffer
writeWav(path: string, pcm: Int16Array, sampleRate: number): void
parseWav(bytes: Uint8Array): { pcm, sampleRate, channels, bitsPerSample }
```

44 字节头与 `packages/render/scripts/wav.ts`、`eval/src/render/wav.ts` 的布局逐字节一致，
但输入是 `Int16Array`（`concatSegments()` 的产物），不是 Float32。

**建议改动**：

- `packages/render/scripts/wav.ts` / `eval/src/render/wav.ts` 的写头部分改为
  `import { encodeWav } from "@video/tts"`；demo 的 Float32 生成器转成 int16 后再调用。
- render/eval 的 `package.json` 增加 `"@video/tts": "workspace:*"`（render 生产管线本来就需要它）。
- 删除两份 `RIFF`/`fmt `/`data` 手写头，避免三个版本漂移。

**影响面**：只影响 demo/评测音轨生成；生产 TTS 音轨已由 `synthesizeChapter()` 落盘。

**状态（2026-11-30）**：已在 `feat/d-render`（`536f9f3`）与 `feat/i-eval`（`f80ef9e`）
落地：两份本地 RIFF 头删除，改为 `import { encodeWav } from "@video/tts"`，
并增加字节级测试。根 README 的依赖登记见本文件第 7 条。

### 2. `apps/agent` 的 TTS tool 应改为调用 runtime 管线（已解决）

**状态（integration/m1）**：E 的 `apps/agent/src/tools/tts.ts` 已返回 `wavPath` + `segments`，
concat 复用 `@video/tts` 的 `concatSegments`。

**现状**：`packages/tts` 现在导出 `GsvClient` / `synthesizeChapter()`，一次返回
`{ wavPath, segments, durationSamples, pcm }`，其中 `segments` 已是 spec.Segment[]（s001…，
带 start/end/pauseSamples）。这正好补上对齐 Agent ISSUE #3 提到的“split → synth → concat → 写 wav”缺口。

**建议改动**：

- `apps/agent/src/tools/tts` 不再自己拼 wav / 不再返回只有 `clauses[]` 的旧结构；
  直接调用 `synthesizeChapter()`，把 `segments` 与 `wavPath` 传给 align。
- GPU 串行：TTS 已在 `D:\cache\vibe-video\tts\gpu.lock` 内执行；Agent 不需要再加锁。

**影响面**：`TtsSynthesizeResult` 字段会变；需要 Agent owner 确认契约后再改。

### 3. 渲染侧需要与 TTS 共用一把 GPU 锁

**原因**：design §2.1 约束 3「TTS 与渲染串行」目前只有 TTS 侧实现。
`withGpuLock()` 默认锁文件是 `<cacheDir>/gpu.lock`（生产建议
`D:\cache\vibe-video\tts\gpu.lock`）。渲染进程若不加同一把锁，仍可能和 TTS 抢 8GB 显存。

**建议改动**：render CLI / worker 在开始 Remotion 渲染前 `withGpuLock({ lockPath: "D:\\cache\\vibe-video\\tts\\gpu.lock", owner: "render" }, ...)`。
锁实现只依赖 `node:fs` 的 `wx`，不需要新增依赖；也可以由 infra 提供统一封装。

**影响面**：渲染启动会多一次等锁；TTS 与渲染不会重叠。

### 4. 本机默认引擎配置仍是“银狼 v2Pro + CPU + e5/e4”，与设计口径不一致

**现状**：`GPT_SoVITS/configs/tts_infer.yaml` 的 `custom:` 节点优先于顶层配置，
当前是 `device: cpu`、`SliverWolf-e5.ckpt` + `SliverWolf_e4_s80.pth`。
design §7.1 写的是 `SliverWolf-e15.ckpt` + `SliverWolf_e8_s160.pth`，且本机有 4060 可用。
TTS Runtime 验收时**没有改引擎配置**，而是用独立 yaml
`D:\cache\vibe-video\gsv\firefly-v2.yaml` 启动 Firefly v2（cuda + is_half）。

**需要决策**：由 infra/引擎 owner 决定是否把 `custom:` 改成设计口径，或提供
`firefly` / `silverwolf` 两套启动配置。TTS 侧只依赖 `POST /tts`，不依赖默认 profile。

### 5. `weight.json` 已在本机修复（未入库）

`D:\Soft\GPT-SoVITS\GPT-SoVITS-v2pro-20250604-nvidia50\weight.json` 原来的 v2 是
`GPT=Firefly` + `SoVITS=SliverWolf_e4_s80`（跨角色错配）。已改为：

- `v1` / `v2` → Firefly GPT + Firefly SoVITS；
- `v2Pro` → SliverWolf-e15 + SliverWolf_e8_s160。

原文件备份为 `weight.json.bak-tts-runtime`。该文件在引擎目录，不提交仓库。
`assertWeightJsonConsistent()` 会在启动/报告时继续做同角色校验。

### 6. api_v2 会原地重写 `-c` 配置（TTS 侧已绕过，需引擎 owner 知悉）

**现象**：`TTS_Config.save_configs()` 在 `init_t2s_weights` / `init_vits_weights`
（以及 `set_device` / `set_half_precision`）时调用，把 `-c` 指向的 YAML **原地重写**，
并且会按权重文件里的 `model.version` 改写 `custom.version`（Firefly v2 权重会被写成 v1）。

**TTS 侧处理**：`pnpm gsv:serve` 先把仓库配置字节复制到
`D:\cache\vibe-video\gsv\<profile>.run.yaml`，再把运行副本传给 `api_v2.py -c`；
repo 配置保持干净，`configHash` 仍按 repo 文件计算。启动握手校验的是运行副本实际加载结果。

**建议（引擎 owner 决策）**：

1. 给 `api_v2.py` 加 `--config-readonly` / 环境变量，加载后不再 `save_configs()`；**建议**。
2. 或接受“运行副本”约定，所有启动脚本统一走 `gsv:serve`，禁止直接 `-c` 仓库文件。

**影响面**：不改引擎也能跑；但不了解这一点的人会看到仓库配置被改成 v1。

### 7. 根 README 依赖表需要登记 `@video/tts` 与两套配置（owner: A，已解决）

**状态（integration/m1）**：根 README §7.2 已登记 `@video/tts`；A 的 `feat/a-debt-cleanup`
补了 `GSV_ROOT` / `GSV_PYTHON` 与 `tts_infer.firefly.yaml` / `tts_infer.silverwolf.yaml`
启动约定，并已在 integration/m1 合并。

`packages/tts` 新增了 runtime 子层与 `packages/tts/config/*.yaml`；根 README 的目录树/
依赖表需要补：`@video/tts` 同时被 render / eval 作为 workspace 依赖引用（wav 编码器），
以及 `tts_infer.firefly.yaml` / `tts_infer.silverwolf.yaml` 的启动约定。本 Agent 不改根 README。

---

## 评测 / 前端 / 校验 / Agent / infra

各自跨目录清单分别维护在 `eval/ISSUE.md`、`packages/render/ISSUE.md`、`infra/ISSUE.md`、
`apps/agent/ISSUE.md`，根 ISSUE 不重复转抄。

---

## 集成发现（integration/m1）

### I-1. M1 recipe 降级映射 D × G 不一致（已解决）

- D：`packages/render/src/m1-demo.ts` 导出纯函数 `m1RenderRecipe`，作为唯一映射表：
  `data-viz → keyword`，`code-demo → talking-card`；`applyM1DemoSubstitution` 复用同一张表。
- G：删除 `apps/web/src/lib/recipe.ts` 的自写映射，改为
  `import { m1RenderRecipe } from "@video/render/m1-demo"`；`@video/render` 增加
  `./m1-demo` 子路径导出，Vite 产物不含 Remotion。

**集成验证（integration/m1）**：`data-viz → keyword`、`code-demo → talking-card` 两端一致；
预览字段 `shot.renderRecipe` 与出片 `applyM1DemoSubstitution` 的 `to` 对 12 个镜头逐一相等。

---

## J 运行时集成（feat/j-runtime）

### J-1. `packages/render/src/m1-demo.ts` 相对导入缺少 `.js`（已改）

`import type { Recipe } from "./types"` 在 NodeNext/跨包消费时无法解析。改为 `./types.js`；
只改导入后缀，不涉及映射逻辑。否则 `@video/render/m1-demo` 无法被 apps/agent 直接引用。

### J-2. `packages/verify` evidenceDir 被按 evidencePath 校验（已改）

`verifyVideo()` 把 `evidence/<videoId>` 目录传给 `toRelativeEvidencePath()`，后者要求
`evidence/<videoId>/<file>` 三段，导致任意非空 outDir 都报 `VERIFY_FAILED`。
改为相对路径 + `isSafeEvidenceDir()` 校验；`issue.evidencePath` 仍走严格三段校验。
这让 `verify.run` 在 API worker 回调里可用；42 项 verify 测试仍全绿。

### J-3. apps/agent 的 build 与 runtime 共享 tsconfig

server / 真实 tools 需要 import `@video/render`、`@video/verify`、`@video/worker` 的源码或
dist；`tsconfig.json` 改为 Bundler + paths（typecheck），`tsconfig.build.json` 仍按 NodeNext
产出 dist。运行 server 用 `tsx`，不依赖先 build agent。

---

## 地基 Agent（feat/m1-spec04）：Spec 0.4.0 已落地

**状态（2026-12-05）**：`packages/spec` 已实现 `schemaVersion = "0.4.0"`，`shots[].scene` 成为唯一视觉真相源；
五条恒等式不变，scene 不参与时间计算；旧 Spec 无 scene 仍合法。
以下改动在其它目录，按铁律 5 只记录，未直接修改。

### S-1. 渲染 Agent：Scene 类型与校验改为从 `@video/spec` 导入

**现状**：`packages/render/src/kit/schema.ts` 维护了一份本地 `SceneSchema`，且：
- `ARCHETYPES` 只有 4 个；
- `MotionSpec` 用 `atFrame` / `exitAtFrame` / `stagger.stepFrames`；
- `ImageLayer` 用 `src` 而不是 `assetId`。

**建议改动**：

1. 删除本地 Scene 字段表，改为 `import { SceneSchema, SCENE_ARCHETYPES, M1_SCENE_ARCHETYPES,
   M2_SCENE_ARCHETYPES, MOTION_PRESETS, ... } from "@video/spec"`；`packages/render` 已依赖
   `@video/spec`（dev），生产构建按 workspace 依赖处理。
2. `ARCHETYPES` 扩到 10 个；M1 渲染 6 个：`hero-statement / stat-slam / split-compare /
   list-reveal / data-chart / title-card`；`process / diagram / image-focus / quote` 在 M2 实现。
3. 适配器负责 `atWord → atFrame`：`atWord` 是**章内绝对词下标**，换算成镜内相对帧；
   渲染内部仍只认 `atFrame`，但**不许**把 `atFrame` 写回 spec。
4. `ImageLayer.assetId` 在适配层经 `AssetResolver` 换成 `src`；渲染层不实现存储。
5. 删除 `stagger.stepFrames` 的 spec 入口；延迟帧由代码按镜头时长派生。

**影响面**：`src/kit/schema.ts`、`src/kit/types.ts`、`src/kit/demo.ts`、`src/kit/layout.ts`、
`src/props.ts` / `specToProps`。现有 4 版式 demo 行为不变。

### S-2. Agent Agent：shots 输出 scene 与生成元数据

**建议改动**：

- `ShotDraftSchema` 增可选 `scene` 与 `intent / beatType / visualClaim / textRole`。
- 新增 `finalizeScene`：补 layer id、clamp `atWord` 到本镜 `[fromWord, toWord]`、校验槽位与图层上限。
- 预算新增 `maxLayersPerShot = 12`；`maxShots / maxLlmCalls` 不变。
- `artifact.patch` 白名单已包含 `chapters[*].shots[*].scene` 与 4 个元数据字段；
  仍禁止写帧、毫秒、采样点。
- 非法 scene 不静默转旧版式；只有 `scene` 缺失才走 legacy recipe。

### S-3. 评审 Agent：新增 Scene / 静帧检查

**建议改动**：

- `verify.stills` 增加：纯文字 = error；合格锚点面积 <6% = error；同 block 连续 >2 = warn；
  死帧 >2.5s = error、1.5–2.5s = warn；标题/视觉文字与字幕相似度 ≥0.6 = error（整句）。
- Spec 只拦 `SCENE_TEXT_ONLY` 与 `SCENE_ATWORD_OUT_OF_RANGE`；**面积 ≥6% 的合格锚点由 Verify 执行**。
- Issue 增加可选 `layerId`。

### S-4. 前端 Agent：预览必须复用同一个 SceneRenderer

- 预览读取 `shots[].scene`，由同一个适配器做 `atWord → atFrame`。
- 不要自写版式映射，也不要用 CSS transition 模拟转场。
- M1 的 `applyM1DemoSubstitution` 继续保留；M2 删除时两端一起删。

### S-5. 文档 / README 口径

- `README.md` §2 / §4 仍写 “Spec v0.3 / SCHEMA_VERSION = 0.3.0”，需同步为 v0.4.0。
- `apps/web/README.md` 的 “VideoSpec v0.3” 需同步。
- `packages/render/docs/visual-modules-v0.2.md` 已有“已被 v1.5 取代”；`visual-dsl-v0.1.md`
  已补同样提示。
- 新文档：`docs/agent-runtime-v1.0.md`、`packages/render/docs/visual-system-v1.0.md`。


---

## 评审 Agent（feat/m1-verify-stills）：verify.stills 已落地

- `packages/verify` 新增 `verifyStills()` / `verifyStillsAsync()`：输入 timed Spec + `storyboard@1` manifest，输出 `GateResult(stage=still)`；manifest 缺失 / 未 pass / propsHash 变化 / still 缺失直接拒绝。
- 5 条 still 规则：visual-anchor / caption-duplication / archetype-repeat / reveal-late / data-integrity / overflow；锚点与溢出复用 `@video/render` 的 `specToProps` + `validateScene`（不复制第三份规则）。
- `Issue` 增加 `stage: "still" | "video"` 与可选 `layerId`；原 8 条 video 机检与旧测试保留。

### V-1. apps/agent 的 StoryboardManifest 仍是 Phase 1 形状（需 Agent Agent 适配）

`apps/agent/src/director/types.ts` 的 manifest 是 `{ specId, specRevision, specHash, stillsPerShot, shots[{ shotId, fromWord, toWord, startFrame, stills[{frame,path}] }] }`；
而 render 的 `storyboard@1` 是 `{ schemaVersion, propsHash, block, stills[{fraction,frame,file}], anchorPct, anchorPath, anchorLayers, errors, pass }`。
Runtime 的 `verify.stills` 端口应改用 render manifest（并把 `path` → `file`），否则无法做 propsHash / anchorPct / 每镜 3 still 的硬门。本 Agent 未改 apps/agent。

### V-2. apps/agent build 已被 `@video/render` 源码导出影响（历史问题）

`@video/render` 的 `main/types` 指向 `.ts` 源码且没有 dist；`pnpm --filter @video/agent build` 会报 TS2835/TS6059。
verify 用 `types/render.d.ts` 构建期 shim + `pretest/prebuild` 先 build `@video/spec` 规避；agent 侧需 render 出 dist，或在 tsconfig.build 加同样的 paths shim。

---

## Agent Generation Agent（feat/m1-agent-generation）：Beat → Shot → Scene 已落地

- apps/agent 新增 `beats.write / beats.patch / shotPlan.write / shotPlan.patch / scenePlan.write / scenePlan.patch`，由 `AGENT_GENERATION=beats` 切换；默认仍是旧 `shots.plan` fallback。
- 8 类 beat、M1 6 block 回退表、无锚点失败、数据/图片纪律、atWord 越界、场景不含帧/毫秒、重放幂等均已有测试。
- 校验直接 import `@video/render` 的 `BLOCKS / blockManifest / validateScene`，没有复制第二份 slot 清单。

### AG-1. 需要 `@video/render` 暴露 `resolveLayout` / slot region（非阻塞）

**现状**：`blockManifest.slots` 只给 `name / required / accepts`，没有 `region`。Agent 生成 scene 时能写 `id / z / 字号 / 槽位 / 运动 / atWord`，但 `layer.region` 只能留空，由渲染器按 slot 默认布局补齐。

**建议**：`@video/render` 导出 `resolveLayout(archetype, size)`（或给 `SlotManifest` 加 `region`）。这样 `scenePlan` 可以显式写 region，同时仍只以 registry 为唯一真相源。

**影响**：不阻塞 M1；当前行为等价于“代码不写 region、渲染器用 slot 默认区域”。

### AG-2. 建议 verify.stills 消费 shotPlan 元数据（可选）

`verify.stills` 已接收 `shots[{ shotId, block, visualClaim, textRole }]`；Agent 的 scenePlan 已把 `intent / beatType / visualClaim / textRole` 写进 Spec 镜头。建议评审侧后续把 `beatType` 也放进 still 报告，便于按 beat 统计锚点/复读问题。

---

## 前端 Agent（feat/m1-web-storyboard）：预览 / 故事板已落地

**状态（2026-12-05，未合并）**：`apps/web` 已完成 M1 只读 storyboard、静帧 Issue 展示、
预览复用 `@video/render` 的 `ChapterScene` / `ShotScene`。以下改动在其它目录，
按铁律 5 只记录，未直接修改。

### WEB-1. `@video/render` 需要浏览器安全的 preview 子路径（非阻塞）

**现状**：`packages/render/package.json` 的 `exports` 只有 `.` 与 `./m1-demo`；
web 只能相对路径 import `packages/render/src/compositions/ChapterScene.tsx` /
`ShotScene.tsx` / `src/types.ts` / `src/theme.ts`。路径一旦调整，前端会直接编译失败。

**建议**：加两行导出（不新增运行时依赖）：

```json
"./preview": { "types": "./src/preview.ts", "import": "./src/preview.ts" },
"./compositions": { "types": "./src/compositions/ChapterScene.tsx", "import": "./src/compositions/ChapterScene.tsx" }
```

`src/preview.ts` 只 re-export 浏览器安全的 `SceneRenderer` / `ChapterScene` / `ShotScene` /
`resolveTheme` / 类型，并**不** import `adapters/fromSpec`、`kit/registry`、`pipeline/*`。

**影响**：只影响 import 路径；Vite 产物内容不变。

### WEB-2. `@video/spec` 包入口带 `node:crypto`，浏览器无法消费（阻塞“直接调 specToProps”）

**现状**：`packages/spec/src/index.ts` re-export `canonical.ts`，后者 `import { createHash } from "node:crypto"`。
因此 web 不能 import `@video/spec` 包入口，也不能直接调用 render 的 `specToProps` /
`sceneToProps`（它们运行时 import 包入口），Vite 构建会失败。

**web 当前处理**：`apps/web/src/lib/render-adapter.ts` 自己实现唯一换算点
（`atWord → atFrame` 与 `words.f/n`），复用 `packages/spec/src/timing.ts` 的 `sampleToFrame`；
`test/render-parity.test.ts` 用同一份 Spec 调 render 的 `specToProps` 做**深度相等**断言，
任何漂移会红。但这是复制而非复用，长期应删除。

**建议（二选一，建议 A）**：

- **A**：`packages/spec` 增加 `./timing` / `./scene` / `./browser` 子路径导出，
  不经过 re-export canonical 的入口；render 的 `fromSpec` 改为从子路径 import。
- **B**：render 提供 `@video/render/preview`，把 `sampleToFrame` 作为参数注入，
  或由调用方传入已经换算好的物理 props。

**影响**：解决后 web 可删除 `render-adapter.ts` 的换算代码，只保留 `Props` 组装。

### WEB-3. 故事板 manifest 的生产者归属（apps/agent / worker）

**现状**：`packages/render/src/pipeline/storyboard.ts` 依赖 `node:crypto`（propsHash）与
Chromium（still 落盘），浏览器不能生成。mock 用
`apps/web/scripts/gen-storyboard.ts` 预生成 `storyboard-916.json`，并把它当后端产物返回。

**请求**：真实 `/threads/:id` 快照增加：

```ts
storyboard: StoryboardManifestView | null  // = storyboard@1
```

字段至少：`schemaVersion / chapterId / fps / size / durationInFrames / propsHash /
shots[{ shotId, block, stills[{fraction,frame,file,src?}], anchorPct, anchorPath,
anchorLayers, errors, warnings, pass }] / pass / acceptedWithWarnings`。
`still.src` 可选（可直接给静态 URL）；缺省时 web 按 `frame` 用同一 `ShotScene` 现渲。

**影响**：不阻塞 M1 mock；真实接口上线前必须补，否则故事板页显示空状态。

### WEB-4. `VerifyIssue` 的 `stage` / `rule` 字段确认

web 已按 verify 的 `Issue` 镜像 `stage: "still" | "video"`、`rule?`、`layerId?`；
旧字段保持可选，避免破坏既有接口。请评审侧确认对外的 JSON 字段名与
`acceptedWithWarnings` 的返回位置（manifest 内 / 快照顶层）。

### WEB-5. 字体与品牌 logo（非阻塞）

- 预览未加载 `@fontsource/noto-sans-sc`（会把上百个 woff2 打进 web 产物），
  Windows 上可能回退 Microsoft YaHei；布局一致、字形不完全一致。
  若要严格逐帧比对，建议 render 提供**子集字体**或 web 按需加载。
- web 的 Spec 投影只有 `theme.logo.name`，没有 `assetId → src` 解析；
  预览暂不画 logo。真实接口若给 `logo.src`，`ShotScene` 可直接支持。

### WEB-6. 跨目录：resume 防呆（apps/agent + apps/web，已实现）

**现象**：图停在大纲确认时，收到迟到的「确认需求」（`kind:"brief"`）resume，
`confirmOutline` 的 `parseOutlineResume` 直接 abort（`INVALID_RESUME`），
且 `resumeThread` 在 abort 后仍把卡片标成 approved，会话彻底无法继续。

**改动（本 Agent 已落地，两个目录一起改）**：

- `apps/agent/src/runtime.ts` 新增 `pendingInterrupt()`：从 checkpointer 的
  `StateSnapshot.tasks[].interrupts[]` 读图真实停在哪一步，不信 UI 消息。
- `apps/agent/src/server.ts` 新增 `assertResumeStep()`：resume.kind 与当前
  interrupt 不匹配时返回 409 `STALE_RESUME` / `NO_PENDING`，不进入图；
  幂等缓存命中仍然优先返回旧结果。
- 图 abort 时不再把待确认消息标成 approved（避免「已确认」假象）。
- `apps/web/src/lib/api/http.ts` 非 2xx 时读服务端 `error.message`；
  `apps/web/src/pages/AgentPage.tsx` 的 `resume()` 增加 in-flight 防重复。

**影响面**：只影响错误路径；正常 resume 行为、幂等语义不变。

### INFRA-1. 跨目录：worker 默认 job 表路径改为仓库根（services/worker，已实现）

**现象**：API 从 `apps/agent` 启动、worker 从 `services/worker` 启动，两边都用相对
`.data/worker/jobs.db`，于是各自生成一份 job 表；worker 永远看不到 API 入队的 render job，
任务一直停在 `queued`。

**改动（已落地）**：
- `services/worker/src/jobs.ts` 的 `defaultJobDbFile()` 改为锚定仓库根
  `resolve(WORKSPACE_ROOT, ".data/worker/jobs.db")`，不再依赖进程 cwd。
- 新增测试覆盖“换 cwd 默认路径不变”。
- 显式设置 `WORKER_DB` 仍然优先，`scripts/e2e-m1.ts` 的隔离 DB 行为不变。

**影响面**：新任务会统一落到根 `.data/worker/jobs.db`；重启前已经入队到
`apps/agent/.data/worker/jobs.db` 的旧任务不会自动迁移。旧任务对应的 LangGraph
checkpoint 已随 API 重启丢失，建议重新生成，或按 Spec 直接离线渲染。

### AGENT-1. 跨目录：自由画面纯文字 abort + abort 后确认卡仍可点（apps/agent + apps/web + scripts，已实现）

**现象**（截图）：scenes 节点把 LLM 画面交给 `buildFreeformScene` 后，只要有一镜是纯文字就直接 abort；
旧确认卡仍显示为 pending，用户再点「确认大纲」得到 409 `NO_PENDING`，只能新建项目。

**改动（已落地）**：
- `apps/agent/src/generation/schemas.ts`：`FreeformShotDraftSchema` 增加两个 refine：
  视觉锚点（≥1 非文字层，且满足 chart / 单层 ≥6% 安全区 / ≥3 层联合 ≥6%）和对比度
  （大面积 fill=fg + alpha≥0.5 的背景块不能配 fg 文字，避免同色吞字）。
  不满足时由 `callStructured` 带着 feedback 重写。
- `apps/agent/src/nodes/scenes.ts`：画面构建失败不再立即 abort；带具体几何错误只重画失败镜头，
  最多 2 轮（`MAX_SCENE_REPAIRS`）。批次改为 3 镜 / 8192 max_tokens，批次并行；撞 max_tokens
  时自动拆半重画。构建后由代码轮换 backdrop + flash 入场，保证 verify 能检测到硬切。
- `apps/agent/src/generation/prompts.ts`：自由画面 prompt 增加视觉母题、构图差异、首尾可截图帧要求，
  并接收 brief / outline，保证整片风格一致。
- `apps/agent/src/llm/prompts/script.ts` + `lib/scriptRules.ts`：旁白目标从 4.0 提到 4.5 字/秒，
  SCRIPT_RATE 反馈区分偏短/偏长，避免模型反复写 3.88 字/秒撞下限。
- `apps/agent/src/server.ts` + `server/store.ts` + `apps/web`：abort 时把残留 pending 确认卡标为
  `expired`；旧线程带 `lastError` 时加载也自动折叠。前端显示「这一轮没有完成，确认已失效」。
- `packages/verify/src/shots.ts`：flash 转场会产生相邻两个切点，合成一个；片头 <300ms 的切点
  视为开场 flash 丢弃，避免被误判成 0.17s 假镜头。
- `scripts/e2e-m1.ts`：`--input "…"` 空格写法以前会被解析成布尔 `true`；已支持空格分隔值。
  长请求改用 node:http（不受 undici 5 分钟 headersTimeout 限制）；freeform scene 存在时不再
  用 legacy recipe 限制成 talking-card/keyword。

**影响**：正常 resume / 幂等语义不变；旧线程不再出现必然 409 的确认卡。新增测试：
`mid-stage.test.ts` 纯文字 schema 重试 / 锚点迟到重画 / flash+backdrop、`generation.test.ts`
同色吞字、`server-e2e.test.ts` abort → expired → NO_PENDING、`packages/verify/test/shots.test.ts`
flash 切点合并。

---

## 视觉生成 v1.1 P0（2026-12-07，用户授权跨目录实现）

**原因**：`docs/visual-generation-v1.1.md` 的 P0 需要同时改生成、渲染、评审三处；
用户明确要求“开始改动”，本次按授权直接落地，并在此登记跨目录改动。

**已改动：**

- `apps/agent`
  - 新增 `src/generation/artDirection.ts`：4 个 mood、theme 映射、prompt、单镜 backdrop/camera 默认值。
  - `nodes/scenes.ts` / `director/tools/generation.ts` / `generation/prompts.ts`：接入 ArtDirection；删除强制 `flash` 与按镜轮换 `backdrop`。
  - `spec/draft.ts`：默认字幕 `plain`、14 字/行。
  - `scripts/restyle-spec.ts`：把既有 timed Spec 重套 ArtDirection，用于无 TTS/LLM 的视觉验收。
- `packages/render`
  - `theme.ts` / `components/Caption.tsx`：字幕按短边 3.6%（1080 档约 39px）、plain、字重 500/600；hero 14.5%、title 9%。
  - `kit/SceneRenderer.tsx`：章级进度条；Atmosphere 粒子/星点/柔光光锥/扫描光。
  - `kit/layers.tsx`：shape 渐变 + 柔光；accent 标题渐变。
  - `pipeline/render.ts`：`SHOT_RENDER_VERSION` 升 `shot-v2`，避免视觉代码变化后命中旧缓存。
- `packages/verify`
  - `chapters.ts` / `pipeline.ts` / `adapters/agent.ts`：有 Spec 时按 `startFrame / durationInFrames` 分镜（含多章绝对帧），无 Spec 才像素切镜。

**验证：**

- `pnpm --filter @video/agent test` 110/110
- `pnpm --filter @video/verify test` 57/57
- `pnpm --filter @video/render test` 92/92
- `pnpm -r typecheck` 0 error
- 示例：`out/visual-v1.1-example/`（15s 冒烟，−14.09 LUFS）

**影响**：旧 Spec 仍可渲染；ArtDirection 只写 `theme.palette / caption / motion` 与 `scene.backdrop / camera / transitionIn`。
Spec schema 未改；AI 生图仍为 P3。

### 视觉生成 v1.1 P1（2026-12-07，参考级收敛）

- `packages/spec`：freeform slot 前缀从 `free-` 扩到 `(free|stage)-`；不改 `LayerKind` 枚举。
- `packages/render`：
  - `kit/layers.tsx` 新增 `StageLayerView`：`stage-stars / moon / orbit / halo / figure / pillar / hud`；
  - `kit/SceneRenderer.tsx`：月亮镜头隐藏地面光圈；label 改 plain；星尘改 7×13 抖动网格；
  - `kit/reference.ts` + `cli/kit.ts --reference`：12s 参考级样片。
- `apps/agent`：
  - `generation/sceneExpand.ts`：`expandCinematicScene` 删除旧自由 shape、提升标题、注入 stage 层、移除 ghost；
  - `nodes/scenes.ts` 与 `scripts/restyle-spec.ts` 接入；
  - `generation/index.ts` 导出。

**验证**：agent 112/112、render 92/92、verify 57/57；`pnpm -r typecheck` 0 error。
**示例**：`packages/render/out/kit/reference/video/kit-reference.mp4`、`out/visual-v1.1-example/render/9x16/demo-9x16-final.mp4`。

---

## STYLE-1. 新增 packages/style（2026-12-08，跨目录：渲染 + Agent + 根目录）

**原因**：下一阶段 Phase 0 引入 Style Pack，需要 Agent 与渲染共用同一份视觉规格；按 AGENTS.md 铁律 5 登记。

**已改动**：
- 新增 `packages/style`：3 个 pack（noir-cinema / parchment / whiteboard-handdrawn）、`compileStyle`、`validateStylePack`、`selectStylePack` 与测试；owner = 渲染 Agent。
- `apps/agent`：`artDirection` 支持显式 `stylePack` / `AGENT_STYLE_PACK`，编译到 theme/scene；`build` 与 `pretest` 增加 style 构建。
- `apps/agent/types/render.d.ts`：补齐 build shim 的 anchor 常量（否则 `agent build` 失败）。
- `AGENTS.md`：目录所有权登记 `packages/style`。

**影响**：旧 mood 路径保留；未设置 Style Pack 时行为不变。Spec schema 未改。

---

## STILL-1. critic.stills 闭环（2026-12-08，跨目录：评审 + Agent）

**原因**：Phase 1 1-2 需要静帧门失败后自动修、再验，避免把 error 留给成片渲染。

**已改动**：
- `packages/verify`：新增 `runStillGateLoop`（评估 → fix → 再验，默认最多 2 轮；fix 返回 null 立即停），并从 index 导出。
- `apps/agent`：新增确定性 `fixStillIssues`（freeform 纯文字补锚点、删整句复读文本、迟到入场改到镜头首词），从包入口导出。
- 测试：loop 机制 3 条、fixer 3 条、真实 `verifyStills` 集成 1 条（纯文字 → 补锚点 → pass，revision +1）。

**影响**：只新增纯函数/库入口，未改现有 verify 规则；Director 工具接入在后续提交。

---

## ASSET-1. 本地资产 Provider v1（2026-12-08，跨目录：Agent + Worker + 根 README）

**原因**：Phase 1-6 需要图片 / BGM 本地登记、license 元数据、Spec assetId 引用与渲染解析。

**已改动**：
- `apps/agent/src/assets/store.ts`：内容寻址 `sha256:<64>`，`index.json + files/`；license 硬前置（user-owned / cc0 / cc-by / licensed）；图片 20MB、Logo 5MB、BGM 50MB；同内容去重。
- `apps/agent/src/server.ts`：`GET /assets`、`POST /assets`、`GET /assets/:id/file`；`AssetView` 增加 license / previewUrl。
- `apps/agent/scripts/assets.ts`：register / list CLI。
- `services/worker/src/assets.ts` + `render-job.ts`：从 `AGENT_ASSET_DIR` 按 sha256 复制到 job `public/assets`，供 render AssetResolver 使用。
- `README.md`：登记 `AGENT_ASSET_DIR`（API 与 worker 必须指向同一目录）。

**影响**：Spec schema 未改，assetId 仍走既有 `sha256:` 约束；未配置 `AGENT_ASSET_DIR` 时各进程使用自己的 `.data/assets`。

