/**
 * 图状态（design §4）。
 *
 * 中间态（split / segments / words / shots）放在 specDraft 里；
 * PCM 与最终 timed VideoSpec 放在 deps 的缓存，不进 checkpoint。
 */

import { Annotation } from "@langchain/langgraph";
import type { SpecSummary } from "@video/spec";
import { initialBudget, type BudgetState } from "./budgets.js";
import type { TimelineEntry } from "./contracts.js";
import type {
  Brief,
  BriefField,
  BriefPatch,
  Outline,
  OutlinePatch,
  Question,
  Script,
} from "./schemas.js";
import type { SpecDraft } from "./spec/draft.js";
import type { VerifyIssue } from "./tools/verify.js";

export type SpecStatus = "none" | "draft" | "timed";

/** 讨论轮次：只记录用户说过的话，供 intake 重新抽取时使用。 */
export interface DiscussionTurn {
  role: "me" | "ai";
  text: string;
}

export const AgentState = Annotation.Root({
  /* 输入 */
  userInput: Annotation<string>({
    reducer: (_previous, next) => next,
    default: () => "",
  }),

  /* 对话阶段 */
  discussion: Annotation<DiscussionTurn[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
  /** 聊天框里不适合转成字段的补充意见，带到后续旁白/分镜。 */
  directives: Annotation<string[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
  discussRounds: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  startRequested: Annotation<boolean | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  /** intake 模型给用户的一句自然回应；discuss 优先用它，避免模板感。 */
  intakeReply: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  /** 需求确认前展示的完整文稿预览。 */
  scriptPreview: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  briefDraft: Annotation<Brief | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  briefQuestions: Annotation<Question[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  briefUnresolved: Annotation<BriefField[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  brief: Annotation<Brief | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  briefEdits: Annotation<BriefPatch | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  briefApproved: Annotation<boolean | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  briefRejections: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),

  outline: Annotation<Outline | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  outlineEdits: Annotation<OutlinePatch | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  outlineApproved: Annotation<boolean | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  outlineRevision: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  outlineRejections: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),

  /* 稿件（apps/agent 自己的 sections Script，不是 spec.Script） */
  script: Annotation<Script | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  scriptAttempts: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  scriptIssues: Annotation<string[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),

  /* 中段：split → synth → concat → align → shots → resolve */
  specDraft: Annotation<SpecDraft | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  specId: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  specRevision: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 1,
  }),
  specStatus: Annotation<SpecStatus>({
    reducer: (_previous, next) => next,
    default: () => "none",
  }),
  dirtySegments: Annotation<string[] | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  specSummary: Annotation<SpecSummary | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  droppedCues: Annotation<string[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  shotWarnings: Annotation<string[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  segmentCount: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  wordCount: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  shotCount: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),

  /* 后段：render → await_render → verify */
  renderJobId: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  renderMp4: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  renderTimeline: Annotation<TimelineEntry[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  renderStatus: Annotation<"idle" | "waiting" | "done" | "failed">({
    reducer: (_previous, next) => next,
    default: () => "idle",
  }),
  verifyIssues: Annotation<VerifyIssue[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),
  verifyScore: Annotation<number | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  m1Substitutions: Annotation<string[]>({
    reducer: (_previous, next) => next,
    default: () => [],
  }),

  /* 预算 */
  budget: Annotation<BudgetState>({
    reducer: (_previous, next) => next,
    default: () => initialBudget(),
  }),

  /* 诊断 */
  intakeAttempts: Annotation<number>({
    reducer: (_previous, next) => next,
    default: () => 0,
  }),
  lastResumeKey: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  abortReason: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
  abortDetail: Annotation<string | null>({
    reducer: (_previous, next) => next,
    default: () => null,
  }),
});

export type AgentStateType = typeof AgentState.State;
export type AgentStateUpdate = Partial<AgentStateType>;
