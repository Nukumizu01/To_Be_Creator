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

---

## 9. M1 Director Runtime（apps/agent/src/director）

`docs/agent-runtime-v1.0.md` 的实现落点。旧 LangGraph 不删除，作为 fallback；新运行时是一个
`Observe → Plan(decision) → Act(one tool) → Observe` 循环。

```
src/director/
├─ runtime.ts          # DirectorRuntime：store + skills + registry + loop
├─ loop.ts             # 每轮一次观察、一次工具；预算/重复失败/checkpoint
├─ registry.ts         # 8 字段契约、输入/输出 schema、超时、幂等、写路径唯一
├─ artifact-store.ts   # 文件系统 + manifest；不可变 revision；summary + slice
├─ state.ts            # project.get_state 紧凑快照
├─ planner.ts          # ScriptedPlanner（测试）/ LlmDirectorPlanner（生产）
├─ prompt.ts           # Director 系统提示（强制先加载 video-production）
├─ skills.ts           # skill.list / load / read
├─ checkpoint.ts       # 预算停止与异常停止的快照
├─ fallback.ts         # runDirectorWithFallback / AGENT_RUNTIME
├─ task-run.ts         # Phase 1 只预留 task.run 接口，不注册
└─ tools/
   ├─ read.ts          # project.get_state / artifact.get / artifact.list / spec.get / report.get / skill.*
   ├─ write.ts         # brief.write / outline.write / script.write
   ├─ compute.ts       # tts / align / shots / spec.resolve / spec.validate / render.* / verify.*
   └─ interact.ts      # plan.update / ask_user / finish
```

### 9.1 Artifact

- 写入产生新 revision；旧 revision 文件不再改写。
- 每次 revision 带 `parentRevision / contentHash / toolCallId / createdAt / summary`。
- 读写都走 `<storeRoot>/manifest.json`；`trace` 与 `checkpoint` 也走同一审计链。
- 一个 artifact kind 只有一个写入者，registry 注册时检查。
- M1 kind：`brief / outline / script / audio / words / beats / shotPlan / scenePlan / specProposal /
  spec / storyboard / render / verifyStills / verifyVideo / plan / trace / checkpoint`。

### 9.2 工具与硬门

Phase 1 注册 23 个工具（见 `PHASE1_TOOL_NAMES`），`task.run` 不注册。

`AGENT_GENERATION=beats`（或 `createDirectorRuntime({ generation: "beats" })`）切换
Beat → ShotPlan → ScenePlan 链路；此时 `shots.plan` 不注册，改注册
`beats.write / beats.patch / shotPlan.write / shotPlan.patch / scenePlan.write / scenePlan.patch`
（见 `BEATS_TOOL_NAMES`）。`spec.resolve` 在 beats 链路读取 `scenePlan`，默认仍读 `shotPlan`。
两条链路共享 `spec.resolve → spec.validate → render.storyboard → verify.stills`。硬门：

| 动作 | 强制前置 | 失败码 |
|---|---|---|
| `tts.synthesize` | `script` artifact + 已加载 `video-production` | `PRECONDITION_FAILED` |
| `align.run` | `audio` artifact | `PRECONDITION_FAILED` |
| `render.video` | `verify.stills` latest `pass=true` | `STILL_GATE_REQUIRED` / `STILL_GATE_FAILED` |
| `finish` | 用户确认或 `verify.video` 自动通过 | `FINAL_GATE_REQUIRED` |

`render.storyboard` / `render.video` 的真实依赖通过 `DirectorPorts.storyboardRender` /
`DirectorPorts.videoRender` 注入：

- `render.storyboard`：`specToProps`（必须注入 `AssetResolver`）→ `ensureBundle` →
  `buildStoryboardManifest`（storyboard@1）→ 每镜 3 张 `renderShotStill`。
  没有 `assets` / `publicDir` 时明确 `PRECONDITION_FAILED`，不伪造 still。
- `verify.stills`：默认调用 `@video/verify` 的 `verifyStills({ spec, manifest, expectedPropsHash, shots })`，
  映射成 Runtime `GateResult`；error 阻断 `render.video`。
- `render.video`：有 `videoRender` 时走 `@video/render` 的 `runProject`；否则回退现有 render worker port。
  两种路径都必须先过 `verify.stills`。
- `verify.video` 默认复用 `@video/verify` 机检 tool。

单测可以显式注入 `ports.renderStoryboard` / `ports.verifyStills` / `ports.renderVideo` 的 fake，
但生产默认走真实实现；`ports.storyboardRender.bundle` / `renderStill` 只是测试钩子。

### 9.3 预算与停止

`DEFAULT_DIRECTOR_LIMITS`：`maxSteps=80 / maxToolCalls=120 / maxLlmCalls=160 /
maxTtsSeconds=700 / maxRenderFrames=20000 / maxFixes=3 / maxWallTimeMin=45`。

- 每次工具调用前做预算预检；不足时停在调用前，写 checkpoint。
- 同一工具 + 同一入参连续失败 2 次后，第 3 次直接返回 `REPEATED_FAILURE`，转重规划。
- trace 每步记录 observeHash、planRevision、inputHash、结果、成本、Gate、Skill 版本。
- checkpoint 在 `<storeRoot>/checkpoints/<runId>.json`，含 plan / budget / artifact 指针 / trace 尾部。

### 9.4 运行

```ts
import { ScriptedPlanner, createDirectorRuntime } from "@video/agent";

const runtime = createDirectorRuntime({
  deps,                       // createAgentDeps(...) 或自定义 AgentDeps
  storeRoot: "out/director",
  planner: new ScriptedPlanner(decisions), // 生产用 LlmDirectorPlanner
  ports: {
    // 真实 storyboard：assets + publicDir 必需
    storyboardRender: { assets, publicDir: "packages/render/public" },
    // 真实成片：runProject + assets/publicDir
    videoRender: { assets, publicDir: "packages/render/public" },
  },
});

const result = await runtime.run();
```

系统提示 `DIRECTOR_SYSTEM_PROMPT` 强制：开始视频任务前先 `skill.load("video-production")`；
未加载时写/compute 工具会被前置条件拒绝。Skill 文件在 `apps/agent/skills/`。

新 loop 失败可回退旧图：

```ts
const { mode, result } = await runDirectorWithFallback({
  runDirector: () => director.run(),
  runLegacy: () => createAgent().run({ threadId, input }),
});
```

### 9.5 依赖

没有新增第三方依赖：artifact store / frontmatter / registry / checkpoint 都基于 Node 标准库与现有
`zod`。没有引入 YAML 库，Skill frontmatter 只解析本项目需要的标量、行内数组与 `-` 列表。

### 9.6 build 与类型 shim

`@video/render` 目前只导出 `.ts` 源码，没有 `dist`。`typecheck` 仍然解析真实源码；
`tsconfig.build.json` 使用 `apps/agent/types/render.d.ts` 构建期 shim，避免把 render/spec 源码
拉进 apps/agent 的 `rootDir`（TS2835/TS6059）。

`@video/verify` 有 `dist`，所以 `build` 会先构建 `@video/spec` 与 `@video/verify`，再编译 apps/agent。

### 9.7 StoryboardManifest

`StoryboardManifest` 直接复用 `@video/render` 的 `storyboard@1`：

```
schemaVersion / blockManifestVersion / chapterId / fps / size /
durationInFrames / propsHash / shots[] / pass / acceptedWithWarnings
shots[].{ shotId, block, durationInFrames, stills[{ fraction, frame, file }],
          anchorPct, anchorPath, anchorLayers, errors, warnings, pass }
```

不再维护 Phase 1 的 `stills[{ frame, path }]` 本地形状。

---

## 10. M1 端到端（`scripts/m1-e2e.ts`）

用真实 Director ports 跑一条 60s / 21 镜 / 6 个 M1 block 的视频：

```
Director ports → render.storyboard → verify.stills → render.video
```

### 10.1 命令

```bash
# 只校验 spec / ffmpeg / 输出目录，不写产物
pnpm --filter @video/agent tsx scripts/m1-e2e.ts --check

# 完整链路（默认生成 60s 占位音频，pipeline-only）
pnpm --filter @video/agent tsx scripts/m1-e2e.ts

# 如果有真实 32k / mono / 60s 人声
pnpm --filter @video/agent tsx scripts/m1-e2e.ts --audio D:\path\voice-60s.wav

# 真实 TTS（GSV firefly 9880）+ align 8787
pnpm --filter @video/agent tsx scripts/m1-e2e.ts --real-media
pnpm --filter @video/agent tsx scripts/m1-e2e.ts --check --real-media
```

也可以用 `pnpm --filter @video/agent e2e:m1` / `e2e:m1:check` / `e2e:m1:real`。

### 10.2 产物（`apps/agent/out/m1-e2e/`）

| 路径 | 内容 |
|---|---|
| `storyboard/manifest.json` | `storyboard@1` manifest（21 镜 / 63 still / `pass=true`） |
| `stills/*.png` | 每镜 3 张静帧（真实 Remotion 渲染） |
| `verify-stills.json` | `verify.stills` 的 GateResult |
| `final.mp4` | 真实渲染成片（1080×1920 / 30fps / 1800 帧 / 60.000s / h264 + aac） |
| `metrics.json` | 时长、镜头数、block 分布、still 数、anchor 通过率、耗时、路径 |
| `trace.json` | Director trace |
| `store/` | Artifact Store（spec / storyboard / verifyStills / render / trace） |

### 10.3 pipeline-only 说明

默认运行**不是**真实配音：

- spec 的 voice `assetId` 在 `packages/spec/fixtures/assets.json` 里没有 60s 音频；
- 脚本生成 60s / PCM16 / 32k / mono 占位 wav，并生成占位 BGM 与 logo；
- 因此 `metrics.json` 标记 `pipelineOnly: true`，只能证明
  **Director ports → storyboard → still gate → render** 链路可跑通，
  **不能**用于声称口播、对齐或产品质量。

要跑真实音频，用 `--audio` 或 `--real-media`。真实 TTS / align 服务地址可用
`AGENT_TTS_BASE_URL` / `AGENT_ALIGN_BASE_URL` 覆盖，默认
`http://127.0.0.1:9880` / `http://127.0.0.1:8787`。

### 10.4 fixture 契约（raw 直接通过）

`packages/spec/fixtures/valid/spec-scene-60s.json` 已按当前 render block manifest
重新生成：6 个 M1 block 都补了合格视觉锚点、list-reveal 有 `num1..num3` 必填槽位、
data-chart 有「来源：」文本，锚点层都在镜头前 20% 入场。

E2E **不再做任何 scene 兼容修复**：raw storyboard 不通过就直接失败。成功运行应满足
`manifest.pass=true`、`verify-stills.json.pass=true`。fixture 生成逻辑见
`packages/spec/scripts/gen-fixtures.ts`。

### 10.5 失败语义

- 缺 `AssetResolver` / `publicDir`：`render.storyboard` 明确失败，不伪造 still；
- storyboard `pass=false`：脚本停止，不调用 `render.video`；
- `verify.stills` 未 pass：`render.video` 前置 Gate 拒绝（`STILL_GATE_FAILED`）；
- 任一输出缺失：脚本非 0 退出，并把错误写进 `metrics.json`。

脚本用 `ScriptedPlanner` 固定 4 步（`skill.load → render.storyboard → verify.stills →
render.video`），计划用完后 Director 的 `stopReason` 是 `planner_exhausted`；这是正常结束，
不是失败。成功判定看 `metrics.ok`、`verify-stills.json.pass` 和 `final.mp4`。

### 10.6 实测记录（2026-12-06，RTX 4060 Laptop / 1080×1920）

| 项 | 结果 |
|---|---|
| spec | `sp_35dc7a76da30` / 21 镜 / 1800 帧 / 60.000s |
| block 分布 | hero 4 / stat 4 / split 4 / list 3 / data-chart 3 / title-card 3 |
| storyboard | `pass=true` / 21 镜 / 63 still（raw fixture 直接通过，无兼容修复） |
| anchor | 21/21（100%），最小 8.4% |
| verify.stills | `pass=true` / 0 error / 0 warn |
| 静帧渲染 | 88.9s（21×3 still，bundle 命中缓存） |
| 成片渲染 | 227.4s（20 镜实渲 + 1 镜命中缓存） |
| 总 wall | 316.5s |
| 成片 | h264 1080×1920 / 30fps / 1800 帧 / 60.000s / AAC 48k / 13.2MB |
| pipeline-only | 是（占位人声 + BGM + logo；TTS 9880 / align 8787 均未启动） |

### 10.7 `--real-media`（真实 TTS + align）

`--real-media` 使用 fixture 的 `script.text` 走真实链路：

```
fixture 稿子
  → @video/tts synthesizeChapter（GSV firefly / 32k / 单声道）
  → align 8787（segmentsComplete=true / partial=false）
  → 真实 words/segments 构建 timed Spec
  → render.storyboard → verify.stills → render.video
```

产物目录默认 `apps/agent/out/m1-e2e-real/`：

| 路径 | 内容 |
|---|---|
| `voice.wav` | 真实 TTS 整轨 wav（32k / mono / PCM16） |
| `words.json` | align words + segments + checks |
| `spec.json` | 用真实 words/audio 构建、`parseSpec` 通过的 timed Spec |
| `storyboard/manifest.json` | 真实 storyboard manifest |
| `stills/*.png` | 63 张静帧 |
| `verify-stills.json` | verify.stills GateResult |
| `final.mp4` | 真实成片 |
| `metrics.json` | `pipelineOnly:false` + TTS/align 耗时、wordCount、segments、checks、verify pass、视频信息 |
| `trace.json` | Director trace |

真实 Spec 的构建规则：

- 保留 fixture 的 21 镜 / 6 个 block 视觉计划；
- 用真实词流按旧镜头时间比例重新分配 `fromWord/toWord`；
- scene / cue 的 `atWord` 线性重投影到新词区间，越界直接失败（不硬 clamp）；
- `resolveChapterShots` 重算帧号，`parseSpec` + render preflight 双重校验。

TTS/align 失败时脚本非 0 退出，`metrics.json` 记录 `error.message`（含 `code`），
不写伪造音频、words 或 verify pass。

实测（2026-12-06，GSV firefly 9880 + align 8787）：

| 项 | 结果 |
|---|---|
| TTS | 26.2s / 26 段 / 26 次 HTTP / 0 缓存；60.491s @ 32k mono |
| align | 39.9s / 241 words / `segmentsComplete=true` / `partial=false` |
| timed Spec | 21 镜 / 1815 帧 / 60.491s；`bgm=null`、无占位 logo |
| storyboard | `pass=true` / 21 镜 / 63 still |
| anchor | 21/21（100%），最小 8.4% |
| verify.stills | `pass=true` / 0 error / 0 warn |
| 成片渲染 | 198.9s / 1815 帧；总 wall 367.6s |
| final.mp4 | 60.500s / 1080×1920 / 30fps / 1815 帧 / AAC 48k / 13.1MB |
| pipelineOnly | **false** |

---

## 11. 真实 LLM 自主 E2E（`scripts/m1-e2e-llm.ts`）

不使用 `ScriptedPlanner`，也不种 fixture spec。Director 用真实 ChatModel
（`apps/agent/.env`）自己观察、选工具、写 artifact：

```
skill.load video-production
→ brief → outline → script
→ tts.synthesize（RuntimeTtsTool → 9880）
→ align.run（HttpAlignTool → 8787）
→ motion-director
→ beats → shotPlan → scenePlan → spec.resolve → spec.validate
→ render.storyboard → verify.stills → render.video
→ verify.video（RuntimeVerifyTool 真实机检）
→ finish
```

```bash
pnpm --filter @video/agent tsx scripts/m1-e2e-llm.ts --check
pnpm --filter @video/agent tsx scripts/m1-e2e-llm.ts
# 或 pnpm --filter @video/agent e2e:m1:llm
```

产物默认 `apps/agent/out/m1-e2e-llm/`：`artifacts/`、`trace.json`、`spec.json`、
`words.json`、`voice.wav`、`storyboard/`、`stills/`、`verify-stills.json`、
`verify-video.json`、`final.mp4`、`metrics.json`。

`metrics.json` 标记 `pipelineOnly:false`、`agentGenerated:true`，并记录：
LLM calls / tokens / wall、Director 工具序列、TTS/align 耗时与 checks、
storyboard/verify pass、视频时长与路径、总 wall。

失败时脚本非 0 退出，`metrics.json.error` 原样保留 `code/message`；不会伪造 finish、
verify pass 或 final.mp4。

实测（2026-12-06，DeepSeek V4 Flash / GSV firefly / align 8787）：

| 项 | 结果 |
|---|---|
| Director | completed / 28 tools / 29 steps |
| LLM | 41 calls / 177,346 tokens / 832.9s |
| TTS | 40.6s / 51 段 / 89.445s |
| align | 14.5s / 340 words / `segmentsComplete=true` / `partial=false` |
| storyboard | `pass=true` / 23 镜 / 69 still |
| verify.stills | `pass=true` / 0 error / 10 warn |
| verify.video | `pass=true` / 0 error / 38 warn |
| 成片渲染 | 254.3s / 2683 帧；总 wall 1250.7s |
| final.mp4 | 89.433s / 1080×1920 / 30fps / 2683 帧 / 15.55MB |
| pipelineOnly / agentGenerated | **false / true** |

> 本次 Director 自己把 brief 定在 75s，真实 TTS 后成片 89.4s，超过用户输入的 60s 目标；
> 时长收敛需要后续在 script/TTS 预算里做硬约束（记录为后续校准项）。

