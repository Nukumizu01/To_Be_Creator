# @video/agent

LangGraph Agent：**对话 → Brief → 大纲 → 稿件 → timed VideoSpec → 渲染入队 → 评审**。

TTS / 对齐 / 渲染 / 评审的真实实现在 M1 运行时接入（`src/server.ts`、`src/tools/runtime*.ts`、
`src/tools/httpAlign.ts`、`src/tools/queueRender.ts`）；`Fake*` 只用于测试。

权威设计：`docs/design-v1.0.md` §8 / §11 / §15；节点细节：`docs/agent-design-v0.1.md`。

---

## 1. 图

```
START → intake → confirmBrief ⟲
                 ↓ approved
              writeOutline ⟲ (rejected)
                 ↓
           confirmOutline ⟲
                 ↓ approved
              writeScript
                 ↓
                split
                 ↓
                synth        （TtsTool，只跑 dirtySegments）
                 ↓
                concat       （concatSegments + 写整轨 wav + 恒等式 1）
                 ↓
                align        （AlignTool；partial / segmentsComplete=false 即 abort）
                 ↓
                shots        （LLM 只写锚点/recipe/视觉/cues）
                 ↓
               resolve       （resolveChapterShots：锚点 → 帧）
                 ↓
               validate      （组装 timed VideoSpec → parseSpec）
                 ↓
                render       （enqueue + await_render interrupt + worker callback）
                 ↓
               verify        （8 条机检 → Issue[]）
                 ↓
                END
```

- 节点名用 `writeOutline` / `writeScript`，因为 LangGraph 不允许节点名与 state 字段同名（state 里已有 `outline` / `script`）。
- `confirmBrief` 拒绝 → 回自身，带 `briefEdits` 重新展示。
- `confirmOutline` 拒绝 → **回 `writeOutline` 重新生成**；即使没有写修改意见，也会自动写入一条“换结构重写”的指令，避免空转。
- 所有条件边在 `src/routes.ts`，是纯函数，可单测。
- `validate` 通过后返回 `result.spec`（timed VideoSpec）；也可以通过 `agent.getSpec(specId)` 取。

### interrupt / resume

三个卡片（`src/contracts.ts`）：

| interrupt | 载荷 | resume |
|---|---|---|
| `confirm_brief` | `{ brief, questions }` | `{ kind:"brief", approved, edits?, idempotencyKey }` |
| `confirm_outline` | `{ outline, editableSections }` | `{ kind:"outline", approved, edits?, idempotencyKey }` |
| `await_render` | `{ jobId, progress }` | `{ kind:"render", status, mp4?, timeline?, error? }` |

`confirm_brief` / `confirm_outline` 的 resume 必须带 `idempotencyKey`。  
`await_render` 由 worker 通过 `POST /threads/:id/render/callback` 带 `idempotencyKey` 回调；
API 按 key 去重，重放不重复扣费、不重复渲染。

---

## 2. 目录

```
src/
├─ graph.ts             # 只 addNode/addEdge
├─ state.ts             # LangGraph Annotation state
├─ routes.ts            # 条件边纯函数
├─ budgets.ts           # maxTurns / maxLlmCalls / 稿件门槛
├─ schemas.ts           # Brief / Intake / Outline / Script 的 Zod 契约
├─ contracts.ts         # 3 个 interrupt + 3 个 resume
├─ nodes/               # 只做编排
│  ├─ intake.ts
│  ├─ confirmBrief.ts
│  ├─ outline.ts
│  ├─ confirmOutline.ts
│  ├─ script.ts
│  ├─ split.ts          # @video/tts splitText + 无损断言
│  ├─ synth.ts          # TtsTool，只跑 dirtySegments
│  ├─ concat.ts         # concatSegments + 写 wav + 恒等式 1
│  ├─ align.ts          # AlignTool；partial 即 abort
│  ├─ shots.ts          # LLM 锚点 + 确定性后处理
│  ├─ resolve.ts        # resolveChapterShots
│  └─ validate.ts       # timed VideoSpec + parseSpec
├─ llm/
│  ├─ provider.ts       # openai-compatible 适配器（唯一 new 模型的地方）
│  ├─ structured.ts     # 结构化输出 + Zod + 重试 + 幂等扣费
│  └─ prompts/          # 节点 prompt；不写数字门槛
├─ lib/
│  ├─ brief.ts          # 默认值 / patch / 追问过滤
│  ├─ outline.ts        # id 生成 + 时长最大余数缩放
│  ├─ script.ts         # 稿件规范化与装配
│  ├─ scriptRules.ts    # 稿件五条规则
│  ├─ shots.ts          # 锚点连续性 / 合并 / 拆分 / cue 归位
│  ├─ text.ts           # 汉字计数 / 数字规范化 / emoji / 切句
│  └─ wav.ts            # 16-bit PCM mono wav 写入（临时归属，见 §7）
├─ spec/draft.ts        # Agent 中间态 SpecDraft + timed VideoSpec 组装
├─ ledger/ledger.ts     # Ledger 接口 + MockLedger（callId 去重）
├─ tools/               # 只留接口 + fake
│  ├─ tts.ts            # tts.synthesize（段级 id + wavPath + PCM）
│  ├─ align.ts          # align.align（wavPath + segments → words）
│  ├─ render.ts         # render.enqueue
│  ├─ verify.ts         # verify.run
│  └─ goodVido.ts       # 创作契约（outline 用）
└─ runtime.ts           # stream/Command 适配 + createAgent + getSpec
```

---

## 3. 稿件五条规则（代码门槛）

在 `src/lib/scriptRules.ts`，prompt 里不出现这些数字：

| 规则 | 实现 |
|---|---|
| 3.9–6.0 汉字/秒 | `hanChars * 10` 与 `durationSec * 39 / 60` 交叉比较，边界含等号 |
| 禁阿拉伯数字 | 半角/全角/阿拉伯-印度数字都检测；命中后带定性反馈重写，不静默替换 |
| 末句标点 | 只接受 `。` `！` `？` |
| 单句 ≤32 汉字 | 复用 `@video/spec` 的 `MAX_SEGMENT_CHARS`；按停顿标点切小句检查（比按句号切更严格） |
| 禁 emoji | Unicode `Extended_Pictographic` / 区域指示符 / 变体选择符 / ZWJ |

`script` 节点最多生成 3 次（首轮 + 2 次重写）；失败反馈只给“篇幅不匹配 / 句子过长 / 出现数字或 emoji”这类定性描述，不回喂数字门槛。仍不过则 `abortReason = "SCRIPT_RULES_FAILED"`。

`lib/text.ts` 里的 `normalizeArabicDigits` / `stripEmoji` 保留给 TTS 管线做第二层规范化；script 节点不会用它们掩盖规则失败。

**计数口径**：语速与单句长度都只数汉字；标点和拉丁字母不计。

---

## 4. 中段：从稿件到 timed VideoSpec

### 4.1 两种 Script 不要混

| 层 | 类型 | 内容 |
|---|---|---|
| `apps/agent` 稿件 | `src/schemas.ts` 的 `Script` | `sections[]`（每节旁白） |
| spec 稿件 | `@video/spec` 的 `Script` | `text + segments[]`（段账本） |

`split` 节点负责把前者变成后者：`splitText` 无损切句 + `assertLosslessSplit`，段 id 由 `formatSegmentId` 生成 `s001…`。

### 4.2 节点职责

| 节点 | 关键实现 | 失败口径 |
|---|---|---|
| `split` | `@video/tts` 的 `splitText` / `assertLosslessSplit` | 非无损/空段/超段数 → abort |
| `synth` | `TtsTool.synthesize`，只传 `dirtySegments` | 缺段/重复/空 PCM/采样率不一致 → abort |
| `concat` | `concatSegments` + `sumSegmentSamples` + `assetKey` + `writeWav` | 恒等式 1 不闭合 → abort |
| `align` | `AlignTool.align({ wavPath, sampleRate, segments })` | `ok=false` / `partial=true` / `segmentsComplete=false` → abort，**不写 words** |
| `shots` | 结构化 `ShotDraftList` + `finalizeShots` | schema 重试 2 次 → abort；后处理异常 → abort |
| `resolve` | `resolveChapterShots(chapter, fps)` | 锚点越界 → abort |
| `validate` | `buildVideoSpec` + `parseSpec` | schema/恒等式失败 → abort，不产出 VideoSpec |

### 4.3 中间态 vs timed VideoSpec

- `split/synth/concat/align/shots/resolve` 的中间态在 `state.specDraft`。
- PCM 不进 checkpoint：放在 `deps.pcmCache`（`specId::segmentId`）。
- 只有 `validate` 通过后，才把 `status:"timed"` 的 `VideoSpec` 放进 `deps.validatedSpecs`；`run/resume` 返回 `result.spec`。
- **不存在** `status:"draft"` 的 VideoSpec。

### 4.4 shots 确定性后处理

模型只写：`fromWord / toWord / recipe / title / bullets / cues / image / chart / code`。

代码负责：

- 首镜 `fromWord=0`，末镜 `toWord=words.length-1`；
- 相邻 `fromWord = prev.toWord + 1`，模型留的 gap/重叠被抹平；
- `<800ms` 合并；`>8s`（口播卡点 `>12s`）在字边界拆；
- `cue.atWord` 是**章内绝对词下标**：按最终镜头区间重新归位，越界丢弃并写入 `droppedCues`；
- 镜头 id / `startFrame` / `durationInFrames` 一律由代码写；模型 schema 里根本没有这些字段。

### 4.5 时长口径

Outline 的 `targetDurationSec` 是**软目标**。实际音频由 synth + 停顿表决定，`concat` 的 `durationSamples` 是唯一真相；本段**不会**因为偏离 3% 重写稿件或加速音频。

### 4.6 AlignTool 契约

对齐输入直接使用 `concatSegments().segments`：

```ts
{
  wavPath,
  sampleRate,
  segments: [{ id, text, startSample, endSample }]
}
```

`FakeAlignTool` 在测试里用 `packages/spec/fixtures/valid/spec-1ch-60s.json` 的 `measurement.words` 作为时长/置信度模板，按实际段文本重分配样本；真实实现由 `services/align` 接入。

`TtsSynthesizeResult.segments[]` 已补 `id + wavPath + samples`，与 C 线 ISSUE 的“TTS 结果要能直接接 align”对齐。

---

## 5. 结构化输出与重试

`src/llm/structured.ts`：

1. provider 优先发原生 JSON Schema（`json_schema`）；服务器 400 不支持时回退 `json_object`。
2. 解析失败或 Zod 失败 → 把错误回喂，最多重试 2 次（共 3 次调用）。
3. 每次真正发出的调用完成后按 `callId` 幂等扣费。

```
callId = sha256(threadId + node + round + schemaAttempt + inputHash)
```

`schemaAttempt` 用于区分“同样的错误反馈导致的重试”，否则两次输入相同的重试会撞 callId。resume 重放节点时，调用顺序与序号一致，因此同一 callId 仍然只扣一次。

`MockLedger` 是内存实现：同一 `callId` 第二次进入只记 `duplicate`，不会重复扣减；余额不足直接抛错，不落 event。

---

## 6. 运行

```bash
pnpm install

# 单元 + 全图测试（pretest 会先 build @video/spec，拿 MAX_SEGMENT_CHARS）
pnpm --filter @video/agent test

pnpm --filter @video/agent typecheck
```

### 配置 LLM

复制 `.env.example`，或直接设置环境变量：

```bash
AGENT_LLM_BASE_URL=http://127.0.0.1:1234/v1
AGENT_LLM_MODEL=your-model
AGENT_LLM_API_KEY=optional
# 可选：auto | json_schema | json_object | none
AGENT_LLM_JSON_MODE=auto
```

也可以绕过环境变量，直接注入：

```ts
import { createAgent, OpenAICompatibleChatModel } from "@video/agent";

const agent = createAgent({
  model: new OpenAICompatibleChatModel({
    baseUrl: "http://127.0.0.1:1234/v1",
    model: "your-model",
  }),
});
```

调用方式：

```ts
const first = await agent.run({ threadId: "t1", input: "讲一下为什么天空是蓝色的" });
// first.status === "interrupt"，first.interrupt.kind === "confirm_brief"

const second = await agent.resume({
  threadId: "t1",
  resume: { kind: "brief", approved: true, idempotencyKey: "brief_1" },
});
// second.interrupt.kind === "confirm_outline"

const third = await agent.resume({
  threadId: "t1",
  resume: { kind: "outline", approved: true, idempotencyKey: "outline_1" },
});
// third.status === "completed"
// third.state.script 是稿件
// third.spec 是 parseSpec 通过的 timed VideoSpec
// 或 agent.getSpec(third.state.specId!)
```

---

## 7. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 为什么标准库不够 |
|---|---|
| `@langchain/langgraph` | 已拍板的图运行时；需要 checkpoint、interrupt/resume、状态通道。手写会重新实现 LangGraph 的重放与恢复语义，正是最容易出错的部分 |
| `@langchain/core` | LangGraph 的 peer dependency |
| `zod` | 结构化输出契约、运行时校验、从同一份 schema 导出 JSON Schema。手写校验会与类型漂移 |
| `@video/spec` | 复用 `MAX_SEGMENT_CHARS`、`resolveChapterShots`、`parseSpec` 与 `VideoSpec` 类型，避免 32 字/时长/帧口径两套数字 |
| `@video/tts` | 复用 `splitText` / `concatSegments` / `assetKey`，切句与拼接账本不允许在 Agent 里复制第二份 |
| `tsx` | 直接跑 `.ts` 测试（`node --test` 需要 loader），不引入额外构建步骤 |
| `typescript` / `@types/node` | 类型契约与 `node:crypto` / `node:test` 类型 |

没有引入 OpenAI SDK：provider 只依赖全局 `fetch`，少一个网络/重试层，也方便换成本地 ollama/vllm。

---

## 8. M1 运行时与不做什么

- `src/server.ts`：node:http API（`/me` `/usage` `/projects` `/assets` `/voices` `/threads…`），
  SSE 走 `Accept: text/event-stream`；与 `apps/web/src/lib/api/http.ts` 同字段。
- `src/tools/runtimeTts.ts`：`@video/tts` 的 `GsvClient` + 段缓存 + trim；不再用 FakeTtsTool。
- `src/tools/httpAlign.ts`：`POST services/align /align`，partial / segmentsComplete=false 失败。
- `src/tools/queueRender.ts`：只写 `services/worker` 的 job 表；Remotion 在 worker 子进程跑。
- `src/tools/runtimeVerify.ts`：`@video/verify` 8 条机检 → agent VerifyIssue；M1 不开 VLM。
- LLM 只走真实 openai-compatible provider；fake 模型只存在于 `test/`。
- `/fix` 在 M1 只记录意见，不做定点自动修复；不伪造 patch。
- 不产出 `status:"draft"` 的 VideoSpec；中间态在 `state.specDraft`，只有 `validate` 后的 timed spec 才落 `validatedSpecs`。
- 不把预算数字、评分数、语速/字数/镜头时长阈值写进 prompt；prompt 只描述写作方式与输出 schema。
- 不修改 `packages/spec` / `packages/tts` / `packages/render` 源码；`pretest` 只生成 spec 的 `dist/`（已被 `.gitignore` 忽略）。
- `await_render` 仍只有 interrupt/resume 契约，节点属于后续 render/critique 段。

### 已知临时归属（决策 A 已确认）

`lib/wav.ts` 是 Agent 侧最小 wav 写入。最终归属已定为 `packages/tts`：

- `encodeWav(pcm, sampleRate): Uint8Array`：纯函数；
- `writeWav(path, pcm, sampleRate)`：Node 薄封装；
- `infra` 不碰 WAV。

B 线落地后，Agent 删除 `lib/wav.ts`，`concat` 改为从 `@video/tts` 导入 `writeWav`。
TTS 只返回段级 PCM/wav；停顿表、整轨 wav、账本、恒等式 1 全部归 `concat`（决策 2-A）。
