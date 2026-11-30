# @video/agent

LangGraph Agent 的前半段：**对话 → Brief → 大纲 → 稿件**。  
TTS、渲染、评审只提供接口与 fake，真正的实现由 `packages/tts`、`packages/render`、`packages/verify` 接入。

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
              writeScript → END
```

- 节点名用 `writeOutline` / `writeScript`，因为 LangGraph 不允许节点名与 state 字段同名（state 里已有 `outline` / `script`）。
- `confirmBrief` 拒绝 → 回自身，带 `briefEdits` 重新展示。
- `confirmOutline` 拒绝 → **回 `writeOutline` 重新生成**；即使没有写修改意见，也会自动写入一条“换结构重写”的指令，避免空转。
- 所有条件边在 `src/routes.ts`，是纯函数，可单测。

### interrupt / resume

三个卡片（`src/contracts.ts`）：

| interrupt | 载荷 | resume |
|---|---|---|
| `confirm_brief` | `{ brief, questions }` | `{ kind:"brief", approved, edits?, idempotencyKey }` |
| `confirm_outline` | `{ outline, editableSections }` | `{ kind:"outline", approved, edits?, idempotencyKey }` |
| `await_render` | `{ jobId, progress }` | `{ kind:"render", status, mp4?, timeline?, error? }` |

`confirm_brief` / `confirm_outline` 的 resume 必须带 `idempotencyKey`。  
`await_render` 目前只有契约和 `RenderTool`；它属于下一段图（render → critique），本包不实现。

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
│  └─ script.ts
├─ llm/
│  ├─ provider.ts       # openai-compatible 适配器（唯一 new 模型的地方）
│  ├─ structured.ts     # 结构化输出 + Zod + 重试 + 幂等扣费
│  └─ prompts/          # 节点 prompt；不写数字门槛
├─ lib/
│  ├─ brief.ts          # 默认值 / patch / 追问过滤
│  ├─ outline.ts        # id 生成 + 时长最大余数缩放
│  ├─ script.ts         # 稿件规范化与装配
│  ├─ scriptRules.ts    # 稿件五条规则
│  └─ text.ts           # 汉字计数 / 数字规范化 / emoji / 切句
├─ ledger/ledger.ts     # Ledger 接口 + MockLedger（callId 去重）
├─ tools/               # 只留接口 + fake
│  ├─ tts.ts            # tts.synthesize
│  ├─ render.ts         # render.enqueue
│  ├─ verify.ts         # verify.run
│  └─ goodVido.ts       # 创作契约（outline 用）
└─ runtime.ts           # stream/Command 适配 + createAgent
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

## 4. 结构化输出与重试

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

## 5. 运行

```bash
pnpm install

# 单元 + 图测试（pretest 会先 build @video/spec，拿 MAX_SEGMENT_CHARS）
pnpm --filter @video/agent test

pnpm --filter @video/agent typecheck
pnpm --filter @video/agent build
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
// third.status === "completed"; third.state.script 是稿件
```

---

## 6. 依赖说明（AGENTS.md 铁律 7）

| 依赖 | 为什么标准库不够 |
|---|---|
| `@langchain/langgraph` | 已拍板的图运行时；需要 checkpoint、interrupt/resume、状态通道。手写会重新实现 LangGraph 的重放与恢复语义，正是最容易出错的部分 |
| `@langchain/core` | LangGraph 的 peer dependency |
| `zod` | 结构化输出契约、运行时校验、从同一份 schema 导出 JSON Schema。手写校验会与类型漂移 |
| `@video/spec` | 复用 `MAX_SEGMENT_CHARS` 与 `VideoSpec` 类型，避免 32 字/时长口径两套数字 |
| `tsx` | 直接跑 `.ts` 测试（`node --test` 需要 loader），不引入额外构建步骤 |
| `typescript` / `@types/node` | 类型契约与 `node:crypto` / `node:test` 类型 |

没有引入 OpenAI SDK：provider 只依赖全局 `fetch`，少一个网络/重试层，也方便换成本地 ollama/vllm。

---

## 7. 不做什么

- 不实现真 GPT-SoVITS、Remotion、评审；`tools/*` 只有接口与 fake。
- 不产出 `VideoSpec`：前半段结束在 `Script`，等 `split → synth → concat → align → shots → resolve` 之后再进 spec。
- 不把预算数字、评分数、语速/字数阈值写进 prompt；prompt 只描述写作方式与输出 schema。
- 不修改 `packages/spec` 源码；`pretest` 只生成其 `dist/`（已被 `.gitignore` 忽略）。
