/**
 * live producer 接入点（**尚未实现，默认不启用**）。
 *
 * 约定（已与产品/集成确认）：
 * - `--producer=live` 是开关，默认仍是 `stub`；不做双轨评分器。
 * - M1 管线（agent → split/synth/concat/align → shots → resolve）一通，
 *   就在这里实现 `produceLive`，评分器 / thresholds / 报告格式一律不动。
 * - 在未实现前必须**显式失败**，不许静默回退 stub 输出 100%。
 *
 * 实现时需要做的（按顺序）：
 * 1. 复用 `@video/agent` 的 intake → brief → outline → script（真 LLM）
 * 2. `packages/tts` 合成整章音频（split → synth → trim → concat）
 * 3. `services/align` 逐段强制对齐 → `measurement.words`
 * 4. shots 节点只写 fromWord/toWord，`resolveChapterShots` 派生帧号
 * 5. `parseSpec` 全绿后返回；ledger 的 token/积分填进 `usage`
 */

import type { GoldenCase, ProducedArtifact } from "../types.js";

export const LIVE_VERSION = "live@unwired";

export class LiveProducerNotWiredError extends Error {
  constructor(detail?: string) {
    super(
      [
        "producer=live 尚未接入：仓库目前只有 offline-stub（不调 LLM / TTS）。",
        "live producer 落地前，任何通过率都只代表契约/渲染/门禁，不代表模型质量。",
        "接入点：eval/src/producer/live.ts（M1：agent → tts → align → shots → resolve）。",
        ...(detail ? [detail] : []),
      ].join("\n"),
    );
    this.name = "LiveProducerNotWiredError";
  }
}

/** 在跑任何 case 之前就失败，避免「跑了 20 条才发现没接」。 */
export function assertLiveReady(): never {
  throw new LiveProducerNotWiredError();
}

export async function produceLive(caseItem: GoldenCase): Promise<ProducedArtifact> {
  void caseItem;
  throw new LiveProducerNotWiredError("produce 不应被调用：ready() 已先失败。");
}
