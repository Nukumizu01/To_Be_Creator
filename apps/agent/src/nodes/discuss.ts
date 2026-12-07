/**
 * discuss：首轮需求先对话澄清，不直接弹确认卡。
 *
 * - 每轮只展示一次讨论中断，用户回复后可以继续讨论（不限轮次）；
 * - Agent 判断需求已清楚时，在 message 里主动问「是否开始下一步」；
 * - 用户明确说「开始生成」或确认后，才路由到 confirm_brief。
 */

import { interrupt } from "@langchain/langgraph";
import { BudgetExceededError, assertTurnAllowed } from "../budgets.js";
import {
  ContractValidationError,
  DiscussInterruptSchema,
  parseDiscussResume,
} from "../contracts.js";
import { filterQuestions } from "../lib/brief.js";
import { isAffirmative, isGreeting, wantsStart } from "../lib/intent.js";
import type { AgentStateType, AgentStateUpdate } from "../state.js";
import { abort, errorMessage } from "./shared.js";

export function createDiscussNode() {
  return async (state: AgentStateType): Promise<AgentStateUpdate> => {
    if (state.abortReason) return {};
    if (!state.briefDraft) {
      return abort("BRIEF_DRAFT_MISSING", "intake 没有产出 briefDraft，无法进入讨论");
    }

    const latestUserText =
      [...(state.discussion ?? [])].reverse().find((turn) => turn.role === "me")?.text ??
      state.userInput;
    const greeting =
      state.discussRounds === 0 &&
      isGreeting(latestUserText) &&
      state.briefUnresolved.includes("topic");
    const questions = greeting
      ? []
      : filterQuestions(state.briefQuestions, state.briefUnresolved).slice(0, 3);
    const ready = state.briefUnresolved.length === 0;
    const brief = state.briefDraft;

    // 只复述用户真正说过的字段；默认值不能当成「已经理解」。
    const unresolved = new Set(state.briefUnresolved);
    const known: string[] = [];
    if (!unresolved.has("topic")) known.push(`主题「${brief.topic}」`);
    if (!unresolved.has("duration")) known.push(`约 ${brief.durationSec} 秒`);
    if (!unresolved.has("tone")) known.push(`口吻「${brief.tone}」`);
    if (!unresolved.has("audience")) known.push(`面向「${brief.audience}」`);

    const summary =
      known.length > 0 ? `我先复述一下理解：${known.join("，")}。` : "我还没听到明确的需求。";
    const countText =
      questions.length > 0
        ? `开始前想先跟你确认 ${questions.length} 个地方，避免返工。`
        : "还需要你把需求再说清楚一点，我才能开始。";
    const lead =
      state.intakeReply?.trim() ||
      (greeting
        ? "你好，我是 VibeVideo 的导演。先告诉我你想拍什么：一句话就行，比如「雨夜的车站，一个女孩等一封迟到的信」。"
        : summary);

    const message = ready
      ? `${lead}\n要现在开始下一步吗？也可以继续补充或改主意。`
      : state.intakeReply?.trim() || greeting
        ? lead
        : `${lead}\n${countText}`;

    const payload = DiscussInterruptSchema.parse({
      kind: "discuss" as const,
      message,
      questions,
      ready,
      round: state.discussRounds + 1,
    });

    // 重放时这里会立即返回 resume 值；下面全部是纯计算。
    const raw = interrupt(payload);

    const turns = state.budget.turns + 1;
    try {
      assertTurnAllowed(turns);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          error instanceof BudgetExceededError ? "MAX_TURNS" : "DISCUSS_FAILED",
          errorMessage(error),
        ),
      };
    }

    let resume;
    try {
      resume = parseDiscussResume(raw);
    } catch (error) {
      return {
        budget: { ...state.budget, turns },
        ...abort(
          "INVALID_RESUME",
          error instanceof ContractValidationError ? error.message : errorMessage(error),
        ),
      };
    }

    const start =
      resume.start || wantsStart(resume.text) || (ready && isAffirmative(resume.text));

    return {
      discussion: [{ role: "me" as const, text: resume.text }],
      discussRounds: state.discussRounds + 1,
      startRequested: start,
      lastResumeKey: resume.idempotencyKey,
      budget: { ...state.budget, turns },
    };
  };
}
