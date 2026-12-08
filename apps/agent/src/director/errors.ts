/**
 * Director 运行时的统一错误结构（docs/agent-runtime-v1.0.md §2.5）。
 *
 * 工具内部只允许抛 `ToolError`；registry 负责把未知异常映射成
 * `TOOL_INTERNAL_ERROR`，保证每个失败都有 8 个可读字段。
 */

export type ToolErrorCode =
  | "INPUT_SCHEMA_INVALID"
  | "OUTPUT_SCHEMA_INVALID"
  | "TOOL_NOT_FOUND"
  | "TOOL_CONTRACT_INVALID"
  | "TOOL_DISABLED"
  | "PRECONDITION_FAILED"
  | "PERMISSION_DENIED"
  | "SUBAGENT_OWNERSHIP_DENIED"
  | "REVISION_CONFLICT"
  | "BUDGET_EXCEEDED"
  | "TIMEOUT"
  | "TOOL_INTERNAL_ERROR"
  | "REPEATED_FAILURE"
  | "BEAT_COVERAGE"
  | "BEAT_BOUNDARY"
  | "BEAT_DURATION"
  | "BEAT_TOO_SHORT"
  | "BEAT_TOO_LONG"
  | "SHOT_BEAT_COVERAGE"
  | "SHOT_BLOCK_INVALID"
  | "SHOT_NO_ANCHOR"
  | "SHOT_DIVERSITY"
  | "SCENE_UNKNOWN_BLOCK"
  | "SCENE_UNKNOWN_SLOT"
  | "SCENE_REQUIRED_SLOT"
  | "SCENE_UNKNOWN_PRESET"
  | "SCENE_NO_ANCHOR"
  | "SCENE_PURE_TEXT"
  | "SCENE_ATWORD_OUT_OF_RANGE"
  | "SCENE_ANCHOR_LATE"
  | "SCENE_REPEAT_CAPTION"
  | "DATA_UNVERIFIED"
  | "ASSET_NOT_AUTHORIZED"
  | "STILL_GATE_REQUIRED"
  | "STILL_GATE_FAILED"
  | "VERIFY_BLOCKED"
  | "FINAL_GATE_REQUIRED"
  | "UNRECOVERABLE";

export interface ToolErrorFields {
  code: ToolErrorCode | string;
  message: string;
  path?: string;
  expected?: string;
  actual?: string;
  retryable?: boolean;
  suggestion?: string;
  nextActions?: string[];
}

import type { ToolFailure } from "./types.js";

export class ToolError extends Error {
  readonly code: string;
  readonly path: string;
  readonly expected: string;
  readonly actual: string;
  readonly retryable: boolean;
  readonly suggestion: string;
  readonly nextActions: string[];

  constructor(fields: ToolErrorFields) {
    super(fields.message);
    this.name = "ToolError";
    this.code = fields.code;
    this.path = fields.path ?? "";
    this.expected = fields.expected ?? "";
    this.actual = fields.actual ?? "";
    this.retryable = fields.retryable ?? false;
    this.suggestion = fields.suggestion ?? "";
    this.nextActions = fields.nextActions ?? [];
  }

  toJSON(): ToolFailure & { ok: false } {
    return {
      ok: false,
      code: this.code,
      message: this.message,
      path: this.path,
      expected: this.expected,
      actual: this.actual,
      retryable: this.retryable,
      suggestion: this.suggestion,
      nextActions: [...this.nextActions],
    };
  }
}

export function toolError(fields: ToolErrorFields): ToolError {
  return new ToolError(fields);
}

export function isToolError(error: unknown): error is ToolError {
  return error instanceof ToolError;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 把任意异常收敛成统一错误结构；registry 的最后一道防线。 */
export function toToolFailure(error: unknown): ToolError {
  if (isToolError(error)) return error;
  return new ToolError({
    code: "TOOL_INTERNAL_ERROR",
    message: errorMessage(error),
    retryable: true,
    suggestion: "重试一次；若仍失败，记录为工具缺陷",
    nextActions: ["重试同一工具", "切换到旧 LangGraph fallback"],
  });
}
