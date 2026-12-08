/**
 * 稿件五条规则（design §11 / D25）。
 *
 * 这里只做确定性检查，不调模型；prompt 里不出现这些数字门槛。
 */

import { AGENT_LIMITS } from "../budgets.js";
import {
  countHan,
  endsWithTerminalPunctuation,
  hasArabicDigits,
  hasEmoji,
  lastChar,
  splitSpeechClauses,
} from "./text.js";

export type ScriptRuleCode =
  | "SCRIPT_EMPTY"
  | "SCRIPT_RATE"
  | "SCRIPT_ARABIC_NUMERALS"
  | "SCRIPT_TERMINAL_PUNCTUATION"
  | "SCRIPT_CLAUSE_TOO_LONG"
  | "SCRIPT_EMOJI";

export interface ScriptRuleIssue {
  code: ScriptRuleCode;
  message: string;
  /** 诊断用；可以带数字，但不会被原样喂回 prompt。 */
  detail?: string;
}

export interface ScriptCheckStats {
  hanChars: number;
  targetDurationSec: number;
  charsPerSecond: number;
  clauseCount: number;
  longestClauseHan: number;
  lastChar: string;
}

export interface ScriptCheckResult {
  ok: boolean;
  issues: ScriptRuleIssue[];
  stats: ScriptCheckStats;
}

/**
 * 检查整篇稿子。
 *
 * - 语速：汉字数 / 目标秒数 ∈ [3.9, 6.0]（用整数交叉相乘，避免浮点边界）
 * - 禁阿拉伯数字
 * - 末句必须有 。！？
 * - 每个可朗读小句 ≤ 32 汉字（复用 spec 的 MAX_SEGMENT_CHARS）
 * - 禁 emoji
 */
export function checkScript(text: string, targetDurationSec: number): ScriptCheckResult {
  if (!Number.isInteger(targetDurationSec) || targetDurationSec <= 0) {
    throw new Error(`targetDurationSec 必须是正整数，收到 ${targetDurationSec}`);
  }

  const trimmed = text.trim();
  const hanChars = countHan(trimmed);
  const clauses = splitSpeechClauses(trimmed);
  const clauseHan = clauses.map((clause) => countHan(clause));
  const longestClauseHan = clauseHan.length === 0 ? 0 : Math.max(...clauseHan);
  const charsPerSecond = hanChars / targetDurationSec;

  const issues: ScriptRuleIssue[] = [];

  if (trimmed.length === 0 || hanChars === 0) {
    issues.push({ code: "SCRIPT_EMPTY", message: "稿件为空" });
  }

  const minOk = hanChars * 10 >= targetDurationSec * 39;
  const maxOk = hanChars * 10 <= targetDurationSec * 60;
  if (!minOk || !maxOk) {
    issues.push({
      code: "SCRIPT_RATE",
      message: `语速不在目标区间：${charsPerSecond.toFixed(2)} 字/秒（${hanChars} 汉字 / ${targetDurationSec} 秒）`,
      detail: !minOk ? "direction=short" : "direction=long",
    });
  }

  if (hasArabicDigits(trimmed)) {
    const sample = trimmed.match(/[0-9\uFF10-\uFF19\u0660-\u0669\u06F0-\u06F9]+/u)?.[0] ?? "";
    issues.push({
      code: "SCRIPT_ARABIC_NUMERALS",
      message: `出现阿拉伯数字：${sample}`,
    });
  }

  if (!endsWithTerminalPunctuation(trimmed)) {
    issues.push({
      code: "SCRIPT_TERMINAL_PUNCTUATION",
      message: `末句缺少终止标点（当前末字符：${lastChar(trimmed) || "空"}）`,
    });
  }

  if (longestClauseHan > AGENT_LIMITS.maxClauseHanChars) {
    const index = clauseHan.findIndex((n) => n > AGENT_LIMITS.maxClauseHanChars);
    const clause = clauses[index] ?? "";
    issues.push({
      code: "SCRIPT_CLAUSE_TOO_LONG",
      message: `存在超过 ${AGENT_LIMITS.maxClauseHanChars} 汉字的句子：${clause.slice(0, 40)}`,
      detail: `longest=${longestClauseHan}`,
    });
  }

  if (hasEmoji(trimmed)) {
    issues.push({ code: "SCRIPT_EMOJI", message: "出现 emoji" });
  }

  return {
    ok: issues.length === 0,
    issues,
    stats: {
      hanChars,
      targetDurationSec,
      charsPerSecond,
      clauseCount: clauses.length,
      longestClauseHan,
      lastChar: lastChar(trimmed),
    },
  };
}

/**
 * 把规则失败翻译成给模型的重写提示。
 *
 * 注意：这里刻意不出现 3.9–6.0、32 等数字。门槛在代码里，模型只能根据
 * “篇幅不匹配 / 句子过长”这类定性反馈重写。
 */
export function formatScriptIssuesForPrompt(issues: ScriptRuleIssue[]): string {
  const messages = new Set<string>();
  for (const issue of issues) {
    switch (issue.code) {
      case "SCRIPT_EMPTY":
        messages.add("稿件为空：请按大纲写出完整的口播旁白。");
        break;
      case "SCRIPT_RATE":
        messages.add(
          issue.detail === "direction=short"
            ? "整体篇幅偏短：请补充具体信息（原因、步骤或例子），不要用空话凑字数。"
            : "整体篇幅偏长：请删掉重复表达，每一节只保留一个信息增量。",
        );
        break;
      case "SCRIPT_ARABIC_NUMERALS":
        messages.add("出现了阿拉伯数字：请改成中文读法。");
        break;
      case "SCRIPT_TERMINAL_PUNCTUATION":
        messages.add("最后一句缺少终止标点：请用句号、问号或感叹号收尾。");
        break;
      case "SCRIPT_CLAUSE_TOO_LONG":
        messages.add("有句子过长：请拆成更短、可以直接朗读的句子。");
        break;
      case "SCRIPT_EMOJI":
        messages.add("出现了 emoji：请全部删掉。");
        break;
    }
  }
  return Array.from(messages).join("\n");
}
