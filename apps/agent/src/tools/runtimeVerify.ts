/**
 * 真实评审 tool：@video/verify 的 8 条机检 → agent VerifyIssue 契约。
 *
 * M1 不开 VLM（没有配置也不伪造分数）；score 保持 null。
 */

import { verifyRun, type AgentVerifyIssue } from "@video/verify";
import type { VideoSpec } from "@video/spec";
import type { VerifyIssue, VerifyResult, VerifyTool } from "./verify.js";

export interface RuntimeVerifyOptions {
  outDir?: string;
  withVlm?: boolean;
}

function toIssue(issue: AgentVerifyIssue): VerifyIssue {
  return {
    id: issue.id,
    code: issue.code,
    severity: issue.severity,
    message: issue.message,
    ...(issue.shotId !== undefined ? { shotId: issue.shotId } : {}),
    ...(issue.timeMs !== undefined ? { timeMs: issue.timeMs } : {}),
    ...(issue.evidenceFrame !== undefined ? { evidenceFrame: issue.evidenceFrame } : {}),
    ...(issue.suggestion !== undefined ? { suggestion: issue.suggestion } : {}),
  };
}

export class RuntimeVerifyTool implements VerifyTool {
  private readonly outDir: string | undefined;
  private readonly withVlm: boolean;

  constructor(options: RuntimeVerifyOptions = {}) {
    this.outDir = options.outDir ?? process.env["AGENT_VERIFY_OUT_DIR"];
    this.withVlm = options.withVlm ?? false;
  }

  async run(request: { spec: VideoSpec; mp4: string }): Promise<VerifyResult> {
    const result = await verifyRun(
      { mp4: request.mp4, spec: request.spec },
      {
        withVlm: this.withVlm,
        ...(this.outDir ? { outDir: this.outDir } : {}),
      },
    );
    return {
      ok: result.ok,
      issues: result.issues.map(toIssue),
      score: result.score,
    };
  }
}
