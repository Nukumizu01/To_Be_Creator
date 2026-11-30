/**
 * 评审接口（design §10）。
 *
 * 机检是硬门槛，VLM 分数只做参考。前半段只定义契约 + fake，不跑 ffmpeg / VLM。
 */

import type { VideoSpec } from "@video/spec";

export type VerifySeverity = "info" | "warn" | "error";

export interface VerifyIssue {
  id: string;
  code: string;
  severity: VerifySeverity;
  message: string;
  shotId?: string;
  timeMs?: number;
  evidenceFrame?: number;
}

export interface VerifyRunRequest {
  spec: VideoSpec;
  mp4: string;
}

export interface VerifyResult {
  ok: boolean;
  issues: VerifyIssue[];
  /** 六维总分（0–30）；机检不依赖它。 */
  score: number | null;
}

export interface VerifyTool {
  run(request: VerifyRunRequest): Promise<VerifyResult>;
}

export class FakeVerifyTool implements VerifyTool {
  calls = 0;

  async run(request: VerifyRunRequest): Promise<VerifyResult> {
    this.calls += 1;
    if (!request.mp4) {
      return {
        ok: false,
        issues: [
          {
            id: "issue_missing_mp4",
            code: "MP4_MISSING",
            severity: "error",
            message: "没有可评审的 mp4",
          },
        ],
        score: null,
      };
    }
    // fake：不做真实评审，也不伪造分数。
    return { ok: true, issues: [], score: null };
  }
}
