/**
 * producer 选择：默认 `stub`，`live` 是显式开关。
 *
 * 评分器只依赖 `ProducedArtifact`，所以接 live 时只替换这里的实现，
 * `graders/**` / `thresholds.json` / `report.ts` 不动（不做双轨）。
 */

import type { GoldenCase, ProducedArtifact } from "../types.js";
import { assertLiveReady, LIVE_VERSION, produceLive } from "./live.js";
import { produceStub, STUB_VERSION } from "./stub.js";

export type ProducerName = "stub" | "live";

export interface Producer {
  name: ProducerName;
  /** 写进报告的标签（区分 stub / live 基线）。 */
  label: string;
  /** 开跑前检查；live 未就绪时在这里就失败。 */
  ready(): Promise<void>;
  produce(caseItem: GoldenCase): Promise<ProducedArtifact>;
}

const stubProducer: Producer = {
  name: "stub",
  label: `offline-${STUB_VERSION}（不调 LLM / TTS）`,
  ready: async () => undefined,
  produce: async (caseItem) => produceStub(caseItem),
};

const liveProducer: Producer = {
  name: "live",
  label: LIVE_VERSION,
  ready: () => assertLiveReady(),
  produce: (caseItem) => produceLive(caseItem),
};

export function resolveProducer(raw: string): Producer {
  if (raw === "stub") return stubProducer;
  if (raw === "live") return liveProducer;
  throw new Error(`--producer 只接受 stub | live，收到：${raw}`);
}
