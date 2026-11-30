# VibeVideo / AI 导演

一句话 → 结构化 **Spec** → GPT-SoVITS 配音 → Remotion 逐帧渲染 → 可发布视频。

- 权威文档：`docs/design-v1.0.md`（v1.4）。冲突时以它为准。
- 共享约束：`AGENTS.md`（八条铁律、目录所有权、回报格式）。
- 当前阶段：**Wave 0 地基**。本仓库现在只包含 `packages/spec`，其余目录按并行计划逐个落地。

---

## 1. 快速开始

```bash
pnpm install

pnpm -r typecheck                 # 全仓类型检查
pnpm --filter @video/spec test    # 契约测试（node:test，全绿才算完）
pnpm --filter @video/spec build:schema   # 导出 JSON Schema 到 dist/
pnpm build                        # tsc 产出 dist/*.js + *.d.ts
```

要求 Node ≥ 22、pnpm ≥ 10。首次安装后如果要在普通 Node 里 `import "@video/spec"`，先跑一次 `pnpm build`（包导出指向 `dist/`）；只做类型检查时直接读源码（`tsconfig.base.json` 里的 `paths`）。

> `pnpm test` / `pnpm typecheck` / `pnpm build` 会先执行一次 `build:spec` 再递归；根 `.npmrc` 关闭了
> pre/post 脚本，避免 `apps/agent`、`apps/web` 各自的 pretest 并行重复构建 spec。单独跑某个包的
> 测试前，请先 `pnpm build:spec`（前端可用 `pnpm --filter @video/web test:with-spec`）。

---

## 2. 目录

```
.
├─ AGENTS.md                 # 共享约束（先读）
├─ docs/                     # 只读：设计、契约、TTS 规则
├─ packages/
│  └─ spec/                  # 地基：Spec v0.3 契约（唯一真相源）
│     ├─ src/
│     │  ├─ index.ts         # 唯一出口
│     │  ├─ version.ts       # SCHEMA_VERSION = 0.3.0
│     │  ├─ primitives.ts    # Size / Asset / AudioAsset / Theme / AudioPolicy / Segment / Word
│     │  ├─ chapter.ts       # Chapter / Script / Voice / Measurement / Shot / Cue
│     │  ├─ spec.ts          # VideoSpec 顶层结构
│     │  ├─ parse.ts         # parseSpec / safeParseSpec / validateSpec / summarizeSpec
│     │  ├─ invariants.ts    # 五条恒等式 + 校验器（错误带 jsonPath）
│     │  ├─ resolve.ts       # 锚点 → 帧（投影层唯一实现）
│     │  ├─ patch.ts         # SpecPatch 白名单 + applyPatch
│     │  ├─ canonical.ts     # canonicalJson + contentHash
│     │  ├─ migrate.ts       # 版本迁移（0.2 → 0.3 为显式占位）
│     │  ├─ timing.ts        # 整数采样点 / 帧换算（无浮点秒）
│     │  └─ json-schema.ts   # zod → JSON Schema（带 x-invariants 扩展）
│     ├─ scripts/            # gen-fixtures / build-schema
│     ├─ fixtures/valid/     # 3 个合法样本（60s / 3min / 10min）
│     ├─ fixtures/invalid/   # 6 个坏样本（每个只违反一条恒等式）
│     └─ test/               # node:test + tsx
├─ tsconfig.base.json
├─ pnpm-workspace.yaml
└─ package.json
```

---

## 3. Spec v0.3：一条音频、一条词流、一组镜头

> 旧模型（每个 scene 自带 `tts`）已作废。**不要**把 `scene.tts` 带进任何新代码。

```
音频只有一条  →  时间戳自己记账  →  镜头挂在这条词流上
稿子 → 切句 → 逐段合成 → 拼接（采样点账本）→ 逐段强制对齐 → 词流 → 镜头锚点 → 帧号
```

### 3.1 三层时间（谁写、稳不稳）

| 层 | 字段 | 写入者 | 稳定性 |
|---|---|---|---|
| 测量层 | `measurement.words[]` | 对齐器 | 只对当前音频有效 |
| 编排层 | `shots[].fromWord / toWord` | LLM | 稳定，重配不用改 |
| 投影层 | `shots[].startFrame / durationInFrames` | 代码（`resolveChapterShots`） | 派生量，绝不手写 |

**时间一律整数采样点**。毫秒、帧都是派生量：`frame = round(sample × fps / sampleRate)`，用整数 `roundDiv` 实现，不存在 `sample / sampleRate` 的浮点累加。`canonicalJson` / 校验 / 生成器全程不碰浮点秒。

### 3.2 章节

`Chapter = { script, voice, measurement, shots }`，一章一条整轨音频。改一句只影响本段所在章；章是渲染、缓存、并行的单元。成片是章节的串接（帧数按章闭合后相加）。

### 3.3 五条恒等式（`parseSpec` 每次必跑，全绿才放行）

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

### 3.4 解析入口（闸门）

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

### 3.5 修改只允许 patch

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

### 3.6 哈希即缓存键

```ts
contentHash(spec); // "sha256:<64 hex>"
```

- `canonicalJson` 递归按 UTF-16 code unit 排序键，不依赖 locale；数组顺序保留。
- 数字只接受有限值，`-0` 归一为 `0`。
- 同一个 spec 无论键序如何，hash 相同；任一字段变化 hash 必变。

### 3.7 迁移

`migrateSpec(input)`：v0.3 原样通过；**v0.2 → v0.3 是显式占位**（`MIGRATION_NOT_IMPLEMENTED`）。旧模型的每镜 `tts` 无法自动推断成「整轨音频 + 词流」，必须重跑 split → synth → concat → align → resolve，所以宁可大声失败也不产出语义错误的 spec。

---

## 4. 为什么这么定（给下游的边界）

| 决策 | 理由 |
|---|---|
| 只接受 `status: timed/rendered` | v0.3 spec 是**可渲染**契约，五条恒等式必须全绿。「还没配音」是 Agent 中间态，不是 spec |
| 时间只存整数采样点 | int16 拼接累加不漂；`durationSamples` 可以精确断言，不需要容差 |
| 帧号落盘但由代码派生 | 渲染器不许现算；同一份 spec 同音频必然同帧 |
| 章节是一等公民 | 10 分钟不能被当成一条 18000 帧的一次性任务；失败半径 = 一章 |
| patch 白名单 | Agent 最常见的破坏是「顺手改 id / 时长 / 加字段」 |
| 严格 schema（多余字段拒绝） | 契约变更必须显式升 `schemaVersion`，不能靠塞字段绕过 |

---

## 5. fixtures

| 文件 | 规模 | 用途 |
|---|---|---|
| `fixtures/valid/spec-1ch-60s.json` | 1 章 / 60s / 21 镜 | 模板冒烟、单章端到端 |
| `fixtures/valid/spec-3ch-3min.json` | 3 章 / 180s / 64 镜 | 多章、跨章一致性 |
| `fixtures/valid/spec-8ch-10min.json` | 8 章 / 600s / 213 镜 | 预算上限、长视频 |

6 个坏样本见 `packages/spec/fixtures/README.md`：每个只违反一条恒等式，且生成器与测试都会断言「没有混入第二条」。

重新生成（确定性 PRNG，同 seed 同字节）：

```bash
pnpm --filter @video/spec fixtures:gen
```

---

## 6. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 类型 | 为什么标准库不够 |
|---|---|---|
| `zod` ^4 | runtime | 需要可组合的结构校验 + 从同一份定义导出 JSON Schema（给 Python/Go 消费）。手写校验会与 schema 漂移，且无法导出 JSON Schema |
| `typescript` | dev | 类型即契约；`VideoSpec` 必须能编译期被下游引用 |
| `tsx` | dev | 直接跑 `.ts` 测试与脚本（`node --test` 需要 loader）；避免额外的构建步骤 |
| `@types/node` | dev | `node:crypto` / `node:fs` / `node:test` 的类型 |

没有引入测试框架（用 `node:test` + `node:assert`），也没有引入 bundler。

---

## 7. 不做什么

- 不写 UI、不写渲染、不调 LLM/TTS
- 不实现切句 / 停顿表 / 对齐（属于 `packages/tts`、`services/align`）
- 不把 `scene.tts` 旧模型带回来
- 不允许用 float 秒做任何累加

`docs/` 与 `fixtures/` 对其他人只读；本目录（`packages/spec`）只有地基 Agent 改。
