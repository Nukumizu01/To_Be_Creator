/**
 * 图状态（design §4）。
 *
 * 只放引用与对话阶段的小对象；不放整条 spec、音频、mp4、图片。
 * 每次节点转移都会序列化整份 state 写 checkpoint。
 */

import { Annotation } from "@langchain/langgraph";
import { initialBudget, type BudgetState } from "./budgets.js";
import type {
  Brief,
  BriefField,
  BriefPatch,
  Outline,
  OutlinePatch,
  Question,
  Script,
} from "./schemas.js";

export const AgentState = Annotation.Root({
  /* 输入 */
  userInput: Annotation<string>({
    reducer: (_previous, next) => next,
    default: () => "",
  }),

  /* 对话阶段 */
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

  /* 稿件 */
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
