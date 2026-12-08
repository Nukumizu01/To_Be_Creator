# VibeVideo / AI 导演

一句话 → 结构化 **Spec** → GPT-SoVITS 配音 → Remotion 逐帧渲染 → 可发布视频。

- 权威设计：`docs/design-v1.0.md`（v1.5：Agentic + Visual System）。
- 视觉生成重构：`docs/visual-generation-v1.1.md`（ArtDirection → 舞台语法 → 语义 Scene → L0–L6 展开 → 静帧闭环；AI 生图为 P3 阶段能力，不是永久禁用）。
- **契约唯一真相源：`packages/spec` 源码。** `docs/spec-contract-v0.2.*` 是 v0.2 历史契约，只存档，不再作为实现依据；两者冲突时以 `packages/spec` 为准。
- 共享约束：`AGENTS.md`（八条铁律、目录所有权、回报格式）。
- 当前阶段：**全部模块已合入 `main`**（spec / tts / render / agent / align / worker / verify / eval / web / infra）；
  设计基线 v1.5 要求 Agent 改为 **Director loop + typed tools + skills**，代码仍处于迁移前的前半段
  （intake → brief → outline → script）。

---

## 1. 快速开始

```bash
pnpm install

pnpm -r typecheck                     # 全仓类型检查
pnpm -r test                          # 已合并模块的测试
pnpm --filter @video/spec test        # 契约测试（node:test，全绿才算完）
pnpm build                            # tsc 产出 dist/*.js + *.d.ts
pnpm build:schema                     # 导出 JSON Schema 到 packages/spec/dist/
```

fixtures 与渲染 demo：

```bash
pnpm fixtures:gen                     # 重新生成 3 个合法 + 6 个坏 Spec 样本
pnpm fixtures:audio                   # 重新生成 15s 人声 / BGM wav + assets.json

pnpm render:demo                      # fixture → 9:16 / 16:9 两版成片（默认 15s）
pnpm render:demo -- --seconds 2 --ratio 9x16   # 冒烟（只渲前 2s）
```

全模块命令：

```bash
pnpm eval                             # 评测 golden set + CI 门禁
pnpm --filter @video/worker test      # M1 渲染队列
pnpm --filter @video/verify test      # 成片评审
pnpm --filter @video/web test         # 前端预览与契约检查
```

要求 Node ≥ 22、pnpm ≥ 10。首次安装后如果要在普通 Node 里 `import "@video/spec"`，先跑一次 `pnpm build`（包导出指向 `dist/`）；只做类型检查时直接读源码（`tsconfig.base.json` 里的 `paths`）。首次渲染会下载 Chrome Headless Shell（约 150MB），建议先跑 `pnpm --filter @video/render exec remotion browser ensure`。

> `pnpm test` / `pnpm typecheck` / `pnpm build` 会先执行一次 `build:spec` 再递归；根 `.npmrc` 关闭了
> pre/post 脚本，避免 `apps/agent`、`apps/web` 各自的 pretest 并行重复构建 spec。单独跑某个包的
> 测试前，请先 `pnpm build:spec`（前端可用 `pnpm --filter @video/web test:with-spec`）。

---

## 2. 目录

```
.
├─ AGENTS.md                 # 共享约束（先读）
├─ docs/                     # 只读：设计文档；契约以 packages/spec 源码为准
├─ packages/
│  ├─ spec/                  # 已合并：Spec v0.3 契约（唯一真相源）
│  │  ├─ src/
│  │  │  ├─ index.ts         # 唯一出口
│  │  │  ├─ version.ts       # SCHEMA_VERSION = 0.3.0
│  │  │  ├─ primitives.ts    # Size / Asset / AudioAsset / Theme / AudioPolicy / Segment / Word
│  │  │  ├─ chapter.ts       # Chapter / Script / Voice / Measurement / Shot / Cue
│  │  │  ├─ spec.ts          # VideoSpec 顶层结构
│  │  │  ├─ parse.ts         # parseSpec / safeParseSpec / validateSpec / summarizeSpec
│  │  │  ├─ invariants.ts    # 五条恒等式 + 校验器（错误带 jsonPath）
│  │  │  ├─ resolve.ts       # 锚点 → 帧（投影层唯一实现）
│  │  │  ├─ patch.ts         # SpecPatch 白名单 + applyPatch
│  │  │  ├─ canonical.ts     # canonicalJson + contentHash
│  │  │  ├─ migrate.ts       # 版本迁移（0.2 → 0.3 为显式占位）
│  │  │  ├─ timing.ts        # 整数采样点 / 帧换算（无浮点秒）
│  │  │  └─ json-schema.ts   # zod → JSON Schema（带 x-invariants 扩展）
│  │  ├─ scripts/            # gen-fixtures / gen-audio-fixtures / build-schema
│  │  ├─ fixtures/           # valid / invalid / audio / assets.json
│  │  └─ test/               # node:test + tsx
│  ├─ tts/                   # 已合并：无损切句、停顿表、int16 拼接、裁剪、内容寻址缓存
│  └─ render/                # 已合并：物理 props → 逐镜头 Remotion → 章拼接 → 终混（-14 LUFS）
├─ apps/
│  ├─ agent/                 # 已合并：LangGraph 前半段 + 中段 + M1 API server（node:http + SSE）
│  └─ web/                   # 已合并：前端（M1 recipe 单一映射）
├─ services/
│  ├─ align/                 # 已合并：强制对齐（WhisperX，CPU 独立 venv）
│  └─ worker/                # 已合并：M1 渲染队列（SQLite job 表 + 单 worker + 子进程超时）
├─ infra/                    # 已合并：存储 / 队列 / 资源解析
├─ packages/verify/          # 已合并：成片评审
└─ eval/                     # 已合并：golden set + 评分 + CI 门禁
```

---

## 3. 已合并模块

| 包 | 入口 | 职责 | 验收命令 |
|---|---|---|---|
| `@video/spec` | `packages/spec/src/index.ts` | Spec v0.3 契约、恒等式、patch、帧投影 | `pnpm --filter @video/spec test` |
| `@video/tts` | `packages/tts/src/index.ts` | 切句 / 停顿 / 拼接 / 裁剪 / 缓存键 | `pnpm --filter @video/tts test` |
| `@video/render` | `packages/render/src/index.ts` | 物理 props → Remotion → mp4 → 终混 | `pnpm --filter @video/render test` |
| `@video/agent` | `apps/agent/src/index.ts` | 前半段 + 中段 Agent、M1 API server（node:http + SSE） | `pnpm --filter @video/agent test` |
| `@video/worker` | `services/worker/src/index.ts` | M1 渲染队列（SQLite job 表 + 单 worker + 子进程超时） | `pnpm --filter @video/worker test` |
| `@video/align` | `services/align/align/` | 强制对齐（WhisperX，CPU 独立 venv） | `cd services/align; .venv\Scripts\python.exe -m pytest -q` |
| `@video/verify` | `packages/verify/src/index.ts` | 成片评审 | `pnpm --filter @video/verify test` |
| `@video/eval` | `eval/src/cli.ts` | golden set + 评分 + CI 门禁 | `pnpm eval` |
| `@video/web` | `apps/web/src/main.tsx` | 前端预览（与出片共用 `@video/render/m1-demo`） | `pnpm --filter @video/web test` |

当前所有模块均已合入 `main`；各模块自己的命令、输入契约与性能数据以对应目录的 `README.md` 为准。

### 3.1 TTS 推理服务启动（M1 试运行前置）

TTS 不是 Node 服务，而是 GPT-SoVITS 的 `api_v2.py`。引擎根目录不在仓库内，用
`GSV_ROOT` / `GSV_PYTHON` 环境变量定位，**不要把 worktree 路径写死**。
`-c` 指向本仓库的 profile 配置；权重路径相对引擎根目录，换机器不要改成绝对路径。

| profile | 配置文件 | version | GPT 权重 | SoVITS 权重 |
|---|---|---|---|---|
| `firefly` | `packages/tts/config/tts_infer.firefly.yaml` | `v2` | `GPT_weights/Firefly-e15.ckpt` | `SoVITS_weights/Firefly_e12_s1404.pth` |
| `silverwolf` | `packages/tts/config/tts_infer.silverwolf.yaml` | `v2Pro` | `GPT_weights_v2Pro/SliverWolf-e15.ckpt` | `SoVITS_weights_v2Pro/SliverWolf_e8_s160.pth` |

```powershell
# 引擎路径按本机安装填写；<repo> 换成本仓库根目录
$env:GSV_ROOT="D:\Soft\GPT-SoVITS\GPT-SoVITS-v2pro-20250604-nvidia50"
$env:GSV_PYTHON="$env:GSV_ROOT\runtime\python.exe"

# Firefly v2
& $env:GSV_PYTHON "$env:GSV_ROOT\api_v2.py" -c <repo>\packages\tts\config\tts_infer.firefly.yaml -p 9880

# SliverWolf v2Pro
& $env:GSV_PYTHON "$env:GSV_ROOT\api_v2.py" -c <repo>\packages\tts\config\tts_infer.silverwolf.yaml -p 9880
```

- `GSV_ROOT` / `GSV_PYTHON` 由运行环境注入，不提交到仓库；换机器只改环境变量。
- 端口固定 `9880`，调用入口是 `POST http://127.0.0.1:9880/tts`。
- GPT-SoVITS 自带的默认 `tts_infer.yaml` **只作兜底，不作为生产真相源**；生产调用必须用 `-c` 显式指定上表 profile。
- 也可用封装命令 `pnpm --filter @video/tts gsv:serve firefly 9880` / `pnpm --filter @video/tts gsv:serve silverwolf 9880`：它会先把 profile 配置复制到缓存再启动，避免 `api_v2` 回写仓库内的配置文件。
  pnpm 10 下不要写 `gsv:serve -- firefly`：`--` 会被原样传进脚本，profile 变成 `--` 直接退出。

### 3.2 M1 本地运行（API server + worker + E2E）

M1 单章链路已经接成可运行进程：

```
Web/脚本 → apps/agent API(:8788) → LangGraph(真 LLM) → GPT-SoVITS → align
        → timed Spec → services/worker(SQLite job 表) → Remotion → mp4
        → worker callback → verify → 会话完成
```

前置：GPT-SoVITS `:9880`（见 §3.1）、align `:8787`、真实 openai-compatible LLM。
**M1 E2E 禁止 fake LLM 兜底**：缺配置 / 鉴权失败 / 余额不足都会显式失败，不降级。

```powershell
# 1) 对齐 sidecar（独立 venv；CPU）
cd services\align
.venv\Scripts\python.exe -m align.server --port 8787

# 2) API server（apps/agent，node:http + SSE）
# OpenCode Go（OpenAI 兼容 /chat/completions；会自动带 x-opencode-session 等头）
$env:AGENT_LLM_PROVIDER="opencode-go"
$env:AGENT_LLM_BASE_URL="https://opencode.ai/inference/go/openai/v1"
$env:AGENT_LLM_MODEL="<opencode-go-model-id>"
$env:AGENT_LLM_API_KEY="<opencode-go-key>"
# 也可用 OPENCODE_GO_API_KEY；M1 E2E 不允许 fake LLM
pnpm --filter @video/agent run server

# 3) worker（单进程、单重负载 job；另开一个终端）
pnpm --filter @video/worker run worker

# 4) 一条 60–90s 单章端到端
pnpm e2e:m1
```

环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENT_LLM_BASE_URL` / `AGENT_LLM_MODEL` / `AGENT_LLM_API_KEY` | 无 | 必填；openai-compatible `/chat/completions` |
| `AGENT_LLM_PROVIDER` | — | 设为 `opencode-go` 时默认 base URL 为 `https://opencode.ai/inference/go/openai/v1`，并自动注入 `x-opencode-session/client/project` 等请求头 |
| `AGENT_LLM_JSON_MODE` | `auto` | `auto` / `json_schema` / `json_object` / `none` |
| `AGENT_LLM_TIMEOUT_MS` | `120000` | 单次 LLM HTTP 超时 |
| `AGENT_PORT` | `8788` | API 端口 |
| `AGENT_M1_DEMO` | `1` | validate 后把 data-viz/code-demo 映射为两套 M1 模板 |
| `AGENT_RUNTIME` | `legacy` | `director` 时 `POST /threads` 走 Director loop（无中途确认）；`legacy` 为现有交互图 |
| `AGENT_CREDITS` | `10000` | 本地账本初始积分 |
| `AGENT_THREADS_FILE` | `.data/agent/threads.json` | 会话快照 + resume 幂等缓存 |
| `AGENT_TTS_BASE_URL` / `AGENT_TTS_PROFILE` / `AGENT_TTS_CACHE` | `:9880` / `firefly` / `D:\cache\vibe-video\tts` | TTS runtime |
| `AGENT_ALIGN_BASE_URL` | `http://127.0.0.1:8787` | align sidecar |
| `AGENT_RENDER_SCALE` | `1` | 正式 1；预览 0.5 |
| `AGENT_ASSET_DIR` | `<cwd>/.data/assets` | 本地资产库（图片/BGM/Logo）；API 与 worker 必须指向同一目录 |
| `WORKER_DB` | `<repo>/.data/worker/jobs.db` | API 与 worker 共用的 job 表；默认锚定仓库根，不随 cwd 漂移 |
| `WORKER_JOB_TIMEOUT_MS` | `900000` | 单次渲染硬超时；到点 kill 后重试 |
| `WORKER_POLL_MS` | `1000` | 空队列轮询间隔 |
| `WORKER_SHOT_CACHE` | `<cwd>/.data/render-cache/shots` | 跨 job 共享的逐镜缓存；改一镜只重渲该镜 |
| `WORKER_CALLBACK_TOKEN` | `m1-local-worker` | worker → API 回调令牌 |
| `API_BASE_URL` | `http://127.0.0.1:8788` | worker 回调地址 |

- job 状态：`queued → rendering(%) → encoding → done/failed`；失败 3 次 + 2s/4s/8s 退避。
- 同一 `dedupe_key = specId:revision:scale` 只入队一次；resume 重放不重复渲染、不重复扣费。
- M1 硬约束：同一时间只跑一个渲染 job；worker 渲染期间 API 对新生成/resume 返回
  `409 HEAVY_JOB_ACTIVE`，TTS 与渲染不并发。
- `pnpm e2e:m1` 产物在 `out/e2e/<runId>/`：`spec.json`、`words.json`、`final.mp4`、
  `trace.json`、`render/manifest.json`；跑完用 ffprobe 校验 60–90s / 1080×1920 / 有音轨。
  真实 LLM 计费记录在 `trace.json.llm`（`mode:"live"`、model、tokensIn/Out、credits、llmCalls>0）。
- `/fix` 在 M1 只记录意见，不做定点自动修复；不会伪造 patch。
- 余额不足：异常穿出节点、checkpoint 停在失败节点前；`POST /billing/topup` 后用同一个
  `/resume` 继续（`/billing/topup` 只用于本地 M1 验证，不参与正式结算）。

---

## 4. Spec v0.3：一条音频、一条词流、一组镜头

> 旧模型（每个 scene 自带 `tts`）已作废。**不要**把 `scene.tts` 带进任何新代码。

```
音频只有一条  →  时间戳自己记账  →  镜头挂在这条词流上
稿子 → 切句 → 逐段合成 → 拼接（采样点账本）→ 逐段强制对齐 → 词流 → 镜头锚点 → 帧号
```

### 4.1 三层时间（谁写、稳不稳）

| 层 | 字段 | 写入者 | 稳定性 |
|---|---|---|---|
| 测量层 | `measurement.words[]` | 对齐器 | 只对当前音频有效 |
| 编排层 | `shots[].fromWord / toWord` | LLM | 稳定，重配不用改 |
| 投影层 | `shots[].startFrame / durationInFrames` | 代码（`resolveChapterShots`） | 派生量，绝不手写 |

**时间一律整数采样点**。毫秒、帧都是派生量：`frame = round(sample × fps / sampleRate)`，用整数 `roundDiv` 实现，不存在 `sample / sampleRate` 的浮点累加。`canonicalJson` / 校验 / 生成器全程不碰浮点秒。

### 4.2 章节

`Chapter = { script, voice, measurement, shots }`，一章一条整轨音频。改一句只影响本段所在章；章是渲染、缓存、并行的单元。成片是章节的串接（帧数按章闭合后相加）。

### 4.3 五条恒等式（`parseSpec` 每次必跑，全绿才放行）

| # | 恒等式 | 机器码前缀 |
|---|---|---|
| 1 | `Σ(段样本 + 停顿样本) == 整轨样本`（段间无缝、末段停顿为 0） | `IDENTITY_1_*` |
| 2 | `words` 单调不重叠、首字从 0、末字到整轨结尾 | `IDENTITY_2_*` |
| 3 | `Σ 镜头帧 == round(整轨样本 × fps / sampleRate)` | `IDENTITY_3_FRAME_SUM` |
| 4 | 相邻镜头 `endFrame == next.startFrame`；首镜从 0 开始 | `IDENTITY_4_*` |
| 5 | `startFrame == round(words[fromWord].startSample × fps / sampleRate)` | `IDENTITY_5_*` |

额外校验（同一入口，全部拦下）：

- 镜头 0.8–8s；`talking-card` 放宽到 12s
- cue 越界 / 乱序（`atWord` 必须落在本镜 `[fromWord, toWord]`）
- 词区间重叠 / 零长度 / 越界
- 章节覆盖完整：`script.text` = 段文本拼接；每段词流文本 = 段的朗读文本；镜头词区间首尾相接覆盖全部字
- 段 ≤ 32 字；`pauseSamples` 与 `pauseAfterMs` 一致
- 画幅只接受 9:16 / 16:9 / 1:1；成片 15–600s；章 ≤10、段 ≤400、镜 ≤240

### 4.4 解析入口（闸门）

```ts
import { parseSpec, safeParseSpec } from "@video/spec";

const spec = parseSpec(agentOutput);            // 失败抛 SpecValidationError
const result = safeParseSpec(previewPayload);   // { success, data | error }
```

必须调用它的五处：API 收 Agent 输出 / TTS 回写后 / 渲染入队前 / Verify 读取 / 前端拿预览。下游禁止自己 `JSON.parse` 后直接用。

错误长这样（每条都带 jsonPath）：

```ts
{
  code: "IDENTITY_3_FRAME_SUM",
  message: "Σ镜头帧 = 1812 ≠ round(整轨样本 1920000 × 30 / 32000) = 1800（帧级不闭合）",
  jsonPath: "$.chapters[0].shots",
  identity: 3,
  expected: 1800,
  actual: 1812
}
```

### 4.5 修改只允许 patch

```ts
import { applyPatch, isPatchable, PATCHABLE_PATHS } from "@video/spec";

const next = applyPatch(spec, [
  { op: "replace", path: "chapters[0].shots[1].title", value: "新的小标题" },
  { op: "replace", path: "chapters[ch02].shots[sh03].fromWord", value: 42 },
  { op: "remove",  path: "chapters[0].shots[1].cues" },
]);
```

- `applyPatch` 先深拷贝、再逐条应用、再**重算帧号**、最后过 `parseSpec`；任一步失败整体拒绝，原 spec 不动。
- 不可 patch：`id / revision / schemaVersion / segments / words / measurement / startFrame / durationInFrames`。
- 改台词 / 换音色属于**管线动作**（重新 synth + align），不是 patch。
- 路径支持 `[*]`、下标、以及按 id：`chapters[ch02].shots[sh03].title`。

### 4.6 哈希即缓存键

```ts
contentHash(spec); // "sha256:<64 hex>"
```

- `canonicalJson` 递归按 UTF-16 code unit 排序键，不依赖 locale；数组顺序保留。
- 数字只接受有限值，`-0` 归一为 `0`。
- 同一个 spec 无论键序如何，hash 相同；任一字段变化 hash 必变。

### 4.7 迁移

`migrateSpec(input)`：v0.3 原样通过；**v0.2 → v0.3 是显式占位**（`MIGRATION_NOT_IMPLEMENTED`）。旧模型的每镜 `tts` 无法自动推断成「整轨音频 + 词流」，必须重跑 split → synth → concat → align → resolve，所以宁可大声失败也不产出语义错误的 spec。

---

## 5. 为什么这么定（给下游的边界）

| 决策 | 理由 |
|---|---|
| 只接受 `status: timed/rendered` | v0.3 spec 是**可渲染**契约，五条恒等式必须全绿。「还没配音」是 Agent 中间态，不是 spec |
| 时间只存整数采样点 | int16 拼接累加不漂；`durationSamples` 可以精确断言，不需要容差 |
| 帧号落盘但由代码派生 | 渲染器不许现算；同一份 spec 同音频必然同帧 |
| 章节是一等公民 | 10 分钟不能被当成一条 18000 帧的一次性任务；失败半径 = 一章 |
| patch 白名单 | Agent 最常见的破坏是「顺手改 id / 时长 / 加字段」 |
| 严格 schema（多余字段拒绝） | 契约变更必须显式升 `schemaVersion`，不能靠塞字段绕过 |
| 渲染只读物理 props | 渲染层看不到 `fromWord` / `startSample` / 稿子，杜绝在组件里做语义判断 |

---

## 6. fixtures

| 文件 | 规模 / 格式 | 用途 |
|---|---|---|
| `fixtures/valid/spec-1ch-60s.json` | 1 章 / 60s / 21 镜 | 模板冒烟、单章端到端 |
| `fixtures/valid/spec-3ch-3min.json` | 3 章 / 180s / 64 镜 | 多章、跨章一致性 |
| `fixtures/valid/spec-8ch-10min.json` | 8 章 / 600s / 213 镜 | 预算上限、长视频 |
| `fixtures/audio/demo-15s.wav` | 32k / mono / 16bit / 480,000 样本 | render demo 人声轨（真实入库音轨） |
| `fixtures/audio/demo-bgm-15s.wav` | 同格式 / 480,000 样本 | render demo BGM / ducking 验证 |
| `fixtures/assets.json` | `sha256:<hex> → 相对路径` | demo 的内容寻址清单 |

6 个坏样本见 `packages/spec/fixtures/README.md`：每个只违反一条恒等式，且生成器与测试都会断言「没有混入第二条」。

重新生成（确定性，同 seed / 同输入同字节）：

```bash
pnpm fixtures:gen      # 3 个合法 + 6 个坏 Spec 样本
pnpm fixtures:audio    # 15s 人声 + BGM wav，并重写 assets.json
```

音频 fixture 的 sha256 与样本数写在 `packages/spec/fixtures/README.md`；测试会校验 RIFF 头、32k / mono / 16bit、精确 480000 样本，以及「重新生成字节 == 入库字节」。

`fixtures/assets.json` 是 **fixture/demo 专用映射**，不是生产 resolver 契约：结构固定为扁平的 `sha256 → 相对路径`，不塞 `kind` / `sampleRate` / `samples` 等元数据。未来需要元数据时新增 `assets.v2.json`，不原地改结构。生产素材解析以 infra 的 `resolveAsset` 为准。

---

## 7. 依赖说明（AGENTS.md 铁律 7）

### 7.1 `@video/spec`

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `zod` ^4 | runtime | 需要可组合的结构校验 + 从同一份定义导出 JSON Schema（给 Python/Go 消费）。手写校验会与 schema 漂移，且无法导出 JSON Schema |
| `typescript` | dev | 类型即契约；`VideoSpec` 必须能编译期被下游引用 |
| `tsx` | dev | 直接跑 `.ts` 测试与脚本（`node --test` 需要 loader）；避免额外的构建步骤 |
| `@types/node` | dev | `node:crypto` / `node:fs` / `node:test` 的类型 |

### 7.2 `@video/tts`

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `@video/spec`（workspace） | runtime | `roundDiv` / `contentHash` / `spokenText` 的唯一来源，避免两套时间与文本口径 |
| `typescript` / `tsx` / `@types/node` | dev | 同 spec，保持一套 `node:test` 工具链 |

### 7.3 `@video/render`

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `remotion` + `@remotion/bundler` / `@remotion/renderer` / `@remotion/cli` | runtime | 逐帧 React → 视频的渲染基座；自研等于重写合成器 |
| `react` / `react-dom` 19 | runtime | Remotion 4 的组件模型 |
| `@fontsource/noto-sans-sc` | runtime | 中文字体随 bundle 打包，避免依赖系统字体导致跨机渲染不一致 |
| `@fontsource/noto-serif-sc` | runtime | 参考片式大字号 serif 标题需要 CJK serif；与 sans 一样随 bundle 打包，避免依赖 Windows 系统字体 |
| `zod` | runtime | props 严格校验（未知字段直接拒），与 `@video/spec` 同版本 |
| `@video/spec`（workspace） | dev | demo 适配器读 fixture / `sampleToFrame`；运行时不查库 |
| `@video/tts`（workspace） | runtime | **唯一 WAV 编码器**：`encodeWav` / `writeWav` / `parseWav`，render 不再自带 RIFF 写入 |
| `typescript` / `tsx` / `@types/node` / `@types/react` / `@types/react-dom` | dev | 类型与测试工具链 |

### 7.4 `@video/agent`

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `@langchain/core` / `@langchain/langgraph` | runtime | 多节点状态机、可中断确认点与重放；手写状态机难保证可恢复 |
| `@video/spec`（workspace） | runtime | `MAX_SEGMENT_CHARS` 与 `VideoSpec` 类型，保证 32 字/时间口径不漂 |
| `zod` | runtime | LLM 结构化输出与 Agent state 校验，同 spec 版本 |
| `typescript` / `tsx` / `@types/node` | dev | 类型与测试工具链 |

### 7.5 `@video/tts` 作为跨包 WAV 编码器

`@video/tts` 不只服务 TTS：它同时是 `@video/render` 与 `@video/eval` 的 workspace 依赖，
提供**唯一**的 WAV 编码/解析实现（`encodeWav` / `writeWav` / `parseWav`）。
44 字节 RIFF 头、PCM16 写入、data chunk 边界只维护一份，避免 render / eval 各自实现后字节漂移。

| 引用方 | 依赖类型 | 用途 |
|---|---|---|
| `@video/render` | runtime workspace | 写测试/占位 WAV、读回 fragment，保证 mux 前字节一致 |
| `@video/eval` | runtime workspace | 合成与评分时写 WAV，保证与 render 使用同一编码器 |

没有引入测试框架（统一 `node:test` + `node:assert`），也没有引入 bundler。

### 7.6 M1 运行时新增依赖

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `@video/agent` 的 `@video/render` / `@video/verify` / `@video/worker`（workspace） | runtime | server 要把 timed Spec 入队、跑真实评审、与 worker 共用 job 表；不复制这些实现 |
| `@video/worker` 的 `@video/render` / `@video/spec`（workspace） | runtime | 渲染子进程只读物理 props；类型与时间契约来自唯一来源 |
| `node:sqlite` | 标准库 | 单机 job 表的事务 claim / UNIQUE dedupe / 崩溃恢复；M1 不需要 Redis |
| 根 `tsx` / `@video/render` / `@video/spec` | dev | `scripts/e2e-m1.ts` 直接跑 TS，并复用 render 的 ffprobe 与 spec 类型 |

没有引入 Redis / BullMQ / 新 HTTP 框架：M1 单机单 worker 用标准库即可。

---

## 8. 不做什么

- 不在本 README 承诺未完成能力：M1 只有单章、两套模板；评审 VLM 未接。
- 不实现 `assetId → 存储路径` 的通用 resolver。生产素材解析以 infra 的 `resolveAsset` 为准；render demo 只查扁平的 `fixtures/assets.json`，它不扩成 resolver 结构，需要元数据时另起 `assets.v2.json`。
- 不把 `scene.tts` 旧模型带回来。
- 不允许用 float 秒做任何累加；帧号只由 `@video/spec` 的 `resolveChapterShots` 派生。

`docs/` 与 `fixtures/` 对其他人只读；`packages/spec` 只有地基 Agent 改。
