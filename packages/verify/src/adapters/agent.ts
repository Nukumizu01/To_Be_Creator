/**
 * 适配器：@video/verify 的 Issue → apps/agent 的 VerifyIssue 契约。
 *
 * 只导出函数与类型，**不修改 apps/agent**；契约以 `apps/agent/src/tools/verify.ts` 为准：
 *
 *   VerifyIssue = { id, code, severity, message, shotId?, timeMs?, evidenceFrame?: number }
 *
 * 注意 `evidenceFrame` 在 agent 契约里是**帧号（number）**，不是文件路径。
 * 所以这里把路径映射成 `round(timeMs / 1000 * fps)`，原始路径保留在扩展字段 `evidencePath`。
 * 扩展字段（suggestion / chapterId / evidencePath / confidence / rule）不破坏既有契约，
 * agent 侧可以忽略，也可以逐步收编。
 */

import { existsSync } from "node:fs";
import path from "node:path";

import { verifyVideo, DEFAULT_OPTIONS, type VerifyOptions } from "../pipeline";
import { loadVlmConfig, type VlmConfig, type VlmConfigSource } from "../vlm";
import { RULE_IDS, type Issue, type RuleId, type VideoResult } from "../types";

export type AgentSeverity = "info" | "warn" | "error";

/** 规则 → agent 的稳定错误码（上报/看板按 code 聚合）。 */
export const RULE_CODES: Record<RuleId, string> = {
  "shot-duration": "SHOT_DURATION",
  "info-increment": "INFO_INCREMENT",
  "caption-overflow": "CAPTION_OVERFLOW",
  "black-frame-silence": "BLACK_FRAME_SILENCE",
  loudness: "LOUDNESS_LUFS",
  "hook-first-frame": "WEAK_HOOK",
  "ending-freeze": "ENDING_FREEZE",
  palette: "PALETTE_SPRAWL",
};

export interface AgentVerifyIssue {
  id: string;
  code: string;
  severity: AgentSeverity;
  message: string;
  shotId?: string;
  timeMs?: number;
  /** 帧号（不是路径），与 agent 契约一致 */
  evidenceFrame?: number;
  /* ---- 扩展字段：不破坏 agent 契约 ---- */
  chapterId?: string;
  suggestion?: string;
  evidencePath?: string;
  rule?: RuleId;
  confidence?: number;
}

export interface AgentVerifyResult {
  ok: boolean;
  issues: AgentVerifyIssue[];
  /** VLM 六维总分（0–30）；机检不依赖它，未评分时为 null（绝不伪造）。 */
  score: number | null;
}

export interface VerifyRunRequest {
  mp4: string;
  /** agent 侧的 Spec；当前适配器不做 Spec 校验，仅保留参数形状 */
  spec?: unknown;
}

export interface VerifyRunOptions {
  outDir?: string;
  withVlm?: boolean;
  vlm?: VlmConfig | null;
  vlmConfig?: VlmConfigSource;
  sampleFps?: number;
  maxIssuesPerRule?: number;
  maxEvidence?: number;
  log?: (message: string) => void;
}

/** 单条 Issue 的字段映射（纯函数，测试不碰 ffmpeg）。 */
export function toAgentIssue(issue: Issue, fps: number): AgentVerifyIssue {
  const mapped: AgentVerifyIssue = {
    id: issue.id,
    code: RULE_CODES[issue.rule],
    severity: issue.severity,
    message: issue.detail,
    shotId: issue.shotId,
    timeMs: Math.max(0, Math.round(issue.timeMs)),
    chapterId: issue.chapterId,
    suggestion: issue.suggestion,
    rule: issue.rule,
    confidence: issue.confidence,
  };
  if (issue.evidenceFrame) {
    mapped.evidencePath = issue.evidenceFrame;
    mapped.evidenceFrame = Math.max(0, Math.round((issue.timeMs / 1000) * Math.max(1, fps)));
  }
  return mapped;
}

/** 一次评审结果 → agent 的 VerifyResult（score 只取 VLM，机检不参与）。 */
export function toAgentResult(video: VideoResult): AgentVerifyResult {
  return {
    ok: true,
    issues: video.issues.map((issue) => toAgentIssue(issue, video.metrics.fps)),
    score: video.vlm.status === "ok" ? video.vlm.total : null,
  };
}

/**
 * 跑一条真实评审并映射成 agent 契约。
 *
 *   const verify = createVerifyRun({ outDir: "out/agent" });
 *   const result = await verify.run({ mp4, spec });
 */
export async function verifyRun(
  request: VerifyRunRequest,
  options: VerifyRunOptions = {},
): Promise<AgentVerifyResult> {
  if (!request.mp4 || !existsSync(request.mp4)) {
    return {
      ok: false,
      issues: [
        {
          id: "verify_missing_mp4",
          code: "MP4_MISSING",
          severity: "error",
          message: `没有可评审的 mp4：${request.mp4 || "(空)"}`,
        },
      ],
      score: null,
    };
  }

  const id = path.basename(request.mp4, path.extname(request.mp4));
  const outDir = path.resolve(options.outDir ?? path.join(process.cwd(), "out", "agent-verify", id));
  const withVlm = options.withVlm ?? true;

  const verifyOptions: VerifyOptions = {
    sampleFps: options.sampleFps ?? DEFAULT_OPTIONS.sampleFps,
    sampleWidth: DEFAULT_OPTIONS.sampleWidth,
    maxIssuesPerRule: options.maxIssuesPerRule ?? DEFAULT_OPTIONS.maxIssuesPerRule,
    maxEvidence: options.maxEvidence ?? DEFAULT_OPTIONS.maxEvidence,
    evidenceWidth: DEFAULT_OPTIONS.evidenceWidth,
    withVlm,
    vlm:
      options.vlm !== undefined
        ? options.vlm
        : withVlm
          ? loadVlmConfig(process.env, options.vlmConfig ?? {})
          : null,
    outDir,
    ...(options.log ? { log: options.log } : {}),
  };

  try {
    const video = await verifyVideo(request.mp4, id, verifyOptions);
    return toAgentResult(video);
  } catch (error) {
    return {
      ok: false,
      issues: [
        {
          id: `verify_failed_${id}`,
          code: "VERIFY_FAILED",
          severity: "error",
          message: error instanceof Error ? error.message : String(error),
        },
      ],
      score: null,
    };
  }
}

/** agent 侧的工具接口形状（结构兼容，不 import apps/agent）。 */
export interface AgentVerifyTool {
  run(request: VerifyRunRequest): Promise<AgentVerifyResult>;
}

export function createVerifyRun(options: VerifyRunOptions = {}): AgentVerifyTool {
  return { run: (request) => verifyRun(request, options) };
}

/** 规则码表必须覆盖全部规则（编译期 + 运行时双保险）。 */
export const RULE_CODE_ENTRIES: ReadonlyArray<{ rule: RuleId; code: string }> = RULE_IDS.map((rule) => ({
  rule,
  code: RULE_CODES[rule],
}));
